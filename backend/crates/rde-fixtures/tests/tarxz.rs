//! Session archives: ustar headers as tar_writer.cpp writes them, inside one xz stream.

use std::io::Read;
use std::path::Path;

use rde_fixtures::write_tar_xz;

const MTIME: u64 = 1786186681;

fn unxz(path: &Path) -> Vec<u8> {
    let file = std::fs::File::open(path).unwrap();
    let mut out = Vec::new();
    xz2::read::XzDecoder::new(file)
        .read_to_end(&mut out)
        .unwrap();
    out
}

fn text_field(h: &[u8], offset: usize, len: usize) -> &[u8] {
    let field = &h[offset..offset + len];
    let end = field.iter().position(|&b| b == 0).unwrap_or(len);
    &field[..end]
}

fn octal_field(h: &[u8], offset: usize, len: usize) -> u64 {
    let text = std::str::from_utf8(text_field(h, offset, len)).unwrap();
    u64::from_str_radix(text.trim(), 8).unwrap()
}

/// Checks the fixed parts of one header and returns (name, size, typeflag).
fn check_header(h: &[u8], mode: &[u8; 8]) -> (String, u64, u8) {
    assert_eq!(&h[100..108], mode, "mode");
    assert_eq!(&h[108..116], b"0000000\0", "uid");
    assert_eq!(&h[116..124], b"0000000\0", "gid");
    assert_eq!(&h[136..148], format!("{MTIME:011o}\0").as_bytes(), "mtime");
    assert_eq!(&h[257..263], b"ustar\0", "magic");
    assert_eq!(&h[263..265], b"00", "version");
    assert_eq!(h[154], 0, "checksum NUL");
    assert_eq!(h[155], b' ', "checksum space");
    assert!(
        h[148..154].iter().all(u8::is_ascii_digit),
        "checksum digits"
    );
    let mut copy = h.to_vec();
    copy[148..156].fill(b' ');
    let sum: u64 = copy.iter().map(|&b| u64::from(b)).sum();
    assert_eq!(octal_field(h, 148, 6), sum, "checksum value");
    // uname, gname, devmajor, devminor stay empty.
    assert!(h[265..345].iter().all(|&b| b == 0));
    let prefix = String::from_utf8(text_field(h, 345, 155).to_vec()).unwrap();
    let name = String::from_utf8(text_field(h, 0, 100).to_vec()).unwrap();
    let full = if prefix.is_empty() {
        name
    } else {
        format!("{prefix}/{name}")
    };
    (full, octal_field(h, 124, 12), h[156])
}

fn make_session(root: &Path, top: &str, files: &[(&str, &[u8])]) -> std::path::PathBuf {
    let dir = root.join(top);
    std::fs::create_dir_all(&dir).unwrap();
    for (name, content) in files {
        std::fs::write(dir.join(name), content).unwrap();
    }
    dir
}

#[test]
fn tar_entries_like_the_recorder() {
    let tmp = tempfile::tempdir().unwrap();
    let top = "00000000000000000003_2026-08-08_12:58:01";
    let big = vec![b'z'; 1000];
    let files: [(&str, &[u8]); 4] = [
        ("x.yaml", b"data:\n"),
        ("x.backup.yaml", b"data:\n"),
        ("B.yaml", &big),
        ("empty.yaml", b""),
    ];
    let dir = make_session(tmp.path(), "src_dir", &files);
    let archive = tmp.path().join(format!("{top}.tar.xz"));
    write_tar_xz(&dir, &archive, top, MTIME).unwrap();
    let tar = unxz(&archive);

    assert_eq!(tar.len() % 512, 0);
    let (name, size, flag) = check_header(&tar[..512], b"0000755\0");
    assert_eq!((name.as_str(), size, flag), (&*format!("{top}/"), 0, b'5'));

    let expected = [
        ("B.yaml", 1000u64),
        ("empty.yaml", 0),
        ("x.backup.yaml", 6),
        ("x.yaml", 6),
    ];
    let mut pos = 512;
    for (file, len) in expected {
        let (name, size, flag) = check_header(&tar[pos..pos + 512], b"0000644\0");
        assert_eq!(name, format!("{top}/{file}"));
        assert_eq!((size, flag), (len, b'0'));
        pos += 512;
        let content = std::fs::read(dir.join(file)).unwrap();
        assert_eq!(&tar[pos..pos + content.len()], &content[..]);
        let padded = content.len().div_ceil(512) * 512;
        assert!(
            tar[pos + content.len()..pos + padded]
                .iter()
                .all(|&b| b == 0)
        );
        pos += padded;
    }
    // Exactly two zero blocks end the archive.
    assert_eq!(tar.len(), pos + 1024);
    assert!(tar[pos..].iter().all(|&b| b == 0));

    let mut reader = tar::Archive::new(&tar[..]);
    let paths: Vec<String> = reader
        .entries()
        .unwrap()
        .map(|e| e.unwrap().path().unwrap().to_string_lossy().into_owned())
        .collect();
    assert_eq!(paths.len(), 5);
}

#[test]
fn tar_long_path_uses_prefix_field() {
    let tmp = tempfile::tempdir().unwrap();
    let top = "00000000000000000003_2026-08-08_12:58:01"; // 40 bytes
    let file = format!("{}.yaml", "n".repeat(74)); // 79 bytes, path = 40 + 1 + 79 = 120
    let full = format!("{top}/{file}");
    assert_eq!(full.len(), 120);
    let dir = make_session(tmp.path(), top, &[(file.as_str(), b"data:\n")]);
    let archive = tmp.path().join("a.tar.xz");
    write_tar_xz(&dir, &archive, top, MTIME).unwrap();
    let tar = unxz(&archive);

    let h = &tar[512..1024];
    assert_eq!(text_field(h, 0, 100), file.as_bytes());
    assert_eq!(text_field(h, 345, 155), top.as_bytes());
    assert_eq!(check_header(h, b"0000644\0").0, full);

    let mut reader = tar::Archive::new(&tar[..]);
    let mut entries = reader.entries().unwrap();
    let first = entries.next().unwrap().unwrap();
    assert_eq!(first.path().unwrap().to_str().unwrap(), format!("{top}/"));
    let mut second = entries.next().unwrap().unwrap();
    assert_eq!(second.path().unwrap().to_str().unwrap(), full);
    let mut content = String::new();
    second.read_to_string(&mut content).unwrap();
    assert_eq!(content, "data:\n");
}

#[test]
fn tar_path_that_does_not_fit_is_an_error() {
    let tmp = tempfile::tempdir().unwrap();
    let file = "n".repeat(101);
    let dir = make_session(tmp.path(), "s", &[(file.as_str(), b"x")]);
    let archive = tmp.path().join("a.tar.xz");
    assert!(write_tar_xz(&dir, &archive, "s", MTIME).is_err());
}

#[test]
fn xz_is_one_stream_with_crc64() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = make_session(tmp.path(), "s", &[("a.yaml", b"data:\n")]);
    let archive = tmp.path().join("s.tar.xz");
    write_tar_xz(&dir, &archive, "s", MTIME).unwrap();
    let bytes = std::fs::read(&archive).unwrap();
    assert_eq!(&bytes[..6], &[0xFD, 0x37, 0x7A, 0x58, 0x5A, 0x00]);
    assert_eq!(&bytes[6..8], &[0x00, 0x04], "stream flags: CRC64");
    // Stream footer: same flags, then the magic "YZ"; nothing follows the one stream.
    let n = bytes.len();
    assert_eq!(&bytes[n - 4..n - 2], &[0x00, 0x04]);
    assert_eq!(&bytes[n - 2..], b"YZ");
    // A single stream decoder consumes the whole file.
    let mut stream = xz2::stream::Stream::new_stream_decoder(u64::MAX, 0).unwrap();
    let mut out = Vec::with_capacity(1 << 16);
    let status = stream
        .process_vec(&bytes, &mut out, xz2::stream::Action::Finish)
        .unwrap();
    assert_eq!(status, xz2::stream::Status::StreamEnd);
    assert_eq!(stream.total_in(), n as u64);
    assert_eq!(out, unxz(&archive));
}
