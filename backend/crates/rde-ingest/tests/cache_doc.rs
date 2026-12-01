//! `docs/cache.md` keeps the "Ingest versions" table in step with `INGEST_VERSION`.

use std::path::PathBuf;

use rde_ingest::INGEST_VERSION;

#[test]
fn ingest_version_matches_cache_doc() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../docs/cache.md");
    let text = std::fs::read_to_string(path).unwrap();
    let start = text
        .lines()
        .position(|l| l.starts_with('#') && l.contains("Ingest versions"))
        .expect("an \"Ingest versions\" section");
    let mut versions = Vec::new();
    let mut in_table = false;
    for line in text.lines().skip(start + 1) {
        if line.starts_with('#') {
            break;
        }
        let line = line.trim();
        if !line.starts_with('|') {
            if in_table {
                break;
            }
            continue;
        }
        in_table = true;
        let first = line
            .trim_matches('|')
            .split('|')
            .next()
            .unwrap_or("")
            .trim();
        if let Ok(version) = first.parse::<u32>() {
            versions.push(version);
        }
    }
    assert!(!versions.is_empty(), "no rows in the Ingest versions table");
    assert_eq!(versions.iter().copied().max(), Some(INGEST_VERSION));
}
