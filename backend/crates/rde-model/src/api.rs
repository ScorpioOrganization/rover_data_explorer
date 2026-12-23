//! Types of the HTTP API and the events WebSocket. JSON shapes: docs/api.md.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ingest_types::{CacheStatus, IngestEvent, SessionKey};

/// Something worth telling the user about a session. The UI translates
/// `sessions.warning.<code>`; `detail` is machine readable and never shown as it is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SessionWarning {
    pub code: String,
    /// Number of occurrences.
    pub count: u32,
    pub detail: String,
}

/// One row of the session list.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SessionSummary {
    pub key: SessionKey,
    pub name: String,
    pub kind: rde_formats::SourceKind,
    #[ts(type = "number")]
    pub size_bytes: u64,
    pub start_local: Option<chrono::NaiveDateTime>,
    pub status: CacheStatus,
    pub warnings: Vec<SessionWarning>,
    pub relative_path: String,
    pub duration_s: Option<f64>,
    pub formats: Vec<String>,
    pub contains_zst: Option<bool>,
    pub topic_count: Option<u32>,
    pub has_voxels: Option<bool>,
    /// The synthetic sample session of the image, not a session of the data dir.
    #[serde(default)]
    pub is_sample: bool,
}

/// `GET .../scene/joints`: the latest joint state not after the asked time.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SceneJoints {
    #[ts(type = "number")]
    pub t_ns: i64,
    /// Joint name to position, rad (m for a prismatic joint).
    pub positions: BTreeMap<String, f64>,
}

/// A goal of the 3D scene, ROS map frame.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SceneGoal {
    pub entry: String,
    #[ts(type = "number")]
    pub t_ns: i64,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    /// Heading in rad, counterclockwise from the x axis.
    pub yaw: f64,
}

/// A planned path of the 3D scene, ROS map frame.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ScenePath {
    pub entry: String,
    #[ts(type = "number")]
    pub t_ns: i64,
    pub points: Vec<[f64; 3]>,
}

/// `GET .../scene/overlays`: the latest goals and paths not after the asked time.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SceneOverlays {
    pub goals: Vec<SceneGoal>,
    pub paths: Vec<ScenePath>,
}

/// Box around a voxel map, meters in the r3v Y-up world.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct VoxelExtent {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

/// A valid stretch of a voxel history with one session and resolution, `[t0_ns, t1_ns)`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct VoxelSegment {
    #[ts(type = "number")]
    pub t0_ns: i64,
    #[ts(type = "number")]
    pub t1_ns: i64,
    /// Id of the voxelizer session, below 2^53.
    #[ts(type = "number")]
    pub session: u64,
    /// Native voxel edge in meters.
    pub resolution: f64,
}

/// Whether the voxel map can be trusted in `[t0_ns, t1_ns)`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct VoxelValidity {
    #[ts(type = "number")]
    pub t0_ns: i64,
    #[ts(type = "number")]
    pub t1_ns: i64,
    pub valid: bool,
    /// Why not (`no_initial_full`, `sequence_gap`, ...), `null` for a valid stretch.
    pub reason: Option<String>,
}

/// `GET .../voxels/{entry}/info`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct VoxelInfo {
    /// Voxel edge in meters per level of detail, of the last segment.
    pub levels: Vec<f64>,
    /// Voxels of the final map per level.
    #[ts(type = "Array<number>")]
    pub voxels_per_level: Vec<u64>,
    /// Box around the final map, all zero for an empty one.
    #[ts(inline)]
    pub extent: VoxelExtent,
    pub segments: Vec<VoxelSegment>,
    pub validity: Vec<VoxelValidity>,
}

/// `GET .../voxels/{entry}/probe`: one voxel at one time.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct VoxelProbe {
    pub present: bool,
    /// Not after the probed time, to the second.
    #[ts(type = "number | null")]
    pub first_seen_ns: Option<i64>,
    /// Native voxel edge in meters.
    pub resolution: f64,
}

/// A message of the events WebSocket.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EventMessage {
    pub session_key: SessionKey,
    pub event: IngestEvent,
}
