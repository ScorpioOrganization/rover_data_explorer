//! zstd framing of compressed entries: `ZstdCompressor` and `CompressedStream` of
//! the recorder sources and
//! the recorder sources.
//!
//! The calls mirror the C++ one to one (`ZSTD_compressStream2` with `ZSTD_e_flush` or
//! `ZSTD_e_end`, checksum flag on), so the frame structure is the recorder's. The compressed bytes
//! themselves depend on the zstd library version (here the one bundled by `zstd-sys`).

use zstd::zstd_safe::{CCtx, CParameter, InBuffer, OutBuffer, zstd_sys::ZSTD_EndDirective};

/// `ZstdCompressor`: a compression context with the level and the checksum flag set.
pub(crate) struct Compressor {
    context: CCtx<'static>,
}

impl Compressor {
    pub(crate) fn new(level: i32) -> Self {
        let mut context = CCtx::create();
        context
            .set_parameter(CParameter::CompressionLevel(level))
            .expect("zstd compression level");
        context
            .set_parameter(CParameter::ChecksumFlag(true))
            .expect("zstd checksum flag");
        Self { context }
    }

    /// `ZstdCompressor::compress`: all of `input`, then flush (or end the frame) until zstd has
    /// nothing left, so nothing stays buffered.
    pub(crate) fn compress(&mut self, input: &[u8], end_frame: bool, out: &mut Vec<u8>) {
        let directive = if end_frame {
            ZSTD_EndDirective::ZSTD_e_end
        } else {
            ZSTD_EndDirective::ZSTD_e_flush
        };
        let mut chunk = vec![0u8; CCtx::out_size()];
        let mut input = InBuffer::around(input);
        loop {
            let mut output = OutBuffer::around(&mut chunk[..]);
            let remaining = self
                .context
                .compress_stream2(&mut output, &mut input, directive)
                .expect("zstd compression");
            let written = output.pos();
            out.extend_from_slice(&chunk[..written]);
            if remaining == 0 {
                break;
            }
        }
    }
}

/// One frame that is flushed (`ZSTD_e_flush`) after every chunk, as `CompressedStream::flush`
/// does after the header and after every record. With `end_frame` the frame is then ended by an
/// empty `ZSTD_e_end`, as the destructor does when the node stops cleanly; without it the frame
/// stays open, as after a crash. Empty chunks are skipped and nothing at all is written without
/// a non empty chunk, as `CompressedStream` only compresses when something is pending.
pub fn zstd_frames(chunks: &[&[u8]], level: i32, end_frame: bool) -> Vec<u8> {
    let mut compressor = Compressor::new(level);
    let mut out = Vec::new();
    let mut frame_open = false;
    for chunk in chunks.iter().filter(|c| !c.is_empty()) {
        compressor.compress(chunk, false, &mut out);
        frame_open = true;
    }
    if end_frame && frame_open {
        compressor.compress(&[], true, &mut out);
    }
    out
}

/// One complete frame written in a single `ZSTD_e_end` call, as a `last_message_only` entry is
/// written on every save. zstd then knows the size up front and stores it in the frame header.
pub fn zstd_standalone_frame(data: &[u8], level: i32) -> Vec<u8> {
    let mut out = Vec::new();
    Compressor::new(level).compress(data, true, &mut out);
    out
}
