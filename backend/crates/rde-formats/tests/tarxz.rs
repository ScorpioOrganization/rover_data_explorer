use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use rde_formats::{EntryInfo, EntryRole, FormatError, Source, SourceKind, TarXzSource};
use serde_json::Value as Json;

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn expected_archives() -> Json {
    let text =
        std::fs::read_to_string(repo().join("fixtures/generated/archives.expected.json")).unwrap();
    serde_json::from_str(&text).unwrap()
}

/// Key (file name on disk) of the archive with the given session index in the `archives` case.
fn archive_key(index: u32) -> String {
    let prefix = format!("{index:020}_");
    expected_archives()["sessions"]
        .as_object()
        .unwrap()
        .keys()
        .find(|key| key.starts_with(&prefix) && key.ends_with(".tar.xz"))
        .unwrap()
        .clone()
}

fn archive_path(index: u32) -> PathBuf {
    repo()
        .join("fixtures/generated/archives")
        .join(archive_key(index))
}

fn expected_files(index: u32) -> Vec<(String, u64)> {
    expected_archives()["sessions"][archive_key(index)]["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            (
                f["path"].as_str().unwrap().to_string(),
                f["size_bytes"].as_u64().unwrap(),
            )
        })
        .collect()
}

fn paths_and_sizes(entries: &[EntryInfo]) -> Vec<(String, u64)> {
    entries
        .iter()
        .map(|e| (e.path.clone(), e.size_bytes))
        .collect()
}

/// Bytes of every file `for_each_entry` hands out, in the order handed out.
fn visit_all(source: &TarXzSource) -> Result<Vec<(EntryInfo, Vec<u8>)>, FormatError> {
    let mut seen = Vec::new();
    source.for_each_entry(&mut |entry, reader| {
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes)?;
        seen.push((entry.clone(), bytes));
        Ok(())
    })?;
    Ok(seen)
}

#[test]
fn tarxz_entries_match_expected() {
    let source = TarXzSource::open(&archive_path(0)).unwrap();
    let entries = source.entries().unwrap();
    assert_eq!(paths_and_sizes(&entries), expected_files(0));
    assert_eq!(entries.len(), 6);
    let backup = entries
        .iter()
        .position(|e| e.path == "robot_pose.backup.yaml.zst")
        .unwrap();
    let main = entries
        .iter()
        .position(|e| e.path == "robot_pose.yaml.zst")
        .unwrap();
    assert!(backup < main, "archive order: backup before main");
    assert_eq!(entries[backup].role, EntryRole::Backup);
    assert_eq!(entries[main].role, EntryRole::Main);
    assert_eq!(entries[main].entry_name, "robot_pose");
    assert_eq!(entries[main].mtime_ns % 1_000_000_000, 0);
    assert!(entries[main].mtime_ns > 0);
}

#[test]
fn tarxz_long_path_prefix_joined() {
    let source = TarXzSource::open(&archive_path(0)).unwrap();
    let entries = source.entries().unwrap();
    // The tar path (top directory plus file name) is above 100 bytes, the relative one may not be.
    let top_dir = expected_archives()["sessions"][archive_key(0)]["top_dir"]
        .as_str()
        .unwrap()
        .to_string();
    let wanted =
        "a_rather_long_recorder_entry_name_that_pushes_the_tar_path_above_one_hundred_bytes";
    assert!(top_dir.len() + 1 + wanted.len() > 100);
    let main = entries
        .iter()
        .find(|e| e.path == format!("{wanted}.yaml.zst"))
        .expect("long entry listed with its full relative path");
    assert_eq!(main.entry_name, wanted);
    assert_eq!(main.role, EntryRole::Main);
}

#[test]
fn tarxz_top_dir_name_differs() {
    let path = archive_path(5);
    let top_dir = expected_archives()["sessions"][archive_key(5)]["top_dir"]
        .as_str()
        .unwrap()
        .to_string();
    let stem = path
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .strip_suffix(".tar.xz")
        .unwrap();
    assert_ne!(top_dir, stem, "fixture must differ in the colon");
    let source = TarXzSource::open(&path).unwrap();
    assert_eq!(
        paths_and_sizes(&source.entries().unwrap()),
        expected_files(5)
    );
}

#[test]
fn tarxz_for_each_matches_dir_bytes() {
    let archive = archive_path(0);
    let extracted = tempfile::tempdir().unwrap();
    let decoder = xz2::read::XzDecoder::new(std::fs::File::open(&archive).unwrap());
    tar::Archive::new(decoder).unpack(extracted.path()).unwrap();
    let top_dir = expected_archives()["sessions"][archive_key(0)]["top_dir"]
        .as_str()
        .unwrap()
        .to_string();
    let root = extracted.path().join(top_dir);

    let source = TarXzSource::open(&archive).unwrap();
    let seen = visit_all(&source).unwrap();
    assert_eq!(seen.len(), 6);
    for (entry, bytes) in &seen {
        let on_disk = std::fs::read(root.join(&entry.path)).unwrap();
        assert_eq!(bytes, &on_disk, "{}", entry.path);
        assert_eq!(entry.size_bytes, on_disk.len() as u64);
    }
    let order: Vec<String> = seen.iter().map(|(e, _)| e.path.clone()).collect();
    let listed: Vec<String> = source
        .entries()
        .unwrap()
        .iter()
        .map(|e| e.path.clone())
        .collect();
    assert_eq!(order, listed);
}

#[test]
fn tarxz_open_entry_returns_its_bytes() {
    let source = TarXzSource::open(&archive_path(0)).unwrap();
    let seen = visit_all(&source).unwrap();
    for (entry, bytes) in &seen {
        let mut opened = Vec::new();
        source
            .open(entry)
            .unwrap()
            .read_to_end(&mut opened)
            .unwrap();
        assert_eq!(&opened, bytes, "{}", entry.path);
    }
    let mut missing = seen[0].0.clone();
    missing.path = "nope.yaml".into();
    assert!(source.open(&missing).is_err());
}

#[test]
fn tarxz_info_is_stat_only() {
    let path = archive_path(0);
    let source = TarXzSource::open(&path).unwrap();
    let info = source.info();
    assert_eq!(info.size_bytes, std::fs::metadata(&path).unwrap().len());
    assert_eq!(info.kind, SourceKind::TarXz);
    let file_name = path.file_name().unwrap().to_str().unwrap();
    assert_eq!(info.name, file_name.strip_suffix(".tar.xz").unwrap());
    assert_eq!(info.index, Some(0));
    assert_eq!(info.path, path);
}

#[test]
fn tarxz_open_does_not_decompress() {
    // A file that is no xz stream at all still opens: `open` only stats.
    let dir = tempfile::tempdir().unwrap();
    let path = dir
        .path()
        .join("00000000000000000007_2026-11-29_10_00_00.tar.xz");
    std::fs::write(&path, b"not an archive").unwrap();
    let source = TarXzSource::open(&path).unwrap();
    assert_eq!(source.info().size_bytes, 14);
    assert!(matches!(source.entries(), Err(FormatError::Damaged { .. })));
}

#[test]
fn tarxz_open_rejects_missing_and_wrong_names() {
    let dir = tempfile::tempdir().unwrap();
    assert!(TarXzSource::open(&dir.path().join("x.tar.xz")).is_err());
    let plain = dir.path().join("x.txt");
    std::fs::write(&plain, b"").unwrap();
    assert!(matches!(
        TarXzSource::open(&plain),
        Err(FormatError::NotASession(_))
    ));
}

/// `for_each_entry` over a copy of archive 0 cut to `keep` bytes: the entries handed out (the path
/// is noted before the data is read), how many were read completely, and the result.
fn visit_cut(keep: usize) -> (Vec<String>, usize, Result<(), FormatError>) {
    let bytes = std::fs::read(archive_path(0)).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let cut = dir.path().join(archive_key(0));
    std::fs::write(&cut, &bytes[..keep]).unwrap();
    let source = TarXzSource::open(&cut).unwrap();
    let mut visited = Vec::new();
    let mut complete = 0;
    let result = source.for_each_entry(&mut |entry, reader| {
        visited.push(entry.path.clone());
        // Reading with `?` turns the stream error into `FormatError::Io`, like real visitors do.
        std::io::copy(reader, &mut std::io::sink())?;
        complete += 1;
        Ok(())
    });
    (visited, complete, result)
}

#[test]
fn tarxz_cut_archive_reports_damage() {
    let (visited, _, result) =
        visit_cut(std::fs::metadata(archive_path(0)).unwrap().len() as usize / 2);
    assert!(!visited.is_empty(), "entries before the damage are visited");
    assert!(visited.len() < 6);
    assert!(
        matches!(result, Err(FormatError::Damaged { garbled: false, .. })),
        "{result:?}"
    );
    let (_, _, result) = visit_cut(100);
    assert!(
        matches!(result, Err(FormatError::Damaged { garbled: false, .. })),
        "{result:?}"
    );
}

#[test]
fn tarxz_cut_archive_keeps_complete_entries() {
    let size = std::fs::metadata(archive_path(0)).unwrap().len() as usize;
    let (visited, complete, result) = visit_cut(size * 3 / 4);
    assert!(complete >= 1, "{visited:?}");
    assert!(complete < 6);
    assert!(
        matches!(result, Err(FormatError::Damaged { garbled: false, .. })),
        "{result:?}"
    );
    let source = TarXzSource::open(&archive_path(0)).unwrap();
    let all: Vec<String> = source
        .entries()
        .unwrap()
        .into_iter()
        .map(|e| e.path)
        .collect();
    assert_eq!(
        visited,
        all[..visited.len()],
        "archive order up to the damage"
    );
}

#[test]
fn tarxz_cut_at_stream_end_reports_damage() {
    // Cut exactly after the data: every file is complete, the xz footer is missing.
    let bytes = std::fs::read(archive_path(0)).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let cut = dir.path().join(archive_key(0));
    std::fs::write(&cut, &bytes[..bytes.len() - 3]).unwrap();
    let source = TarXzSource::open(&cut).unwrap();
    let mut visited = 0;
    let result = source.for_each_entry(&mut |_, _| {
        visited += 1;
        Ok(())
    });
    assert!(
        matches!(result, Err(FormatError::Damaged { garbled: false, .. })),
        "{result:?}"
    );
    assert_eq!(visited, 6);
}

/// An archive with the given `(tar path, bytes)` entries, directories end in `/`.
fn write_archive(path: &Path, entries: &[(&str, &[u8])]) {
    let mut builder = tar::Builder::new(Vec::new());
    for (name, data) in entries {
        let mut header = tar::Header::new_ustar();
        header.set_mtime(1_700_000_000);
        header.set_mode(0o644);
        if name.ends_with('/') {
            header.set_entry_type(tar::EntryType::Directory);
            header.set_size(0);
        } else {
            header.set_entry_type(tar::EntryType::Regular);
            header.set_size(data.len() as u64);
        }
        header.set_path(name).unwrap();
        header.set_cksum();
        builder.append(&header, *data).unwrap();
    }
    let tar_bytes = builder.into_inner().unwrap();
    let mut encoder = xz2::write::XzEncoder::new(std::fs::File::create(path).unwrap(), 1);
    encoder.write_all(&tar_bytes).unwrap();
    encoder.finish().unwrap();
}

#[test]
fn tarxz_two_top_directories_are_corrupt() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.tar.xz");
    write_archive(
        &path,
        &[
            ("a/", b""),
            ("a/x.yaml", b"1"),
            ("b/", b""),
            ("b/y.yaml", b"2"),
        ],
    );
    let source = TarXzSource::open(&path).unwrap();
    let mut visited = Vec::new();
    let result = source.for_each_entry(&mut |entry, _| {
        visited.push(entry.path.clone());
        Ok(())
    });
    match result {
        Err(FormatError::Corrupt { reason, .. }) => {
            assert_eq!(reason, "more than one top directory");
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(visited, ["x.yaml"]);
}

#[test]
fn tarxz_nested_files_and_other_roles() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.tar.xz");
    write_archive(
        &path,
        &[
            ("top/", b""),
            ("top/notes.txt", b"hi"),
            ("top/sub/", b""),
            ("top/sub/inner.yaml", b"x"),
        ],
    );
    let entries = TarXzSource::open(&path).unwrap().entries().unwrap();
    assert_eq!(
        entries
            .iter()
            .map(|e| (e.path.as_str(), e.entry_name.as_str(), e.role))
            .collect::<Vec<_>>(),
        [
            ("notes.txt", "notes.txt", EntryRole::Other),
            ("sub/inner.yaml", "inner.yaml", EntryRole::Other),
        ]
    );
    assert_eq!(entries[0].mtime_ns, 1_700_000_000_000_000_000);
}

#[test]
fn tarxz_visit_error_stops_the_pass() {
    let source = TarXzSource::open(&archive_path(0)).unwrap();
    let mut calls = 0;
    let result = source.for_each_entry(&mut |_, _| {
        calls += 1;
        Err(FormatError::UnknownFormat {
            entry: "stop".into(),
        })
    });
    assert!(matches!(result, Err(FormatError::UnknownFormat { .. })));
    assert_eq!(calls, 1);
}

#[test]
#[ignore = "needs fixtures/golden (M0.9)"]
fn golden_archive_lists_entries() {
    let dir = repo().join("fixtures/golden/0000000");
    let archive = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.to_str().unwrap().ends_with(".tar.xz"))
        .expect("one archive in fixtures/golden/0000000");
    let stem = archive
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .strip_suffix(".tar.xz")
        .unwrap()
        .to_string();
    let summary: Json = serde_json::from_str(
        &std::fs::read_to_string(repo().join("fixtures/golden/0000000.summary.json")).unwrap(),
    )
    .unwrap();
    let sessions = summary.get("sessions").unwrap_or(&summary);
    let session = sessions
        .as_object()
        .unwrap()
        .iter()
        .find(|(name, _)| name.replace(':', "_") == stem)
        .map(|(_, value)| value)
        .expect("session of the archive in the summary");
    let files = session.get("files").unwrap_or(session);
    let mut wanted: Vec<String> = match files {
        Json::Array(items) => items
            .iter()
            .map(|item| match item {
                Json::String(name) => name.clone(),
                other => other["path"].as_str().unwrap().to_string(),
            })
            .collect(),
        Json::Object(map) => map.keys().cloned().collect(),
        other => panic!("unexpected summary shape: {other}"),
    };
    wanted.sort();
    let source = TarXzSource::open(&archive).unwrap();
    let mut got: Vec<String> = source
        .entries()
        .unwrap()
        .into_iter()
        .map(|e| e.path)
        .collect();
    got.sort();
    assert_eq!(got, wanted);
}

#[test]
fn tarxz_any_flipped_bit_is_damage_not_io() {
    let bytes = std::fs::read(archive_path(0)).unwrap();
    let good = visit_all(&TarXzSource::open(&archive_path(0)).unwrap()).unwrap();
    let info = TarXzSource::open(&archive_path(0)).unwrap().info().clone();
    let mut damaged = 0;
    for at in 0..bytes.len() {
        let mut broken = bytes.clone();
        broken[at] ^= 1 << (at % 8);
        let source = TarXzSource::with_opener(
            info.clone(),
            Box::new(move || Ok(Box::new(std::io::Cursor::new(broken.clone())) as _)),
        );
        let mut seen = Vec::new();
        let result = source.for_each_entry(&mut |entry, reader| {
            let mut data = Vec::new();
            reader.read_to_end(&mut data)?;
            seen.push((entry.clone(), data));
            Ok(())
        });
        assert!(
            !matches!(result, Err(FormatError::Io(_))),
            "byte {at}: {result:?}"
        );
        damaged += usize::from(result.is_err());
        if result.is_ok() {
            assert!(seen == good, "byte {at}");
        }
        // Only the last file before the damage can hold garbage: a file followed by a valid
        // header is intact.
        let trusted = seen.len().saturating_sub(1);
        assert!(seen[..trusted] == good[..trusted], "byte {at}");
    }
    assert!(damaged > bytes.len() / 2, "{damaged} of {}", bytes.len());
}

#[test]
fn tarxz_cut_tar_in_a_whole_stream_is_an_error_of_the_entry() {
    let mut tar_bytes = Vec::new();
    xz2::read::XzDecoder::new(std::fs::File::open(archive_path(0)).unwrap())
        .read_to_end(&mut tar_bytes)
        .unwrap();
    let mut encoder = xz2::write::XzEncoder::new(Vec::new(), 1);
    encoder.write_all(&tar_bytes[..1024 + 200]).unwrap();
    let cut = encoder.finish().unwrap();
    let info = TarXzSource::open(&archive_path(0)).unwrap().info().clone();
    let source = TarXzSource::with_opener(
        info,
        Box::new(move || Ok(Box::new(std::io::Cursor::new(cut.clone())) as _)),
    );
    let mut complete = 0;
    let result = source.for_each_entry(&mut |_, reader| {
        std::io::copy(reader, &mut std::io::sink())?;
        complete += 1;
        Ok(())
    });
    assert_eq!(complete, 0, "the cut file must not look complete");
    assert!(
        matches!(result, Err(FormatError::Damaged { garbled: false, .. })),
        "{result:?}"
    );
}

/// Gives `left` bytes of the file, then a read error.
struct FailingRead {
    inner: std::fs::File,
    left: usize,
}

impl Read for FailingRead {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.left == 0 {
            // a kind that a damaged stream reports too
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "share gone",
            ));
        }
        let n = buf.len().min(self.left);
        let n = self.inner.read(&mut buf[..n])?;
        self.left -= n;
        Ok(n)
    }
}

#[test]
fn tarxz_read_error_of_the_file_is_io() {
    let info = TarXzSource::open(&archive_path(0)).unwrap().info().clone();
    let left = usize::try_from(info.size_bytes).unwrap() / 2;
    let source = TarXzSource::with_opener(
        info,
        Box::new(move || {
            Ok(Box::new(FailingRead {
                inner: std::fs::File::open(archive_path(0))?,
                left,
            }) as _)
        }),
    );
    let result = visit_all(&source);
    assert!(matches!(result, Err(FormatError::Io(_))), "{result:?}");
}
