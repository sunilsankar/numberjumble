mod protocol;
mod rooms;

use std::env;
use std::net::SocketAddr;

use axum::Json;
use axum::Router;
use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use futures_util::{SinkExt, StreamExt};
use rust_embed::Embed;
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use crate::protocol::{
    ClientMessage, MAX_WS_MESSAGE_BYTES, ServerMessage, normalize_room_code,
};
use crate::rooms::{JoinError, JoinMode, OutboundTarget, RoomRegistry};

/// Embeds `public/` straight into the release binary.
/// In debug builds without `debug-embed`, files are read from `public/` on disk for fast iteration.
#[derive(Embed)]
#[folder = "public/"]
struct PublicAssets;

#[derive(Clone)]
struct AppState {
    rooms: RoomRegistry,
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
    let host = env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
    let port = env::var("PORT")
        .ok()
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(8080);

    let addr: SocketAddr = format!("{host}:{port}")
        .parse()
        .unwrap_or_else(|_| SocketAddr::from(([0, 0, 0, 0], port)));

    let state = AppState {
        rooms: RoomRegistry::new(),
    };
    let app = build_router(state);

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind TCP listener");
    println!("Number Jumble server listening on http://{addr}");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("server exited with error");
}

fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/", get(index_handler))
        .route("/health", get(health_handler))
        .route("/api/preset/classic", get(classic_preset_handler))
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

async fn index_handler() -> Response {
    serve_embedded("index.html", "no-cache")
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
    ws: WebSocketUpgrade,
) -> Response {
    let Some(room_code) = normalize_room_code(&raw_code) else {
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
        .on_upgrade(move |socket| handle_room_socket(socket, state.rooms, room_code, join_mode))
}

async fn handle_room_socket(
    socket: WebSocket,
    registry: RoomRegistry,
    room_code: String,
    join_mode: JoinMode,
) {
    let join = match registry.join_with_mode(&room_code, join_mode) {
        Ok(j) => j,
        Err(err) => {
            let reason = match err {
                JoinError::TooManyRooms => "Server room limit reached.",
                JoinError::RoomFull => "Waiting room is full.",
                JoinError::MatchInProgress => "Match already started. Wait for the next round.",
                JoinError::RoomNotFound => "Room not found. Check the code or create a new game.",
                JoinError::RoomAlreadyExists => "Room code already in use. Switch to Join Room.",
            };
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
}
