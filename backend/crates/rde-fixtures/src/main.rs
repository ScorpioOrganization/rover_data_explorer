//! `rde-fixtures` command line entry point.

use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand, ValueEnum};
use rde_fixtures::NameStyle;

#[derive(Parser)]
#[command(
    name = "rde-fixtures",
    version,
    about = "Generator of synthetic recorder sessions"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Write the generated fixture cases.
    Generate {
        /// Directory that receives one data dir per case.
        #[arg(long)]
        out: PathBuf,
        /// Only this case.
        #[arg(long)]
        case: Option<String>,
        /// Separator of the time of day in session names.
        #[arg(long, value_enum, default_value_t = Names::Underscore)]
        names: Names,
    },
    /// Write one long synthetic session.
    LongSession {
        /// Recorded time in hours.
        #[arg(long)]
        hours: f64,
        /// Seed of the random values.
        #[arg(long)]
        seed: u64,
        /// Data dir that receives the session.
        #[arg(long)]
        out: PathBuf,
        /// Compress the entries that the rover config compresses.
        #[arg(long)]
        compress: bool,
        /// Separator of the time of day in session names.
        #[arg(long, value_enum, default_value_t = Names::Underscore)]
        names: Names,
    },
    /// Write a session with hours of synthetic voxel history.
    #[command(name = "voxels-5h")]
    Voxels5h {
        /// Recorded time in hours.
        #[arg(long)]
        hours: f64,
        /// Seed of the area.
        #[arg(long)]
        seed: u64,
        /// Empty or new data dir that receives the session.
        #[arg(long)]
        out: PathBuf,
    },
    /// Copy a session cut to its first seconds.
    Trim {
        /// Records up to this many seconds after the start of each file are kept.
        #[arg(long)]
        seconds: f64,
        /// Session directory to read.
        input: PathBuf,
        /// Session directory to write.
        output: PathBuf,
    },
}

/// `--names`: `colon` as the recorder writes them, `underscore` for committed fixtures.
#[derive(Clone, Copy, ValueEnum)]
enum Names {
    Colon,
    Underscore,
}

impl From<Names> for NameStyle {
    fn from(names: Names) -> Self {
        match names {
            Names::Colon => NameStyle::Colon,
            Names::Underscore => NameStyle::Underscore,
        }
    }
}

fn main() -> ExitCode {
    let result = match Cli::parse().command {
        Command::Generate { out, case, names } => {
            rde_fixtures::cases::run_generate(&out, case.as_deref(), names.into())
        }
        Command::LongSession {
            hours,
            seed,
            out,
            compress,
            names,
        } => rde_fixtures::long::run_long_session(&out, hours, seed, names.into(), compress),
        Command::Voxels5h { hours, seed, out } => {
            rde_fixtures::voxels_5h::run_voxels_5h(&out, hours, seed)
        }
        Command::Trim {
            seconds,
            input,
            output,
        } => rde_fixtures::trim::run_trim(&input, &output, seconds),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("rde-fixtures: {error:#}");
            ExitCode::FAILURE
        }
    }
}
