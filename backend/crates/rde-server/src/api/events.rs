//! `GET /api/v1/events`: a WebSocket with one text message per `EventMessage` (JSON). It closes
//! with code 1001 (going away) when the server shuts down.

use axum::extract::State;
use axum::extract::ws::rejection::WebSocketUpgradeRejection;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade, close_code};
use axum::response::{IntoResponse, Response};
use rde_model::EventMessage;
use tokio::sync::{broadcast, watch};

use crate::error::ApiError;
use crate::principal::Principal;
use crate::state::AppState;

pub async fn events(
    _principal: Principal,
    State(state): State<AppState>,
    upgrade: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Response {
    let upgrade = match upgrade {
        Ok(upgrade) => upgrade,
        Err(rejection) => return ApiError::bad_request(rejection.body_text()).into_response(),
    };
    // Subscribed before the upgrade answer goes out, so a client that submits an ingest right
    // after connecting gets all of its events.
    let events = state.events.subscribe();
    let shutdown = state.shutdown_signal();
    upgrade.on_upgrade(move |socket| forward(socket, events, shutdown))
}

/// Resolves once the server shuts down, also when the state is gone (the sender dropped). The
/// guard of `wait_for` is dropped here, so it is never held across an await of the caller.
async fn stopped(shutdown: &mut watch::Receiver<bool>) {
    let _ = shutdown.wait_for(|stop| *stop).await;
}

/// Sends every event to the socket until the client leaves or the server shuts down.
async fn forward(
    mut socket: WebSocket,
    mut events: broadcast::Receiver<EventMessage>,
    mut shutdown: watch::Receiver<bool>,
) {
    loop {
        tokio::select! {
            () = stopped(&mut shutdown) => {
                let close = CloseFrame {
                    code: close_code::AWAY,
                    reason: "server shutting down".into(),
                };
                let _ = socket.send(Message::Close(Some(close))).await;
                break;
            }
            event = events.recv() => match event {
                Ok(event) => {
                    let text = match serde_json::to_string(&event) {
                        Ok(text) => text,
                        Err(e) => {
                            tracing::error!("cannot serialize an event: {e}");
                            continue;
                        }
                    };
                    if socket.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(missed)) => {
                    tracing::warn!("an events WebSocket fell behind and missed {missed} events");
                }
                Err(broadcast::error::RecvError::Closed) => break,
            },
            incoming = socket.recv() => match incoming {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => break,
                // Pings are answered by axum; text from the client is ignored.
                Some(Ok(_)) => {}
            },
        }
    }
}
