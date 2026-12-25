use std::collections::HashMap;
use std::path::{Path, PathBuf};

use rde_server::config::{Config, ConfigError, Profile};

/// An environment lookup over a fixed list of variables.
fn env_of(vars: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let map: HashMap<String, String> = vars
        .iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect();
    move |key| map.get(key).cloned()
}

/// Writes `toml` into a temp dir and returns the dir (keep it alive) and the file path.
fn config_file(toml: &str) -> (tempfile::TempDir, String) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("rde.toml");
    std::fs::write(&path, toml).unwrap();
    let path = path.to_str().unwrap().to_owned();
    (dir, path)
}

fn load_file(toml: &str, vars: &[(&str, &str)]) -> Result<Config, ConfigError> {
    let (_dir, path) = config_file(toml);
    let mut all = vec![("RDE_CONFIG", path.as_str())];
    all.extend_from_slice(vars);
    Config::load(&env_of(&all))
}

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

#[test]
fn defaults_follow_profile() {
    let d = Config::defaults(Profile::Default);
    assert_eq!(d.profile, Profile::Default);
    assert_eq!(d.ingest_memory_budget_mib, 4096);
    assert_eq!(d.max_parallel_ingests, 2);
    assert_eq!(d.ingest_threads, 0);
    assert_eq!(d.query_max_points_per_series, 5000);
    let s = Config::defaults(Profile::Small);
    assert_eq!(s.profile, Profile::Small);
    assert_eq!(s.ingest_memory_budget_mib, 1024);
    assert_eq!(s.max_parallel_ingests, 1);
    assert_eq!(s.ingest_threads, 2);
    assert_eq!(s.query_max_points_per_series, 2000);
    for c in [&d, &s] {
        assert_eq!(c.timing_periodic_hold_factor, 2.5);
        assert_eq!(c.timing_on_change_cv, 1.0);
        assert_eq!(c.timing_outlier_factor, 10.0);
        assert!(c.allowed_hosts.is_empty());
        assert_eq!(c.data_dir, PathBuf::from("/data"));
        assert_eq!(c.cache_dir, PathBuf::from("/cache"));
        assert_eq!(c.bind, "127.0.0.1:8080".parse().unwrap());
        assert_eq!(c.static_dir, Some(PathBuf::from("/usr/share/rde/web")));
        assert_eq!(c.schemas_dir, PathBuf::from("/usr/share/rde/schemas"));
        assert_eq!(c.sample_dir, Some(PathBuf::from("/usr/share/rde/sample")));
    }
}

#[test]
fn toml_overrides_profile_and_env_overrides_toml() {
    let toml = "ingest_memory_budget_mib = 2000\n";
    let c = load_file(toml, &[("RDE_INGEST_MEMORY_BUDGET_MIB", "3000")]).unwrap();
    assert_eq!(c.ingest_memory_budget_mib, 3000);
    let c = load_file(toml, &[]).unwrap();
    assert_eq!(c.ingest_memory_budget_mib, 2000);
}

#[test]
fn profile_from_env() {
    let (_dir, path) = config_file("");
    let c = Config::load(&env_of(&[("RDE_CONFIG", &path), ("RDE_PROFILE", "small")])).unwrap();
    assert_eq!(c.profile, Profile::Small);
    assert_eq!(c.max_parallel_ingests, 1);
}

#[test]
fn profile_from_file_and_env_wins() {
    let c = load_file("profile = \"small\"\n", &[]).unwrap();
    assert_eq!(c.profile, Profile::Small);
    assert_eq!(c.ingest_threads, 2);
    let c = load_file("profile = \"small\"\n", &[("RDE_PROFILE", "default")]).unwrap();
    assert_eq!(c.profile, Profile::Default);
    assert_eq!(c.ingest_threads, 0);
    // A value in the file still overrides the profile defaults.
    let c = load_file("profile = \"small\"\ningest_threads = 6\n", &[]).unwrap();
    assert_eq!(c.ingest_threads, 6);
}

#[test]
fn unknown_profile_is_invalid() {
    let err = load_file("", &[("RDE_PROFILE", "huge")]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "profile"),
        "{err:?}"
    );
}

#[test]
fn nested_keys_from_env() {
    let c = load_file(
        "",
        &[
            ("RDE_TIMING__ON_CHANGE_CV", "2"),
            ("RDE_TIMING__OUTLIER_FACTOR", "5"),
            ("RDE_TIMING__PERIODIC_HOLD_FACTOR", "3.5"),
            ("RDE_QUERY__MAX_POINTS_PER_SERIES", "100"),
        ],
    )
    .unwrap();
    assert_eq!(c.timing_on_change_cv, 2.0);
    assert_eq!(c.timing_outlier_factor, 5.0);
    assert_eq!(c.timing_periodic_hold_factor, 3.5);
    assert_eq!(c.query_max_points_per_series, 100);
}

#[test]
fn toml_sections_are_read() {
    let toml = "[query]\nmax_points_per_series = 77\n[timing]\non_change_cv = 2\n";
    let c = load_file(toml, &[]).unwrap();
    assert_eq!(c.query_max_points_per_series, 77);
    assert_eq!(c.timing_on_change_cv, 2.0);
}

#[test]
fn every_scalar_key_from_env() {
    let c = load_file(
        "",
        &[
            ("RDE_DATA_DIR", "/d"),
            ("RDE_CACHE_DIR", "/c"),
            ("RDE_BIND", "0.0.0.0:9000"),
            ("RDE_STATIC_DIR", "/s"),
            ("RDE_SCHEMAS_DIR", "/m"),
            ("RDE_SAMPLE_DIR", "/x"),
            ("RDE_MAX_PARALLEL_INGESTS", "3"),
            ("RDE_INGEST_THREADS", "5"),
        ],
    )
    .unwrap();
    assert_eq!(c.data_dir, PathBuf::from("/d"));
    assert_eq!(c.cache_dir, PathBuf::from("/c"));
    assert_eq!(c.bind, "0.0.0.0:9000".parse().unwrap());
    assert_eq!(c.static_dir, Some(PathBuf::from("/s")));
    assert_eq!(c.schemas_dir, PathBuf::from("/m"));
    assert_eq!(c.sample_dir, Some(PathBuf::from("/x")));
    assert_eq!(c.max_parallel_ingests, 3);
    assert_eq!(c.ingest_threads, 5);
}

#[test]
fn malformed_env_value_names_the_key() {
    let err = load_file("", &[("RDE_BIND", "nowhere")]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "bind"),
        "{err:?}"
    );
    let err = load_file("", &[("RDE_TIMING__ON_CHANGE_CV", "abc")]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "timing.on_change_cv"),
        "{err:?}"
    );
}

#[test]
fn unknown_key_is_an_error() {
    let err = load_file("colour = 1\n", &[]).unwrap_err();
    match err {
        ConfigError::Parse(message) => assert!(message.contains("colour"), "{message}"),
        other => panic!("expected Parse, got {other:?}"),
    }
    let err = load_file("[timing]\ncolour = 1\n", &[]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Parse(ref m) if m.contains("colour")),
        "{err:?}"
    );
}

#[test]
fn malformed_toml_is_a_parse_error() {
    let err = load_file("bind = \n", &[]).unwrap_err();
    assert!(matches!(err, ConfigError::Parse(_)), "{err:?}");
}

#[test]
fn invalid_values_rejected() {
    let err = load_file("[timing]\nperiodic_hold_factor = 0.5\n", &[]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "timing.periodic_hold_factor"),
        "{err:?}"
    );
    let err = load_file("[timing]\noutlier_factor = 1.0\n", &[]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "timing.outlier_factor"),
        "{err:?}"
    );
    let err = load_file("[timing]\non_change_cv = 0\n", &[]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "timing.on_change_cv"),
        "{err:?}"
    );
    let err = load_file("ingest_memory_budget_mib = 63\n", &[]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "ingest_memory_budget_mib"),
        "{err:?}"
    );
    let err = load_file("max_parallel_ingests = 0\n", &[]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "max_parallel_ingests"),
        "{err:?}"
    );
    // The limits themselves: 64 MiB and one ingest are fine.
    load_file(
        "ingest_memory_budget_mib = 64\nmax_parallel_ingests = 1\n",
        &[],
    )
    .unwrap();
    // Values from the environment are validated too, and a NaN never passes.
    let err = load_file("", &[("RDE_TIMING__PERIODIC_HOLD_FACTOR", "NaN")]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "timing.periodic_hold_factor"),
        "{err:?}"
    );
}

#[test]
fn missing_explicit_config_is_an_error() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("absent.toml");
    let err = Config::load(&env_of(&[("RDE_CONFIG", path.to_str().unwrap())])).unwrap_err();
    match err {
        ConfigError::Read { path: p, .. } => assert_eq!(p, path),
        other => panic!("expected Read, got {other:?}"),
    }
}

#[test]
fn other_rde_variables_ignored() {
    let c = load_file("", &[("RDE_UID", "1000"), ("RDE_PORT", "9000")]).unwrap();
    assert_eq!(c, Config::defaults(Profile::Default));
}

#[test]
fn m2_query_keys_follow_profile() {
    let d = Config::defaults(Profile::Default);
    assert_eq!(d.query_max_table_rows, 100_000);
    assert_eq!(d.query_duckdb_threads, 0);
    assert_eq!(d.query_duckdb_memory_limit_mib, 2048);
    assert_eq!(d.query_pool_size, 4);
    let s = Config::defaults(Profile::Small);
    assert_eq!(s.query_max_table_rows, 20_000);
    assert_eq!(s.query_duckdb_threads, 2);
    assert_eq!(s.query_duckdb_memory_limit_mib, 768);
    assert_eq!(s.query_pool_size, 2);
    for c in [&d, &s] {
        assert_eq!(c.templates_dir, PathBuf::from("/usr/share/rde/templates"));
    }

    let c = load_file("", &[("RDE_QUERY__POOL_SIZE", "3")]).unwrap();
    assert_eq!(c.query_pool_size, 3);
    let c = load_file(
        "templates_dir = \"/t\"\n[query]\nmax_table_rows = 5\nduckdb_threads = 3\nduckdb_memory_limit_mib = 64\n",
        &[
            ("RDE_QUERY__MAX_TABLE_ROWS", "7"),
            ("RDE_QUERY__DUCKDB_MEMORY_LIMIT_MIB", "100"),
        ],
    )
    .unwrap();
    assert_eq!(c.templates_dir, PathBuf::from("/t"));
    assert_eq!(c.query_max_table_rows, 7);
    assert_eq!(c.query_duckdb_threads, 3);
    assert_eq!(c.query_duckdb_memory_limit_mib, 100);
    let c = load_file(
        "",
        &[
            ("RDE_TEMPLATES_DIR", "/work/templates"),
            ("RDE_QUERY__DUCKDB_THREADS", "1"),
        ],
    )
    .unwrap();
    assert_eq!(c.templates_dir, PathBuf::from("/work/templates"));
    assert_eq!(c.query_duckdb_threads, 1);

    for (toml, key) in [
        ("[query]\npool_size = 0\n", "query.pool_size"),
        ("[query]\nmax_table_rows = 0\n", "query.max_table_rows"),
        (
            "[query]\nduckdb_memory_limit_mib = 63\n",
            "query.duckdb_memory_limit_mib",
        ),
    ] {
        let err = load_file(toml, &[]).unwrap_err();
        assert!(
            matches!(err, ConfigError::Invalid { key: ref k, .. } if k == key),
            "{toml}: {err:?}"
        );
    }
    let err = load_file("", &[("RDE_QUERY__POOL_SIZE", "0")]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "query.pool_size"),
        "{err:?}"
    );
}

#[test]
fn limits_of_the_2d_queries() {
    let c = load_file("[query]\nmax_points_2d = 7\nmax_bins = 8\n", &[]).unwrap();
    assert_eq!((c.query_max_points_2d, c.query_max_bins), (7, 8));
    let env = [
        ("RDE_QUERY__MAX_POINTS_2D", "9"),
        ("RDE_QUERY__MAX_BINS", "10"),
    ];
    let c = load_file("", &env).unwrap();
    assert_eq!((c.query_max_points_2d, c.query_max_bins), (9, 10));
    let opts = rde_server::queries::query_options(&c);
    assert_eq!((opts.max_points_2d, opts.max_bins), (9, 10));
    for key in ["max_points_2d", "max_bins"] {
        let err = load_file(&format!("[query]\n{key} = 0\n"), &[]).unwrap_err();
        assert!(
            matches!(err, ConfigError::Invalid { key: ref k, .. } if *k == format!("query.{key}")),
            "{err:?}"
        );
    }
}

#[test]
fn tls_from_env_and_toml() {
    let off = load_file("", &[]).unwrap();
    assert!(!off.tls_enabled);
    assert_eq!((off.tls_cert_file, off.tls_key_file), (None, None));
    let file = "[tls]\nenabled = true\ncert_file = \"/a.pem\"\nkey_file = \"/b.pem\"\n";
    let c = load_file(file, &[]).unwrap();
    assert!(c.tls_enabled);
    assert_eq!(c.tls_cert_file, Some(PathBuf::from("/a.pem")));
    assert_eq!(c.tls_key_file, Some(PathBuf::from("/b.pem")));
    // The environment wins; an empty value means no file.
    let c = load_file(
        file,
        &[
            ("RDE_TLS__ENABLED", "false"),
            ("RDE_TLS__CERT_FILE", ""),
            ("RDE_TLS__KEY_FILE", ""),
        ],
    )
    .unwrap();
    assert!(!c.tls_enabled);
    assert_eq!((c.tls_cert_file, c.tls_key_file), (None, None));
    let empty = load_file("[tls]\ncert_file = \"\"\nkey_file = \"\"\n", &[]).unwrap();
    assert_eq!((empty.tls_cert_file, empty.tls_key_file), (None, None));
    let err = load_file("", &[("RDE_TLS__ENABLED", "yes")]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "tls.enabled"),
        "{err}"
    );
}

#[test]
fn allowed_hosts_from_env_and_toml() {
    assert!(load_file("", &[]).unwrap().allowed_hosts.is_empty());
    let c = load_file("allowed_hosts = [\"app\"]\n", &[]).unwrap();
    assert_eq!(c.allowed_hosts, vec!["app".to_owned()]);
    let c = load_file("", &[("RDE_ALLOWED_HOSTS", "app,rde.lan")]).unwrap();
    assert_eq!(
        c.allowed_hosts,
        vec!["app".to_owned(), "rde.lan".to_owned()]
    );
    // The environment replaces the file value.
    let c = load_file(
        "allowed_hosts = [\"app\"]\n",
        &[("RDE_ALLOWED_HOSTS", "other")],
    )
    .unwrap();
    assert_eq!(c.allowed_hosts, vec!["other".to_owned()]);
    // An empty value is the empty list.
    let c = load_file("allowed_hosts = [\"app\"]\n", &[("RDE_ALLOWED_HOSTS", "")]).unwrap();
    assert!(c.allowed_hosts.is_empty());
}

#[test]
fn invalid_allowed_hosts_rejected() {
    for bad in [
        "app:8080",
        "http://app",
        "app/x",
        "a b",
        "app, rde.lan",
        "app,,x",
        // an IPv6 address needs its brackets, as the Host header writes it
        "fd00::5",
        "[fd00::5]:8080",
        "[not-an-ip]",
    ] {
        let err = load_file("", &[("RDE_ALLOWED_HOSTS", bad)]).unwrap_err();
        assert!(
            matches!(err, ConfigError::Invalid { ref key, .. } if key == "allowed_hosts"),
            "{bad}: {err:?}"
        );
    }
    let err = load_file("allowed_hosts = [\"\"]\n", &[]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "allowed_hosts"),
        "{err:?}"
    );
}

#[test]
fn effective_threads_resolves_zero() {
    let mut c = Config::defaults(Profile::Default);
    assert!(c.effective_threads() >= 1);
    c.ingest_threads = 3;
    assert_eq!(c.effective_threads(), 3);
}

#[test]
fn shipped_rde_toml_loads() {
    let path = repo_root().join("docker/rde.toml");
    let c = Config::load(&env_of(&[("RDE_CONFIG", path.to_str().unwrap())])).unwrap();
    assert_eq!(c, Config::defaults(Profile::Default));
}

#[test]
fn every_key_documented() {
    let toml = std::fs::read_to_string(repo_root().join("docker/rde.toml")).unwrap();
    let docs = std::fs::read_to_string(repo_root().join("docs/configuration.md")).unwrap();
    let lines: Vec<&str> = toml.lines().collect();
    assert!(!Config::KEYS.is_empty());
    for key in Config::KEYS {
        let (section, leaf) = match key.split_once('.') {
            Some((section, leaf)) => (Some(section), leaf),
            None => (None, *key),
        };
        // `key =` or `# key =`, with a comment line right above.
        let at = lines
            .iter()
            .position(|l| {
                let l = l.trim_start_matches('#').trim_start();
                l.starts_with(&format!("{leaf} ="))
            })
            .unwrap_or_else(|| panic!("{key} is not in docker/rde.toml"));
        assert!(
            at > 0 && lines[at - 1].trim_start().starts_with('#'),
            "{key}: no comment above"
        );
        if let Some(section) = section {
            let header = format!("[{section}]");
            assert!(
                lines
                    .iter()
                    .any(|l| l.trim_start_matches('#').trim() == header),
                "{header} is not in docker/rde.toml"
            );
        }
        assert!(
            docs.contains(&format!("`{key}`")),
            "{key} is not in docs/configuration.md"
        );
        let env = format!("RDE_{}", key.replace('.', "__").to_uppercase());
        assert!(
            docs.contains(&format!("`{env}`")),
            "{env} is not in docs/configuration.md"
        );
    }
}

#[test]
fn allowed_hosts_take_a_bracketed_ipv6() {
    let c = load_file("", &[("RDE_ALLOWED_HOSTS", "[fd00::5],[::1]")]).unwrap();
    assert_eq!(
        c.allowed_hosts,
        vec!["[fd00::5]".to_owned(), "[::1]".to_owned()]
    );
    let err = load_file("", &[("RDE_ALLOWED_HOSTS", "fd00::5")]).unwrap_err();
    // the error says how to write it
    assert!(format!("{err}").contains("[fd00::5]"), "{err}");
    assert!(rde_server::host_guard::host_allowed(
        "[FD00::5]:8080",
        &c.allowed_hosts
    ));
}

#[test]
fn max_open_sessions_has_profile_defaults() {
    assert_eq!(
        Config::defaults(Profile::Default).query_max_open_sessions,
        8
    );
    assert_eq!(Config::defaults(Profile::Small).query_max_open_sessions, 3);
    let c = load_file("", &[("RDE_QUERY__MAX_OPEN_SESSIONS", "2")]).unwrap();
    assert_eq!(c.query_max_open_sessions, 2);
    let c = load_file("[query]\nmax_open_sessions = 5\n", &[]).unwrap();
    assert_eq!(c.query_max_open_sessions, 5);
    let err = load_file("", &[("RDE_QUERY__MAX_OPEN_SESSIONS", "0")]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "query.max_open_sessions"),
        "{err:?}"
    );
}
