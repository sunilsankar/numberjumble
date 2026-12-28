# Number Jumble — Webapp & Rust Server (`axum` + `rust-embed`)

A self-contained **Rust** web application that compiles the complete **Number Jumble** frontend (`public/`) into a single release binary and powers **simultaneous multi-player online rooms** over WebSockets (`/ws/room/{room_code}`).

- **Play Static Web Demo (Solo & Pass & Play):** https://sunilsankar.github.io/numberjumble/

## Features
- **Three game modes in the browser:**
  - **Solo:** Single-player concentration mode with custom display name and local personal bests.
  - **Pass & Play (2–4P):** Local turn-by-turn mode on one device for 2–4 players with custom names and distinct player colors (Indigo, Rose, Emerald, Sky).
  - **Online Room (2–4 Players · FFA or Teams 2v2):** Waiting room until everyone joins and marks Ready, then a simultaneous real-time race via WebSockets (`ws`/`wss`) with Free-for-All (`2–4P`) or **Teams (`2v2`)** (each 2-player team shares one color/shape and combined team score), custom display names, invite links (`?mode=ONLINE&room=CODE`), server-authoritative round timers, race claim arbitration, and live leaderboards.
- **Custom timer & boards:** Quick timer presets (`5s`, `10s`, `15s`, `30s`) plus custom seconds per number (`1–300s`), `1–30` / `1–50` / `1–100` ranges, **Scattered Field**, **Shuffled Grid**, **Honeycomb Grid**, **Number Islands**, **Chaos Jumble**, and **Classic Circle** layouts, and **Focus** vs. **Arcade** rules.
- **Single-binary static hosting:** Release builds embed all HTML, CSS, JS, SVG, and preset JSON assets inside the executable via `rust-embed` (`8.14.0`). Debug builds (`cargo run`) serve straight from `public/` on disk.
- **Health & preset APIs:**
  - `GET /health` — JSON status & active WebSocket room count.
  - `GET /api/preset/classic` — Serves `assets/classic_sheet_1_to_100.json`.
- **Authoritative WebSocket Room Engine (`GET /ws/room/{room_code}`):**
  - Bounds memory with max message size (`16 KiB`), max peers per room (`4`), max active rooms (`1000`), and automatic cleanup when the last peer disconnects.
  - Waiting room gates start until at least 2 players have joined and marked Ready (`SetReady`), locks active matches against mid-game joins, runs the round clock & timeout reveal (`1.2s`), resolves simultaneous claim races cleanly, and promotes a new host if the host leaves.
- **Security & hygiene:** Path-traversal blocking, `nosniff` / `DENY` / `no-referrer` headers, graceful `SIGINT`/`SIGTERM` shutdown, and zero `unsafe` code.

## Quick Start (Local)
Requires **Rust 1.85+** (edition `2024`; Docker image uses **Rust `1.100.1`**).

```bash
# Development (serves public/ from disk on http://0.0.0.0:8080)
cargo run

# Run unit tests
cargo test

# Optimized single-binary release build (embeds public/ inside target/release/number-jumble-server)
cargo build --release
PORT=8080 ./target/release/number-jumble-server
```

## Quick Start (Docker)
```bash
docker build -t number-jumble-rust .

# Default (activity logging disabled)
docker run --rm -p 8080:8080 number-jumble-rust
```

**Enable logging in Docker** (opt-in via env vars or CLI flags):
```bash
# Option A: Log JSON lines to stdout only (view with `docker logs -f`)
docker run --rm -p 8080:8080 \
  -e ENABLE_LOGGING=true \
  -e LOG_PATH=off \
  number-jumble-rust

# Option B: Persist logs to a Docker volume + stdout (add TRUST_PROXY=true if behind HAProxy/Nginx)
docker run --rm -p 8080:8080 \
  -v number-jumble-logs:/app/logs \
  -e LOG_PATH=/app/logs/number-jumble.log \
  -e TRUST_PROXY=true \
  number-jumble-rust
```

You can also pass CLI flags directly (e.g., `docker run --rm -p 8080:8080 number-jumble-rust /usr/local/bin/number-jumble-server --log --log-path off --trust-proxy`). Note that bind-mounting a host directory to `/app/logs` requires it to be writable by container UID `10001` (`appuser`).

Open `http://localhost:8080` to play, or check `http://localhost:8080/health`.

## GitHub Pages (Static Release Deploy)
Live URL: https://sunilsankar.github.io/numberjumble/

Pushing a `v*.*.*` tag runs the `pages` job in `.github/workflows/release.yml` right after publishing the release binaries, deploying `public/` to GitHub Pages (`Solo`, `Solo Arcade`, and `Pass & Play` run 100% client-side; `Online Room` requires running the Rust WebSocket server binary).

One-time repository setup on GitHub:
1. **Settings → Pages → Build and deployment → Source:** select **GitHub Actions**.
2. **Settings → Environments → `github-pages` → Deployment branches and tags:** allow tag rule `v*.*.*` (otherwise GitHub blocks tag-triggered Pages deploys by default).

## Run with systemd (Linux)
Because release binaries embed all `public/` assets inside the single executable, no extra files or working directory assets are needed on the host.

1. **Install the binary** (from the GitHub Release archive for `linux-x86_64` / `linux-arm64`, or `target/release/number-jumble-server`) and create a service user:
   ```bash
   sudo install -m 0755 number-jumble-server /usr/local/bin/number-jumble-server
   sudo useradd --system --no-create-home --shell /usr/sbin/nologin number-jumble
   ```

2. **Create `/etc/systemd/system/number-jumble.service`:**
   ```ini
   [Unit]
   Description=Number Jumble Webapp Server
   After=network-online.target
   Wants=network-online.target

   [Service]
   Type=simple
   User=number-jumble
   Group=number-jumble
   Environment=HOST=0.0.0.0
   Environment=PORT=8080
   # Activity logging is disabled by default. To enable:
   # - File + journald: uncomment LOG_PATH (LogsDirectory creates /var/log/number-jumble)
   # Environment=LOG_PATH=/var/log/number-jumble/activity.log
   # - journald only (stdout):
   # Environment=ENABLE_LOGGING=true
   # Environment=LOG_PATH=off
   # - Behind HAProxy/Nginx/Caddy on another host:
   # Environment=TRUST_PROXY=true
   LogsDirectory=number-jumble
   ExecStart=/usr/local/bin/number-jumble-server
   Restart=on-failure
   RestartSec=3
   NoNewPrivileges=true
   ProtectSystem=strict
   ProtectHome=true
   PrivateTmp=true

   [Install]
   WantedBy=multi-user.target
   ```
   *(Alternatively, pass CLI flags on `ExecStart`, e.g. `ExecStart=/usr/local/bin/number-jumble-server --log-path /var/log/number-jumble/activity.log` or `--log --log-path off`.)*

3. **Enable and start (or reload after changing logging settings):**
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now number-jumble
   # After editing the unit file later:
   sudo systemctl daemon-reload && sudo systemctl restart number-jumble
   sudo systemctl status number-jumble
   ```

4. **View logs (when logging is enabled):**
   ```bash
   journalctl -u number-jumble -f
   # When using LOG_PATH=/var/log/number-jumble/activity.log:
   tail -f /var/log/number-jumble/activity.log
   ```

> Change `Environment=PORT=...` (and run `sudo systemctl daemon-reload && sudo systemctl restart number-jumble`) to run on a different port. Binding ports below `1024` (like `80`) requires `AmbientCapabilities=CAP_NET_BIND_SERVICE` or placing a reverse proxy (Caddy/Nginx/HAProxy) in front for HTTPS/WSS. When running behind a reverse proxy on a non-loopback host, pass `--trust-proxy` or set `TRUST_PROXY=true` to record real client IPs from `X-Forwarded-For`.

## CLI Flags & Environment Variables
Activity logging is **disabled by default** and only runs when enabled via CLI flag (`--log` / `--enable-logging` / `--log-path`) or environment variable (`ENABLE_LOGGING=true` / `LOG_PATH`).

| Flag / Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `0.0.0.0` | Bind IP address |
| `PORT` | `8080` | HTTP / WebSocket listen port |
| `--log` / `--enable-logging` / `ENABLE_LOGGING` | `false` | Enable JSONL activity logging (`stdout` + `logs/number-jumble.log` unless `--log-path` is `off`) |
| `--log-path <PATH>` / `LOG_PATH` | unset | Write JSONL activity logs to `<PATH>` (also enables logging; `off` for stdout-only) |
| `--trust-proxy` / `TRUST_PROXY` | `false` | Trust `X-Forwarded-For` / `X-Real-IP` from non-loopback proxies (`true` / `1`) |

## WebSocket Room Protocol (`/ws/room/{room_code}`)
Clients send JSON objects tagged by `"type"` with camelCase fields:
```json
{"type":"Join","name":"Alice"}
{"type":"SetReady","ready":true}
{"type":"SetMaxPlayers","maxPlayers":4}
{"type":"StartMatch","maxNumber":100,"roundDurationMs":15000,"layout":"SCATTERED_FIELD","ruleMode":"FOCUS","boardSeed":12345}
{"type":"ClaimNumber","value":55}
{"type":"ReturnLobby"}
```
Server emits:
- `Welcome`, `RoomSnapshot`, `PlayersUpdated`, `NumberClaimed`, `WrongTap`, `RoundTimedOut`, `NextRound`, `MatchFinished`, and `ErrorMessage`.
