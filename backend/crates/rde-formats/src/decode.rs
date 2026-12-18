//! Stream decoders: plain bytes and zstd (data-formats.md "Per topic zstd while recording").
//!
//! The recorder compresses per topic while it records, so a killed session leaves an unterminated
//! zstd frame. The zstd decoder here returns everything the frames flushed before the cut, then
//! reports one `truncated_stream` warning and ends the stream instead of failing. An I/O error of
//! the file itself (EIO, a dropped share) is not damage of the data: it is returned as an error.

use std::io::{self, Read};
use std::sync::{Arc, Mutex, PoisonError};

use zstd::stream::read::Decoder;

use crate::types::{DecodeWarning, EntryInfo, FormatWarning, StreamDecoder, WarningSink};

/// Passes the bytes through unchanged; accepts every file that does not end in `.zst`.
#[derive(Debug, Clone, Copy, Default)]
pub struct PlainDecoder;

impl StreamDecoder for PlainDecoder {
    fn accepts(&self, entry: &EntryInfo) -> bool {
        !is_zstd(entry)
    }

    fn decode(&self, raw: Box<dyn Read + Send>, _warnings: WarningSink) -> Box<dyn Read + Send> {
        raw
    }
}

/// Streaming zstd decoder over concatenated frames; accepts files ending in `.zst`.
///
/// On the first decoder error (unterminated frame, damaged data, an early end of the file) it
/// pushes `FormatWarning::Stream(DecodeWarning::TruncatedStream { decoded_bytes })` to the sink
/// once and ends the stream. An error of the underlying reader is returned as it is.
#[derive(Debug, Clone, Copy, Default)]
pub struct ZstdStreamDecoder;

impl StreamDecoder for ZstdStreamDecoder {
    fn accepts(&self, entry: &EntryInfo) -> bool {
        is_zstd(entry)
    }

    fn decode(&self, raw: Box<dyn Read + Send>, warnings: WarningSink) -> Box<dyn Read + Send> {
        let (tap, failure) = Tap::new(raw);
        Box::new(TolerantZstd {
            // A decoder that cannot even start (it only allocates) is reported on the first read.
            inner: Decoder::new(Box::new(tap) as Box<dyn Read + Send>).ok(),
            failure,
            decoded_bytes: 0,
            ended: false,
            warnings,
        })
    }
}

/// The decoder for a file: `.zst` suffix gives zstd, anything else plain.
pub fn decoder_for(entry: &EntryInfo) -> Box<dyn StreamDecoder> {
    if is_zstd(entry) {
        Box::new(ZstdStreamDecoder)
    } else {
        Box::new(PlainDecoder)
    }
}

fn is_zstd(entry: &EntryInfo) -> bool {
    entry.path.ends_with(".zst")
}

/// The raw file under a decoder; keeps the first error the file gave, so the decoder's
/// error can be told apart from the file's (the decoder may wrap or replace it).
pub(crate) struct Tap {
    inner: Box<dyn Read + Send>,
    failure: Failure,
}

/// The first error a raw file gave, shared with its `Tap`.
pub(crate) type Failure = Arc<Mutex<Option<io::Error>>>;

impl Tap {
    pub(crate) fn new(inner: Box<dyn Read + Send>) -> (Self, Failure) {
        let failure = Failure::default();
        let tap = Self {
            inner,
            failure: Arc::clone(&failure),
        };
        (tap, failure)
    }
}

/// Takes the error out of the slot.
pub(crate) fn take_failure(failure: &Failure) -> Option<io::Error> {
    failure
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
}

impl Read for Tap {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.inner.read(buf).inspect_err(|e| {
            if e.kind() != io::ErrorKind::Interrupted {
                let mut slot = self.failure.lock().unwrap_or_else(PoisonError::into_inner);
                if slot.is_none() {
                    // a copy (io::Error is not Clone), with the OS code (EIO) when there is one
                    *slot = Some(match e.raw_os_error() {
                        Some(code) => io::Error::from_raw_os_error(code),
                        None => io::Error::new(e.kind(), e.to_string()),
                    });
                }
            }
        })
    }
}

struct TolerantZstd {
    inner: Option<Decoder<'static, io::BufReader<Box<dyn Read + Send>>>>,
    /// The error of the raw file, set by `Tap`.
    failure: Failure,
    decoded_bytes: u64,
    ended: bool,
    warnings: WarningSink,
}

impl TolerantZstd {
    fn end_with_warning(&mut self) {
        self.ended = true;
        self.inner = None;
        let warning = FormatWarning::Stream(DecodeWarning::TruncatedStream {
            decoded_bytes: self.decoded_bytes,
        });
        // A poisoned sink only means another thread panicked; the list itself is still valid.
        self.warnings
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(warning);
    }
}

impl Read for TolerantZstd {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.ended || buf.is_empty() {
            return Ok(0);
        }
        let Some(inner) = self.inner.as_mut() else {
            self.end_with_warning();
            return Ok(0);
        };
        match inner.read(buf) {
            Ok(0) => {
                self.ended = true;
                Ok(0)
            }
            Ok(n) => {
                self.decoded_bytes += n as u64;
                Ok(n)
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => Err(e),
            Err(_) => {
                if let Some(error) = take_failure(&self.failure) {
                    // the file failed, not the data: the caller fails the entry
                    self.ended = true;
                    self.inner = None;
                    return Err(error);
                }
                self.end_with_warning();
                Ok(0)
            }
        }
    }
}
