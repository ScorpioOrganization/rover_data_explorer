//! The fingerprint of a session source: changes whenever the recorded files change.

use sha2::{Digest, Sha256};

use rde_formats::{Source, SourceKind};

use crate::error::IngestError;

/// SHA-256 (hex) over the source name, kind and file listing. A directory contributes every file
/// as `<path>\t<size_bytes>\t<mtime_ns>`, sorted by path; an archive contributes its size and
/// mtime only and is never opened.
pub fn fingerprint(source: &dyn Source) -> Result<String, IngestError> {
    let info = source.info();
    let mut text = String::from("rde-fingerprint 1\n");
    text.push_str(&format!("name {}\n", info.name));
    let kind = match info.kind {
        SourceKind::Dir => "dir",
        SourceKind::TarXz => "tar_xz",
    };
    text.push_str(&format!("kind {kind}\n"));
    match info.kind {
        SourceKind::Dir => {
            let mut entries = source.entries()?;
            entries.sort_by(|a, b| a.path.cmp(&b.path));
            for entry in entries {
                text.push_str(&format!(
                    "{}\t{}\t{}\n",
                    entry.path, entry.size_bytes, entry.mtime_ns
                ));
            }
        }
        SourceKind::TarXz => {
            text.push_str(&format!("{}\t{}\n", info.size_bytes, info.mtime_ns));
        }
    }
    Ok(hex::encode(Sha256::digest(text.as_bytes())))
}
