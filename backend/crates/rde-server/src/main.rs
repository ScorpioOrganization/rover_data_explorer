//! `rde-server` binary. Settings come from `Config` (profile defaults, `rde.toml`, `RDE_*`
//! environment, see `docs/configuration.md`); `RUST_LOG` sets the log filter.

use rde_server::config::Config;
use rde_server::{AppState, router};
use tokio::net::TcpListener;
use tokio::signal::unix::{SignalKind, signal};
use tracing_subscriber::EnvFilter;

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

    let config = match Config::load(&|name| std::env::var(name).ok()) {
        Ok(config) => config,
        Err(e) => {
            eprintln!("rde-server: {e}");
            std::process::exit(2);
        }
    };
    let bind = config.bind;
    let static_dir = match config.static_dir {
        Some(dir) if dir.is_dir() => Some(dir),
        Some(dir) => {
            tracing::warn!(dir = %dir.display(), "static directory missing, serving the API only");
            None
        }
        None => None,
    };

    let listener = TcpListener::bind(bind).await?;
    tracing::info!(%bind, "listening");
    axum::serve(listener, router(AppState { static_dir }))
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}
