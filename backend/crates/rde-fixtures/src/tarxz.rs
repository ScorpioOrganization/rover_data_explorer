//! Archives of earlier sessions: `write_archive` of the recorder sources
//! and the ustar headers of the recorder sources.
//!
//! The tar stream is the recorder's byte for byte, except that mode and mtime are fixed here
//! (`0755` for the directory, `0644` for files, one mtime for all) where the recorder copies them
//! from `stat`. The xz stream uses the same settings (preset 9, not extreme, CRC64); its bytes
//! depend on the liblzma version (here the one bundled by `lzma-sys`).

use std::io::{self, Write};
use std::path::Path;

use xz2::stream::{Check, Stream};
use xz2::write::XzEncoder;

const BLOCK_SIZE: usize = 512;
const NAME_LENGTH: usize = 100;
const PREFIX_LENGTH: usize = 155;
/// Largest value of the 11 octal digits of the size and mtime fields.
const MAX_NUMBER: u64 = (1 << 33) - 1;
/// `XzSettings::level` default and `compression_level` of the recorder config.
const XZ_PRESET: u32 = 9;
const DIRECTORY_MODE: u32 = 0o755;
const FILE_MODE: u32 = 0o644;

/// Packs the flat directory `session_dir` into `archive` (created or replaced): first the
/// directory entry `<top_dir_name>/`, then every file as `<top_dir_name>/<file>` in byte order of
/// the names, then two zero blocks, all in one xz stream. Every entry gets `mtime_s`.
///
/// Fails like the recorder when an entry is not a regular file or a path does not fit ustar.
pub fn write_tar_xz(
    session_dir: &Path,
    archive: &Path,
    top_dir_name: &str,
    mtime_s: u64,
) -> io::Result<()> {
    let mut names = Vec::new();
    for entry in std::fs::read_dir(session_dir)? {
        let entry = entry?;
        let name = entry.file_name().into_string().map_err(|name| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                format!("file name is not UTF-8: {name:?}"),
            )
        })?;
        if !entry.file_type()?.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("not a regular file: {}", entry.path().display()),
            ));
        }
        names.push(name);
    }
    // Sorted so that `x.backup.yaml` sits next to its twin `x.yaml` (std::sort of the names).
    names.sort_unstable();

    let stream = Stream::new_easy_encoder(XZ_PRESET, Check::Crc64).map_err(io::Error::other)?;
    let file = std::fs::File::create(archive)?;
    let mut xz = XzEncoder::new_stream(io::BufWriter::new(file), stream);

    let base = format!("{top_dir_name}/");
    xz.write_all(&make_header(&base, 0, b'5', DIRECTORY_MODE, mtime_s)?)?;
    for name in &names {
        let content = std::fs::read(session_dir.join(name))?;
        let size = content.len() as u64;
        xz.write_all(&make_header(
            &format!("{base}{name}"),
            size,
            b'0',
            FILE_MODE,
            mtime_s,
        )?)?;
        xz.write_all(&content)?;
        xz.write_all(&vec![0u8; padding_size(size)])?;
    }
    xz.write_all(&[0u8; 2 * BLOCK_SIZE])?;
    xz.finish()?.flush()
}

/// `tar::make_header`: one ustar header block. Owner and group are 0, uname and gname empty.
fn make_header(
    path: &str,
    size: u64,
    typeflag: u8,
    mode: u32,
    mtime: u64,
) -> io::Result<[u8; BLOCK_SIZE]> {
    let (prefix, name) = split_path(path).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("name or size does not fit the tar format: {path}"),
        )
    })?;
    if size > MAX_NUMBER {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("name or size does not fit the tar format: {path}"),
        ));
    }
    let mut h = [0u8; BLOCK_SIZE];
    write_text(&mut h, 0, NAME_LENGTH, name);
    write_text(&mut h, 345, PREFIX_LENGTH, prefix);
    write_number(&mut h, 100, 8, u64::from(mode & 0o7777));
    write_number(&mut h, 108, 8, 0);
    write_number(&mut h, 116, 8, 0);
    write_number(&mut h, 124, 12, size);
    // The recorder writes 0 for an mtime that does not fit.
    write_number(&mut h, 136, 12, if mtime <= MAX_NUMBER { mtime } else { 0 });
    h[156] = typeflag;
    // "ustar" in the 6 byte magic field leaves its last byte NUL.
    write_text(&mut h, 257, 6, "ustar");
    write_text(&mut h, 263, 2, "00");
    // Computed with the checksum field read as spaces, stored as 6 digits, NUL, space.
    h[148..156].fill(b' ');
    let sum: u64 = h.iter().map(|&b| u64::from(b)).sum();
    write_octal(&mut h, 148, 6, sum);
    h[154] = 0;
    Ok(h)
}

/// `split_path`: a path longer than the name field is split at the first slash that leaves a
/// name of at most 100 bytes, which also gives the shortest prefix. `None` when it cannot be.
fn split_path(path: &str) -> Option<(&str, &str)> {
    if path.is_empty() {
        return None;
    }
    if path.len() <= NAME_LENGTH {
        return Some(("", path));
    }
    let from = path.len() - NAME_LENGTH - 1;
    let slash = from + path.as_bytes()[from..].iter().position(|&b| b == b'/')?;
    if slash == 0 || slash > PREFIX_LENGTH || slash + 1 == path.len() {
        return None;
    }
    Some((&path[..slash], &path[slash + 1..]))
}

fn write_text(h: &mut [u8], offset: usize, length: usize, value: &str) {
    let bytes = &value.as_bytes()[..value.len().min(length)];
    h[offset..offset + bytes.len()].copy_from_slice(bytes);
}

/// Octal digits with leading zeros, the field's last byte stays NUL.
fn write_number(h: &mut [u8], offset: usize, length: usize, value: u64) {
    write_octal(h, offset, length - 1, value);
}

fn write_octal(h: &mut [u8], offset: usize, digits: usize, mut value: u64) {
    for i in (0..digits).rev() {
        h[offset + i] = b'0' + (value & 7) as u8;
        value >>= 3;
    }
}

fn padding_size(size: u64) -> usize {
    ((BLOCK_SIZE as u64 - size % BLOCK_SIZE as u64) % BLOCK_SIZE as u64) as usize
}

#[cfg(test)]
mod tests {
    use super::split_path;

    #[test]
    fn split_at_the_first_slash_that_fits() {
        assert_eq!(split_path("a/b"), Some(("", "a/b")));
        assert_eq!(split_path(""), None);
        // 30 + 1 + 30 + 1 + 69 = 131 bytes: the first slash leaves a 100 byte name.
        let p = format!("{}/{}/{}", "a".repeat(30), "b".repeat(30), "c".repeat(69));
        let (prefix, name) = split_path(&p).unwrap();
        assert_eq!(prefix, "a".repeat(30));
        assert_eq!(name.len(), 100);
        // 30 + 1 + 30 + 1 + 70 = 132 bytes: only the second slash leaves a short enough name.
        let p = format!("{}/{}/{}", "a".repeat(30), "b".repeat(30), "c".repeat(70));
        let (prefix, name) = split_path(&p).unwrap();
        assert_eq!(prefix.len(), 61);
        assert_eq!(name, "c".repeat(70));
        // A name over 100 bytes without a slash, a trailing slash or an over long prefix fail.
        assert_eq!(split_path(&"n".repeat(101)), None);
        assert_eq!(split_path(&format!("{}/", "n".repeat(100))), None);
        assert_eq!(split_path(&format!("{}/x", "p".repeat(156))), None);
    }
}
