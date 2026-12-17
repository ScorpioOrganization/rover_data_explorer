//! Voxel stream entries (a field with role `VoxelStream`): the payload of every record goes to
//! `voxels/<entry>/updates.bin` exactly as recorded, the record keeps `data_offset` and
//! `data_len` in its place (the Flattener's voxel mode stores them, M1.9), and breaks of the
//! update history are reported (`voxel_history_break`, `voxel_break` events).

use std::borrow::Cow;
use std::io::{self, Write};

use rde_formats::{RawRecord, Value};
use rde_schema::{Registry, Role, Semantics};

use crate::events::{EventKind, EventRow};

/// `kind` of a VoxelMapUpdate that replaces the whole map (`FULL=1` of the message).
const KIND_FULL: u64 = 1;
/// `kind` of a VoxelMapUpdate that changes blocks (`DELTA=0` of the message).
const KIND_DELTA: u64 = 0;

/// The top level field of `full_type` that holds the voxel payload, by its semantics role.
pub(crate) fn voxel_field(
    registry: &Registry,
    semantics: &Semantics,
    entry: &str,
    full_type: &str,
) -> Option<String> {
    registry
        .get(full_type)?
        .fields
        .iter()
        .find(|f| {
            semantics.entry_field(entry, Some(full_type), &f.name).role == Some(Role::VoxelStream)
        })
        .map(|f| f.name.clone())
}

/// The bytes of a payload value as recorded: `Bytes`, a `NumList` of integers 0..=255, or an
/// empty list. `None` for anything else.
fn payload_bytes(value: &Value) -> Option<Cow<'_, [u8]>> {
    match value {
        Value::Bytes(bytes) => Some(Cow::Borrowed(bytes.as_slice())),
        Value::NumList(numbers) => numbers
            .iter()
            .map(|&n| (n.fract() == 0.0 && (0.0..=255.0).contains(&n)).then_some(n as u8))
            .collect::<Option<Vec<u8>>>()
            .map(Cow::Owned),
        Value::List(items) if items.is_empty() => Some(Cow::Borrowed(&[])),
        _ => None,
    }
}

/// Moves the payloads of a voxel entry out of its records into `out` (`updates.bin`).
pub(crate) struct VoxelSink<W: Write> {
    out: W,
    field: String,
    written: u64,
}

impl<W: Write> VoxelSink<W> {
    pub(crate) fn new(out: W, field: &str) -> Self {
        Self {
            out,
            field: field.to_string(),
            written: 0,
        }
    }

    /// Writes the payload of `record` to `out` and replaces it in the record by `data_offset`
    /// and `data_len` (UInt). A record without a payload, or with a value that is no byte list,
    /// is left as it is (its two columns stay null).
    pub(crate) fn take_payload(&mut self, record: &mut RawRecord) -> io::Result<()> {
        let Value::Map(fields) = &mut record.value else {
            return Ok(());
        };
        let Some(position) = fields.iter().position(|(name, _)| *name == self.field) else {
            return Ok(());
        };
        let Some(bytes) = payload_bytes(&fields[position].1) else {
            return Ok(());
        };
        self.out.write_all(&bytes)?;
        let offset = self.written;
        let len = bytes.len() as u64;
        drop(bytes);
        self.written += len;
        fields.remove(position);
        fields.push(("data_offset".to_string(), Value::UInt(offset)));
        fields.push(("data_len".to_string(), Value::UInt(len)));
        Ok(())
    }

    /// Bytes written to `out` so far.
    #[cfg(test)]
    pub(crate) fn written(&self) -> u64 {
        self.written
    }

    pub(crate) fn into_inner(self) -> W {
        self.out
    }
}

/// Follows `session`, `sequence` and `kind` of the kept records and notes every break of the
/// update history: a DELTA before the first FULL of a session, a sequence step other than +1
/// within a session, a new session.
#[derive(Debug, Default)]
pub(crate) struct VoxelHistory {
    last: Option<(u64, u64)>,
    full_seen: bool,
    /// Detail codes of the breaks in record order (`delta_before_full`,
    /// `sequence_gap:<a>:<b>`, `new_session`).
    pub(crate) breaks: Vec<String>,
    pub(crate) events: Vec<EventRow>,
}

fn as_u64(value: Option<&Value>) -> Option<u64> {
    match value? {
        Value::UInt(u) => Some(*u),
        Value::Int(i) => u64::try_from(*i).ok(),
        _ => None,
    }
}

impl VoxelHistory {
    pub(crate) fn observe(&mut self, entry: &str, record: &RawRecord) {
        let (Some(session), Some(sequence), Some(kind)) = (
            as_u64(record.value.get("session")),
            as_u64(record.value.get("sequence")),
            as_u64(record.value.get("kind")),
        ) else {
            return;
        };
        match self.last {
            Some((last_session, _)) if last_session != session => {
                self.add(entry, record.recv_ns, "new_session", "new_session".into());
                self.full_seen = false;
            }
            Some((_, last_sequence)) if last_sequence.checked_add(1) != Some(sequence) => {
                self.add(
                    entry,
                    record.recv_ns,
                    "sequence_gap",
                    format!("sequence_gap:{last_sequence}:{sequence}"),
                );
            }
            _ => {}
        }
        if kind == KIND_FULL {
            self.full_seen = true;
        } else if kind == KIND_DELTA && !self.full_seen {
            self.add(
                entry,
                record.recv_ns,
                "delta_before_full",
                "delta_before_full".into(),
            );
        }
        self.last = Some((session, sequence));
    }

    fn add(&mut self, entry: &str, t_ns: i64, label: &str, detail: String) {
        self.breaks.push(detail);
        self.events.push(EventRow {
            entry: entry.to_string(),
            kind: EventKind::VoxelBreak,
            field: None,
            element: None,
            t0_ns: t_ns,
            t1_ns: t_ns,
            label: label.to_string(),
            value: None,
        });
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use rde_model::Flattener;
    use rde_schema::{Resolution, ResolvedBy};

    use super::*;

    const MIB: usize = 1 << 20;

    /// Counts what is written and keeps nothing.
    #[derive(Default)]
    struct Counting {
        bytes: u64,
    }

    impl Write for Counting {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.bytes += buf.len() as u64;
            Ok(buf.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn repo() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
    }

    fn record(k: u64) -> RawRecord {
        let payload: Vec<u8> = (0..MIB).map(|i| (i as u64 + k) as u8).collect();
        RawRecord {
            recv_ns: 1_000_000_000 * i64::try_from(k).unwrap(),
            value: Value::Map(vec![
                (
                    "header".into(),
                    Value::Map(vec![
                        (
                            "stamp".into(),
                            Value::Map(vec![
                                ("sec".into(), Value::Int(i64::try_from(k).unwrap())),
                                ("nanosec".into(), Value::UInt(0)),
                            ]),
                        ),
                        ("frame_id".into(), Value::Text("map".into())),
                    ]),
                ),
                ("session".into(), Value::UInt(7)),
                ("sequence".into(), Value::UInt(k)),
                (
                    "kind".into(),
                    Value::UInt(if k == 0 { KIND_FULL } else { KIND_DELTA }),
                ),
                ("compression".into(), Value::UInt(0)),
                ("resolution".into(), Value::Float(0.02)),
                ("data".into(), Value::Bytes(payload)),
            ]),
        }
    }

    #[test]
    fn voxel_payloads_not_buffered_in_memory() {
        let registry = Registry::load(&repo().join("schemas/msgs")).unwrap();
        let semantics = Semantics::load(&repo().join("schemas/semantics")).unwrap();
        let full_type = "r3v_interfaces/VoxelMapUpdate";
        let field = voxel_field(&registry, &semantics, "voxels", full_type).unwrap();
        assert_eq!(field, "data");
        let mut flattener = Flattener::new(
            "voxels",
            Resolution {
                full_type: Some(full_type.into()),
                how: ResolvedBy::HeaderName,
            },
            &registry,
            &semantics,
        );
        let mut sink = VoxelSink::new(Counting::default(), &field);
        for k in 0..300 {
            let mut r = record(k);
            let before = sink.out_ref().bytes;
            sink.take_payload(&mut r).unwrap();
            let after = sink.out_ref().bytes;
            assert_eq!(after - before, MIB as u64, "record {k}");
            assert_eq!(r.value.get("data_len"), Some(&Value::UInt(MIB as u64)));
            assert_eq!(
                r.value.get("data_offset"),
                Some(&Value::UInt(k * MIB as u64))
            );
            assert!(r.value.get("data").is_none());
            flattener.push(&r);
            // The sink owns no payload buffer by construction: its fields are the writer, the
            // field name and a byte count, and `take_payload` hands every payload to the
            // writer before it returns (the growth check above). What stays in memory between
            // records is the Flattener's rows, which must stay below one payload.
            let held = flattener.buffered_bytes();
            assert!(held < 2 * MIB, "record {k}: {held} bytes held");
        }
        assert_eq!(sink.written(), 300 * MIB as u64);
        let out = flattener.finish();
        assert_eq!(out.tables[0].1.num_rows(), 300);
    }

    #[test]
    fn history_breaks() {
        let rec = |t: i64, session: u64, sequence: u64, kind: u64| RawRecord {
            recv_ns: t,
            value: Value::Map(vec![
                ("session".into(), Value::UInt(session)),
                ("sequence".into(), Value::UInt(sequence)),
                ("kind".into(), Value::UInt(kind)),
            ]),
        };
        let mut history = VoxelHistory::default();
        for r in [
            rec(1, 5, 0, KIND_DELTA),
            rec(2, 5, 1, KIND_FULL),
            rec(3, 5, 2, KIND_DELTA),
            rec(4, 5, 4, KIND_DELTA),
            rec(5, 6, 0, KIND_FULL),
            rec(6, 6, 1, KIND_DELTA),
        ] {
            history.observe("v", &r);
        }
        assert_eq!(
            history.breaks,
            vec!["delta_before_full", "sequence_gap:2:4", "new_session"]
        );
        let times: Vec<(i64, &str)> = history
            .events
            .iter()
            .map(|e| (e.t0_ns, e.label.as_str()))
            .collect();
        assert_eq!(
            times,
            vec![
                (1, "delta_before_full"),
                (4, "sequence_gap"),
                (5, "new_session")
            ]
        );
    }

    impl<W: Write> VoxelSink<W> {
        fn out_ref(&self) -> &W {
            &self.out
        }
    }
}
