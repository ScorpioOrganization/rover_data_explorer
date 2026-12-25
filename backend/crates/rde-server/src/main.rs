//! `rde-server` binary. Settings come from `Config` (profile defaults, `rde.toml`, `RDE_*`
//! environment, see `docs/configuration.md`); `RUST_LOG` sets the log filter.

use rde_server::config::Config;
use rde_server::{AppState, duckdb_version, tls};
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
        // The DuckDB part proves that libduckdb loads on this machine (CI checks it on both CPUs).
        match duckdb_version() {
            Ok(duckdb) => println!("rde-server {} duckdb {duckdb}", env!("CARGO_PKG_VERSION")),
            Err(e) => {
                eprintln!("rde-server: cannot query DuckDB: {e}");
                std::process::exit(1);
            }
        }
        return Ok(());
    }
    // The HEALTHCHECK of the image: exit 0 when the server of this configuration answers, else 1.
    if std::env::args().nth(1).as_deref() == Some("healthcheck") {
        match Config::load(&|name| std::env::var(name).ok()) {
            Ok(config) if tls::healthcheck(&config).await => return Ok(()),
            Ok(_) => eprintln!("rde-server: no healthy answer"),
            Err(e) => eprintln!("rde-server: {e}"),
        }
        std::process::exit(1);
    }
    // RUST_LOG sets the log filter; default `info`.
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let mut config = match Config::load(&|name| std::env::var(name).ok()) {
        Ok(config) => config,
        Err(e) => {
            eprintln!("rde-server: {e}");
            std::process::exit(2);
        }
    };
    let bind = config.bind;
    if let Some(dir) = &config.static_dir
        && !dir.is_dir()
    {
        tracing::warn!(dir = %dir.display(), "static directory missing, serving the API only");
        config.static_dir = None;
    }
    let state = match AppState::new(config) {
        Ok(state) => state,
        Err(e) => {
            eprintln!("rde-server: {e}");
            std::process::exit(1);
        }
    };

    // After `AppState::new`, which makes the cache dir a self signed certificate is kept in.
    let tls = match tls::server_config(&state.config) {
        Ok(tls) => tls,
        Err(e) => {
            eprintln!("rde-server: {e}");
            std::process::exit(1);
        }
    };

    let listener = TcpListener::bind(bind).await?;
    let scheme = if tls.is_some() { "https" } else { "http" };
    tracing::info!(%bind, scheme, "listening");
    tls::serve(listener, tls, state.clone(), shutdown_signal()).await?;
    if !state.queue.is_empty() {
        // Waiting for a long ingest would hold the stop for minutes. Its staging dir is removed
        // at the next start (`cleanup_staging`), and the session stays as it was.
        tracing::warn!(
            "stopping with {} ingest(s) queued or running; they are dropped",
            state.queue.len()
        );
        std::process::exit(0);
    }
    Ok(())
}
