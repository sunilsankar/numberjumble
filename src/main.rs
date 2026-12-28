mod logger;
mod protocol;
mod rooms;

use std::env;
use std::net::SocketAddr;

use axum::Json;
use axum::Router;
use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, DefaultBodyLimit, FromRequestParts, Path, Query, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use futures_util::{SinkExt, StreamExt};
use rust_embed::Embed;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::broadcast;

use crate::logger::{ActivityLogger, parse_cli_args};
use crate::protocol::{
    ClientMessage, MAX_WS_MESSAGE_BYTES, ServerMessage, normalize_room_code, sanitize_player_name,
};
use crate::rooms::{JoinError, JoinMode, OutboundTarget, RoomRegistry};

/// Embeds `public/` straight into the release binary.
/// In debug builds without `debug-embed`, files are read from `public/` on disk for fast iteration.
#[derive(Embed)]
#[folder = "public/"]
struct PublicAssets;

#[derive(Clone, Copy)]
struct MaybeConnectInfo(Option<SocketAddr>);

impl<S: Send + Sync> FromRequestParts<S> for MaybeConnectInfo {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        let addr = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|c| c.0);
        Ok(Self(addr))
    }
}

#[derive(Clone)]
struct AppState {
    rooms: RoomRegistry,
    logger: ActivityLogger,
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    service: &'static str,
    #[serde(rename = "activeRooms")]
    active_rooms: usize,
}

#[tokio::main]
async fn main() {
    let cli = parse_cli_args(env::args());
    if cli.show_help {
        println!(
            "Number Jumble server\n\n\
             Usage: number-jumble-server [OPTIONS]\n\n\
             Options:\n  \
               --log, --enable-logging   Enable activity logging (disabled by default)\n  \
               --log-path <PATH>         Write JSONL activity log to file (also enables logging; use 'off' for stdout only)\n  \
               --trust-proxy             Trust X-Forwarded-For / X-Real-IP from non-loopback proxies\n  \
               -h, --help                Show this help message\n\n\
             Environment variables: HOST, PORT, ENABLE_LOGGING, LOG_PATH, TRUST_PROXY"
        );
        return;
    }

    let host = env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
    let port = env::var("PORT")
        .ok()
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(8080);

    let addr: SocketAddr = format!("{host}:{port}")
        .parse()
        .unwrap_or_else(|_| SocketAddr::from(([0, 0, 0, 0], port)));

    let logger = ActivityLogger::from_cli_and_env(&cli);
    if let Some(path) = logger.log_path() {
        println!("Activity logging enabled (writing to {})", path.display());
    } else if logger.is_enabled() {
        println!("Activity logging enabled (stdout only)");
    } else {
        println!("Activity logging disabled (pass --log or --log-path <PATH> to enable)");
    }

    let state = AppState {
        rooms: RoomRegistry::with_logger(logger.clone()),
        logger,
    };
    let app = build_router(state);

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind TCP listener");
    println!("Number Jumble server listening on http://{addr}");

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await
    .expect("server exited with error");
}

fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/", get(index_handler))
        .route("/health", get(health_handler))
        .route("/api/preset/classic", get(classic_preset_handler))
        .route(
            "/api/activity",
            post(activity_handler).layer(DefaultBodyLimit::max(4096)),
        )
        .route("/ws/room/{room_code}", get(ws_room_handler))
        .route("/{*path}", get(static_handler))
        .with_state(state)
}

async fn health_handler(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        service: "number-jumble",
        active_rooms: state.rooms.active_room_count(),
    })
}

async fn classic_preset_handler() -> Response {
    serve_embedded("assets/classic_sheet_1_to_100.json", "public, max-age=86400")
}

async fn index_handler(
    State(state): State<AppState>,
    MaybeConnectInfo(peer): MaybeConnectInfo,
    headers: HeaderMap,
) -> Response {
    if state.logger.is_enabled() {
        let ip = state.logger.extract_client_ip(&headers, peer);
        let ua: String = headers
            .get(header::USER_AGENT)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .chars()
            .take(160)
            .collect();
        state
            .logger
            .log("page_visit", &ip, json!({ "path": "/", "ua": ua }));
    }
    serve_embedded("index.html", "no-cache")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActivityPayload {
    event: String,
    name: Option<String>,
    mode: Option<String>,
    rule_mode: Option<String>,
    layout: Option<String>,
    max_number: Option<u16>,
    players: Option<Vec<String>>,
}

async fn activity_handler(
    State(state): State<AppState>,
    MaybeConnectInfo(peer): MaybeConnectInfo,
    headers: HeaderMap,
    Json(payload): Json<ActivityPayload>,
) -> StatusCode {
    let ip = state.logger.extract_client_ip(&headers, peer);

    match payload.event.as_str() {
        "player_login" => {
            let name = sanitize_player_name(payload.name.as_deref().unwrap_or(""), 0);
            let mode = sanitize_token(payload.mode.as_deref(), 24);
            state
                .logger
                .log("player_login", &ip, json!({ "name": name, "mode": mode }));
            StatusCode::NO_CONTENT
        }
        "local_match_start" => {
            let name = sanitize_player_name(payload.name.as_deref().unwrap_or(""), 0);
            let mode = sanitize_token(payload.mode.as_deref(), 24);
            let rule_mode = sanitize_token(payload.rule_mode.as_deref(), 24);
            let layout = sanitize_token(payload.layout.as_deref(), 32);
            let players: Vec<String> = payload
                .players
                .unwrap_or_default()
                .into_iter()
                .take(4)
                .enumerate()
                .map(|(idx, raw)| sanitize_player_name(&raw, idx))
                .collect();
            state.logger.log(
                "local_match_start",
                &ip,
                json!({
                    "name": name,
                    "mode": mode,
                    "ruleMode": rule_mode,
                    "layout": layout,
                    "maxNumber": payload.max_number.unwrap_or(100),
                    "players": players,
                }),
            );
            StatusCode::NO_CONTENT
        }
        _ => StatusCode::BAD_REQUEST,
    }
}

fn sanitize_token(raw: Option<&str>, max_len: usize) -> String {
    raw.unwrap_or("")
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(max_len)
        .collect()
}

async fn static_handler(Path(raw_path): Path<String>) -> Response {
    let clean = raw_path.trim_start_matches('/');
    if clean.is_empty() {
        return serve_embedded("index.html", "no-cache");
    }
    // Block path traversal segments explicitly before lookup.
    if clean.split('/').any(|seg| seg == ".." || seg == ".") || clean.contains('\\') {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let cache = if clean.ends_with(".html") || clean.ends_with(".js") || clean.ends_with(".css") {
        "no-cache"
    } else {
        "public, max-age=3600"
    };
    serve_embedded(clean, cache)
}

fn serve_embedded(path: &str, cache_control: &str) -> Response {
    match PublicAssets::get(path) {
        Some(file) => {
            let mime = file.metadata.mimetype();
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, mime)
                .header(header::CACHE_CONTROL, cache_control)
                .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
                .header(header::X_FRAME_OPTIONS, "DENY")
                .header(header::REFERRER_POLICY, "no-referrer")
                .body(Body::from(file.data.into_owned()))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

#[derive(Deserialize)]
struct WsRoomQuery {
    mode: Option<String>,
}

async fn ws_room_handler(
    Path(raw_code): Path<String>,
    Query(query): Query<WsRoomQuery>,
    State(state): State<AppState>,
    MaybeConnectInfo(peer): MaybeConnectInfo,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let ip = state.logger.extract_client_ip(&headers, peer);

    let Some(room_code) = normalize_room_code(&raw_code) else {
        state.logger.log(
            "ws_join_rejected",
            &ip,
            json!({
                "room": raw_code.chars().take(24).collect::<String>(),
                "reason": "invalid_room_code",
            }),
        );
        return (
            StatusCode::BAD_REQUEST,
            "Invalid room code (use 3-24 alphanumeric, '-', or '_' characters)",
        )
            .into_response();
    };
    let join_mode = match query.mode.as_deref() {
        Some("create") => JoinMode::Create,
        Some("join") => JoinMode::Join,
        _ => JoinMode::Any,
    };

    ws.max_message_size(MAX_WS_MESSAGE_BYTES)
        .on_upgrade(move |socket| {
            handle_room_socket(socket, state.rooms, state.logger, room_code, join_mode, ip)
        })
}

async fn handle_room_socket(
    socket: WebSocket,
    registry: RoomRegistry,
    logger: ActivityLogger,
    room_code: String,
    join_mode: JoinMode,
    ip: String,
) {
    let join = match registry.join_with_mode_and_ip(&room_code, join_mode, &ip) {
        Ok(j) => j,
        Err(err) => {
            let (code, reason) = match err {
                JoinError::TooManyRooms => ("too_many_rooms", "Server room limit reached."),
                JoinError::RoomFull => ("room_full", "Waiting room is full."),
                JoinError::MatchInProgress => {
                    ("match_in_progress", "Match already started. Wait for the next round.")
                }
                JoinError::RoomNotFound => {
                    ("room_not_found", "Room not found. Check the code or create a new game.")
                }
                JoinError::RoomAlreadyExists => {
                    ("room_already_exists", "Room code already in use. Switch to Join Room.")
                }
            };
            logger.log(
                "ws_join_rejected",
                &ip,
                json!({
                    "room": room_code,
                    "reason": code,
                }),
            );
            let (mut sender, _) = socket.split();
            if let Ok(err_json) = serde_json::to_string(&ServerMessage::ErrorMessage {
                message: reason.to_string(),
            }) {
                let _ = sender.send(Message::text(err_json)).await;
            }
            let _ = sender.send(Message::Close(None)).await;
            return;
        }
    };

    let conn_id = join.conn_id;
    let mut rx = join.rx;
    let (mut sender, mut receiver) = socket.split();

    if let Ok(welcome_json) = serde_json::to_string(&ServerMessage::Welcome {
        room_code: room_code.clone(),
        player_id: conn_id,
        slot: join.slot,
    }) {
        if sender.send(Message::text(welcome_json)).await.is_err() {
            registry.leave(&room_code, conn_id);
            return;
        }
    }

    loop {
        tokio::select! {
            recv_res = rx.recv() => {
                match recv_res {
                    Ok(msg) => {
                        let should_send = match msg.target {
                            OutboundTarget::All => true,
                            OutboundTarget::Only(target_id) => target_id == conn_id,
                        };
                        if should_send && sender.send(Message::text(msg.payload)).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            ws_item = receiver.next() => {
                match ws_item {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(msg) = serde_json::from_str::<ClientMessage>(text.as_str()) {
                            registry.handle_client_message(&room_code, conn_id, msg);
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    Some(Ok(_)) => {}
                }
            }
        }
    }

    registry.leave(&room_code, conn_id);
}

async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("failed to install Ctrl+C handler");
    };

    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("failed to install SIGTERM handler")
            .recv()
            .await;
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_assets_include_index_and_classic_preset() {
        assert!(PublicAssets::get("index.html").is_some());
        assert!(PublicAssets::get("assets/favicon.png").is_some());
        assert!(PublicAssets::get("assets/logo.png").is_some());
        assert!(PublicAssets::get("assets/classic_sheet_1_to_100.json").is_some());
        assert!(PublicAssets::get("js/online.js").is_some());
        assert!(PublicAssets::get("js/app.js").is_some());
    }

    #[test]
    fn static_handler_rejects_traversal() {
        let resp = serve_embedded("../Cargo.toml", "no-cache");
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn handlers_log_page_visit_and_client_activity_with_ip() {
        let dir = std::env::temp_dir().join(format!(
            "number-jumble-http-log-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let log_file = dir.join("http.log");
        let logger = ActivityLogger::to_path(&log_file).expect("open http log");
        let state = AppState {
            rooms: RoomRegistry::with_logger(logger.clone()),
            logger,
        };

        let peer: SocketAddr = "198.51.100.44:54321".parse().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(header::USER_AGENT, "TestBrowser/1.0".parse().unwrap());

        let resp = index_handler(State(state.clone()), MaybeConnectInfo(Some(peer)), headers.clone()).await;
        assert_eq!(resp.status(), StatusCode::OK);

        let status = activity_handler(
            State(state.clone()),
            MaybeConnectInfo(Some(peer)),
            headers.clone(),
            Json(ActivityPayload {
                event: "player_login".to_string(),
                name: Some("Alice".to_string()),
                mode: Some("SOLO".to_string()),
                rule_mode: None,
                layout: None,
                max_number: None,
                players: None,
            }),
        )
        .await;
        assert_eq!(status, StatusCode::NO_CONTENT);

        let bad_status = activity_handler(
            State(state),
            MaybeConnectInfo(Some(peer)),
            headers,
            Json(ActivityPayload {
                event: "unknown_event".to_string(),
                name: None,
                mode: None,
                rule_mode: None,
                layout: None,
                max_number: None,
                players: None,
            }),
        )
        .await;
        assert_eq!(bad_status, StatusCode::BAD_REQUEST);

        let contents = std::fs::read_to_string(&log_file).expect("read http log");
        let events: Vec<serde_json::Value> = contents
            .lines()
            .map(|l| serde_json::from_str(l).expect("valid json line"))
            .collect();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["event"], "page_visit");
        assert_eq!(events[0]["ip"], "198.51.100.44");
        assert_eq!(events[1]["event"], "player_login");
        assert_eq!(events[1]["ip"], "198.51.100.44");
        assert_eq!(events[1]["name"], "Alice");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
