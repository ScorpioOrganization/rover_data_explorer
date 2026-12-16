//! Derived columns (M3.2): attitude angles from a quaternion and speed from positions, appended
//! to the main table of an entry. See docs/derived-fields.md.

use std::fs::File;
use std::path::Path;
use std::sync::Arc;

use arrow::array::{Array, ArrayRef, Float64Array, Int64Array};
use arrow::datatypes::{DataType, Field, Schema};
use arrow::record_batch::RecordBatch;
use parquet::arrow::ArrowWriter;
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use rde_model::{ColumnType, FieldInfo, TopicInfo, TopicNote};
use rde_schema::{DerivedField, DerivedKind, Semantics};

use crate::error::IngestError;
use crate::parquet_out::{parquet_err, writer_properties};

/// A quaternion shorter than this has no direction; its angles are null.
const MIN_QUATERNION_NORM: f64 = 1e-6;

/// Appends one Float64 column per derived field of the topic's type to its main table at
/// `table_path` (the file is rewritten, row group by row group) and to `topic.fields`.
///
/// The column is `<from[0]>.<name>`. A column that exists already is kept: the derived field is
/// left out and the topic gets the note `derived_column_exists`. `topic.timing` must be final,
/// speed is null over a silence longer than its hold.
pub(crate) fn append_derived(
    table_path: &Path,
    topic: &mut TopicInfo,
    semantics: &Semantics,
) -> Result<(), IngestError> {
    let derived = topic
        .full_type
        .as_deref()
        .map_or(&[][..], |full_type| semantics.derived(full_type));
    if derived.is_empty() || !table_path.exists() {
        return Ok(());
    }

    let open =
        || ParquetRecordBatchReaderBuilder::try_new(File::open(table_path)?).map_err(parquet_err);
    let first = open()?;
    let schema = first.schema().clone();
    let row_group_rows: Vec<usize> = first
        .metadata()
        .row_groups()
        .iter()
        .map(|group| usize::try_from(group.num_rows()).unwrap_or(0))
        .collect();
    drop(first);

    let mut columns = Vec::new();
    for field in derived {
        match Derivation::plan(field, &schema, topic.timing.hold_s) {
            Plan::Add(column) => columns.push(column),
            Plan::Exists(column) => topic.notes.push(TopicNote {
                code: "derived_column_exists".to_string(),
                params: serde_json::json!({ "name": field.name, "column": column }),
            }),
            Plan::NoSource => tracing::warn!(
                "{}: no source columns for the derived field {}",
                topic.entry,
                field.name
            ),
        }
    }
    if columns.is_empty() {
        return Ok(());
    }

    let mut fields: Vec<Arc<Field>> = schema.fields().iter().cloned().collect();
    for column in &columns {
        fields.push(Arc::new(Field::new(&column.name, DataType::Float64, true)));
    }
    let out_schema = Arc::new(Schema::new_with_metadata(fields, schema.metadata().clone()));
    let out_path = table_path.with_extension("parquet.derived");
    let mut writer = ArrowWriter::try_new(
        File::create(&out_path)?,
        out_schema.clone(),
        Some(writer_properties()),
    )
    .map_err(parquet_err)?;
    for (group, rows) in row_group_rows.into_iter().enumerate() {
        let reader = open()?
            .with_row_groups(vec![group])
            .with_batch_size(rows.max(1))
            .build()
            .map_err(parquet_err)?;
        for batch in reader {
            let batch = batch.map_err(parquet_err)?;
            let mut arrays = batch.columns().to_vec();
            for column in &mut columns {
                arrays.push(column.compute(&batch));
            }
            let batch = RecordBatch::try_new(out_schema.clone(), arrays).map_err(parquet_err)?;
            writer.write(&batch).map_err(parquet_err)?;
        }
        writer.flush().map_err(parquet_err)?;
    }
    writer.close().map_err(parquet_err)?;
    std::fs::rename(&out_path, table_path)?;

    for column in columns {
        topic.fields.push(FieldInfo {
            field: format!("{}.{}", topic.entry, column.name),
            column: column.name,
            ty: ColumnType::Float,
            unit: column.unit,
            label: None,
            enum_labels: None,
            role: None,
            derived: true,
            min: column.min,
            max: column.max,
            null_count: column.null_count,
        });
    }
    Ok(())
}

enum Plan {
    Add(Derivation),
    /// The table has a column of this name.
    Exists(String),
    /// The table lacks a column the field is computed from.
    NoSource,
}

/// The last row with a position, for speed.
#[derive(Clone, Copy)]
struct Sample {
    t_ns: i64,
    stamp_ns: Option<i64>,
    x: f64,
    y: f64,
}

/// One derived column while the row groups of the table go by in order.
struct Derivation {
    name: String,
    unit: Option<String>,
    kind: DerivedKind,
    /// The Float64 source columns: `x, y, z, w` of a quaternion, `x, y` of a position.
    from: Vec<String>,
    hold_ns: f64,
    previous: Option<Sample>,
    min: Option<f64>,
    max: Option<f64>,
    null_count: u64,
}

impl Derivation {
    fn plan(field: &DerivedField, schema: &Schema, hold_s: f64) -> Plan {
        let Some(base) = field.from.first() else {
            return Plan::NoSource;
        };
        let name = format!("{base}.{}", field.name);
        if schema.column_with_name(&name).is_some() {
            return Plan::Exists(name);
        }
        let parts: &[&str] = match field.kind {
            DerivedKind::YawFromQuaternion
            | DerivedKind::PitchFromQuaternion
            | DerivedKind::RollFromQuaternion => &["x", "y", "z", "w"],
            DerivedKind::SpeedFromPosition => &["x", "y"],
        };
        let from: Vec<String> = parts.iter().map(|part| format!("{base}.{part}")).collect();
        let is_float = |column: &String| {
            schema
                .field_with_name(column)
                .is_ok_and(|f| f.data_type() == &DataType::Float64)
        };
        if !from.iter().all(is_float) {
            return Plan::NoSource;
        }
        Plan::Add(Self {
            name,
            unit: field.unit.clone(),
            kind: field.kind,
            from,
            hold_ns: hold_s * 1e9,
            previous: None,
            min: None,
            max: None,
            null_count: 0,
        })
    }

    /// The values of the column for the next rows of the table.
    fn compute(&mut self, batch: &RecordBatch) -> ArrayRef {
        let sources: Vec<Option<&Float64Array>> =
            self.from.iter().map(|name| column(batch, name)).collect();
        let t_ns = column::<Int64Array>(batch, "t_ns");
        let stamp_ns = column::<Int64Array>(batch, "stamp_ns");
        let time = |times: Option<&Int64Array>, row: usize| {
            times.filter(|a| a.is_valid(row)).map(|a| a.value(row))
        };
        let values: Float64Array = (0..batch.num_rows())
            .map(|row| {
                // Every source value of the row; none when one is null or not finite.
                let parts: Option<Vec<f64>> = sources
                    .iter()
                    .map(|source| {
                        source
                            .filter(|a| a.is_valid(row))
                            .map(|a| a.value(row))
                            .filter(|v| v.is_finite())
                    })
                    .collect();
                let value = match parts.as_deref() {
                    Some([x, y, z, w]) => angle(self.kind, *x, *y, *z, *w),
                    Some([x, y]) => time(t_ns, row).and_then(|t| {
                        self.speed(Sample {
                            t_ns: t,
                            stamp_ns: time(stamp_ns, row),
                            x: *x,
                            y: *y,
                        })
                    }),
                    _ => None,
                };
                self.observe(value);
                value
            })
            .collect();
        Arc::new(values)
    }

    /// Distance to the previous sample over the time between them; none without a previous
    /// sample, without a time step forward and over a silence longer than the hold. The times
    /// are the stamps when both samples have one, else the receive times.
    fn speed(&mut self, sample: Sample) -> Option<f64> {
        let previous = self.previous.replace(sample)?;
        let dt_ns = match (previous.stamp_ns, sample.stamp_ns) {
            (Some(a), Some(b)) => b.saturating_sub(a),
            _ => sample.t_ns.saturating_sub(previous.t_ns),
        } as f64;
        (dt_ns > 0.0 && dt_ns <= self.hold_ns)
            .then(|| (sample.x - previous.x).hypot(sample.y - previous.y) / (dt_ns / 1e9))
    }

    fn observe(&mut self, value: Option<f64>) {
        match value {
            Some(v) => {
                self.min = Some(self.min.map_or(v, |m| m.min(v)));
                self.max = Some(self.max.map_or(v, |m| m.max(v)));
            }
            None => self.null_count += 1,
        }
    }
}

fn column<'a, A: Array + 'static>(batch: &'a RecordBatch, name: &str) -> Option<&'a A> {
    batch.column_by_name(name)?.as_any().downcast_ref()
}

/// An angle of a quaternion (ROS convention, rotation about fixed x, y, z axes), in radians.
fn angle(kind: DerivedKind, x: f64, y: f64, z: f64, w: f64) -> Option<f64> {
    let norm = (x * x + y * y + z * z + w * w).sqrt();
    if norm < MIN_QUATERNION_NORM {
        return None;
    }
    let (x, y, z, w) = (x / norm, y / norm, z / norm, w / norm);
    match kind {
        DerivedKind::RollFromQuaternion => {
            Some((2.0 * (w * x + y * z)).atan2(1.0 - 2.0 * (x * x + y * y)))
        }
        DerivedKind::PitchFromQuaternion => Some((2.0 * (w * y - z * x)).clamp(-1.0, 1.0).asin()),
        DerivedKind::YawFromQuaternion => {
            Some((2.0 * (w * z + x * y)).atan2(1.0 - 2.0 * (y * y + z * z)))
        }
        DerivedKind::SpeedFromPosition => None,
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::fs::File;
    use std::sync::Arc;

    use arrow::array::{Array, ArrayRef, Float64Array, Int64Array};
    use arrow::record_batch::RecordBatch;
    use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
    use rde_model::{TimingClass, TopicTiming};
    use rde_schema::ResolvedBy;

    use super::*;
    use crate::cache::SessionCache;
    use crate::parquet_out::TableWriters;

    const S: i64 = 1_000_000_000;
    const YAML: &str = "types:
  test/P:
    derived:
      - { name: yaw, from: [q], kind: yaw_from_quaternion, unit: rad }
      - { name: pitch, from: [q], kind: pitch_from_quaternion, unit: rad }
      - { name: roll, from: [q], kind: roll_from_quaternion, unit: rad }
      - { name: speed, from: [p], kind: speed_from_position, unit: m/s }
";

    type Col = Vec<Option<f64>>;

    /// Writes one row group per item of `groups`, runs `append_derived` with a hold of 2.5 s and
    /// gives the topic, the Float64 columns and the number of row groups.
    fn derive(groups: Vec<Vec<(&str, ArrayRef)>>) -> (TopicInfo, BTreeMap<String, Col>, usize) {
        let tmp = tempfile::tempdir().unwrap();
        let sem_dir = tmp.path().join("semantics");
        std::fs::create_dir_all(&sem_dir).unwrap();
        std::fs::write(sem_dir.join("test.yaml"), YAML).unwrap();
        let semantics = Semantics::load(&sem_dir).unwrap();
        let cache = SessionCache {
            dir: tmp.path().join("cache"),
        };
        let mut tables = TableWriters::new(cache.clone());
        for group in groups {
            let batch = RecordBatch::try_from_iter_with_nullable(
                group.into_iter().map(|(name, column)| (name, column, true)),
            )
            .unwrap();
            tables.write("e", &batch).unwrap();
        }
        tables.close().unwrap();
        let mut topic = TopicInfo {
            entry: "e".into(),
            full_type: Some("test/P".into()),
            short_type: None,
            resolved_by: ResolvedBy::HeaderName,
            format: String::new(),
            count: 0,
            rate_hz: None,
            first_ns: None,
            last_ns: None,
            has_stamp: true,
            timing: TopicTiming {
                class: TimingClass::Periodic {
                    median_interval_s: 1.0,
                },
                hold_s: 2.5,
                decided_by: "data".into(),
            },
            fields: Vec::new(),
            children: Vec::new(),
            notes: Vec::new(),
        };
        let path = cache.table_path("e");
        append_derived(&path, &mut topic, &semantics).unwrap();

        let builder = ParquetRecordBatchReaderBuilder::try_new(File::open(&path).unwrap()).unwrap();
        let row_groups = builder.metadata().num_row_groups();
        let mut columns: BTreeMap<String, Col> = BTreeMap::new();
        for batch in builder.build().unwrap() {
            let batch = batch.unwrap();
            for (field, column) in batch.schema().fields().iter().zip(batch.columns()) {
                if let Some(values) = column.as_any().downcast_ref::<Float64Array>() {
                    columns
                        .entry(field.name().clone())
                        .or_default()
                        .extend(values.iter());
                }
            }
        }
        // only the table itself is left next to it
        assert_eq!(
            std::fs::read_dir(path.parent().unwrap()).unwrap().count(),
            1
        );
        (topic, columns, row_groups)
    }

    fn f(values: &[Option<f64>]) -> ArrayRef {
        Arc::new(Float64Array::from(values.to_vec()))
    }

    fn times(values: &[Option<i64>]) -> ArrayRef {
        Arc::new(Int64Array::from(values.to_vec()))
    }

    fn positions(
        t: &[Option<i64>],
        stamp: &[Option<i64>],
        x: &[Option<f64>],
    ) -> Vec<(&'static str, ArrayRef)> {
        let zeros = vec![Some(0.0); x.len()];
        vec![
            ("t_ns", times(t)),
            ("stamp_ns", times(stamp)),
            ("p.x", f(x)),
            ("p.y", f(&zeros)),
        ]
    }

    fn quaternion(x: f64, y: f64, z: f64, w: f64) -> Vec<(&'static str, ArrayRef)> {
        vec![
            ("t_ns", times(&[Some(0)])),
            ("stamp_ns", times(&[None])),
            ("q.x", f(&[Some(x)])),
            ("q.y", f(&[Some(y)])),
            ("q.z", f(&[Some(z)])),
            ("q.w", f(&[Some(w)])),
        ]
    }

    fn assert_close(got: Option<f64>, want: f64) {
        let got = got.expect("a value");
        assert!((got - want).abs() < 1e-9, "{got} is not {want}");
    }

    #[test]
    fn angles_of_single_axis_rotations() {
        let angle = 0.6_f64;
        let (s, c) = ((angle / 2.0).sin(), (angle / 2.0).cos());
        // not normalised on purpose: the length must not matter
        let (_, roll, _) = derive(vec![quaternion(2.0 * s, 0.0, 0.0, 2.0 * c)]);
        assert_close(roll["q.roll"][0], angle);
        assert_close(roll["q.pitch"][0], 0.0);
        assert_close(roll["q.yaw"][0], 0.0);
        let (_, pitch, _) = derive(vec![quaternion(0.0, 2.0 * s, 0.0, 2.0 * c)]);
        assert_close(pitch["q.pitch"][0], angle);
        assert_close(pitch["q.roll"][0], 0.0);
        let (_, yaw, _) = derive(vec![quaternion(0.0, 0.0, -2.0 * s, 2.0 * c)]);
        assert_close(yaw["q.yaw"][0], -angle);
    }

    #[test]
    fn zero_or_not_finite_quaternion_gives_null() {
        let (topic, columns, _) = derive(vec![
            quaternion(0.0, 0.0, 0.0, 0.0),
            quaternion(0.0, f64::NAN, 0.0, 1.0),
        ]);
        for name in ["q.yaw", "q.pitch", "q.roll"] {
            assert_eq!(columns[name], [None, None], "{name}");
        }
        let yaw = topic.fields.iter().find(|x| x.column == "q.yaw").unwrap();
        assert_eq!((yaw.min, yaw.max, yaw.null_count), (None, None, 2));
    }

    #[test]
    fn speed_carries_over_row_groups_and_skips_null_positions() {
        let (_, columns, row_groups) = derive(vec![
            positions(
                &[Some(0), Some(S)],
                &[None, None],
                &[Some(0.0), None], // the null row does not reset the previous sample
            ),
            positions(
                &[Some(2 * S), Some(3 * S)],
                &[None, None],
                &[Some(4.0), Some(5.0)],
            ),
        ]);
        assert_eq!(row_groups, 2);
        assert_eq!(columns["p.speed"], [None, None, Some(2.0), Some(1.0)]);
    }

    #[test]
    fn speed_uses_stamps_only_when_both_rows_have_one() {
        let (_, columns, _) = derive(vec![positions(
            &[Some(0), Some(S), Some(2 * S), Some(2 * S), Some(S)],
            &[Some(100 * S), Some(102 * S), None, None, None],
            &[Some(0.0), Some(4.0), Some(7.0), Some(9.0), Some(10.0)],
        )]);
        // 4 m in 2 s of stamps; 3 m in 1 s of receive time; no time step; time going back
        assert_eq!(columns["p.speed"], [None, Some(2.0), Some(3.0), None, None]);
    }

    #[test]
    fn existing_column_is_kept_and_noted() {
        let mut group = positions(&[Some(0)], &[None], &[Some(0.0)]);
        group.push(("p.speed", f(&[Some(42.0)])));
        let (topic, columns, _) = derive(vec![group]);
        assert_eq!(columns["p.speed"], [Some(42.0)]);
        assert!(topic.fields.iter().all(|x| x.column != "p.speed"));
        let note = topic
            .notes
            .iter()
            .find(|n| n.code == "derived_column_exists")
            .expect("a note");
        assert_eq!(
            note.params,
            serde_json::json!({ "name": "speed", "column": "p.speed" })
        );
    }
}
