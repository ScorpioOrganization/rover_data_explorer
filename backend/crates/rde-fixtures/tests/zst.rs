//! Entry files: plain and zstd framing as the recorder writes them, main and backup twins.

use std::io::Read;

use rde_fixtures::{
    Compression, EntrySpec, FormatVersion, Val, entry_bytes, header, record, write_entry,
    zstd_frames,
};

fn spec(compression: Compression, last_only: bool) -> EntrySpec {
    EntrySpec {
        name: "vesc1_velocity".to_string(),
        version: FormatVersion::V3,
        type_name: Some("Float64".to_string()),
        start_ns: 1786186681595298174,
        compression,
        last_only,
    }
}

fn records(n: usize) -> Vec<(i64, Val)> {
    (0..n)
        .map(|i| {
            let t = 1786186681600000000 + i as i64 * 100_000_000;
            let v = Val::Msg(vec![("data".to_string(), Val::Float(i as f64 * 0.5))]);
            (t, v)
        })
        .collect()
}

fn plain_text(s: &EntrySpec, recs: &[(i64, Val)]) -> Vec<u8> {
    let mut text = header(s.version, s.start_ns, s.type_name.as_deref());
    for (t, v) in recs {
        text += &record(s.version, *t, v);
    }
    text.into_bytes()
}

const ZSTD: Compression = Compression::Zstd { level: 3 };

#[test]
fn plain_entry_is_header_plus_records() {
    let s = spec(Compression::Plain, false);
    let recs = records(3);
    assert_eq!(entry_bytes(&s, &recs, true), plain_text(&s, &recs));
    assert_eq!(entry_bytes(&s, &recs, false), plain_text(&s, &recs));
    assert_eq!(entry_bytes(&s, &[], true), plain_text(&s, &[]));
}

#[test]
fn zstd_clean_frame_decodes_with_decode_all() {
    let s = spec(ZSTD, false);
    let recs = records(3);
    let bytes = entry_bytes(&s, &recs, true);
    assert_eq!(zstd::decode_all(&bytes[..]).unwrap(), plain_text(&s, &recs));
    // One frame for the whole file.
    assert_eq!(
        zstd::zstd_safe::find_frame_compressed_size(&bytes),
        Ok(bytes.len())
    );
    let empty = entry_bytes(&s, &[], true);
    assert_eq!(zstd::decode_all(&empty[..]).unwrap(), plain_text(&s, &[]));
}

/// Everything a streaming decoder yields before it stops, and whether it stopped on an error.
fn stream_decode(bytes: &[u8]) -> (Vec<u8>, bool) {
    let mut decoder = zstd::stream::read::Decoder::new(bytes).unwrap();
    let mut out = Vec::new();
    let failed = decoder.read_to_end(&mut out).is_err();
    (out, failed)
}

#[test]
fn zstd_cut_frame_streams_flushed_prefix() {
    let s = spec(ZSTD, false);
    let recs = records(3);
    let bytes = entry_bytes(&s, &recs, false);
    // Unterminated: a whole streaming decode reports the early end, after all flushed text.
    let (whole, failed) = stream_decode(&bytes);
    assert!(failed);
    assert_eq!(whole, plain_text(&s, &recs));

    let cut = &bytes[..bytes.len() - 5];
    let (out, failed) = stream_decode(cut);
    assert!(failed, "a cut frame ends with an error");
    assert_eq!(out, plain_text(&s, &recs[..2]));
}

#[test]
fn zstd_frames_flushes_every_chunk() {
    let chunks: [&[u8]; 3] = [b"data:\n", b"  - a\n", b"  - b\n"];
    let ended = zstd_frames(&chunks, 3, true);
    assert_eq!(
        zstd::decode_all(&ended[..]).unwrap(),
        b"data:\n  - a\n  - b\n"
    );
    let open = zstd_frames(&chunks, 3, false);
    // The open frame is the ended one without its last block and checksum.
    assert!(ended.starts_with(&open));
    assert!(ended.len() > open.len());
    let (out, failed) = stream_decode(&open);
    assert!(failed);
    assert_eq!(out, b"data:\n  - a\n  - b\n");
}

#[test]
fn last_only_is_one_standalone_frame() {
    let s = spec(ZSTD, true);
    let recs = records(5);
    let expected = plain_text(&s, &recs[4..]);
    for clean_end in [true, false] {
        let bytes = entry_bytes(&s, &recs, clean_end);
        assert_eq!(zstd::decode_all(&bytes[..]).unwrap(), expected);
        assert_eq!(
            zstd::zstd_safe::find_frame_compressed_size(&bytes),
            Ok(bytes.len())
        );
        // Written in one go, so the frame header carries the content size.
        assert_eq!(
            zstd::zstd_safe::get_frame_content_size(&bytes)
                .ok()
                .flatten(),
            Some(expected.len() as u64)
        );
    }
    let header_only = entry_bytes(&s, &[], true);
    assert_eq!(
        zstd::decode_all(&header_only[..]).unwrap(),
        plain_text(&s, &[])
    );

    let plain = spec(Compression::Plain, true);
    assert_eq!(entry_bytes(&plain, &recs, true), expected);
}

#[test]
fn write_entry_writes_identical_twins() {
    let dir = tempfile::tempdir().unwrap();
    let recs = records(2);
    let plain = spec(Compression::Plain, false);
    write_entry(dir.path(), &plain, &recs, true).unwrap();
    let main = std::fs::read(dir.path().join("vesc1_velocity.yaml")).unwrap();
    let backup = std::fs::read(dir.path().join("vesc1_velocity.backup.yaml")).unwrap();
    assert_eq!(main, plain_text(&plain, &recs));
    assert_eq!(main, backup);

    let zst = spec(ZSTD, false);
    write_entry(dir.path(), &zst, &recs, false).unwrap();
    let main = std::fs::read(dir.path().join("vesc1_velocity.yaml.zst")).unwrap();
    let backup = std::fs::read(dir.path().join("vesc1_velocity.backup.yaml.zst")).unwrap();
    assert_eq!(main, entry_bytes(&zst, &recs, false));
    assert_eq!(main, backup);
}
