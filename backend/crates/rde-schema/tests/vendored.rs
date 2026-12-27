//! The vendored message set under `schemas/msgs` and the generated core entries.

use std::path::{Path, PathBuf};

use rde_schema::{Registry, ResolvedBy};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn registry() -> Registry {
    Registry::load(&repo_root().join("schemas/msgs")).unwrap()
}

fn generated() -> serde_yaml_ng::Value {
    let text =
        std::fs::read_to_string(repo_root().join("schemas/semantics/core_entries.generated.yaml"))
            .unwrap();
    serde_yaml_ng::from_str(&text).unwrap()
}

fn entry<'a>(doc: &'a serde_yaml_ng::Value, name: &str) -> &'a serde_yaml_ng::Value {
    doc.get("entries")
        .and_then(|e| e.get(name))
        .unwrap_or_else(|| panic!("entry {name}"))
}

#[test]
fn vendored_registry_loads() {
    let reg = registry();
    assert!(reg.len() > 100, "only {} types", reg.len());
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn vendored_registry_has_every_config_type() {
    let reg = registry();
    let doc = generated();
    let entries = doc.get("entries").unwrap().as_mapping().unwrap();
    assert!(entries.len() > 20);
    for (name, e) in entries {
        let ty = e.get("type").unwrap().as_str().unwrap();
        assert!(
            reg.get(ty).is_some(),
            "entry {name:?}: type {ty} is not vendored"
        );
    }
    assert!(reg.get("r3v_interfaces/VoxelMapUpdate").is_some());
    // The M4 additions need no new vendoring.
    for ty in [
        "sensor_msgs/NavSatFix",
        "nav_msgs/Odometry",
        "scorpio_interfaces/RouterboardStatus",
        "scorpio_interfaces/SubsystemsStatus",
    ] {
        assert!(reg.get(ty).is_some(), "{ty}");
    }
}

#[test]
fn generated_entries_mark_latched() {
    let doc = generated();
    assert_eq!(
        entry(&doc, "autonomy_manager_state")
            .get("timing")
            .and_then(|t| t.as_str()),
        Some("on_change")
    );
    assert_eq!(
        entry(&doc, "autonomy_manager_state")
            .get("type")
            .and_then(|t| t.as_str()),
        Some("scorpio_interfaces/AutonomyManagerState")
    );
    assert!(entry(&doc, "robot_pose").get("timing").is_none());
    assert_eq!(
        entry(&doc, "robot_pose")
            .get("type")
            .and_then(|t| t.as_str()),
        Some("geometry_msgs/PoseStamped")
    );
}

fn unresolved(header_type: &str, observed: &[&str]) {
    let reg = registry();
    let observed: Vec<String> = observed.iter().map(|s| s.to_string()).collect();
    let r = reg.resolve(None, Some(header_type), &observed);
    assert_eq!(r.full_type, None, "{header_type}");
    assert_eq!(r.how, ResolvedBy::Unresolved, "{header_type}");
}

/// The made up `rde_test_msgs` entries of the rde-fixtures cases (`strings`, `values_v3`) stay
/// unresolved: no vendored type has their name and fields.
#[test]
fn test_msgs_types_unresolved() {
    unresolved(
        "Blocks",
        &[
            "two_lines",
            "blank_between",
            "trailing_newline",
            "fake_record",
        ],
    );
    unresolved(
        "Quotes",
        &[
            "inner",
            "trailing",
            "lone",
            "empty",
            "nested.text",
            "nested.count",
        ],
    );
    unresolved(
        "IntValues",
        &[
            "signed_min",
            "unsigned_max",
            "signed_max",
            "zero",
            "minus_one",
        ],
    );
}
