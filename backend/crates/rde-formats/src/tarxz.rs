//! `.tar.xz` source (filled by M1.2). Until then `open` always fails.

use std::io::Read;
use std::path::Path;

use crate::error::FormatError;
use crate::types::{EntryInfo, Source, SourceInfo};

pub struct TarXzSource {
    info: SourceInfo,
}

impl TarXzSource {
    pub fn open(_path: &Path) -> Result<Self, FormatError> {
        Err(not_implemented())
    }
}

fn not_implemented() -> FormatError {
    FormatError::Corrupt {
        entry: String::new(),
        reason: "archives not implemented yet".into(),
    }
}

impl Source for TarXzSource {
    fn info(&self) -> &SourceInfo {
        &self.info
    }

    fn entries(&self) -> Result<Vec<EntryInfo>, FormatError> {
        Err(not_implemented())
    }

    fn open(&self, _entry: &EntryInfo) -> Result<Box<dyn Read + Send>, FormatError> {
        Err(not_implemented())
    }
}
