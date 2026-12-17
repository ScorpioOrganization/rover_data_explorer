//! `GET /api/v1/templates`: the workspace templates of `templates_dir`, read per request.

use std::path::Path;

use axum::Json;
use axum::extract::State;
use rde_model::{Workspace, parse_workspace};

use super::blocking;
use crate::error::ApiError;
use crate::principal::Principal;
use crate::state::AppState;

/// Longest template id in bytes.
const MAX_ID_LEN: usize = 64;

/// Whether `id` is `[a-z][a-z0-9_]{0,63}`, the only names `load_one` builds a path from.
fn valid_id(id: &str) -> bool {
    id.len() <= MAX_ID_LEN
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn parse_file(file: &Path) -> Result<Workspace, String> {
    let text = std::fs::read_to_string(file).map_err(|e| e.to_string())?;
    parse_workspace(&text).map_err(|e| e.to_string())
}

/// The template `<dir>/<id>.json`. `None` for an id that is no template id, a missing file and a
/// file that does not parse (with the log warning of `load`). Blocking.
pub(crate) fn load_one(dir: &Path, id: &str) -> Result<Option<Workspace>, ApiError> {
    if !valid_id(id) {
        return Ok(None);
    }
    let file = dir.join(format!("{id}.json"));
    if !file.is_file() {
        return Ok(None);
    }
    match parse_file(&file) {
        Ok(workspace) => Ok(Some(workspace)),
        Err(e) => {
            tracing::warn!("template {} left out: {e}", file.display());
            Ok(None)
        }
    }
}

/// The `*.json` files of `dir` that parse as workspaces, sorted by file name. A file that does
/// not parse is left out with a log warning; a missing dir has none.
fn load(dir: &Path) -> Result<Vec<Workspace>, ApiError> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => {
            return Err(ApiError::internal(format!(
                "cannot list the templates in {}: {e}",
                dir.display()
            )));
        }
    };
    let mut files: Vec<_> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json") && path.is_file())
        .collect();
    files.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
    let mut templates = Vec::with_capacity(files.len());
    for file in files {
        match parse_file(&file) {
            Ok(workspace) => templates.push(workspace),
            Err(e) => tracing::warn!("template {} left out: {e}", file.display()),
        }
    }
    Ok(templates)
}

/// `GET /api/v1/templates`: `[Workspace]`.
pub async fn list(
    _principal: Principal,
    State(state): State<AppState>,
) -> Result<Json<Vec<Workspace>>, ApiError> {
    let dir = state.config.templates_dir.clone();
    blocking(move || load(&dir)).await.map(Json)
}
