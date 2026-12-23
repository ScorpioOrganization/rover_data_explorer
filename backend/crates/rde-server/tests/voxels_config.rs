//! The `voxels.*` settings.

use std::collections::HashMap;

use rde_server::config::{Config, ConfigError, Profile};

/// Loads an empty config file with the given variables.
fn load(vars: &[(&str, &str)]) -> Result<Config, ConfigError> {
    load_toml("", vars)
}

fn load_toml(toml: &str, vars: &[(&str, &str)]) -> Result<Config, ConfigError> {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("rde.toml");
    std::fs::write(&path, toml).unwrap();
    let mut map: HashMap<String, String> = vars
        .iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect();
    map.insert("RDE_CONFIG".to_owned(), path.to_str().unwrap().to_owned());
    Config::load(&move |key| map.get(key).cloned())
}

#[test]
fn voxel_config_defaults() {
    for profile in [Profile::Default, Profile::Small] {
        let v = Config::defaults(profile).voxel_config();
        assert_eq!(v.keyframe_period_s, 120.0);
        assert_eq!(v.keyframe_changed_blocks, 300_000);
        assert_eq!(v.lod_levels, [0.02, 0.08, 0.32]);
        assert_eq!(v.coverage_cell_m, 0.5);
    }
}

#[test]
fn voxel_config_from_env() {
    let c = load(&[
        ("RDE_VOXELS__LOD_LEVELS", "0.04,0.16"),
        ("RDE_VOXELS__KEYFRAME_PERIOD_S", "60"),
    ])
    .unwrap();
    assert_eq!(c.voxels_lod_levels, [0.04, 0.16]);
    assert_eq!(c.voxels_keyframe_period_s, 60.0);
    let toml = "[voxels]\nkeyframe_changed_blocks = 5\ncoverage_cell_m = 2\nlod_levels = [0.1]\n";
    let v = load_toml(toml, &[]).unwrap().voxel_config();
    assert_eq!(v.keyframe_changed_blocks, 5);
    assert_eq!(v.coverage_cell_m, 2.0);
    assert_eq!(v.lod_levels, [0.1]);
}

#[test]
fn env_list_values_are_comma_separated() {
    let c = load(&[("RDE_VOXELS__LOD_LEVELS", "0.02,0.08,0.32")]).unwrap();
    assert_eq!(c.voxels_lod_levels, [0.02, 0.08, 0.32]);
    let err = load(&[("RDE_VOXELS__LOD_LEVELS", "0.02,x")]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "voxels.lod_levels"),
        "{err:?}"
    );
}

#[test]
fn voxel_config_validation() {
    let bad = [
        ("voxels.keyframe_period_s", "0"),
        ("voxels.keyframe_period_s", "-1"),
        ("voxels.keyframe_period_s", "nan"),
        ("voxels.keyframe_changed_blocks", "0"),
        ("voxels.lod_levels", ""),
        ("voxels.lod_levels", "0.08,0.02"),
        ("voxels.lod_levels", "0.02,0.02"),
        ("voxels.lod_levels", "0,0.02"),
        ("voxels.lod_levels", "0.02,inf"),
        ("voxels.coverage_cell_m", "0"),
    ];
    for (key, value) in bad {
        let var = format!("RDE_{}", key.replace('.', "__").to_uppercase());
        let err = load(&[(&var, value)]).unwrap_err();
        assert!(
            matches!(err, ConfigError::Invalid { key: ref got, .. } if got == key),
            "{key}={value}: {err:?}"
        );
    }
}

#[test]
fn max_delta_bytes_has_a_default_per_profile_and_a_floor() {
    assert_eq!(
        Config::defaults(Profile::Default).voxels_max_delta_bytes,
        64 * 1024 * 1024
    );
    assert_eq!(
        Config::defaults(Profile::Small).voxels_max_delta_bytes,
        16 * 1024 * 1024
    );
    let c = load(&[("RDE_VOXELS__MAX_DELTA_BYTES", "1048576")]).unwrap();
    assert_eq!(c.voxels_max_delta_bytes, 1_048_576);
    let c = load_toml("[voxels]\nmax_delta_bytes = 2000000\n", &[]).unwrap();
    assert_eq!(c.voxels_max_delta_bytes, 2_000_000);
    let err = load(&[("RDE_VOXELS__MAX_DELTA_BYTES", "1048575")]).unwrap_err();
    assert!(
        matches!(err, ConfigError::Invalid { ref key, .. } if key == "voxels.max_delta_bytes"),
        "{err:?}"
    );
}
