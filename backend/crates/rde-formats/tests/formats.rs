use rde_formats::FormatRegistry;

fn detected(head: &[u8]) -> Option<&'static str> {
    FormatRegistry::with_defaults()
        .detect(head)
        .map(|format| format.id().0)
}

#[test]
fn detect_v1_header() {
    let head = b"data:\n  start_timestamp: 1\n  messages:\n";
    assert_eq!(detected(head), Some("rdm-yaml-v1"));
}

#[test]
fn detect_v2_block_list() {
    let head = b"data:\n  start_timestamp: 1\n  type: \"JointState\"\n  messages:\n  - timestamp: 2\n    message:\n      position:\n      - 0.000000\n";
    assert_eq!(detected(head), Some("rdm-yaml-v2"));
}

#[test]
fn detect_v3_flow_list() {
    let head = b"data:\n  start_timestamp: 1\n  type: \"JointState\"\n  messages:\n  - timestamp: 2\n    message:\n      position: [0.000000]\n";
    assert_eq!(detected(head), Some("rdm-yaml-v3"));
}

#[test]
fn detect_type_line_without_lists_picks_v3() {
    let head = b"data:\n  start_timestamp: 1\n  type: \"UInt16\"\n  messages:\n  - timestamp: 2\n    message:\n      data: 4\n";
    assert_eq!(detected(head), Some("rdm-yaml-v3"));
    let header_only = b"data:\n  start_timestamp: 1\n  type: \"UInt16\"\n  messages:\n";
    assert_eq!(detected(header_only), Some("rdm-yaml-v3"));
}

#[test]
fn detect_garbage_none() {
    assert!(detected(b"hello").is_none());
    assert!(detected(b"").is_none());
    assert!(detected(b"data:\n  start_timestamp: x\n  messages:\n").is_none());
    assert!(detected(b"data:\n  messages:\n").is_none());
}

#[test]
fn detect_v1_ignores_block_lists_in_the_records() {
    let head = b"data:\n  start_timestamp: 1\n  messages:\n  - timestamp: 2\n    message:\n      position:\n      - 0.000000\n";
    assert_eq!(detected(head), Some("rdm-yaml-v1"));
}

#[test]
fn detect_cut_header_with_type_line_picks_v3() {
    // `cut_in_header`: a full start line and a cut `type:` line.
    assert_eq!(
        detected(b"data:\n  start_timestamp: 1\n  type: \"Pos"),
        Some("rdm-yaml-v3")
    );
}

#[test]
fn detect_negative_start_timestamp() {
    let head = b"data:\n  start_timestamp: -5\n  messages:\n";
    assert_eq!(detected(head), Some("rdm-yaml-v1"));
}

#[test]
fn detect_block_list_words_count_as_block_lists() {
    for element in [
        "nan", "-nan", "inf", "-inf", "true", "false", "0x41", "-3", "7",
    ] {
        let head = format!(
            "data:\n  start_timestamp: 1\n  type: \"T\"\n  messages:\n  - timestamp: 2\n    message:\n      v:\n      - {element}\n"
        );
        assert_eq!(detected(head.as_bytes()), Some("rdm-yaml-v2"), "{element}");
    }
}

#[test]
fn detect_string_block_list_is_no_block_list_evidence() {
    // A list of strings is a block list in every version, so it says nothing about v2 or v3.
    let head = b"data:\n  start_timestamp: 1\n  type: \"T\"\n  messages:\n  - timestamp: 2\n    message:\n      names:\n      - \"a\"\n      pos: [1.000000]\n";
    assert_eq!(detected(head), Some("rdm-yaml-v3"));
}

#[test]
fn detect_mixed_list_styles_none() {
    let head = b"data:\n  start_timestamp: 1\n  type: \"T\"\n  messages:\n  - timestamp: 2\n    message:\n      v:\n      - 1\n      w: [1]\n";
    // block list and flow list together: neither v2 nor v3 is sure, so nothing matches.
    assert!(detected(head).is_none());
}
