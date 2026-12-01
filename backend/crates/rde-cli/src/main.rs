//! `rde` command line entry point: `rde ingest` and `rde inspect`.

use std::io::Write;
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use rde_cli::ingest_cmd::{self, IngestArgs};
use rde_cli::inspect::{self, InspectArgs};
use tracing_subscriber::EnvFilter;

/// Rover Data Explorer command line.
#[derive(Debug, Parser)]
#[command(name = "rde", version)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Read a session into the Parquet cache (nothing happens when it is cached already)
    Ingest(IngestArgs),
    /// Show what is in a session: entries, formats, record counts and warnings; writes no cache
    Inspect(InspectArgs),
}

/// Log filter: `RUST_LOG`, default `warn`; lines go to stderr.
fn init_logging() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("warn"));
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stderr)
        .init();
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    init_logging();
    let mut out = std::io::stdout().lock();
    let result = match &cli.command {
        Command::Ingest(args) => ingest_cmd::run(args, &mut out),
        Command::Inspect(args) => inspect::run(args, &mut out),
    };
    // A closed pipe (`rde inspect | head`) is not worth a message.
    let flushed = out.flush();
    match result {
        Ok(()) if flushed.is_ok() => ExitCode::SUCCESS,
        Ok(()) => ExitCode::from(1),
        Err(error) => {
            eprintln!("error: {error:#}");
            ExitCode::from(1)
        }
    }
}
