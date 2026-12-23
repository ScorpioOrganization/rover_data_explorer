//! The scene API of the 3D view (M6.7): the pose track, the joints and the overlays. Coordinates
//! are in the ROS map frame.

use axum::Json;
use axum::extract::rejection::{PathRejection, QueryRejection};
use axum::extract::{self, Query, State};
use axum::response::Response;
use rde_model::{FieldRef, Interval, SceneJoints, SceneOverlays};
use rde_query::QueryError;
use serde::Deserialize;

use super::query::{arrow_query, params};
use super::sessions::key_of;
use crate::error::ApiError;
use crate::principal::Principal;
use crate::state::AppState;

#[derive(Deserialize)]
pub struct PoseParams {
    entry: String,
    t0: i64,
    t1: i64,
    max_points: u32,
    /// A `FieldRef`.
    color: Option<String>,
}

/// `GET /api/v1/sessions/{key}/scene/pose?entry&t0&t1&max_points&color`: the pose track, as
/// Arrow.
pub async fn pose(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
    query: Result<Query<PoseParams>, QueryRejection>,
) -> Result<Response, ApiError> {
    let p = params(query)?;
    let window = Interval::new(p.t0, p.t1)?;
    arrow_query(&state, path, move |q| {
        let color = p
            .color
            .map(|c| FieldRef::parse(&c).map_err(|_| QueryError::UnknownField(c)))
            .transpose()?;
        q.pose_track(&p.entry, window, p.max_points, color.as_ref())
    })
    .await
}

#[derive(Deserialize)]
pub struct JointsParams {
    entry: String,
    t: i64,
}

/// `GET /api/v1/sessions/{key}/scene/joints?entry&t`: the latest joint state not after `t`,
/// `null` before the first one.
pub async fn joints(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
    query: Result<Query<JointsParams>, QueryRejection>,
) -> Result<Json<Option<SceneJoints>>, ApiError> {
    let p = params(query)?;
    let key = key_of(path)?;
    let pool = state.queries.get(&key).await?;
    let joints = pool.with(move |q| q.joints_at(&p.entry, p.t)).await?;
    Ok(Json(joints.map(|(t_ns, positions)| SceneJoints {
        t_ns,
        positions: positions.into_iter().collect(),
    })))
}

#[derive(Deserialize)]
pub struct OverlaysParams {
    t: i64,
    pose_entry: String,
}

/// `GET /api/v1/sessions/{key}/scene/overlays?t&pose_entry`: the latest goals and paths not after
/// `t`.
pub async fn overlays(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
    query: Result<Query<OverlaysParams>, QueryRejection>,
) -> Result<Json<SceneOverlays>, ApiError> {
    let p = params(query)?;
    let key = key_of(path)?;
    let pool = state.queries.get(&key).await?;
    let overlays = pool
        .with(move |q| q.overlays_at(&p.pose_entry, p.t))
        .await?;
    Ok(Json(overlays))
}
