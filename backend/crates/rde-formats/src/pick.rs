//! Choosing the file to read for each entry name.

use std::collections::BTreeMap;

use crate::names::classify_file;
use crate::types::{EntryInfo, EntryRole};

/// The files of one entry name, one per role at most.
struct Group<'a> {
    main: Option<&'a EntryInfo>,
    backup: Option<&'a EntryInfo>,
    main_plain_and_zst: bool,
    backup_plain_and_zst: bool,
}

fn is_zst(entry: &EntryInfo) -> bool {
    classify_file(&entry.path).is_some_and(|(_, _, zst)| zst)
}

/// Keeps the `.zst` file when a role has both forms. Returns the kept file and whether both
/// forms existed.
fn prefer_zst<'a>(slot: &mut Option<&'a EntryInfo>, entry: &'a EntryInfo, both: &mut bool) {
    match *slot {
        None => *slot = Some(entry),
        Some(kept) => {
            if is_zst(kept) != is_zst(entry) {
                *both = true;
            }
            if is_zst(entry) && !is_zst(kept) {
                *slot = Some(entry);
            }
        }
    }
}

fn groups(all: &[EntryInfo]) -> BTreeMap<&str, Group<'_>> {
    let mut groups: BTreeMap<&str, Group<'_>> = BTreeMap::new();
    for entry in all {
        let group = groups.entry(entry.entry_name.as_str());
        match entry.role {
            EntryRole::Other => {}
            EntryRole::Main => {
                let g = group.or_insert(Group {
                    main: None,
                    backup: None,
                    main_plain_and_zst: false,
                    backup_plain_and_zst: false,
                });
                prefer_zst(&mut g.main, entry, &mut g.main_plain_and_zst);
            }
            EntryRole::Backup => {
                let g = group.or_insert(Group {
                    main: None,
                    backup: None,
                    main_plain_and_zst: false,
                    backup_plain_and_zst: false,
                });
                prefer_zst(&mut g.backup, entry, &mut g.backup_plain_and_zst);
            }
        }
    }
    groups
}

/// The main file when it is at least as long as the backup (or there is no backup), else the
/// backup.
fn choose<'a>(group: &Group<'a>) -> Option<(&'a EntryInfo, bool)> {
    match (group.main, group.backup) {
        (Some(main), Some(backup)) if main.size_bytes < backup.size_bytes => Some((backup, true)),
        (Some(main), _) => Some((main, false)),
        (None, Some(backup)) => Some((backup, true)),
        (None, None) => None,
    }
}

/// One `EntryInfo` per entry name, sorted by entry name; files with role `Other` are ignored.
/// Within a role the `.zst` file wins over the plain one; the main file wins unless it is shorter
/// than the backup or missing.
pub fn pick_entries(all: &[EntryInfo]) -> Vec<EntryInfo> {
    groups(all)
        .values()
        .filter_map(choose)
        .map(|(entry, _)| entry.clone())
        .collect()
}

/// What `pick_entries` did that a reader should report.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PickNote {
    /// The backup was used; `main_missing` tells a missing main from a shorter one.
    UsedBackup {
        entry_name: String,
        main_missing: bool,
    },
    /// Both `<file>` and `<file>.zst` exist for a main or a backup file.
    PlainAndZst { entry_name: String },
}

/// Notes for `pick_entries(all)`, sorted by entry name; `UsedBackup` before `PlainAndZst`.
pub fn pick_notes(all: &[EntryInfo]) -> Vec<PickNote> {
    let mut notes = Vec::new();
    for (name, group) in groups(all) {
        if let Some((_, true)) = choose(&group) {
            notes.push(PickNote::UsedBackup {
                entry_name: name.to_string(),
                main_missing: group.main.is_none(),
            });
        }
        if group.main_plain_and_zst || group.backup_plain_and_zst {
            notes.push(PickNote::PlainAndZst {
                entry_name: name.to_string(),
            });
        }
    }
    notes
}
