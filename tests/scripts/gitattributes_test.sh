#!/usr/bin/env bash
# Tests for .gitattributes: fixtures are binary (no text conversion), everything else is LF.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib.sh
. "$here/lib.sh"

attr() { git -C "$REPO_ROOT" check-attr "$1" -- "$2"; }

test_fixtures_are_binary() {
  assert_exit 0 attr text fixtures/generated/x/robot_pose.yaml
  assert_contains "text: unset" -
}

# The scripts and notes next to the recordings are ordinary text.
test_golden_tools_are_text() {
  local path
  for path in fixtures/golden/tools/drive.sh fixtures/golden/README.md; do
    assert_exit 0 attr text "$path"
    assert_contains "text: set" -
    assert_exit 0 attr diff "$path"
    assert_contains "diff: set" -
  done
  assert_exit 0 attr text fixtures/golden/abc/session_v4/manifest.yaml
  assert_contains "text: unset" -
}

test_scripts_are_lf() {
  assert_exit 0 attr eol run.sh
  assert_contains "eol: lf" -
}

test_powershell_is_crlf() {
  assert_exit 0 attr eol run.ps1
  assert_contains "eol: crlf" -
}

test_wasm_is_binary() {
  assert_exit 0 attr text frontend/public/r3v/r3v_renderer_bg.wasm
  assert_contains "text: unset" -
}

run_tests
