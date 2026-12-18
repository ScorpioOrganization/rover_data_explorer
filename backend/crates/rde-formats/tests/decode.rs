use std::io::{Cursor, Read};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use rde_fixtures::entries::Rnd;
use rde_formats::{
    DecodeWarning, EntryInfo, EntryRole, FormatWarning, PlainDecoder, StreamDecoder, WarningSink,
    ZstdStreamDecoder, decoder_for,
};
use serde_json::Value as Json;

const SESSION: &str = "00000000000000000000_2026-11-29_10_00_00";

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn expected_decoded_bytes(entry: &str) -> u64 {
    let text =
        std::fs::read_to_string(repo().join("fixtures/generated/cut_zst.expected.json")).unwrap();
    let json: Json = serde_json::from_str(&text).unwrap();
    json["sessions"][SESSION]["entries"][entry]["decoded_bytes"]
        .as_u64()
        .unwrap()
}

fn entry_info(path: &str) -> EntryInfo {
    EntryInfo {
        path: path.to_string(),
        entry_name: path.split('.').next().unwrap().to_string(),
        role: EntryRole::Main,
        size_bytes: 0,
        mtime_ns: 0,
    }
}

fn sink() -> WarningSink {
    Arc::new(Mutex::new(Vec::new()))
}

/// Reads a `cut_zst` fixture file through the zstd decoder; returns the bytes and the warnings.
fn decode_fixture(entry: &str) -> (Vec<u8>, Vec<FormatWarning>) {
    let path = repo()
        .join("fixtures/generated/cut_zst")
        .join(SESSION)
        .join(format!("{entry}.yaml.zst"));
    let raw = std::fs::read(path).unwrap();
    decode_bytes(raw)
}

fn decode_bytes(raw: Vec<u8>) -> (Vec<u8>, Vec<FormatWarning>) {
    let warnings = sink();
    let mut reader = ZstdStreamDecoder.decode(Box::new(Cursor::new(raw)), warnings.clone());
    let mut out = Vec::new();
    reader.read_to_end(&mut out).unwrap();
    let collected = warnings.lock().unwrap().clone();
    (out, collected)
}

#[test]
fn plain_passes_bytes() {
    let warnings = sink();
    let mut reader = PlainDecoder.decode(
        Box::new(Cursor::new(b"abc\ndef".to_vec())),
        warnings.clone(),
    );
    let mut out = Vec::new();
    reader.read_to_end(&mut out).unwrap();
    assert_eq!(out, b"abc\ndef");
    assert!(warnings.lock().unwrap().is_empty());
}

#[test]
fn zstd_clean_frame_no_warning() {
    let (bytes, warnings) = decode_fixture("clean");
    assert_eq!(bytes.len() as u64, expected_decoded_bytes("clean"));
    assert!(warnings.is_empty());
}

#[test]
fn zstd_cut_frame_returns_flushed_prefix_and_warns() {
    let (bytes, warnings) = decode_fixture("cut_frame");
    let decoded = expected_decoded_bytes("cut_frame");
    assert_eq!(bytes.len() as u64, decoded);
    assert_eq!(
        warnings,
        vec![FormatWarning::Stream(DecodeWarning::TruncatedStream {
            decoded_bytes: decoded
        })]
    );
}

#[test]
fn zstd_concatenated_frames_decode_all() {
    let (bytes, warnings) = decode_fixture("concatenated");
    assert_eq!(bytes.len() as u64, expected_decoded_bytes("concatenated"));
    assert!(warnings.is_empty());
}

#[test]
fn zstd_last_only_standalone_frame() {
    let (bytes, warnings) = decode_fixture("last_only");
    assert_eq!(bytes.len() as u64, expected_decoded_bytes("last_only"));
    assert!(warnings.is_empty());
}

#[test]
fn zstd_garbage_warns_not_panics() {
    let garbage = Rnd::for_case("garbage").bytes(4096);
    let (bytes, warnings) = decode_bytes(garbage);
    assert!(bytes.is_empty());
    assert_eq!(
        warnings,
        vec![FormatWarning::Stream(DecodeWarning::TruncatedStream {
            decoded_bytes: 0
        })]
    );
}

#[test]
fn decoder_for_by_extension() {
    let zst = entry_info("robot_pose.yaml.zst");
    let plain = entry_info("robot_pose.yaml");
    assert!(decoder_for(&zst).accepts(&zst));
    assert!(!decoder_for(&zst).accepts(&plain));
    assert!(decoder_for(&plain).accepts(&plain));
    assert!(!decoder_for(&plain).accepts(&zst));
}

#[test]
fn warning_is_reported_once_and_the_stream_stays_ended() {
    let path = repo()
        .join("fixtures/generated/cut_zst")
        .join(SESSION)
        .join("cut_frame.yaml.zst");
    let warnings = sink();
    let mut reader = ZstdStreamDecoder.decode(
        Box::new(Cursor::new(std::fs::read(path).unwrap())),
        warnings.clone(),
    );
    let mut out = Vec::new();
    reader.read_to_end(&mut out).unwrap();
    let mut buf = [0u8; 16];
    assert_eq!(reader.read(&mut buf).unwrap(), 0);
    assert_eq!(reader.read(&mut buf).unwrap(), 0);
    assert_eq!(warnings.lock().unwrap().len(), 1);
}

#[test]
fn zstd_cut_inside_a_large_record_keeps_the_flushed_prefix() {
    let (bytes, warnings) = decode_fixture("cut_mid_large_record");
    let decoded = expected_decoded_bytes("cut_mid_large_record");
    assert_eq!(bytes.len() as u64, decoded);
    assert_eq!(
        warnings,
        vec![FormatWarning::Stream(DecodeWarning::TruncatedStream {
            decoded_bytes: decoded
        })]
    );
}

#[test]
fn zstd_cut_before_any_output_warns_with_zero_bytes() {
    let (bytes, warnings) = decode_fixture("last_only_cut");
    assert!(bytes.is_empty());
    assert_eq!(
        warnings,
        vec![FormatWarning::Stream(DecodeWarning::TruncatedStream {
            decoded_bytes: 0
        })]
    );
}

/// Gives the first `ok_bytes` of `data`, then fails with EIO, as a dropped share or a bad disk.
struct FailingReader {
    data: Cursor<Vec<u8>>,
    ok_bytes: u64,
}

impl Read for FailingReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let left = self.ok_bytes.saturating_sub(self.data.position());
        if left == 0 {
            return Err(std::io::Error::from_raw_os_error(5));
        }
        let n = buf.len().min(left as usize);
        self.data.read(&mut buf[..n])
    }
}

fn clean_fixture_bytes() -> Vec<u8> {
    std::fs::read(
        repo()
            .join("fixtures/generated/cut_zst")
            .join(SESSION)
            .join("clean.yaml.zst"),
    )
    .unwrap()
}

#[test]
fn reader_io_error_is_an_error() {
    let warnings = sink();
    let raw = FailingReader {
        data: Cursor::new(clean_fixture_bytes()),
        ok_bytes: 100,
    };
    let mut reader = ZstdStreamDecoder.decode(Box::new(raw), warnings.clone());
    let mut out = Vec::new();
    let err = reader.read_to_end(&mut out).unwrap_err();
    assert_eq!(err.raw_os_error(), Some(5), "{err}");
    // not a damaged stream: no truncated_stream warning
    assert!(warnings.lock().unwrap().is_empty());
}

#[test]
fn early_eof_keeps_truncated_stream() {
    let mut raw = clean_fixture_bytes();
    raw.truncate(raw.len() * 7 / 10);
    let (bytes, warnings) = decode_bytes(raw);
    assert!(!bytes.is_empty());
    assert!(matches!(
        warnings.as_slice(),
        [FormatWarning::Stream(DecodeWarning::TruncatedStream { .. })]
    ));
}
