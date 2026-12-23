#!/usr/bin/env bash
# Tests for tools/build_r3v_renderer.sh: verify mode and arguments (no Docker, no build).
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib.sh
. "$here/lib.sh"

NOTICES=(LICENSE LICENSE-APACHE NOTICE THIRD_PARTY_LICENSES)

# stub_docker <dir> <exit code>: a docker in <dir>/bin that writes every output file into the
# directory mounted at /out and exits with the code.
stub_docker() {
  mkdir -p "$1/bin" "$1/crate"
  touch "$1/crate/Cargo.toml"
  cat >"$1/bin/docker" <<STUB
#!/usr/bin/env bash
for arg in "\$@"; do
  case "\$arg" in
    *:/out) out="\${arg%:/out}" ;;
  esac
done
for name in r3v_renderer.js r3v_renderer_bg.wasm VERSION ${NOTICES[*]}; do echo new >"\$out/\$name"; done
exit $2
STUB
  chmod +x "$1/bin/docker"
}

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
  local name
  for name in "${NOTICES[@]}"; do echo "$name" >"$d/frontend/public/r3v/$name"; done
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

test_verify_fails_without_a_license_file() {
  local d name
  for name in "${NOTICES[@]}"; do
    d="$(make_tree)"
    rm "$d/frontend/public/r3v/$name"
    assert_exit 1 bash "$d/tools/build_r3v_renderer.sh" --verify
    assert_contains "$name: missing" -
  done
}

test_verify_fails_without_version() {
  local d; d="$(make_tree)"
  rm "$d/frontend/public/r3v/VERSION"
  assert_exit 1 bash "$d/tools/build_r3v_renderer.sh" --verify
  assert_contains "r3v_renderer.js: sha256 mismatch" -
}

test_failed_build_changes_no_output() {
  local d; d="$(make_tree)"
  stub_docker "$d" 1
  assert_exit 1 env PATH="$d/bin:$PATH" bash "$d/tools/build_r3v_renderer.sh" "$d/crate"
  assert_contains js "$d/frontend/public/r3v/r3v_renderer.js"
  assert_contains LICENSE "$d/frontend/public/r3v/LICENSE"
}

test_build_copies_every_output() {
  local d name; d="$(make_tree)"
  rm "$d"/frontend/public/r3v/*
  stub_docker "$d" 0
  assert_exit 0 env PATH="$d/bin:$PATH" bash "$d/tools/build_r3v_renderer.sh" "$d/crate"
  for name in r3v_renderer.js r3v_renderer_bg.wasm VERSION "${NOTICES[@]}"; do
    assert_contains new "$d/frontend/public/r3v/$name"
  done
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
