//! `rde ingest`: reads a session into the Parquet cache, or says that it is cached already.

use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context, Result, anyhow};
use clap::{Args, ValueEnum};
use rde_formats::open_source;
use rde_ingest::{
    CacheDir, CacheStatus, IngestError, IngestEvent, IngestOptions, IngestReport, ProgressSink,
    SessionKey, TimingConfig, VoxelConfig, fingerprint, ingest,
};
use rde_schema::{Registry, Semantics};

use crate::inspect::warnings_text;

/// Cache directory when neither `--cache-dir` nor `RDE_CACHE_DIR` is given (the release image).
const DEFAULT_CACHE_DIR: &str = "/cache";

/// Schema directory when neither `--schemas` nor `RDE_SCHEMAS_DIR` is given (the release image).
const DEFAULT_SCHEMAS_DIR: &str = "/usr/share/rde/schemas";

/// Resource profile (`docs/configuration.md`, "Profiles").
#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum Profile {
    /// 4 cores and 16 GB RAM or more.
    Default,
    /// Raspberry Pi 5 with 8 GB.
    Small,
}

/// The ingest limits a profile sets: `ingest_memory_budget_mib` and `ingest_threads` of the
/// server configuration (a test keeps the table equal to `rde_server::config::Config::defaults`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProfileLimits {
    pub memory_budget_mib: u64,
    /// 0 = all cores.
    pub threads: usize,
}

/// The profile table, one row per profile.
pub fn profile_limits(profile: Profile) -> ProfileLimits {
    match profile {
        Profile::Default => ProfileLimits {
            memory_budget_mib: 4096,
            threads: 0,
        },
        Profile::Small => ProfileLimits {
            memory_budget_mib: 1024,
            threads: 2,
        },
    }
}

#[derive(Debug, Clone, Args)]
pub struct IngestArgs {
    /// Session directory or `.tar.xz` archive
    pub path: PathBuf,
    /// Cache directory, created when missing (default `$RDE_CACHE_DIR`, else `/cache`)
    #[arg(long)]
    pub cache_dir: Option<PathBuf>,
    /// Worker threads, 0 = all cores (default: the profile's)
    #[arg(long)]
    pub threads: Option<usize>,
    /// Memory budget of the ingest in MiB (default: the profile's)
    #[arg(long)]
    pub memory_mib: Option<u64>,
    /// Resource profile that sets the defaults of `--threads` and `--memory-mib`
    #[arg(long, value_enum, default_value = "default")]
    pub profile: Profile,
    /// Schema directory with `msgs/` and `semantics/` (default `$RDE_SCHEMAS_DIR`, else
    /// `/usr/share/rde/schemas`)
    #[arg(long)]
    pub schemas: Option<PathBuf>,
    /// Print the `IngestReport` as JSON instead of text lines
    #[arg(long)]
    pub json: bool,
}

/// An option, else the environment variable when it is set and not empty, else the default.
fn path_setting(option: &Option<PathBuf>, variable: &str, default: &str) -> PathBuf {
    option
        .clone()
        .or_else(|| {
            std::env::var_os(variable)
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        })
        .unwrap_or_else(|| PathBuf::from(default))
}

/// The progress of an ingest is not shown; the report says it all.
struct NoProgress;

impl ProgressSink for NoProgress {
    fn event(&self, _key: &SessionKey, _event: IngestEvent) {}
}

/// Creates the cache directory; the error names the path and the two ways to change it.
fn create_cache_dir(dir: &PathBuf) -> Result<()> {
    std::fs::create_dir_all(dir).map_err(|e| {
        anyhow!(
            "cannot create the cache directory {}: {e}; set a writable directory with \
             --cache-dir or RDE_CACHE_DIR",
            dir.display()
        )
    })
}

fn load_options(args: &IngestArgs) -> Result<IngestOptions> {
    let schemas = path_setting(&args.schemas, "RDE_SCHEMAS_DIR", DEFAULT_SCHEMAS_DIR);
    let hint = "set the schema directory with --schemas or RDE_SCHEMAS_DIR";
    let registry = Registry::load(&schemas.join("msgs")).with_context(|| {
        format!(
            "cannot load the message definitions from {}/msgs ({hint})",
            schemas.display()
        )
    })?;
    let semantics = Semantics::load(&schemas.join("semantics")).with_context(|| {
        format!(
            "cannot load the semantics from {}/semantics ({hint})",
            schemas.display()
        )
    })?;
    let limits = profile_limits(args.profile);
    Ok(IngestOptions {
        memory_budget_mib: args.memory_mib.unwrap_or(limits.memory_budget_mib),
        threads: args.threads.unwrap_or(limits.threads),
        timing: TimingConfig::default(),
        voxels: VoxelConfig::default(),
        registry: Arc::new(registry),
        semantics: Arc::new(semantics),
    })
}

fn write_report(report: &IngestReport, out: &mut dyn Write) -> Result<()> {
    let width = report
        .entries
        .iter()
        .map(|e| e.entry.len())
        .max()
        .unwrap_or(0);
    let mut records = 0u64;
    let mut warnings = 0usize;
    for e in &report.entries {
        write!(
            out,
            "{:<width$}  {:<12} {:>8} records",
            e.entry, e.format, e.records
        )?;
        if !e.warnings.is_empty() {
            write!(out, "  warnings: {}", warnings_text(&e.warnings))?;
        }
        writeln!(out)?;
        records += e.records;
        warnings += e.warnings.len();
    }
    writeln!(
        out,
        "ingested {}: {} entries, {records} records, {warnings} warnings in {:.1} s",
        report.session_key.0,
        report.entries.len(),
        report.seconds
    )?;
    Ok(())
}

/// Runs `rde ingest`.
pub fn run(args: &IngestArgs, out: &mut dyn Write) -> Result<()> {
    let source = open_source(&args.path)?;
    let cache_dir = path_setting(&args.cache_dir, "RDE_CACHE_DIR", DEFAULT_CACHE_DIR);
    create_cache_dir(&cache_dir)?;
    let cache = CacheDir::new(cache_dir.clone());

    let name = source.info().name.clone();
    let key = SessionKey::new(&name, &fingerprint(source.as_ref())?);
    let source_path = rde_ingest::source_path_text(&source.info().path);
    // the CLI always ingests with the default timing and voxel keys
    let status = cache.status(
        &key,
        &source_path,
        &TimingConfig::default(),
        &VoxelConfig::default(),
    );
    if status == CacheStatus::Ingested {
        // The stored report is what `--json` consumers expect; the text line is the sign for
        // people (and the fallback of a report that cannot be read).
        let stored = std::fs::read_to_string(cache.session(&key).report_path());
        match stored {
            Ok(text) if args.json => out.write_all(text.as_bytes())?,
            _ => writeln!(out, "cache hit {}", key.0)?,
        }
        return Ok(());
    }

    let options = load_options(args)?;
    let report = ingest(source.as_ref(), &cache, &options, &NoProgress).map_err(|e| match e {
        IngestError::Io(io) => anyhow!(
            "ingest failed: io error: {io} (cache directory {}, set with --cache-dir or \
             RDE_CACHE_DIR)",
            cache_dir.display()
        ),
        other => anyhow!("ingest failed: {other}"),
    })?;
    if args.json {
        serde_json::to_writer_pretty(&mut *out, &report)?;
        writeln!(out)?;
    } else {
        write_report(&report, out)?;
    }
    Ok(())
}
