//! Binned results (M3.4): the heatmap of a Map2d or Scatter, Bar and Histogram. The frame is read
//! once and binned here, so wider bins and the counts do not run its SQL again. See
//! docs/query/bins.md.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use arrow::array::{Array, ArrayRef, AsArray, Float64Array, StringArray, UInt64Array};
use arrow::compute::cast;
use arrow::datatypes::{DataType, Field, Schema};
use arrow::record_batch::RecordBatch;
use rde_model::{
    Aggregate, Align, AlignMethod, Bin, ColumnType, Encoding, FieldRef, Interval, QueryRequest,
    ViewKind, ViewSpec,
};

use crate::fields::ResolvedField;
use crate::frame::{Frame, build_frame};
use crate::points::{
    check_number, column, int64, null_stamp_rows, numbers, split_labels, unmatched,
};
use crate::result::{query_batch, result_metadata};
use crate::run::{effective_window, kind_name};
use crate::session::Ctx;
use crate::{QueryError, intervals, meta};

/// Split values shown on their own; the rest is one group, [`OTHER`].
const MAX_SPLITS: usize = 15;
/// The reserved split value of the groups beyond [`MAX_SPLITS`].
const OTHER: &str = "__other__";
/// From here on a float cannot count bins one by one.
const MAX_BIN_NUMBER: f64 = (1u64 << 53) as f64;
/// Bins an axis without a width aims at.
const AUTO_BINS: f64 = 20.0;

fn invalid<T>(message: impl Into<String>) -> Result<T, QueryError> {
    Err(QueryError::InvalidRequest(message.into()))
}

/// The bins of `req` with the keep set `keep` (None: no Only/Exclude condition).
pub(crate) fn bins(
    ctx: &Ctx,
    req: &QueryRequest,
    keep: Option<&[Interval]>,
) -> Result<RecordBatch, QueryError> {
    let window = effective_window(req)?;
    let keep = keep.map(|k| intervals::normalize(k.to_vec()));
    let spec = cleaned(&req.view)?;
    let e = &spec.encodings;
    let Some(x) = &e.x else {
        return invalid("x_required");
    };
    let flat = matches!(spec.kind, ViewKind::Bar | ViewKind::Histogram);
    let y = if flat { None } else { e.y.first() };
    // The values in the cells: one series per Y of a bar, else the color. None counts samples.
    let values: Vec<Option<&Encoding>> = if !flat {
        vec![e.color.as_ref()]
    } else if e.y.is_empty() {
        vec![None]
    } else {
        e.y.iter().map(Some).collect()
    };

    let mut samples: Vec<Sample> = Vec::new();
    let mut groups = Groups::default();
    let mut axes: Option<(Axis, Option<Axis>)> = None;
    let mut aggregates = vec![Aggregate::Count; values.len()];
    let (mut in_window, mut after_conditions) = (0u64, 0u64);
    let mut bases: Vec<String> = Vec::new();
    let mut unmatched_fields: Vec<String> = Vec::new();
    let mut null_stamps: BTreeMap<String, u64> = BTreeMap::new();
    for (frame_spec, series) in frames(&spec, x, &values) {
        let frame = open_frame(ctx, &frame_spec, window)?;
        for &s in &series {
            aggregates[s] = aggregate_of(&frame, values[s], flat)?;
        }
        let x_axis = Axis::new(ctx, &frame, x, window)?;
        let y_axis = y.map(|y| Axis::new(ctx, &frame, y, window)).transpose()?;
        let rows = query_batch(ctx, &frame.sql, HashMap::new())?;
        let n = rows.num_rows();
        let rt_ns = int64(&rows, "rt_ns")?;
        let kept: Vec<usize> = (0..n)
            .filter(|&i| {
                keep.as_ref()
                    .is_none_or(|k| intervals::contains(k, rt_ns.value(i)))
            })
            .collect();
        in_window += n as u64;
        after_conditions += kept.len() as u64;

        // A text axis needs the texts of all its samples to rank them: the first frame sets the
        // axes, and only a time axis has more than one frame.
        let (x_axis, y_axis) = axes.get_or_insert((x_axis, y_axis));
        let x_values = x_axis.read(&frame, &rows, x)?;
        let y_values = match (y_axis.as_mut(), y) {
            (Some(axis), Some(y)) => Some(axis.read(&frame, &rows, y)?),
            _ => None,
        };
        let split = split_labels(&rows, &frame, 0..n)?;
        for &s in &series {
            let count_only = aggregates[s] == Aggregate::Count;
            let value = match values[s] {
                None => vec![Some(1.0); n],
                Some(enc) => cell_values(&frame, &rows, enc, count_only)?,
            };
            for &i in &kept {
                let y = match &y_values {
                    None => Some(0.0),
                    Some(y) => y[i],
                };
                let (Some(x), Some(y), Some(value)) = (x_values[i], y, value[i]) else {
                    continue;
                };
                let group = if e.y.len() > 1 && flat {
                    groups.of(values[s].map(|v| v.field.as_str()))
                } else {
                    groups.of(split.is_valid(i).then(|| split.value(i)))
                };
                samples.push(Sample {
                    series: s as u32,
                    group,
                    x,
                    y,
                    value,
                });
            }
        }
        if !bases.contains(&frame.base_entry) {
            bases.push(frame.base_entry.clone());
        }
        unmatched_fields.extend(unmatched(&rows, &frame));
        null_stamps.extend(null_stamp_rows(ctx, &frame, window)?);
    }
    let Some((mut x_axis, mut y_axis)) = axes else {
        return invalid("x_required");
    };
    let mut raised = x_axis.settle(samples.iter().map(|s| s.x));
    if let Some(axis) = &mut y_axis {
        raised |= axis.settle(samples.iter().map(|s| s.y));
    }
    let names = groups.rank(&mut samples, e.y.len() > 1 && flat);

    let max = usize::try_from(ctx.opts.max_bins)
        .unwrap_or(usize::MAX)
        .max(1);
    let mut limit = max;
    let cells = loop {
        // Stops as soon as there are too many, so a try with far too narrow bins costs little.
        if let Some(cells) = cells(&samples, &aggregates, &x_axis, y_axis.as_ref(), limit) {
            break cells;
        }
        let x_wider = x_axis.double();
        let y_wider = y_axis.as_mut().is_some_and(Axis::double);
        if x_wider || y_wider {
            raised = true;
        } else {
            // Only named categories and splits are left, which are never merged.
            limit = usize::MAX;
        }
    };

    let base = match bases.as_slice() {
        [one] => one.as_str(),
        _ => "",
    };
    let metadata = result_metadata(
        &kind_name(spec.kind),
        base,
        in_window,
        after_conditions,
        &[
            (
                meta::UNMATCHED_SERIES,
                serde_json::json!(unmatched_fields).to_string(),
            ),
            (
                meta::NULL_STAMP_ROWS,
                serde_json::json!(null_stamps).to_string(),
            ),
            (meta::BIN_X, x_axis.width_text()),
            (
                meta::BIN_Y,
                y_axis.as_ref().map_or(String::new(), Axis::width_text),
            ),
            (meta::BINS_RAISED, raised.to_string()),
        ],
    );
    batch(&cells, &names, &x_axis, y_axis.as_ref(), metadata)
}

/// `view` with only the encodings its bins read, checked: `size` and `tooltip` (and the color of a
/// 1D kind) must not add topics or decide the base.
fn cleaned(view: &ViewSpec) -> Result<ViewSpec, QueryError> {
    let mut spec = view.clone();
    let e = &mut spec.encodings;
    e.size = None;
    e.tooltip.clear();
    match spec.kind {
        ViewKind::Bar | ViewKind::Histogram => {
            e.color = None;
            if e.x.is_none() {
                return invalid("x_required");
            }
            if spec.kind == ViewKind::Histogram && !e.y.is_empty() {
                return invalid("histogram_takes_no_y");
            }
            if e.y.len() > 1 && e.split.is_some() {
                return invalid("split_with_several_y");
            }
        }
        _ => {
            e.y.truncate(1);
            if e.x.is_none() || e.y.is_empty() {
                return invalid("x_and_y_required");
            }
        }
    }
    Ok(spec)
}

/// The frames to read, each with the series (indexes of `values`) it holds: one for all, except
/// for a bar over Time, where each Y keeps the times of its own topic.
fn frames(
    spec: &ViewSpec,
    x: &Encoding,
    values: &[Option<&Encoding>],
) -> Vec<(ViewSpec, Vec<usize>)> {
    if spec.kind != ViewKind::Bar || x.field != FieldRef::TIME || spec.encodings.y.is_empty() {
        return vec![(spec.clone(), (0..values.len()).collect())];
    }
    spec.encodings
        .y
        .iter()
        .enumerate()
        .map(|(i, y)| {
            let mut own = spec.clone();
            own.encodings.y = vec![y.clone()];
            if let Ok(field) = FieldRef::parse(&y.field) {
                own.align = Some(Align {
                    base: field.entry,
                    // A split of another topic is still matched as the view says.
                    ..spec.align.clone().unwrap_or(Align {
                        base: String::new(),
                        method: AlignMethod::Previous,
                        tolerance_s: None,
                    })
                });
            }
            (own, vec![i])
        })
        .collect()
}

/// The frame of the fields of X, Y and color.
fn open_frame(ctx: &Ctx, spec: &ViewSpec, window: Interval) -> Result<Frame, QueryError> {
    let e = &spec.encodings;
    let mut fields: Vec<String> = Vec::new();
    for enc in e.x.iter().chain(&e.y).chain(&e.color) {
        if enc.field != FieldRef::TIME && !fields.contains(&enc.field) {
            fields.push(enc.field.clone());
        }
    }
    let splits = e.split.as_ref().is_some_and(|s| s.field != FieldRef::TIME);
    if fields.is_empty() && !splits {
        // Time alone has no topic whose samples could be counted.
        return invalid("time_needs_a_field");
    }
    build_frame(ctx, spec, &fields, window)
}

/// The frame column of `enc`: its name and field; None for `@time`.
fn column_of<'a>(frame: &'a Frame, enc: &Encoding) -> Option<(&'a str, &'a ResolvedField)> {
    frame
        .columns
        .iter()
        .find(|c| c.field.field == enc.field)
        .map(|c| (c.name.as_str(), &c.field))
}

/// The aggregate of `enc`: its own, else the mean, but of a bar the count for what is no number.
fn aggregate_of(
    frame: &Frame,
    enc: Option<&Encoding>,
    flat: bool,
) -> Result<Aggregate, QueryError> {
    let Some(enc) = enc else {
        return Ok(Aggregate::Count);
    };
    let field = column_of(frame, enc).map(|(_, field)| field);
    let is_number = field
        .is_some_and(|f| matches!(f.ty, ColumnType::Float | ColumnType::Int | ColumnType::UInt));
    let aggregate = enc.aggregate.unwrap_or(if flat && !is_number {
        Aggregate::Count
    } else {
        Aggregate::Mean
    });
    if aggregate != Aggregate::Count
        && let Some(field) = field
    {
        check_number(field)?;
    }
    Ok(aggregate)
}

/// The value of `enc` per row; with `count_only` any value is 1, so a text can be counted.
fn cell_values(
    frame: &Frame,
    rows: &RecordBatch,
    enc: &Encoding,
    count_only: bool,
) -> Result<Vec<Option<f64>>, QueryError> {
    match column_of(frame, enc) {
        None => Ok(int64(rows, "t_ns")?
            .iter()
            .map(|t| t.map(|t| t as f64))
            .collect()),
        Some((name, field)) if count_only && check_number(field).is_err() => {
            let values = column(rows, name)?;
            Ok((0..rows.num_rows())
                .map(|i| values.is_valid(i).then_some(1.0))
                .collect())
        }
        Some((name, _)) => numbers(rows, name),
    }
}

/// One value in one cell to be.
struct Sample {
    series: u32,
    group: u32,
    x: f64,
    y: f64,
    value: f64,
}

/// The names of the split groups by index.
#[derive(Default)]
struct Groups {
    names: Vec<Option<String>>,
    index: HashMap<Option<String>, u32>,
    last: Option<u32>,
}

impl Groups {
    fn of(&mut self, name: Option<&str>) -> u32 {
        // Neighbours mostly share their group.
        if let Some(last) = self.last
            && self.names[last as usize].as_deref() == name
        {
            return last;
        }
        let name = name.map(str::to_string);
        let next = self.names.len() as u32;
        let group = *self.index.entry(name.clone()).or_insert(next);
        if group == next {
            self.names.push(name);
        }
        self.last = Some(group);
        group
    }

    /// Renumbers the groups of `samples` in the order of their names (null last) and returns the
    /// names. Unless `all` are kept, values beyond the [`MAX_SPLITS`] with most samples become
    /// [`OTHER`].
    fn rank(self, samples: &mut [Sample], all: bool) -> Vec<Option<String>> {
        let mut count = vec![0u64; self.names.len()];
        for s in samples.iter() {
            count[s.group as usize] += 1;
        }
        let mut by_count: Vec<usize> = (0..self.names.len())
            .filter(|&g| self.names[g].is_some())
            .collect();
        by_count.sort_by(|&a, &b| {
            (count[b].cmp(&count[a])).then_with(|| self.names[a].cmp(&self.names[b]))
        });
        let mut named = self.names;
        if !all {
            for &g in by_count.iter().skip(MAX_SPLITS) {
                named[g] = Some(OTHER.to_string());
            }
        }
        let mut sorted = named.clone();
        sorted.sort_by(|a, b| (a.is_none(), a).cmp(&(b.is_none(), b)));
        sorted.dedup();
        let place: Vec<u32> = named
            .iter()
            .map(|n| sorted.iter().position(|s| s == n).unwrap_or(0) as u32)
            .collect();
        for s in samples {
            s.group = place[s.group as usize];
        }
        sorted
    }
}

/// The range of no values.
const NO_RANGE: (f64, f64) = (f64::INFINITY, f64::NEG_INFINITY);

/// How the values of an axis fall into bins. A time is held as ns since the session start, which
/// a float holds exactly.
struct Axis {
    kind: AxisKind,
    /// Bin width; None for categories, and for a number until [`Axis::settle`].
    width: Option<f64>,
    /// The smallest and the largest value, from [`Axis::settle`] on.
    range: (f64, f64),
}

enum AxisKind {
    Time {
        start_ns: i64,
    },
    Number,
    Category {
        /// An enum or a bool; else a whole number, which can have bins as well.
        named: bool,
        bool_labels: bool,
        labels: HashMap<i64, String>,
    },
    /// The distinct texts; a value is an index into them, after `settle` in sort order.
    Text {
        texts: Vec<String>,
        rank: Vec<f64>,
    },
}

impl Axis {
    fn new(ctx: &Ctx, frame: &Frame, enc: &Encoding, window: Interval) -> Result<Self, QueryError> {
        let Some((_, field)) = column_of(frame, enc) else {
            let width = match enc.bin {
                Some(Bin::TimeNs(ns)) if ns > 0 => ns as f64,
                None => nice_time_ns(window.t1_ns as f64 - window.t0_ns as f64),
                Some(bin) => return invalid(format!("not a bin of time: {bin:?}")),
            };
            return Ok(Axis {
                kind: AxisKind::Time {
                    start_ns: ctx.schema.start_ns,
                },
                width: Some(width),
                range: NO_RANGE,
            });
        };
        if field.ty != ColumnType::Text {
            check_number(field)?;
        }
        let width = match enc.bin {
            None => None,
            Some(Bin::Width(w)) if w > 0.0 && w.is_finite() && field.ty != ColumnType::Text => {
                Some(w)
            }
            Some(bin) => return invalid(format!("not a bin of {}: {bin:?}", field.field)),
        };
        let kind = match field.ty {
            ColumnType::Text => AxisKind::Text {
                texts: Vec::new(),
                rank: Vec::new(),
            },
            _ if width.is_some() || field.ty == ColumnType::Float => AxisKind::Number,
            _ => AxisKind::Category {
                named: matches!(field.ty, ColumnType::Enum | ColumnType::Bool),
                bool_labels: field.ty == ColumnType::Bool,
                labels: field
                    .info
                    .enum_labels
                    .iter()
                    .flatten()
                    .map(|(value, label)| (*value, label.clone()))
                    .collect(),
            },
        };
        Ok(Axis {
            kind,
            width,
            range: NO_RANGE,
        })
    }

    /// The values of `enc` on this axis, one per row.
    fn read(
        &mut self,
        frame: &Frame,
        rows: &RecordBatch,
        enc: &Encoding,
    ) -> Result<Vec<Option<f64>>, QueryError> {
        match (&mut self.kind, column_of(frame, enc)) {
            (AxisKind::Time { start_ns }, _) => Ok(int64(rows, "t_ns")?
                .iter()
                .map(|t| t.map(|t| (t - *start_ns) as f64))
                .collect()),
            (AxisKind::Text { texts, .. }, Some((name, _))) => {
                let values = cast(column(rows, name)?, &DataType::Utf8)?;
                let mut index: HashMap<&str, usize> = HashMap::new();
                let out = values
                    .as_string::<i32>()
                    .iter()
                    .map(|v| {
                        v.map(|v| {
                            *index.entry(v).or_insert_with(|| {
                                texts.push(v.to_string());
                                texts.len() - 1
                            }) as f64
                        })
                    })
                    .collect();
                Ok(out)
            }
            (_, Some((name, _))) => numbers(rows, name),
            (_, None) => invalid("time_needs_a_field"),
        }
    }

    /// Fixes what depends on the values that lie in cells: the automatic width of a number and
    /// the ranks of texts. True when the width of the request was too narrow to count the bins
    /// and is now wider.
    fn settle(&mut self, values: impl Iterator<Item = f64>) -> bool {
        match &mut self.kind {
            AxisKind::Text { texts, rank } => {
                let mut used = vec![false; texts.len()];
                for v in values {
                    used[v as usize] = true;
                }
                let mut order: Vec<usize> = (0..texts.len()).filter(|&i| used[i]).collect();
                order.sort_by(|&a, &b| texts[a].cmp(&texts[b]));
                *rank = vec![0.0; texts.len()];
                for (place, &i) in order.iter().enumerate() {
                    rank[i] = place as f64;
                }
                *texts = order.iter().map(|&i| texts[i].clone()).collect();
                false
            }
            kind => {
                let (lo, hi) = values.fold(NO_RANGE, |(lo, hi), v| (lo.min(v), hi.max(v)));
                self.range = (lo, hi);
                if matches!(kind, AxisKind::Number) && self.width.is_none() {
                    self.width = Some(nice_width(hi / AUTO_BINS - lo / AUTO_BINS));
                }
                let mut raised = false;
                if let Some(w) = &mut self.width {
                    let far = lo.abs().max(hi.abs());
                    while far.is_finite() && far / *w >= MAX_BIN_NUMBER {
                        *w *= 2.0;
                        raised = true;
                    }
                }
                raised
            }
        }
    }

    /// Doubles the width, for whole numbers without one after a width of 1. False when that merges
    /// nothing: all values are in one bin or in the two beside 0, or they are named categories.
    fn double(&mut self) -> bool {
        match (&self.kind, self.width) {
            (_, Some(w)) => {
                let (lo, hi) = ((self.range.0 / w).floor(), (self.range.1 / w).floor());
                if lo == hi || (lo >= -1.0 && hi <= 0.0) {
                    return false;
                }
                self.width = Some(w * 2.0);
                true
            }
            (AxisKind::Category { named: false, .. }, None) => {
                self.kind = AxisKind::Number;
                self.width = Some(2.0);
                true
            }
            (_, None) => false,
        }
    }

    /// The bin a value lies in: its number counted from 0 (or the session start), or the category.
    fn bin(&self, v: f64) -> f64 {
        match (&self.kind, self.width) {
            (AxisKind::Text { rank, .. }, _) => rank[v as usize],
            // + 0.0: no negative zero, which would be a bin of its own.
            (_, Some(w)) => (v / w).floor() + 0.0,
            (_, None) => v + 0.0,
        }
    }

    /// The edges of a bin in the values of the result.
    fn edges(&self, bin: f64) -> (f64, f64) {
        match (&self.kind, self.width) {
            (AxisKind::Time { start_ns }, Some(w)) => {
                let edge = |k: f64| start_ns.saturating_add((k * w) as i64) as f64;
                (edge(bin), edge(bin + 1.0))
            }
            (_, Some(w)) => (bin * w, (bin + 1.0) * w),
            (_, None) => (bin, bin),
        }
    }

    /// The name of a category; None for a bin with a width.
    fn label(&self, bin: f64) -> Option<String> {
        match &self.kind {
            AxisKind::Text { texts, .. } => texts.get(bin as usize).cloned(),
            AxisKind::Category {
                bool_labels,
                labels,
                ..
            } => Some(if *bool_labels {
                (bin != 0.0).to_string()
            } else {
                let value = bin as i64;
                labels
                    .get(&value)
                    .cloned()
                    .unwrap_or_else(|| value.to_string())
            }),
            AxisKind::Time { .. } | AxisKind::Number => None,
        }
    }

    fn width_text(&self) -> String {
        self.width.map_or(String::new(), |w| w.to_string())
    }
}

/// The smallest of 1, 2, 5 times a power of ten that is not below `raw`; 1 when `raw` is not
/// above 0 (all values are equal, or there are none).
fn nice_width(raw: f64) -> f64 {
    if !(raw > 0.0 && raw.is_finite()) {
        return 1.0;
    }
    let exponent = raw.log10().floor() as i32;
    // A division gives the float nearest to 0.002, a product with 0.001 may not.
    let scaled = |m: f64| match exponent {
        e if e < 0 => m / 10f64.powi(-e),
        e => m * 10f64.powi(e),
    };
    // The tolerance: 0.1 + 0.2 over 20 bins must not give the next width.
    [1.0, 2.0, 5.0]
        .map(scaled)
        .into_iter()
        .find(|w| *w >= raw * (1.0 - 1e-9))
        .unwrap_or_else(|| scaled(10.0))
}

/// The width of the bins of Time without a bin: a 20th of the window, rounded up to a time people
/// count in. It depends on the window only, so all series and queries of a view agree.
fn nice_time_ns(window_ns: f64) -> f64 {
    const SECOND: f64 = 1e9;
    const DAY: f64 = 86_400.0;
    const STEPS_S: [f64; 18] = [
        1.0, 2.0, 5.0, 10.0, 15.0, 30.0, 60.0, 120.0, 300.0, 600.0, 900.0, 1800.0, 3600.0, 7200.0,
        10_800.0, 21_600.0, 43_200.0, DAY,
    ];
    let raw_s = window_ns / AUTO_BINS / SECOND;
    if raw_s <= 0.5 {
        return nice_width(raw_s * SECOND).max(1.0);
    }
    let seconds = STEPS_S
        .into_iter()
        .find(|s| *s >= raw_s)
        .unwrap_or_else(|| nice_width(raw_s / DAY) * DAY);
    seconds * SECOND
}

/// A cell: group, bins of X and Y, aggregate and number of values.
struct Cell {
    group: u32,
    x: f64,
    y: f64,
    value: f64,
    count: u64,
}

/// What a cell (or a field of a summary) has seen so far.
pub(crate) struct Stats {
    pub count: u64,
    sum: f64,
    min: f64,
    max: f64,
    first: f64,
    last: f64,
    /// Every value, for a median only.
    all: Vec<f64>,
}

impl Stats {
    pub(crate) fn new() -> Self {
        Stats {
            count: 0,
            sum: 0.0,
            min: f64::INFINITY,
            max: f64::NEG_INFINITY,
            first: 0.0,
            last: 0.0,
            all: Vec::new(),
        }
    }

    /// Adds the next value in time; `keep` stores it for a median.
    pub(crate) fn add(&mut self, value: f64, keep: bool) {
        if self.count == 0 {
            self.first = value;
        }
        self.count += 1;
        self.sum += value;
        self.min = self.min.min(value);
        self.max = self.max.max(value);
        self.last = value;
        if keep {
            self.all.push(value);
        }
    }

    /// The aggregate of the values, of which there must be one or more (but for a count).
    pub(crate) fn aggregate(&mut self, aggregate: Aggregate) -> f64 {
        match aggregate {
            Aggregate::Mean => self.sum / self.count as f64,
            Aggregate::Min => self.min,
            Aggregate::Max => self.max,
            Aggregate::Count => self.count as f64,
            Aggregate::Sum => self.sum,
            Aggregate::First => self.first,
            Aggregate::Last => self.last,
            Aggregate::Median => {
                // Between the two in the middle for an even count, as quantile_cont(0.5).
                self.all.sort_unstable_by(f64::total_cmp);
                let n = self.all.len();
                let (low, high) = (self.all[(n - 1) / 2], self.all[n / 2]);
                low + (high - low) / 2.0
            }
        }
    }
}

/// The cells of `samples` (in time order within a series), ordered by group, x and y; None when
/// there are more than `limit`.
fn cells(
    samples: &[Sample],
    aggregates: &[Aggregate],
    x: &Axis,
    y: Option<&Axis>,
    limit: usize,
) -> Option<Vec<Cell>> {
    let mut index: HashMap<(u32, u32, u64, u64), usize> = HashMap::new();
    let mut found: Vec<((u32, f64, f64), u32, Stats)> = Vec::new();
    let mut last: Option<((u32, u32, u64, u64), usize)> = None;
    for s in samples {
        let (bx, by) = (x.bin(s.x), y.map_or(0.0, |y| y.bin(s.y)));
        let key = (s.series, s.group, bx.to_bits(), by.to_bits());
        let at = match last {
            // Neighbours in time mostly share their cell.
            Some((k, at)) if k == key => at,
            _ => *index.entry(key).or_insert_with(|| {
                found.push(((s.group, bx, by), s.series, Stats::new()));
                found.len() - 1
            }),
        };
        if found.len() > limit {
            return None;
        }
        last = Some((key, at));
        let median = aggregates[s.series as usize] == Aggregate::Median;
        found[at].2.add(s.value, median);
    }
    found.sort_by(|(a, sa, _), (b, sb, _)| {
        (a.0.cmp(&b.0))
            .then(a.1.total_cmp(&b.1))
            .then(a.2.total_cmp(&b.2))
            .then(sa.cmp(sb))
    });
    let cells = found
        .into_iter()
        .map(|((group, x, y), series, mut stats)| Cell {
            group,
            x,
            y,
            value: stats.aggregate(aggregates[series as usize]),
            count: stats.count,
        })
        .collect();
    Some(cells)
}

fn batch(
    cells: &[Cell],
    names: &[Option<String>],
    x: &Axis,
    y: Option<&Axis>,
    metadata: HashMap<String, String>,
) -> Result<RecordBatch, QueryError> {
    let floats = |value: &dyn Fn(&Cell) -> Option<f64>| -> ArrayRef {
        Arc::new(cells.iter().map(value).collect::<Float64Array>())
    };
    let columns: Vec<ArrayRef> = vec![
        floats(&|c| Some(x.edges(c.x).0)),
        floats(&|c| Some(x.edges(c.x).1)),
        floats(&|c| y.map(|y| y.edges(c.y).0)),
        floats(&|c| y.map(|y| y.edges(c.y).1)),
        // A sum can leave the range of a float.
        floats(&|c| Some(c.value).filter(|v| v.is_finite())),
        Arc::new(UInt64Array::from_iter_values(cells.iter().map(|c| c.count))),
        Arc::new(
            cells
                .iter()
                .map(|c| names[c.group as usize].as_deref())
                .collect::<StringArray>(),
        ),
        Arc::new(
            cells
                .iter()
                .map(|c| x.label(c.x).or_else(|| y.and_then(|y| y.label(c.y))))
                .collect::<StringArray>(),
        ),
    ];
    let schema = Schema::new(vec![
        Field::new("x0", DataType::Float64, false),
        Field::new("x1", DataType::Float64, false),
        Field::new("y0", DataType::Float64, true),
        Field::new("y1", DataType::Float64, true),
        Field::new("value", DataType::Float64, true),
        Field::new("count", DataType::UInt64, false),
        Field::new("split", DataType::Utf8, true),
        Field::new("label", DataType::Utf8, true),
    ])
    .with_metadata(metadata);
    Ok(RecordBatch::try_new(Arc::new(schema), columns)?)
}
