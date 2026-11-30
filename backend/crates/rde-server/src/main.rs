//! `rde-server` binary. Settings come from the environment until the `Config` of M1.14 replaces
//! them: `RDE_BIND`, `RDE_STATIC_DIR`, `RUST_LOG`.

use std::net::SocketAddr;
use std::path::PathBuf;

use rde_server::{AppState, router};
use tokio::net::TcpListener;
use tokio::signal::unix::{SignalKind, signal};
use tracing_subscriber::EnvFilter;

/// Address and port to listen on. Default: loopback only, as the compose file publishes only on
/// 127.0.0.1.
const DEFAULT_BIND: &str = "127.0.0.1:8080";
/// Directory of the built web UI. Default: where the release image puts it. A missing directory
/// means API only.
const DEFAULT_STATIC_DIR: &str = "/usr/share/rde/web";

/// Resolves when the process gets SIGINT or SIGTERM.
async fn shutdown_signal() {
    let mut sigint = signal(SignalKind::interrupt()).expect("install SIGINT handler");
    let mut sigterm = signal(SignalKind::terminate()).expect("install SIGTERM handler");
    tokio::select! {
        _ = sigint.recv() => {}
        _ = sigterm.recv() => {}
    }
    tracing::info!("shutting down");
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("rde-server {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    // RUST_LOG sets the log filter; default `info`.
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let bind: SocketAddr = std::env::var("RDE_BIND")
        .unwrap_or_else(|_| DEFAULT_BIND.into())
        .parse()?;
    let dir = PathBuf::from(
        std::env::var("RDE_STATIC_DIR").unwrap_or_else(|_| DEFAULT_STATIC_DIR.into()),
    );
    let static_dir = if dir.is_dir() {
        Some(dir)
    } else {
        tracing::warn!(dir = %dir.display(), "static directory missing, serving the API only");
        None
    };

    let listener = TcpListener::bind(bind).await?;
    tracing::info!(%bind, "listening");
    axum::serve(listener, router(AppState { static_dir }))
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}
