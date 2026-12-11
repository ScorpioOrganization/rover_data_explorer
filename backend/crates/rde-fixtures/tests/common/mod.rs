//! Helpers shared by the test binaries of this crate: read a committed generated case through the
//! format layer of `rde-formats` (a dev dependency, ruling R-M3-8).

#![allow(dead_code)] // each test binary uses a part of the helpers

use std::path::{Path, PathBuf};

use rde_formats::{
    FileHeader, FormatRegistry, RawRecord, RecordSink, open_source, pick_entries, read_entry_from,
};

/// The repository root.
pub fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

/// One picked entry of a session, read completely.
pub struct ReadEntry {
    /// Recorder entry name, for example `robot_pose`.
    pub name: String,
    pub header: FileHeader,
    pub records: Vec<RawRecord>,
}

/// The only session of a generated case, every entry read through the default format registry.
pub struct ReadSession {
    entries: Vec<ReadEntry>,
}

impl ReadSession {
    /// Every picked entry, sorted by entry name.
    pub fn entries(&self) -> &[ReadEntry] {
        &self.entries
    }

    /// The entry called `name`, if the session has it.
    pub fn entry(&self, name: &str) -> Option<&ReadEntry> {
        self.entries.iter().find(|e| e.name == name)
    }

    /// Receive times of the records of `name` in seconds after the start of the file
    /// (`start_timestamp`), in file order.
    pub fn record_times_s(&self, name: &str) -> Vec<f64> {
        let entry = self
            .entry(name)
            .unwrap_or_else(|| panic!("no entry {name}"));
        entry
            .records
            .iter()
            .map(|r| (r.recv_ns - entry.header.start_ns) as f64 / 1e9)
            .collect()
    }
}

#[derive(Default)]
struct Collect {
    header: Option<FileHeader>,
    records: Vec<RawRecord>,
}

impl RecordSink for Collect {
    fn header(&mut self, header: FileHeader) {
        self.header = Some(header);
    }

    fn record(&mut self, record: RawRecord) {
        self.records.push(record);
    }
}

/// Reads `fixtures/generated/<case>/` (one session dir below it) through `open_source`,
/// `pick_entries` and `FormatRegistry::with_defaults()`.
pub fn read_generated(case: &str) -> ReadSession {
    let root = repo().join("fixtures/generated").join(case);
    let mut sessions: Vec<PathBuf> = std::fs::read_dir(&root)
        .unwrap_or_else(|e| panic!("{root:?}: {e}"))
        .map(|e| e.unwrap().path())
        .filter(|p| p.is_dir())
        .collect();
    assert_eq!(sessions.len(), 1, "{case}: one session");
    let source = open_source(&sessions.remove(0)).unwrap();
    let registry = FormatRegistry::with_defaults();
    let entries = pick_entries(&source.entries().unwrap())
        .into_iter()
        .map(|info| {
            let mut sink = Collect::default();
            read_entry_from(&info, source.open(&info).unwrap(), &registry, &mut sink)
                .unwrap_or_else(|e| panic!("{case}/{}: {e}", info.entry_name));
            ReadEntry {
                name: info.entry_name,
                header: sink.header.expect("a header"),
                records: sink.records,
            }
        })
        .collect();
    ReadSession { entries }
}
