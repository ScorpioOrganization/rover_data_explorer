//! Serving the built web UI: files by path, `index.html` for client side routes.

use std::path::Path;

use tower_http::services::{ServeDir, ServeFile};

/// Serves `dir/assets` without the `index.html` fallback: a missing file is a 404.
pub fn assets(dir: &Path) -> ServeDir {
    ServeDir::new(dir.join("assets"))
}

/// Serves `dir`; a path that is not a file there gets `index.html` (status 200), so the UI router
/// can handle URLs such as `/sessions/abc`. Paths under `/api/` never reach this service.
pub fn service(dir: &Path) -> ServeDir<ServeFile> {
    ServeDir::new(dir).fallback(ServeFile::new(dir.join("index.html")))
}
