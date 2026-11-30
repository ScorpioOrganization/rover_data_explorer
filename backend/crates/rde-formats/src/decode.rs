//! Stream decoders: plain bytes and zstd (data-formats.md "Per topic zstd while recording").
//!
//! The recorder compresses per topic while it records, so a killed session leaves an unterminated
//! zstd frame. The zstd decoder here returns everything the frames flushed before the cut, then
//! reports one `truncated_stream` warning and ends the stream instead of failing.

use std::io::{self, Read};
use std::sync::PoisonError;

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
/// On the first decoder error (unterminated frame, damaged data) it pushes
/// `FormatWarning::Stream(DecodeWarning::TruncatedStream { decoded_bytes })` to the sink once and
/// ends the stream. It never returns the error.
#[derive(Debug, Clone, Copy, Default)]
pub struct ZstdStreamDecoder;

impl StreamDecoder for ZstdStreamDecoder {
    fn accepts(&self, entry: &EntryInfo) -> bool {
        is_zstd(entry)
    }

    fn decode(&self, raw: Box<dyn Read + Send>, warnings: WarningSink) -> Box<dyn Read + Send> {
        Box::new(TolerantZstd {
            // A decoder that cannot even start (it only allocates) is reported on the first read.
            inner: Decoder::new(raw).ok(),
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

struct TolerantZstd {
    inner: Option<Decoder<'static, io::BufReader<Box<dyn Read + Send>>>>,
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
            Err(_) => {
                self.end_with_warning();
                Ok(0)
            }
        }
    }
}
