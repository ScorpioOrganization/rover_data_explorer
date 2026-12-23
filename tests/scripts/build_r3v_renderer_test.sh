#!/usr/bin/env bash
# Tests for tools/build_r3v_renderer.sh: verify mode and arguments (no Docker, no build).
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib.sh
. "$here/lib.sh"

# make_tree: a copy of the script with a small fake build and its VERSION; prints its path.
make_tree() {
  local d
  d="$(mktemp -d -p "$TEST_TMP")"
  mkdir -p "$d/tools" "$d/frontend/public/r3v"
  cp "$REPO_ROOT/tools/build_r3v_renderer.sh" "$d/tools/"
  echo js >"$d/frontend/public/r3v/r3v_renderer.js"
  echo wasm >"$d/frontend/public/r3v/r3v_renderer_bg.wasm"
  {
    echo "r3v-renderer 0000000000000000000000000000000000000000"
    echo "rustc: rustc 0, wasm-pack 0.0.0"
    (cd "$d/frontend/public/r3v" && sha256sum r3v_renderer.js r3v_renderer_bg.wasm)
  } >"$d/frontend/public/r3v/VERSION"
  echo "$d"
}

test_verify_passes_for_matching_files() {
  local d; d="$(make_tree)"
  assert_exit 0 bash "$d/tools/build_r3v_renderer.sh" --verify
  assert_contains "ok: 2 files match VERSION" -
}

test_verify_fails_after_a_changed_byte() {
  local d; d="$(make_tree)"
  echo wasn >"$d/frontend/public/r3v/r3v_renderer_bg.wasm"
  assert_exit 1 bash "$d/tools/build_r3v_renderer.sh" --verify
  assert_contains "r3v_renderer_bg.wasm: sha256 mismatch" -
}

test_verify_fails_for_a_missing_file() {
  local d; d="$(make_tree)"
  rm "$d/frontend/public/r3v/r3v_renderer.js"
  assert_exit 1 bash "$d/tools/build_r3v_renderer.sh" --verify
  assert_contains "r3v_renderer.js: sha256 mismatch" -
}

test_no_source_is_a_usage_error() {
  local d; d="$(make_tree)"
  assert_exit 2 bash "$d/tools/build_r3v_renderer.sh"
  assert_contains "usage:" -
}

test_path_without_a_crate_fails() {
  local d; d="$(make_tree)"
  assert_exit 1 bash "$d/tools/build_r3v_renderer.sh" "$d/tools"
  assert_contains "no r3v-renderer crate at" -
}

run_tests
