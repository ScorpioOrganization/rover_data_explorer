//! `.tar.xz` sources: one streaming pass in archive order. Main files go to the workers as
//! 1 MiB chunks through a bounded channel per entry, backups are skipped; after the pass
//! `pick_entries` decides, and the picked backups are read in a second pass that reads only
//! those files.
//!
//! A cut or damaged archive keeps the entries completed before the damage: the entry being read
//! is dropped (and the one before it when it may hold wrong bytes) and the session gets the warning `archive_damaged` (detail: the first file not
//! read). An archive without one complete entry still fails.

use std::cell::RefCell;
use std::io::{self, Read};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use crossbeam_channel::{Receiver, Sender, bounded};
use rde_formats::{
    EntryInfo, EntryRole, FormatError, MANIFEST_FILE, Source, SourceInfo, SourceKind, TarXzSource,
    parse_manifest, pick_entries, pick_notes, read_manifest_bytes,
};

use crate::entry::{RunCtx, read_entry};
use crate::error::IngestError;
use crate::pipeline::{ArchiveDamage, Collected, Results, WorkDirs};

/// Size of the chunks an entry's bytes travel in.
const CHUNK_BYTES: usize = 1 << 20;

/// The bytes of one archive entry as the pass sends them. The end of the channel is the end of
/// the entry, also when the pass met an error in it (see `pump`).
struct ChannelReader {
    rx: Receiver<Vec<u8>>,
    chunk: Vec<u8>,
    pos: usize,
}

impl Read for ChannelReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        while self.pos == self.chunk.len() {
            match self.rx.recv() {
                Ok(chunk) => {
                    self.chunk = chunk;
                    self.pos = 0;
                }
                Err(_) => return Ok(0),
            }
        }
        let n = buf.len().min(self.chunk.len() - self.pos);
        buf[..n].copy_from_slice(&self.chunk[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

/// Reads up to `buf.len()` bytes; fewer only at the end of the input.
fn read_full(reader: &mut dyn Read, buf: &mut [u8]) -> io::Result<usize> {
    let mut filled = 0;
    while filled < buf.len() {
        match reader.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(filled)
}

/// Sends the bytes of the entry in chunks, and always reads the entry to its end: damage inside
/// it must be met here, also when the worker stopped reading early (an unreadable entry). An
/// error ends the pass; the worker only sees the end of its input and its result is dropped.
fn pump(reader: &mut dyn Read, tx: &Sender<Vec<u8>>, ctx: &RunCtx<'_>) -> Result<(), FormatError> {
    loop {
        let mut chunk = vec![0; CHUNK_BYTES];
        let n = read_full(reader, &mut chunk)?;
        if n == 0 {
            return Ok(());
        }
        chunk.truncate(n);
        if tx.send(chunk).is_err() {
            return skip(reader, ctx);
        }
        ctx.progress.poll();
    }
}

/// Reads the rest of an entry nobody wants; damage inside it is an error.
fn skip(reader: &mut dyn Read, ctx: &RunCtx<'_>) -> Result<(), FormatError> {
    let mut chunk = vec![0; CHUNK_BYTES];
    while read_full(reader, &mut chunk)? > 0 {
        ctx.progress.poll();
    }
    Ok(())
}

/// A copy of the archive source that counts the compressed bytes it reads, for the progress
/// fraction (compressed bytes read / archive size). `None` when the source is no archive file
/// (another `Source` implementation): it is then read as given and only the final fraction is
/// sent.
fn counting_source(info: &SourceInfo, bytes: Arc<AtomicU64>) -> Option<TarXzSource> {
    if info.kind != SourceKind::TarXz || !info.path.is_file() {
        return None;
    }
    let path = info.path.clone();
    Some(TarXzSource::with_opener(
        info.clone(),
        Box::new(move || {
            let file = std::fs::File::open(&path)?;
            Ok(Box::new(Counted {
                inner: file,
                bytes: Arc::clone(&bytes),
            }) as Box<dyn Read + Send>)
        }),
    ))
}

struct Counted<R> {
    inner: R,
    bytes: Arc<AtomicU64>,
}

impl<R: Read> Read for Counted<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.bytes.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
}

/// What one pass read: the results of its jobs, and the damage that ended it early.
struct PassResult {
    results: Results,
    /// The bytes of `manifest.yaml`, when the pass read all of it.
    manifest: Option<Vec<u8>>,
    damage: Option<ArchiveDamage>,
}

/// One pass over the archive: every file `wanted` accepts goes to a worker job. Damage of the
/// stream ends the pass with the entries before it; the entry it was reading is dropped (its
/// path is in `damage`, and `seen` holds only complete entries). When the stream held wrong bytes
/// and the damage shows up between two files, the file before it is dropped in the same way.
fn pass(
    source: &dyn Source,
    ctx: &RunCtx<'_>,
    pool: &rayon::ThreadPool,
    work: &WorkDirs,
    capacity: usize,
    seen: &mut Vec<EntryInfo>,
    wanted: &dyn Fn(&EntryInfo) -> bool,
) -> Result<PassResult, IngestError> {
    let results = Results::default();
    // the entry being handed out, until its bytes were all sent
    let reading: RefCell<Option<EntryInfo>> = RefCell::new(None);
    let mut manifest = None;
    let walked = pool.in_place_scope(|scope| {
        source.for_each_entry(&mut |entry, reader| {
            *reading.borrow_mut() = Some(entry.clone());
            if !wanted(entry) || results.failed() {
                // not wanted, but listed once its bytes are known to be there
                let bytes = if entry.path == MANIFEST_FILE {
                    Some(read_manifest_bytes(reader)?)
                } else {
                    None
                };
                skip(reader, ctx)?;
                manifest = bytes.or(manifest.take());
                *reading.borrow_mut() = None;
                seen.push(entry.clone());
                return Ok(());
            }
            let (tx, rx) = bounded(capacity);
            let job = entry.clone();
            let results = &results;
            scope.spawn(move |_| {
                let reader = ChannelReader {
                    rx,
                    chunk: Vec::new(),
                    pos: 0,
                };
                results.push(read_entry(&job, Box::new(reader), ctx, work.next()));
            });
            pump(reader, &tx, ctx)?;
            *reading.borrow_mut() = None;
            seen.push(entry.clone());
            Ok(())
        })
    });
    let damage = match walked {
        Ok(()) => None,
        Err(FormatError::Damaged {
            entry,
            reason,
            garbled,
        }) => {
            tracing::warn!("archive damaged at {entry}: {reason}");
            // A valid header after a file shows that the stream was right up to there. Without
            // one, wrong bytes may have started in the last file: it is not kept either.
            let cut = reading
                .into_inner()
                .or_else(|| if garbled { seen.pop() } else { None });
            if cut.as_ref().is_some_and(|info| info.path == MANIFEST_FILE) {
                manifest = None;
            }
            Some(ArchiveDamage {
                // the first file not read: the one cut, or the one after the last complete one
                detail: match (&cut, seen.last()) {
                    (Some(info), _) => info.path.clone(),
                    (None, Some(last)) => format!("after {}", last.path),
                    (None, None) => entry.clone(),
                },
                entry: cut.map(|info| (info.entry_name, info.path)),
            })
        }
        Err(e) => return Err(e.into()),
    };
    Ok(PassResult {
        results,
        manifest,
        damage,
    })
}

/// Reads an archive session: one pass, plus a second one when a backup is picked.
pub(crate) fn read_archive(
    source: &dyn Source,
    ctx: &RunCtx<'_>,
    pool: &rayon::ThreadPool,
    work: &WorkDirs,
    capacity: usize,
) -> Result<Collected, IngestError> {
    // The number of entries is known only after the pass; the archive is never listed first.
    ctx.progress.started(0, source.info().size_bytes);
    let counted = counting_source(source.info(), ctx.progress.counter());
    let reader: &dyn Source = match &counted {
        Some(counted) => counted,
        None => source,
    };

    let mut seen = Vec::new();
    let first = pass(reader, ctx, pool, work, capacity, &mut seen, &|e| {
        e.role == EntryRole::Main
    })?;
    let mut damage = first.damage;
    let dropped = |o: &crate::entry::EntryOutcome, d: &Option<ArchiveDamage>| {
        d.as_ref()
            .and_then(|d| d.entry.as_ref())
            .is_some_and(|(_, path)| *path == o.info.path)
    };
    let picked = pick_entries(&seen);
    let notes = pick_notes(&seen);
    let is_picked = |e: &EntryInfo| picked.iter().any(|p| p.path == e.path);
    // Main files that lost to their backup or to the `.zst` form are dropped here.
    let mut outcomes: Vec<_> = first
        .results
        .into_outcomes()?
        .into_iter()
        .filter(|o| is_picked(&o.info) && !dropped(o, &damage))
        .collect();

    let backups: Vec<&EntryInfo> = picked
        .iter()
        .filter(|p| p.role == EntryRole::Backup)
        .collect();
    let mut passes = 1;
    if !backups.is_empty() {
        passes = 2;
        ctx.progress.freeze();
        let mut again = Vec::new();
        let second = pass(reader, ctx, pool, work, capacity, &mut again, &|e| {
            backups.iter().any(|b| b.path == e.path)
        })?;
        let damage2 = second.damage;
        outcomes.extend(
            second
                .results
                .into_outcomes()?
                .into_iter()
                .filter(|o| !dropped(o, &damage2)),
        );
        // the same damage is met again; a new one (the file changed) is reported too
        if damage.is_none() {
            damage = damage2;
        }
    }
    tracing::info!("archive passes: {passes}");
    // An archive without one complete entry is no session: an empty cache would replace the one
    // of an earlier, good copy.
    if damage.is_some() && outcomes.is_empty() {
        return Err(IngestError::Format(FormatError::Corrupt {
            entry: source.info().name.clone(),
            reason: "no complete entry before the damage".to_string(),
        }));
    }
    outcomes.sort_by(|a, b| a.info.entry_name.cmp(&b.info.entry_name));
    Ok(Collected {
        outcomes,
        notes,
        manifest: first.manifest.as_deref().map(parse_manifest),
        damage,
    })
}
