//! Types named by the session manifest, and the leaves a cut record lacks (M4.9).

use std::path::PathBuf;

use rde_schema::{Registry, ResolvedBy};

fn registry() -> Registry {
    Registry::load(&PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../schemas/msgs"))
        .unwrap()
}

fn strings(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| (*s).to_string()).collect()
}

#[test]
fn manifest_type_wins_over_header_name() {
    let reg = registry();
    let paths = reg.leaf_paths("geometry_msgs/PoseStamped").unwrap();
    let r = reg.resolve(
        Some("geometry_msgs/msg/PoseStamped"),
        Some("PoseStamped"),
        &paths,
    );
    assert_eq!(r.full_type.as_deref(), Some("geometry_msgs/PoseStamped"));
    assert_eq!(r.how, ResolvedBy::Manifest);
}

#[test]
fn unknown_manifest_type_is_kept() {
    let r = registry().resolve(Some("foo_msgs/msg/Bar"), Some("Bar"), &strings(&["a"]));
    assert_eq!(r.full_type.as_deref(), Some("foo_msgs/Bar"));
    assert_eq!(r.how, ResolvedBy::Manifest);
}

#[test]
fn missing_leaf_paths_lists_absent_leaves() {
    let reg = registry();
    let ty = "geometry_msgs/PoseStamped";
    let mut present = reg.leaf_paths(ty).unwrap();
    assert!(reg.missing_leaf_paths(ty, &present).is_empty());
    present.retain(|p| p != "pose.orientation.w");
    assert_eq!(
        reg.missing_leaf_paths(ty, &present),
        strings(&["pose.orientation.w"])
    );
    assert!(reg.missing_leaf_paths("foo_msgs/Bar", &present).is_empty());
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn missing_leaf_paths_accepts_empty_lists() {
    let reg = registry();
    // an empty list of messages is seen as the plain name of the list, at any level
    let ty = "scorpio_interfaces/CbHeartbeatStatusArray";
    assert!(reg.missing_leaf_paths(ty, &strings(&["data"])).is_empty());
    let leaves = reg.leaf_paths(ty).unwrap();
    assert_eq!(reg.missing_leaf_paths(ty, &[]), leaves);
    // one leaf of the elements missing
    assert_eq!(
        reg.missing_leaf_paths(ty, &leaves[1..]),
        vec![leaves[0].clone()]
    );
    // a plain message field that lacks its value is not an empty list
    let all = reg.leaf_paths("geometry_msgs/PoseStamped").unwrap();
    let mut present: Vec<String> = all
        .iter()
        .filter(|p| !p.starts_with("pose.orientation"))
        .cloned()
        .collect();
    present.push("pose.orientation".to_string());
    assert_eq!(
        reg.missing_leaf_paths("geometry_msgs/PoseStamped", &present)
            .len(),
        4
    );
}
