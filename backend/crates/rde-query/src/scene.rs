//! Scene data of the 3D view (M6.7): the pose track of the robot, its joints, and the goals and
//! planned paths around it. Coordinates are in the ROS map frame. Columns are found by the role
//! the schema gives them, never by the name of a field. Times are receive times, as in Map 2D
//! without `use_stamp`.

use std::collections::HashMap;
use std::sync::Arc;

use arrow::array::{Array, AsArray, Float64Array, Int64Array, UInt32Array};
use arrow::datatypes::{DataType, Field, Float64Type, Schema};
use arrow::record_batch::RecordBatch;
use rde_model::{
    ChildTableInfo, ColumnType, FieldInfo, FieldRef, Interval, SceneGoal, SceneOverlays, ScenePath,
    TopicInfo,
};
use rde_schema::Role;

use crate::align::aligned_frame;
use crate::fields::{ResolvedField, resolve};
use crate::points::{check_number, column, int64, numbers, thin};
use crate::result::{query_batch, topic};
use crate::session::{Ctx, ident, is_second_level};
use crate::{QueryError, SessionQuery, hold};

/// One pose of the robot.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PoseSample {
    pub t_ns: i64,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub qx: f64,
    pub qy: f64,
    pub qz: f64,
    pub qw: f64,
}

/// The orientation of a topic without one, and of a sample without a value for it.
const IDENTITY: [f64; 4] = [0.0, 0.0, 0.0, 1.0];

/// The columns of a position and, when the table has one, of its orientation.
struct Position<'a> {
    x: &'a FieldInfo,
    y: &'a FieldInfo,
    z: Option<&'a FieldInfo>,
    /// The x, y, z and w of the quaternion.
    q: Option<[&'a FieldInfo; 4]>,
}

fn is_number(f: &FieldInfo) -> bool {
    matches!(f.ty, ColumnType::Float | ColumnType::Int | ColumnType::UInt)
}

/// The position of a table: its number columns of the position roles (at least x and y).
fn position_of(fields: &[FieldInfo]) -> Option<Position<'_>> {
    let with = |role| fields.iter().find(|f| f.role == Some(role) && is_number(f));
    Some(Position {
        x: with(Role::PositionX)?,
        y: with(Role::PositionY)?,
        z: with(Role::PositionZ),
        q: quaternion_of(fields),
    })
}

/// The quaternion of a table. The semantics give the orientation role to the quaternion message,
/// which is no column, so the yaw derived from it names it too.
fn quaternion_of(fields: &[FieldInfo]) -> Option<[&FieldInfo; 4]> {
    let of = |prefix: &str| -> Option<[&FieldInfo; 4]> {
        let part = |name: &str| {
            let column = format!("{prefix}.{name}");
            fields.iter().find(|f| f.column == column && is_number(f))
        };
        Some([part("x")?, part("y")?, part("z")?, part("w")?])
    };
    let by_role = fields
        .iter()
        .filter(|f| f.role == Some(Role::Orientation))
        .find_map(|f| of(f.column.rsplit_once('.')?.0));
    by_role.or_else(|| {
        fields
            .iter()
            .filter(|f| f.derived)
            .find_map(|f| of(f.column.strip_suffix(".yaw")?))
    })
}

impl<'a> Position<'a> {
    /// x, y, z and the quaternion, those the table has.
    fn columns(&self) -> Vec<&'a FieldInfo> {
        [Some(self.x), Some(self.y), self.z]
            .into_iter()
            .flatten()
            .chain(self.q.into_iter().flatten())
            .collect()
    }

    /// The samples of the rows of `batch`, whose columns of [`Position::columns`] are named
    /// `c0`, `c1`, ...; None for a row without an x or a y.
    fn samples(&self, batch: &RecordBatch) -> Result<Vec<Option<PoseSample>>, QueryError> {
        let t = int64(batch, "t_ns")?;
        let values: Vec<Vec<Option<f64>>> = (0..self.columns().len())
            .map(|i| numbers(batch, &format!("c{i}")))
            .collect::<Result<_, _>>()?;
        // The order of `columns`: x, y, z when there is one, then the quaternion.
        let z = self.z.map(|_| 2);
        let rest = 2 + usize::from(self.z.is_some());
        Ok((0..batch.num_rows())
            .map(|row| {
                let q = match self.q {
                    Some(_) => {
                        let q: Vec<f64> = (rest..rest + 4).filter_map(|i| values[i][row]).collect();
                        <[f64; 4]>::try_from(q).unwrap_or(IDENTITY)
                    }
                    None => IDENTITY,
                };
                Some(PoseSample {
                    t_ns: t.value(row),
                    x: values[0][row]?,
                    y: values[1][row]?,
                    z: z.and_then(|i| values[i][row]).unwrap_or(0.0),
                    qx: q[0],
                    qy: q[1],
                    qz: q[2],
                    qw: q[3],
                })
            })
            .collect())
    }
}

fn pose_position(topic: &TopicInfo) -> Result<Position<'_>, QueryError> {
    position_of(&topic.fields)
        .ok_or_else(|| QueryError::InvalidRequest(format!("{} has no position", topic.entry)))
}

/// The latest row of the main table of `entry` at or before `t_ns` that passes `filter`, with its
/// `row`, `t_ns` and the expressions of `select`.
fn latest(
    ctx: &Ctx,
    entry: &str,
    select: &[String],
    filter: &str,
    t_ns: i64,
) -> Result<RecordBatch, QueryError> {
    let columns: String = select.iter().map(|s| format!(", {s}")).collect();
    let sql = format!(
        "SELECT \"row\", \"t_ns\"{columns} FROM {} WHERE \"t_ns\" <= {t_ns}{filter} \
         ORDER BY \"t_ns\" DESC, \"row\" DESC LIMIT 1",
        ident(entry)
    );
    query_batch(ctx, &sql, HashMap::new())
}

/// The latest pose of `topic` at or before `t_ns` that has an x and a y.
fn latest_pose(
    ctx: &Ctx,
    topic: &TopicInfo,
    position: &Position,
    t_ns: i64,
) -> Result<Option<PoseSample>, QueryError> {
    let select: Vec<String> = position
        .columns()
        .iter()
        .enumerate()
        .map(|(i, f)| format!("{} AS \"c{i}\"", ident(&f.column)))
        .collect();
    let filter: String = [position.x, position.y]
        .iter()
        .map(|f| format!(" AND isfinite(CAST({} AS DOUBLE))", ident(&f.column)))
        .collect();
    let batch = latest(ctx, &topic.entry, &select, &filter, t_ns)?;
    Ok(position.samples(&batch)?.into_iter().flatten().next())
}

/// The rows of `samples` that have a pose, each with its segment: a new one where the track must
/// break, as in the points of Map 2D, so that the hold rule still works on a thinned track. It
/// breaks where the topic was silent for longer than its hold and where a row has no x or y.
fn segments(samples: &[Option<PoseSample>], hold_ns: Option<i64>) -> Vec<(usize, u32)> {
    let mut out: Vec<(usize, u32)> = Vec::new();
    let mut segment = 0;
    let mut dropped = false;
    for (row, sample) in samples.iter().enumerate() {
        let Some(sample) = sample else {
            dropped = true;
            continue;
        };
        if let Some(previous) = out.last().and_then(|&(i, _)| samples[i]) {
            let gap = sample.t_ns.saturating_sub(previous.t_ns);
            if dropped || hold_ns.is_some_and(|hold| gap > hold) {
                segment += 1;
            }
        }
        dropped = false;
        out.push((row, segment));
    }
    out
}

fn pose_track(
    ctx: &Ctx,
    entry: &str,
    window: Interval,
    max_points: u32,
    color: Option<&FieldRef>,
) -> Result<RecordBatch, QueryError> {
    if max_points < 2 {
        return Err(QueryError::InvalidRequest(format!(
            "max_points {max_points}: at least 2"
        )));
    }
    let topic = topic(ctx, entry)?;
    let position = pose_position(topic)?;
    let max = usize::try_from(max_points.min(ctx.opts.max_points_2d.max(2))).unwrap_or(usize::MAX);
    let mut fields: Vec<ResolvedField> = position
        .columns()
        .iter()
        .map(|f| resolve(ctx, &f.field))
        .collect::<Result<_, _>>()?;
    let color_column = format!("c{}", fields.len());
    if let Some(color) = color {
        let field = resolve(ctx, &color.to_string())?;
        check_number(&field)?;
        if field.child && field.entry == entry {
            return Err(QueryError::InvalidRequest(format!(
                "{color}: a list in the pose message has no one value per pose"
            )));
        }
        fields.push(field);
    }
    let frame = aligned_frame(ctx, entry, &fields, None, None, window, &[])?;
    let rows = query_batch(ctx, &frame.sql, HashMap::new())?;
    let samples = position.samples(&rows)?;
    let colors = match color {
        Some(_) => numbers(&rows, &color_column)?,
        None => vec![None; rows.num_rows()],
    };
    let mut kept = segments(&samples, hold::hold_ns(&topic.timing));
    if kept.len() > max {
        // With one segment this gives at most `max` rows.
        let k = kept.len().div_ceil(max - 1);
        thin(&mut kept, k);
    }
    let picked: Vec<PoseSample> = kept.iter().filter_map(|&(i, _)| samples[i]).collect();
    let float = |value: fn(&PoseSample) -> f64| {
        Arc::new(Float64Array::from_iter_values(picked.iter().map(value)))
    };
    let mut schema = vec![Field::new("t_ns", DataType::Int64, false)];
    schema.extend(
        ["x", "y", "z", "qx", "qy", "qz", "qw"]
            .map(|name| Field::new(name, DataType::Float64, false)),
    );
    schema.push(Field::new("c", DataType::Float64, true));
    schema.push(Field::new("segment", DataType::UInt32, false));
    Ok(RecordBatch::try_new(
        Arc::new(Schema::new(schema)),
        vec![
            Arc::new(Int64Array::from_iter_values(picked.iter().map(|p| p.t_ns))),
            float(|p| p.x),
            float(|p| p.y),
            float(|p| p.z),
            float(|p| p.qx),
            float(|p| p.qy),
            float(|p| p.qz),
            float(|p| p.qw),
            Arc::new(
                kept.iter()
                    .map(|&(i, _)| colors[i])
                    .collect::<Float64Array>(),
            ),
            Arc::new(UInt32Array::from_iter_values(kept.iter().map(|&(_, s)| s))),
        ],
    )?)
}

/// Receive time of a joint message and its joints: name and position in rad (m for a prismatic
/// joint).
pub type JointsAt = (i64, Vec<(String, f64)>);

fn joints_at(ctx: &Ctx, entry: &str, t_ns: i64) -> Result<Option<JointsAt>, QueryError> {
    let topic = topic(ctx, entry)?;
    let columns = topic
        .fields
        .iter()
        .find(|f| f.role == Some(Role::JointState) && f.ty == ColumnType::TextList)
        .and_then(|names| {
            // The arrays of a JointState are next to each other and indexed alike.
            let position = match names.column.rsplit_once('.') {
                Some((parent, _)) => format!("{parent}.position"),
                None => "position".to_string(),
            };
            topic
                .fields
                .iter()
                .find(|f| f.column == position && f.ty == ColumnType::FloatList)
                .map(|position| (names, position))
        });
    let Some((names, positions)) = columns else {
        return Err(QueryError::InvalidRequest(format!(
            "{entry} has no joint states"
        )));
    };
    let select = [
        format!("{} AS \"names\"", ident(&names.column)),
        format!("{} AS \"positions\"", ident(&positions.column)),
    ];
    let batch = latest(ctx, entry, &select, "", t_ns)?;
    if batch.num_rows() == 0 {
        return Ok(None);
    }
    let time = int64(&batch, "t_ns")?.value(0);
    let names = column(&batch, "names")?.as_list::<i32>();
    let positions = column(&batch, "positions")?.as_list::<i32>();
    if !names.is_valid(0) || !positions.is_valid(0) {
        return Ok(Some((time, Vec::new())));
    }
    let (names, positions) = (names.value(0), positions.value(0));
    let joints = names
        .as_string::<i32>()
        .iter()
        .zip(positions.as_primitive::<Float64Type>().iter())
        .filter_map(|(name, position)| {
            Some((name?.to_string(), position.filter(|p| p.is_finite())?))
        })
        .collect();
    Ok(Some((time, joints)))
}

/// The child tables of `topic` that hold positions: the poses of a nav_msgs/Path.
fn path_tables(topic: &TopicInfo) -> impl Iterator<Item = (&ChildTableInfo, Position<'_>)> {
    topic
        .children
        .iter()
        .filter(|c| !is_second_level(&c.field))
        .filter_map(|c| Some((c, position_of(&c.fields)?)))
}

/// Receive time and points of one message with a list of positions.
pub type PathPoints = (i64, Vec<[f64; 3]>);

/// The points of the latest message of `entry` at or before `t_ns`, from the child table `child`.
fn latest_path(
    ctx: &Ctx,
    entry: &str,
    child: &ChildTableInfo,
    position: &Position,
    t_ns: i64,
) -> Result<Option<PathPoints>, QueryError> {
    let message = latest(ctx, entry, &[], "", t_ns)?;
    if message.num_rows() == 0 {
        return Ok(None);
    }
    let row = int64(&message, "row")?.value(0);
    let time = int64(&message, "t_ns")?.value(0);
    let columns = [Some(position.x), Some(position.y), position.z];
    let select: Vec<String> = columns
        .iter()
        .enumerate()
        .map(|(i, f)| match f {
            Some(f) => format!("{} AS \"c{i}\"", ident(&f.column)),
            None => format!("0.0 AS \"c{i}\""),
        })
        .collect();
    let sql = format!(
        "SELECT {} FROM {} WHERE \"parent_row\" = {row} ORDER BY \"idx\"",
        select.join(", "),
        ident(&child.table)
    );
    let batch = query_batch(ctx, &sql, HashMap::new())?;
    let [x, y, z] = [
        numbers(&batch, "c0")?,
        numbers(&batch, "c1")?,
        numbers(&batch, "c2")?,
    ];
    let points = (0..batch.num_rows())
        .filter_map(|i| Some([x[i]?, y[i]?, z[i].unwrap_or(0.0)]))
        .collect();
    Ok(Some((time, points)))
}

/// The heading of a quaternion in rad, counterclockwise from the x axis.
fn yaw(p: &PoseSample) -> f64 {
    let sin = 2.0 * (p.qw * p.qz + p.qx * p.qy);
    let cos = 1.0 - 2.0 * (p.qy * p.qy + p.qz * p.qz);
    sin.atan2(cos)
}

/// What Map 2D shows over the pose topic (`overlayCandidates`), at one time: the other topics
/// with a position whose name says goal, and the child tables of positions.
fn overlays_at(ctx: &Ctx, pose_entry: &str, t_ns: i64) -> Result<SceneOverlays, QueryError> {
    let mut out = SceneOverlays {
        goals: Vec::new(),
        paths: Vec::new(),
    };
    let mut topics: Vec<&TopicInfo> = ctx
        .schema
        .topics
        .iter()
        .filter(|t| t.entry != pose_entry)
        .collect();
    topics.sort_by(|a, b| a.entry.cmp(&b.entry));
    for topic in topics {
        if topic.entry.contains("goal")
            && let Some(position) = position_of(&topic.fields)
            && let Some(p) = latest_pose(ctx, topic, &position, t_ns)?
        {
            out.goals.push(SceneGoal {
                entry: topic.entry.clone(),
                t_ns: p.t_ns,
                x: p.x,
                y: p.y,
                z: p.z,
                yaw: yaw(&p),
            });
        }
        for (child, position) in path_tables(topic) {
            if let Some((t_ns, points)) = latest_path(ctx, &topic.entry, child, &position, t_ns)? {
                out.paths.push(ScenePath {
                    entry: topic.entry.clone(),
                    t_ns,
                    points,
                });
            }
        }
    }
    Ok(out)
}

impl SessionQuery {
    /// The poses of `entry` in the window: `t_ns`, `x`, `y`, `z`, `qx`, `qy`, `qz`, `qw`, `c`
    /// and `segment`. `c` is the value of `color` at the pose (the previous sample within its
    /// hold), null without one. `segment` counts up where the track breaks (a silence longer than
    /// the hold of the topic, or a sample without x or y). Over `max_points` (at most
    /// `max_points_2d` of the options) every k-th pose and the first and last of each segment
    /// stay, so a track with breaks can have more rows than that.
    pub fn pose_track(
        &self,
        entry: &str,
        window: Interval,
        max_points: u32,
        color: Option<&FieldRef>,
    ) -> Result<RecordBatch, QueryError> {
        pose_track(&self.ctx(), entry, window, max_points, color)
    }

    /// The latest pose of `entry` not after `t_ns`.
    pub fn pose_at(&self, entry: &str, t_ns: i64) -> Result<Option<PoseSample>, QueryError> {
        let ctx = self.ctx();
        let topic = topic(&ctx, entry)?;
        latest_pose(&ctx, topic, &pose_position(topic)?, t_ns)
    }

    /// The time and the joint positions of the latest message of `entry` not after `t_ns`.
    pub fn joints_at(&self, entry: &str, t_ns: i64) -> Result<Option<JointsAt>, QueryError> {
        joints_at(&self.ctx(), entry, t_ns)
    }

    /// The time and the points of the latest path message of `entry` not after `t_ns`.
    pub fn path_at(&self, entry: &str, t_ns: i64) -> Result<Option<PathPoints>, QueryError> {
        let ctx = self.ctx();
        let topic = topic(&ctx, entry)?;
        let Some((child, position)) = path_tables(topic).next() else {
            return Err(QueryError::InvalidRequest(format!("{entry} has no path")));
        };
        latest_path(&ctx, entry, child, &position, t_ns)
    }

    /// The goals and planned paths at `t_ns` around the pose topic `pose_entry`, sorted by entry;
    /// topics without a message yet are left out.
    pub fn overlays_at(&self, pose_entry: &str, t_ns: i64) -> Result<SceneOverlays, QueryError> {
        overlays_at(&self.ctx(), pose_entry, t_ns)
    }
}
