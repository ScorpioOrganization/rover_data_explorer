//! `POST /api/v1/sessions/{key}/templates/{id}/bind`: a template bound to the topics of a
//! session.

use axum::Json;
use axum::extract::rejection::PathRejection;
use axum::extract::{self, State};
use rde_ingest::SessionKey;
use rde_model::{BindResult, bind_template};

use super::{blocking, sessions, templates};
use crate::error::ApiError;
use crate::principal::Principal;
use crate::state::AppState;

/// `POST /api/v1/sessions/{key}/templates/{id}/bind`: the `BindResult`. Nothing is saved; the
/// request body is ignored.
pub async fn bind(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<(String, String)>, PathRejection>,
) -> Result<Json<BindResult>, ApiError> {
    let extract::Path((key, id)) = path.map_err(|e| ApiError::bad_request(e.body_text()))?;
    let dir = state.config.templates_dir.clone();
    let schema = sessions::schema_of(state, SessionKey(key)).await?;
    blocking(move || {
        let template =
            templates::load_one(&dir, &id)?.ok_or_else(|| ApiError::template_not_found(&id))?;
        Ok(bind_template(&template, &schema)?)
    })
    .await
    .map(Json)
}
