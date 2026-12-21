use std::path::PathBuf;

use rde_formats::{DirSource, EntryInfo, EntryRole, PickNote, Source, pick_entries, pick_notes};
use serde_json::Value as Json;

const SESSION: &str = "00000000000000000000_2026-11-29_10_00_00";

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn entry(path: &str, entry_name: &str, role: EntryRole, size_bytes: u64) -> EntryInfo {
    EntryInfo {
        path: path.into(),
        entry_name: entry_name.into(),
        role,
        size_bytes,
        mtime_ns: 1,
    }
}

#[test]
fn pick_backups_case() {
    let text =
        std::fs::read_to_string(repo().join("fixtures/generated/backups.expected.json")).unwrap();
    let expected: Json = serde_json::from_str(&text).unwrap();
    let entries = &expected["sessions"][SESSION]["entries"];
    let source = DirSource::open(&repo().join("fixtures/generated/backups").join(SESSION)).unwrap();
    let all = source.entries().unwrap();
    let picked = pick_entries(&all);
    assert_eq!(picked.len(), entries.as_object().unwrap().len());
    for (name, want) in entries.as_object().unwrap() {
        let got: Vec<&EntryInfo> = picked.iter().filter(|e| &e.entry_name == name).collect();
        assert_eq!(got.len(), 1, "{name}");
        assert_eq!(got[0].path, want["picked"].as_str().unwrap(), "{name}");
        let role = if want["picked_role"] == "backup" {
            EntryRole::Backup
        } else {
            EntryRole::Main
        };
        assert_eq!(got[0].role, role, "{name}");
    }
    let notes = pick_notes(&all);
    let has = |note: PickNote| notes.contains(&note);
    let used = |name: &str, main_missing: bool| PickNote::UsedBackup {
        entry_name: name.into(),
        main_missing,
    };
    assert!(has(used("main_missing", true)));
    assert!(has(used("main_shorter", false)));
    assert!(has(used("main_empty", false)));
    assert!(has(PickNote::PlainAndZst {
        entry_name: "plain_and_zst".into()
    }));
    for quiet in ["equal", "main_longer", "backup_missing"] {
        let named = notes.iter().any(|n| match n {
            PickNote::UsedBackup { entry_name, .. } | PickNote::PlainAndZst { entry_name } => {
                entry_name == quiet
            }
        });
        assert!(!named, "{quiet} must have no note");
    }
    assert_eq!(notes.len(), 4);
}

#[test]
fn pick_ignores_other_files() {
    let all = vec![
        entry("readme.txt", "readme.txt", EntryRole::Other, 10),
        entry("a.yaml", "a", EntryRole::Main, 5),
        entry("manifest.json", "manifest.json", EntryRole::Other, 99),
    ];
    let picked = pick_entries(&all);
    assert_eq!(picked.len(), 1);
    assert_eq!(picked[0].path, "a.yaml");
    assert!(pick_notes(&all).is_empty());
}

#[test]
fn pick_prefers_zst_within_role_then_compares_sizes() {
    let all = vec![
        entry("a.backup.yaml", "a", EntryRole::Backup, 500),
        entry("a.backup.yaml.zst", "a", EntryRole::Backup, 40),
        entry("a.yaml", "a", EntryRole::Main, 500),
        entry("a.yaml.zst", "a", EntryRole::Main, 30),
    ];
    // zst forms are compared with each other: main 30 < backup 40, so the backup is used
    let picked = pick_entries(&all);
    assert_eq!(picked.len(), 1);
    assert_eq!(picked[0].path, "a.backup.yaml.zst");
    assert_eq!(
        pick_notes(&all),
        vec![
            PickNote::UsedBackup {
                entry_name: "a".into(),
                main_missing: false
            },
            PickNote::PlainAndZst {
                entry_name: "a".into()
            },
        ]
    );
}

#[test]
fn pick_is_sorted_by_entry_name() {
    let all = vec![
        entry("b.yaml", "b", EntryRole::Main, 1),
        entry("a.backup.yaml", "a", EntryRole::Backup, 1),
    ];
    let names: Vec<String> = pick_entries(&all)
        .into_iter()
        .map(|e| e.entry_name)
        .collect();
    assert_eq!(names, ["a", "b"]);
}

#[test]
fn pick_ignores_manifest() {
    let dir = tempfile::tempdir().unwrap();
    for name in ["manifest.yaml", "a.yaml"] {
        std::fs::write(dir.path().join(name), "x").unwrap();
    }
    let all = rde_formats::Source::entries(&rde_formats::DirSource::open(dir.path()).unwrap());
    let all = all.unwrap();
    let manifest = all.iter().find(|e| e.path == "manifest.yaml").unwrap();
    assert_eq!(manifest.role, EntryRole::Other);
    assert_eq!(manifest.entry_name, "manifest.yaml");
    let picked: Vec<String> = pick_entries(&all).into_iter().map(|e| e.path).collect();
    assert_eq!(picked, ["a.yaml"]);
}
