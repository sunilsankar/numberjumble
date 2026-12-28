use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::http::HeaderMap;

const DEFAULT_LOG_PATH: &str = "logs/number-jumble.log";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CliLogConfig {
    pub enable_logging: Option<bool>,
    pub log_path: Option<String>,
    pub trust_proxy: bool,
    pub show_help: bool,
}

pub fn parse_cli_args<I, S>(args: I) -> CliLogConfig
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut cfg = CliLogConfig::default();
    let mut iter = args.into_iter().skip(1);
    while let Some(arg) = iter.next() {
        let s = arg.as_ref();
        match s {
            "-h" | "--help" => cfg.show_help = true,
            "--log" | "--enable-logging" => cfg.enable_logging = Some(true),
            "--no-log" | "--disable-logging" => cfg.enable_logging = Some(false),
            "--trust-proxy" => cfg.trust_proxy = true,
            "--log-path" => {
                if let Some(val) = iter.next() {
                    cfg.log_path = Some(val.as_ref().to_string());
                }
            }
            _ => {
                if let Some(val) = s.strip_prefix("--log-path=") {
                    cfg.log_path = Some(val.to_string());
                }
            }
        }
    }
    cfg
}

#[derive(Clone)]
pub struct ActivityLogger {
    inner: Arc<LoggerInner>,
}

struct LoggerInner {
    file: Option<Mutex<File>>,
    log_path: Option<PathBuf>,
    emit_stdout: bool,
    trust_proxy: bool,
}

impl ActivityLogger {
    pub fn from_cli_and_env(cli: &CliLogConfig) -> Self {
        let env_enabled = std::env::var("ENABLE_LOGGING")
            .ok()
            .and_then(|v| parse_bool_str(&v));
        let enabled_flag = cli.enable_logging.or(env_enabled);
        let log_path = cli
            .log_path
            .clone()
            .or_else(|| std::env::var("LOG_PATH").ok());
        let trust_proxy = cli.trust_proxy
            || std::env::var("TRUST_PROXY")
                .ok()
                .is_some_and(|v| is_truthy(&v));

        Self::from_config(enabled_flag, log_path.as_deref(), trust_proxy)
    }

    pub fn from_config(
        enabled_flag: Option<bool>,
        raw_log_path: Option<&str>,
        trust_proxy: bool,
    ) -> Self {
        let path_trimmed = raw_log_path.map(str::trim).unwrap_or("");
        let explicit_file = !path_trimmed.is_empty() && !is_disabled_path(path_trimmed);
        let enabled = match enabled_flag {
            Some(false) => false,
            Some(true) => true,
            None => explicit_file,
        };

        if !enabled {
            return Self {
                inner: Arc::new(LoggerInner {
                    file: None,
                    log_path: None,
                    emit_stdout: false,
                    trust_proxy,
                }),
            };
        }

        let target_path = if !path_trimmed.is_empty() {
            if is_disabled_path(path_trimmed) {
                None
            } else {
                Some(PathBuf::from(path_trimmed))
            }
        } else {
            Some(PathBuf::from(DEFAULT_LOG_PATH))
        };

        let (file, log_path) = match target_path {
            Some(path) => match open_append_file(&path) {
                Ok(f) => (Some(Mutex::new(f)), Some(path)),
                Err(err) => {
                    eprintln!(
                        "Warning: unable to open LOG_PATH {}: {err}; continuing with stdout logging only",
                        path.display()
                    );
                    (None, None)
                }
            },
            None => (None, None),
        };

        Self {
            inner: Arc::new(LoggerInner {
                file,
                log_path,
                emit_stdout: true,
                trust_proxy,
            }),
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.inner.emit_stdout || self.inner.file.is_some()
    }

    #[cfg(test)]
    pub fn to_path(path: impl Into<PathBuf>) -> io::Result<Self> {
        let path = path.into();
        let file = open_append_file(&path)?;
        Ok(Self {
            inner: Arc::new(LoggerInner {
                file: Some(Mutex::new(file)),
                log_path: Some(path),
                emit_stdout: false,
                trust_proxy: false,
            }),
        })
    }

    pub fn noop() -> Self {
        Self {
            inner: Arc::new(LoggerInner {
                file: None,
                log_path: None,
                emit_stdout: false,
                trust_proxy: false,
            }),
        }
    }

    #[cfg(test)]
    pub fn with_trust_proxy(mut self, trust_proxy: bool) -> Self {
        let inner = LoggerInner {
            file: None,
            log_path: None,
            emit_stdout: self.inner.emit_stdout,
            trust_proxy,
        };
        self.inner = Arc::new(inner);
        self
    }

    pub fn log_path(&self) -> Option<&Path> {
        self.inner.log_path.as_deref()
    }

    pub fn extract_client_ip(&self, headers: &HeaderMap, peer: Option<SocketAddr>) -> String {
        let peer_ip = peer.map(|addr| normalize_ip(addr.ip()));
        let allow_forwarded = self.inner.trust_proxy || peer_ip.is_some_and(|ip| ip.is_loopback());

        if allow_forwarded {
            if let Some(forwarded) = parse_x_forwarded_for(headers) {
                return forwarded.to_string();
            }
            if let Some(real_ip) = parse_ip_header(headers, "x-real-ip") {
                return real_ip.to_string();
            }
        }

        peer_ip
            .map(|ip| ip.to_string())
            .unwrap_or_else(|| "unknown".to_string())
    }

    pub fn log(&self, event: &str, ip: &str, details: serde_json::Value) {
        if !self.inner.emit_stdout && self.inner.file.is_none() {
            return;
        }

        let mut map = serde_json::Map::new();
        map.insert(
            "ts".to_string(),
            serde_json::Value::String(current_utc_iso()),
        );
        map.insert(
            "event".to_string(),
            serde_json::Value::String(event.to_string()),
        );
        map.insert("ip".to_string(), serde_json::Value::String(ip.to_string()));

        if let serde_json::Value::Object(extra) = details {
            for (key, value) in extra {
                map.insert(key, value);
            }
        }

        let Ok(mut line) = serde_json::to_string(&serde_json::Value::Object(map)) else {
            return;
        };
        line.push('\n');

        if self.inner.emit_stdout {
            print!("{line}");
        }

        if let Some(file_mutex) = &self.inner.file {
            let mut file = file_mutex.lock().unwrap_or_else(|e| e.into_inner());
            let _ = file.write_all(line.as_bytes());
            let _ = file.flush();
        }
    }
}

fn open_append_file(path: &Path) -> io::Result<File> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    OpenOptions::new().create(true).append(true).open(path)
}

fn is_disabled_path(path: &str) -> bool {
    path.is_empty()
        || path.eq_ignore_ascii_case("off")
        || path.eq_ignore_ascii_case("none")
        || path == "-"
}

fn is_truthy(val: &str) -> bool {
    parse_bool_str(val) == Some(true)
}

fn parse_bool_str(val: &str) -> Option<bool> {
    let trimmed = val.trim();
    if trimmed == "1"
        || trimmed.eq_ignore_ascii_case("true")
        || trimmed.eq_ignore_ascii_case("yes")
        || trimmed.eq_ignore_ascii_case("on")
    {
        Some(true)
    } else if trimmed == "0"
        || trimmed.eq_ignore_ascii_case("false")
        || trimmed.eq_ignore_ascii_case("no")
        || trimmed.eq_ignore_ascii_case("off")
    {
        Some(false)
    } else {
        None
    }
}

fn normalize_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(IpAddr::V6(v6)),
        IpAddr::V4(v4) => IpAddr::V4(v4),
    }
}

fn parse_x_forwarded_for(headers: &HeaderMap) -> Option<IpAddr> {
    let raw = headers.get("x-forwarded-for")?.to_str().ok()?;
    for candidate in raw.split(',') {
        if let Ok(ip) = candidate.trim().parse::<IpAddr>() {
            return Some(normalize_ip(ip));
        }
    }
    None
}

fn parse_ip_header(headers: &HeaderMap, name: &str) -> Option<IpAddr> {
    let raw = headers.get(name)?.to_str().ok()?;
    raw.trim().parse::<IpAddr>().ok().map(normalize_ip)
}

fn current_utc_iso() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    format_utc_secs(secs)
}

pub fn format_utc_secs(secs: u64) -> String {
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let hour = rem / 3_600;
    let min = (rem % 3_600) / 60;
    let sec = rem % 60;

    // Howard Hinnant's civil-from-days algorithm
    let z = days as i64 + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = y + i64::from(m <= 2);

    format!("{y:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}Z")
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    use serde_json::json;

    #[test]
    fn formats_utc_timestamps_accurately() {
        assert_eq!(format_utc_secs(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_utc_secs(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(format_utc_secs(1_700_000_000), "2023-11-14T22:13:20Z");
        assert_eq!(format_utc_secs(1_709_164_800), "2024-02-29T00:00:00Z");
    }

    #[test]
    fn writes_json_lines_to_log_path() {
        let dir = std::env::temp_dir().join(format!(
            "number-jumble-logger-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let log_file = dir.join("nested").join("activity.log");

        let logger = ActivityLogger::to_path(&log_file).expect("open temp log file");
        logger.log(
            "player_login",
            "203.0.113.42",
            json!({ "name": "Alice", "mode": "solo" }),
        );

        let contents = fs::read_to_string(&log_file).expect("read log file");
        let lines: Vec<&str> = contents.lines().collect();
        assert_eq!(lines.len(), 1);

        let parsed: serde_json::Value = serde_json::from_str(lines[0]).expect("valid json line");
        assert_eq!(parsed["event"], "player_login");
        assert_eq!(parsed["ip"], "203.0.113.42");
        assert_eq!(parsed["name"], "Alice");
        assert_eq!(parsed["mode"], "solo");
        assert!(parsed["ts"].as_str().is_some_and(|s| s.ends_with('Z')));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ignores_forwarded_headers_from_untrusted_direct_peer() {
        let logger = ActivityLogger::noop();
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("198.51.100.9, 10.0.0.1"),
        );
        headers.insert("x-real-ip", HeaderValue::from_static("198.51.100.8"));

        let direct_peer: SocketAddr = "203.0.113.5:51234".parse().unwrap();
        assert_eq!(
            logger.extract_client_ip(&headers, Some(direct_peer)),
            "203.0.113.5"
        );
    }

    #[test]
    fn accepts_valid_forwarded_headers_when_loopback_or_trusted_proxy() {
        let logger = ActivityLogger::noop();
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("198.51.100.9, 10.0.0.1"),
        );
        let loopback_peer: SocketAddr = "127.0.0.1:44000".parse().unwrap();
        assert_eq!(
            logger.extract_client_ip(&headers, Some(loopback_peer)),
            "198.51.100.9"
        );

        let trusted = ActivityLogger::noop().with_trust_proxy(true);
        let proxy_peer: SocketAddr = "10.0.0.2:44000".parse().unwrap();
        assert_eq!(
            trusted.extract_client_ip(&headers, Some(proxy_peer)),
            "198.51.100.9"
        );

        // Rejects non-IP header values to prevent log spoofing/injection
        let mut bad_headers = HeaderMap::new();
        bad_headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("spoofed.invalid; {\"fake\":1}"),
        );
        bad_headers.insert("x-real-ip", HeaderValue::from_static("198.51.100.77"));
        assert_eq!(
            trusted.extract_client_ip(&bad_headers, Some(proxy_peer)),
            "198.51.100.77"
        );
    }

    #[test]
    fn logging_is_disabled_by_default_and_enabled_only_via_flag_or_path() {
        let default_logger = ActivityLogger::from_config(None, None, false);
        assert!(!default_logger.is_enabled());
        assert!(default_logger.log_path().is_none());

        let stdout_only = ActivityLogger::from_config(Some(true), Some("off"), false);
        assert!(stdout_only.is_enabled());
        assert!(stdout_only.log_path().is_none());

        let overridden_off = ActivityLogger::from_config(Some(false), Some("logs/ignored.log"), false);
        assert!(!overridden_off.is_enabled());

        let dir = std::env::temp_dir().join(format!(
            "number-jumble-optin-log-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let path = dir.join("optin.log");
        let path_str = path.to_str().unwrap();

        let path_enabled = ActivityLogger::from_config(None, Some(path_str), false);
        assert!(path_enabled.is_enabled());
        assert_eq!(path_enabled.log_path(), Some(path.as_path()));
        path_enabled.log("page_visit", "127.0.0.1", json!({ "path": "/" }));
        assert!(fs::read_to_string(&path).is_ok_and(|c| c.contains("page_visit")));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_cli_logging_flags() {
        assert_eq!(parse_cli_args(["number-jumble-server"]), CliLogConfig::default());

        let enabled = parse_cli_args([
            "number-jumble-server",
            "--enable-logging",
            "--log-path",
            "/var/log/nj.log",
            "--trust-proxy",
        ]);
        assert_eq!(enabled.enable_logging, Some(true));
        assert_eq!(enabled.log_path.as_deref(), Some("/var/log/nj.log"));
        assert!(enabled.trust_proxy);

        let eq_path = parse_cli_args(["number-jumble-server", "--log", "--log-path=/tmp/a.log"]);
        assert_eq!(eq_path.enable_logging, Some(true));
        assert_eq!(eq_path.log_path.as_deref(), Some("/tmp/a.log"));
    }
}
