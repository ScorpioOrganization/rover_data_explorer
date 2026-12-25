//! Server settings: profile defaults, then the TOML file, then `RDE_<KEY>` environment variables.
//!
//! Every key is documented in `docker/rde.toml` and `docs/configuration.md`. The environment is
//! looked up per known key and never enumerated, so other `RDE_*` variables (`RDE_PORT`,
//! `RDE_UID`, ...) are ignored.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use serde::Deserialize;

/// Where the config file is read from when `RDE_CONFIG` is not set. It may be missing.
const DEFAULT_CONFIG_PATH: &str = "/etc/rde/rde.toml";

/// Resource profile: a bundle of defaults for the limits (`docs/configuration.md`, "Profiles").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Profile {
    /// 4 cores and 16 GB RAM or more.
    Default,
    /// Raspberry Pi 5 with 8 GB (server only).
    Small,
}

impl Profile {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "default" => Some(Self::Default),
            "small" => Some(Self::Small),
            _ => None,
        }
    }
}

/// Why the configuration could not be loaded.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ConfigError {
    /// The config file exists but cannot be read, or an explicit `RDE_CONFIG` file is missing.
    #[error("cannot read config file {}: {reason}", path.display())]
    Read { path: PathBuf, reason: String },
    /// The config file is not valid TOML, has an unknown key or a value of the wrong type.
    #[error("invalid config file: {0}")]
    Parse(String),
    /// A value (file or environment) is out of range or malformed; `key` is the dotted TOML key.
    #[error("invalid value for `{key}`: {reason}")]
    Invalid { key: String, reason: String },
}

/// The effective server configuration. Rust fields are flat (`<section>_<key>`), TOML keys dotted.
#[derive(Debug, Clone, PartialEq)]
pub struct Config {
    pub profile: Profile,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub bind: SocketAddr,
    /// Directory of the built web UI; `None` means API only.
    pub static_dir: Option<PathBuf>,
    pub schemas_dir: PathBuf,
    /// Directory with the sample session; `None` means there is none.
    pub sample_dir: Option<PathBuf>,
    pub max_parallel_ingests: usize,
    pub ingest_memory_budget_mib: u64,
    /// Threads of one ingest; 0 means all cores (see [`Config::effective_threads`]).
    pub ingest_threads: usize,
    pub query_max_points_per_series: u32,
    /// Rows a Table view receives before its result says "truncated" (at least 1).
    pub query_max_table_rows: u32,
    /// Points of one Map 2D or Scatter layer; more are thinned out (at least 1).
    pub query_max_points_2d: u32,
    /// Cells or bars of one binned result; the bins grow until they fit (at least 1).
    pub query_max_bins: u32,
    /// DuckDB threads per session; 0 means min(available cores, 4).
    pub query_duckdb_threads: usize,
    /// DuckDB memory limit per session in MiB (at least 64); above it DuckDB spills to
    /// `<cache_dir>/tmp/duckdb`.
    pub query_duckdb_memory_limit_mib: u64,
    /// Parallel query connections per open session (at least 1).
    pub query_pool_size: usize,
    /// Most sessions with open query connections at once (at least 1); opening one more closes
    /// the least recently used one.
    pub query_max_open_sessions: usize,
    /// Folder whose `*.json` workspace templates `GET /api/v1/templates` returns.
    pub templates_dir: PathBuf,
    pub timing_periodic_hold_factor: f64,
    pub timing_on_change_cv: f64,
    pub timing_outlier_factor: f64,
    /// Seconds between voxel keyframes inside a valid segment, at most (above 0).
    pub voxels_keyframe_period_s: f64,
    /// Changed blocks after which a voxel keyframe is written (at least 1).
    pub voxels_keyframe_changed_blocks: u64,
    /// Voxel edge lengths of the levels of detail in meters, ascending; the first is the native one.
    pub voxels_lod_levels: Vec<f64>,
    /// Ground cell of the voxel coverage table in meters (above 0).
    pub voxels_coverage_cell_m: f64,
    /// Most bytes of one `/deltas` answer before it is cut (at least 1 MiB). A limit of the
    /// server only, so not part of `voxel_config`.
    pub voxels_max_delta_bytes: u64,
    /// Host names the Host allowlist accepts besides `localhost`, `127.0.0.1` and `[::1]`.
    pub allowed_hosts: Vec<String>,
    /// Serve https instead of http on `bind` (decision 0018).
    pub tls_enabled: bool,
    /// PEM certificate chain; `None` (an empty value): a self signed certificate in the cache.
    pub tls_cert_file: Option<PathBuf>,
    /// PEM private key of `tls_cert_file`; both or none.
    pub tls_key_file: Option<PathBuf>,
}

/// The values of one source (the file or the environment); `None` keeps what is there.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Layer {
    profile: Option<Profile>,
    data_dir: Option<PathBuf>,
    cache_dir: Option<PathBuf>,
    bind: Option<SocketAddr>,
    static_dir: Option<PathBuf>,
    schemas_dir: Option<PathBuf>,
    sample_dir: Option<PathBuf>,
    max_parallel_ingests: Option<usize>,
    ingest_memory_budget_mib: Option<u64>,
    ingest_threads: Option<usize>,
    templates_dir: Option<PathBuf>,
    #[serde(default)]
    query: QueryLayer,
    #[serde(default)]
    timing: TimingLayer,
    #[serde(default)]
    voxels: VoxelsLayer,
    allowed_hosts: Option<Vec<String>>,
    #[serde(default)]
    tls: TlsLayer,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct TlsLayer {
    enabled: Option<bool>,
    cert_file: Option<PathBuf>,
    key_file: Option<PathBuf>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct QueryLayer {
    max_points_per_series: Option<u32>,
    max_table_rows: Option<u32>,
    max_points_2d: Option<u32>,
    max_bins: Option<u32>,
    duckdb_threads: Option<usize>,
    duckdb_memory_limit_mib: Option<u64>,
    pool_size: Option<usize>,
    max_open_sessions: Option<usize>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct TimingLayer {
    periodic_hold_factor: Option<f64>,
    on_change_cv: Option<f64>,
    outlier_factor: Option<f64>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct VoxelsLayer {
    keyframe_period_s: Option<f64>,
    keyframe_changed_blocks: Option<u64>,
    lod_levels: Option<Vec<f64>>,
    coverage_cell_m: Option<f64>,
    max_delta_bytes: Option<u64>,
}

/// Environment variable of a dotted TOML key: `RDE_` + uppercase, `.` replaced by `__`.
fn env_name(key: &str) -> String {
    format!("RDE_{}", key.replace('.', "__").to_uppercase())
}

/// The value of the variable of `key`, parsed with `parse`; an unparsable value names the key.
fn env_value<T>(
    env: &dyn Fn(&str) -> Option<String>,
    key: &str,
    parse: impl Fn(&str) -> Result<T, String>,
) -> Result<Option<T>, ConfigError> {
    let name = env_name(key);
    match env(&name) {
        None => Ok(None),
        Some(raw) => parse(&raw)
            .map(Some)
            .map_err(|reason| ConfigError::Invalid {
                key: key.to_owned(),
                reason: format!("{name}={raw:?}: {reason}"),
            }),
    }
}

fn parse_number<T: std::str::FromStr>(raw: &str) -> Result<T, String>
where
    T::Err: std::fmt::Display,
{
    raw.trim().parse().map_err(|e: T::Err| e.to_string())
}

/// A comma separated list; an empty value is the empty list. Items are not trimmed, so an item
/// with whitespace stays visible to the validation.
fn parse_list(raw: &str) -> Result<Vec<String>, String> {
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    Ok(raw.split(',').map(str::to_owned).collect())
}

/// A comma separated list of numbers; an empty value is the empty list.
fn parse_numbers(raw: &str) -> Result<Vec<f64>, String> {
    parse_list(raw)?.iter().map(|v| parse_number(v)).collect()
}

impl Layer {
    fn from_env(env: &dyn Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let path = |raw: &str| Ok(PathBuf::from(raw));
        Ok(Self {
            profile: env_value(env, "profile", |raw| {
                Profile::parse(raw).ok_or_else(|| "expected `default` or `small`".to_owned())
            })?,
            data_dir: env_value(env, "data_dir", path)?,
            cache_dir: env_value(env, "cache_dir", path)?,
            bind: env_value(env, "bind", parse_number)?,
            static_dir: env_value(env, "static_dir", path)?,
            schemas_dir: env_value(env, "schemas_dir", path)?,
            sample_dir: env_value(env, "sample_dir", path)?,
            max_parallel_ingests: env_value(env, "max_parallel_ingests", parse_number)?,
            ingest_memory_budget_mib: env_value(env, "ingest_memory_budget_mib", parse_number)?,
            ingest_threads: env_value(env, "ingest_threads", parse_number)?,
            templates_dir: env_value(env, "templates_dir", path)?,
            query: QueryLayer {
                max_points_per_series: env_value(env, "query.max_points_per_series", parse_number)?,
                max_table_rows: env_value(env, "query.max_table_rows", parse_number)?,
                max_points_2d: env_value(env, "query.max_points_2d", parse_number)?,
                max_bins: env_value(env, "query.max_bins", parse_number)?,
                duckdb_threads: env_value(env, "query.duckdb_threads", parse_number)?,
                duckdb_memory_limit_mib: env_value(
                    env,
                    "query.duckdb_memory_limit_mib",
                    parse_number,
                )?,
                pool_size: env_value(env, "query.pool_size", parse_number)?,
                max_open_sessions: env_value(env, "query.max_open_sessions", parse_number)?,
            },
            timing: TimingLayer {
                periodic_hold_factor: env_value(env, "timing.periodic_hold_factor", parse_number)?,
                on_change_cv: env_value(env, "timing.on_change_cv", parse_number)?,
                outlier_factor: env_value(env, "timing.outlier_factor", parse_number)?,
            },
            voxels: VoxelsLayer {
                keyframe_period_s: env_value(env, "voxels.keyframe_period_s", parse_number)?,
                keyframe_changed_blocks: env_value(
                    env,
                    "voxels.keyframe_changed_blocks",
                    parse_number,
                )?,
                lod_levels: env_value(env, "voxels.lod_levels", parse_numbers)?,
                coverage_cell_m: env_value(env, "voxels.coverage_cell_m", parse_number)?,
                max_delta_bytes: env_value(env, "voxels.max_delta_bytes", parse_number)?,
            },
            allowed_hosts: env_value(env, "allowed_hosts", parse_list)?,
            tls: TlsLayer {
                enabled: env_value(env, "tls.enabled", parse_number)?,
                cert_file: env_value(env, "tls.cert_file", path)?,
                key_file: env_value(env, "tls.key_file", path)?,
            },
        })
    }
}

/// Replaces `target` with `value` when there is one.
fn set<T>(target: &mut T, value: Option<T>) {
    if let Some(value) = value {
        *target = value;
    }
}

impl Config {
    /// Every TOML key, dotted. Each one is commented in `docker/rde.toml` and documented in
    /// `docs/configuration.md`.
    pub const KEYS: &'static [&'static str] = &[
        "profile",
        "data_dir",
        "cache_dir",
        "bind",
        "static_dir",
        "schemas_dir",
        "sample_dir",
        "max_parallel_ingests",
        "ingest_memory_budget_mib",
        "ingest_threads",
        "query.max_points_per_series",
        "query.max_table_rows",
        "query.max_points_2d",
        "query.max_bins",
        "query.duckdb_threads",
        "query.duckdb_memory_limit_mib",
        "query.pool_size",
        "query.max_open_sessions",
        "templates_dir",
        "timing.periodic_hold_factor",
        "timing.on_change_cv",
        "timing.outlier_factor",
        "voxels.keyframe_period_s",
        "voxels.keyframe_changed_blocks",
        "voxels.lod_levels",
        "voxels.coverage_cell_m",
        "voxels.max_delta_bytes",
        "allowed_hosts",
        "tls.enabled",
        "tls.cert_file",
        "tls.key_file",
    ];

    /// The values of a profile, before the file and the environment are applied.
    pub fn defaults(profile: Profile) -> Self {
        let small = profile == Profile::Small;
        let voxels = rde_voxels::VoxelConfig::default();
        Self {
            profile,
            data_dir: PathBuf::from("/data"),
            cache_dir: PathBuf::from("/cache"),
            bind: SocketAddr::from(([127, 0, 0, 1], 8080)),
            static_dir: Some(PathBuf::from("/usr/share/rde/web")),
            schemas_dir: PathBuf::from("/usr/share/rde/schemas"),
            sample_dir: Some(PathBuf::from("/usr/share/rde/sample")),
            max_parallel_ingests: if small { 1 } else { 2 },
            ingest_memory_budget_mib: if small { 1024 } else { 4096 },
            ingest_threads: if small { 2 } else { 0 },
            query_max_points_per_series: if small { 2000 } else { 5000 },
            query_max_table_rows: if small { 20_000 } else { 100_000 },
            query_max_points_2d: if small { 5000 } else { 20_000 },
            query_max_bins: if small { 5000 } else { 20_000 },
            query_duckdb_threads: if small { 2 } else { 0 },
            query_duckdb_memory_limit_mib: if small { 768 } else { 2048 },
            query_pool_size: if small { 2 } else { 4 },
            query_max_open_sessions: if small { 3 } else { 8 },
            templates_dir: PathBuf::from("/usr/share/rde/templates"),
            timing_periodic_hold_factor: 2.5,
            timing_on_change_cv: 1.0,
            timing_outlier_factor: 10.0,
            voxels_keyframe_period_s: voxels.keyframe_period_s,
            voxels_keyframe_changed_blocks: voxels.keyframe_changed_blocks,
            voxels_lod_levels: voxels.lod_levels,
            voxels_coverage_cell_m: voxels.coverage_cell_m,
            voxels_max_delta_bytes: if small { 16 << 20 } else { 64 << 20 },
            allowed_hosts: Vec::new(),
            tls_enabled: false,
            tls_cert_file: None,
            tls_key_file: None,
        }
    }

    /// Loads the configuration: profile defaults, then the TOML file (`RDE_CONFIG`, default
    /// `/etc/rde/rde.toml`; a missing default file is fine, a missing explicit one is an error),
    /// then the environment. `env` looks up one variable by name.
    pub fn load(env: &dyn Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        Self::load_with_default(env, Path::new(DEFAULT_CONFIG_PATH))
    }

    /// [`Config::load`] with the path used when `RDE_CONFIG` is not set (tests pass their own, so
    /// they never depend on `/etc/rde/rde.toml` of the machine).
    fn load_with_default(
        env: &dyn Fn(&str) -> Option<String>,
        default_path: &Path,
    ) -> Result<Self, ConfigError> {
        let explicit = env("RDE_CONFIG");
        let path = explicit
            .as_deref()
            .map_or_else(|| default_path.to_path_buf(), PathBuf::from);
        let file = match std::fs::read_to_string(&path) {
            Ok(text) => {
                toml::from_str::<Layer>(&text).map_err(|e| ConfigError::Parse(e.to_string()))?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && explicit.is_none() => {
                Layer::default()
            }
            Err(e) => {
                return Err(ConfigError::Read {
                    path,
                    reason: e.to_string(),
                });
            }
        };
        let env_layer = Layer::from_env(env)?;

        let profile = env_layer
            .profile
            .or(file.profile)
            .unwrap_or(Profile::Default);
        let mut config = Self::defaults(profile);
        config.apply(file);
        config.apply(env_layer);
        config.validate()?;
        Ok(config)
    }

    fn apply(&mut self, layer: Layer) {
        set(&mut self.data_dir, layer.data_dir);
        set(&mut self.cache_dir, layer.cache_dir);
        set(&mut self.bind, layer.bind);
        if let Some(dir) = layer.static_dir {
            self.static_dir = Some(dir);
        }
        set(&mut self.schemas_dir, layer.schemas_dir);
        if let Some(dir) = layer.sample_dir {
            self.sample_dir = Some(dir);
        }
        set(&mut self.max_parallel_ingests, layer.max_parallel_ingests);
        set(
            &mut self.ingest_memory_budget_mib,
            layer.ingest_memory_budget_mib,
        );
        set(&mut self.ingest_threads, layer.ingest_threads);
        set(
            &mut self.query_max_points_per_series,
            layer.query.max_points_per_series,
        );
        set(&mut self.query_max_table_rows, layer.query.max_table_rows);
        set(&mut self.query_max_points_2d, layer.query.max_points_2d);
        set(&mut self.query_max_bins, layer.query.max_bins);
        set(&mut self.query_duckdb_threads, layer.query.duckdb_threads);
        set(
            &mut self.query_duckdb_memory_limit_mib,
            layer.query.duckdb_memory_limit_mib,
        );
        set(&mut self.query_pool_size, layer.query.pool_size);
        set(
            &mut self.query_max_open_sessions,
            layer.query.max_open_sessions,
        );
        set(&mut self.templates_dir, layer.templates_dir);
        set(
            &mut self.timing_periodic_hold_factor,
            layer.timing.periodic_hold_factor,
        );
        set(&mut self.timing_on_change_cv, layer.timing.on_change_cv);
        set(&mut self.timing_outlier_factor, layer.timing.outlier_factor);
        set(
            &mut self.voxels_keyframe_period_s,
            layer.voxels.keyframe_period_s,
        );
        set(
            &mut self.voxels_keyframe_changed_blocks,
            layer.voxels.keyframe_changed_blocks,
        );
        set(&mut self.voxels_lod_levels, layer.voxels.lod_levels);
        set(
            &mut self.voxels_coverage_cell_m,
            layer.voxels.coverage_cell_m,
        );
        set(
            &mut self.voxels_max_delta_bytes,
            layer.voxels.max_delta_bytes,
        );
        set(&mut self.allowed_hosts, layer.allowed_hosts);
        set(&mut self.tls_enabled, layer.tls.enabled);
        // An empty value means "no file", also over a file named by the source before.
        let file = |path: PathBuf| (!path.as_os_str().is_empty()).then_some(path);
        set(&mut self.tls_cert_file, layer.tls.cert_file.map(file));
        set(&mut self.tls_key_file, layer.tls.key_file.map(file));
    }

    fn validate(&self) -> Result<(), ConfigError> {
        fn invalid(key: &str, reason: &str) -> ConfigError {
            ConfigError::Invalid {
                key: key.to_owned(),
                reason: reason.to_owned(),
            }
        }
        // `x > limit` is false for NaN, so a NaN never passes.
        let finite_above = |x: f64, limit: f64| x.is_finite() && x > limit;
        if !finite_above(self.timing_periodic_hold_factor, 1.0) {
            return Err(invalid(
                "timing.periodic_hold_factor",
                "must be a number above 1",
            ));
        }
        if !finite_above(self.timing_on_change_cv, 0.0) {
            return Err(invalid("timing.on_change_cv", "must be a number above 0"));
        }
        if !finite_above(self.timing_outlier_factor, 1.0) {
            return Err(invalid("timing.outlier_factor", "must be a number above 1"));
        }
        if !finite_above(self.voxels_keyframe_period_s, 0.0) {
            return Err(invalid(
                "voxels.keyframe_period_s",
                "must be a number above 0",
            ));
        }
        if self.voxels_keyframe_changed_blocks < 1 {
            return Err(invalid(
                "voxels.keyframe_changed_blocks",
                "must be at least 1",
            ));
        }
        let levels = &self.voxels_lod_levels;
        if levels.is_empty()
            || !levels.iter().all(|&l| finite_above(l, 0.0))
            || !levels.windows(2).all(|w| w[0] < w[1])
        {
            return Err(invalid(
                "voxels.lod_levels",
                "must be a non empty list of ascending numbers above 0",
            ));
        }
        if !finite_above(self.voxels_coverage_cell_m, 0.0) {
            return Err(invalid(
                "voxels.coverage_cell_m",
                "must be a number above 0",
            ));
        }
        if self.voxels_max_delta_bytes < 1 << 20 {
            return Err(invalid(
                "voxels.max_delta_bytes",
                "must be at least 1048576",
            ));
        }
        if self.ingest_memory_budget_mib < 64 {
            return Err(invalid("ingest_memory_budget_mib", "must be at least 64"));
        }
        if self.max_parallel_ingests < 1 {
            return Err(invalid("max_parallel_ingests", "must be at least 1"));
        }
        if self.query_max_table_rows < 1 {
            return Err(invalid("query.max_table_rows", "must be at least 1"));
        }
        if self.query_max_points_2d < 1 {
            return Err(invalid("query.max_points_2d", "must be at least 1"));
        }
        if self.query_max_bins < 1 {
            return Err(invalid("query.max_bins", "must be at least 1"));
        }
        if self.query_duckdb_memory_limit_mib < 64 {
            return Err(invalid(
                "query.duckdb_memory_limit_mib",
                "must be at least 64",
            ));
        }
        if self.query_pool_size < 1 {
            return Err(invalid("query.pool_size", "must be at least 1"));
        }
        if self.query_max_open_sessions < 1 {
            return Err(invalid("query.max_open_sessions", "must be at least 1"));
        }
        for host in &self.allowed_hosts {
            if let Some(problem) = host_problem(host) {
                return Err(invalid("allowed_hosts", &problem));
            }
        }
        match (&self.tls_cert_file, &self.tls_key_file) {
            (Some(_), None) => {
                return Err(invalid(
                    "tls.key_file",
                    "set it too, or leave tls.cert_file empty",
                ));
            }
            (None, Some(_)) => {
                return Err(invalid(
                    "tls.cert_file",
                    "set it too, or leave tls.key_file empty",
                ));
            }
            _ => {}
        }
        Ok(())
    }

    /// The `voxels.*` keys as rde-voxels takes them.
    pub fn voxel_config(&self) -> rde_voxels::VoxelConfig {
        rde_voxels::VoxelConfig {
            keyframe_period_s: self.voxels_keyframe_period_s,
            keyframe_changed_blocks: self.voxels_keyframe_changed_blocks,
            lod_levels: self.voxels_lod_levels.clone(),
            coverage_cell_m: self.voxels_coverage_cell_m,
        }
    }

    /// The `timing.*` keys as the ingest takes them; also what `CacheDir::status` compares with
    /// the `timing` of a cache.
    pub fn timing(&self) -> rde_ingest::TimingConfig {
        rde_ingest::TimingConfig {
            periodic_hold_factor: self.timing_periodic_hold_factor,
            on_change_cv: self.timing_on_change_cv,
            outlier_factor: self.timing_outlier_factor,
        }
    }

    /// Threads one ingest uses: `ingest_threads`, or the number of available cores when it is 0.
    pub fn effective_threads(&self) -> usize {
        if self.ingest_threads > 0 {
            return self.ingest_threads;
        }
        std::thread::available_parallelism().map_or(1, |n| n.get())
    }
}

/// What is wrong with an `allowed_hosts` entry, None when it is fine: a host name, or an IPv6
/// address in brackets as the `Host` header writes it (`[fd00::5]`); no port, scheme, `/` or
/// whitespace.
fn host_problem(host: &str) -> Option<String> {
    if let Some(inner) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        return match inner.parse::<std::net::Ipv6Addr>() {
            Ok(_) => None,
            Err(_) => Some(format!("{host:?} is not an IPv6 address in brackets")),
        };
    }
    if host.parse::<std::net::Ipv6Addr>().is_ok() {
        return Some(format!(
            "{host:?} is an IPv6 address: write it in brackets, [{host}]"
        ));
    }
    let bad = host.is_empty()
        || host
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '/' | ':' | '[' | ']'));
    bad.then(|| {
        format!("{host:?} must be a non empty host name without port, scheme, `/` or whitespace")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_default_config_is_fine() {
        let dir = tempfile::tempdir().unwrap();
        let absent = dir.path().join("absent.toml");
        let c = Config::load_with_default(&|_| None, &absent).unwrap();
        assert_eq!(c, Config::defaults(Profile::Default));
    }

    #[test]
    fn default_path_is_used_when_rde_config_is_unset() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rde.toml");
        std::fs::write(&path, "ingest_threads = 7\n").unwrap();
        let c = Config::load_with_default(&|_| None, &path).unwrap();
        assert_eq!(c.ingest_threads, 7);
    }
}
