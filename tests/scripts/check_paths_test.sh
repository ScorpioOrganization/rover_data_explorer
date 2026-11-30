#!/usr/bin/env bash
# Tests for scripts/check_paths.sh.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib.sh
. "$here/lib.sh"
CHECK="$REPO_ROOT/scripts/check_paths.sh"

# add_file <repo> <relative path>: create a small file and git add it.
add_file() {
  mkdir -p "$(dirname "$1/$2")"
  echo x >"$1/$2"
  git -C "$1" add -- "$2"
}

test_colon_in_path_fails() {
  local r; r="$(make_repo)"
  add_file "$r" "fixtures/00000000000000000000_2026-03-21_23:20:39/x.yaml"
  assert_exit 1 "$CHECK" --root "$r"
  assert_contains "BAD PATH: fixtures/00000000000000000000_2026-03-21_23:20:39/x.yaml" -
}

test_underscore_name_passes() {
  local r; r="$(make_repo)"
  add_file "$r" "fixtures/00000000000000000000_2026-03-21_23_20_39/x.yaml"
  assert_exit 0 "$CHECK" --root "$r"
}

test_trailing_dot_fails() {
  local r; r="$(make_repo)"
  add_file "$r" "fixtures/name./x.yaml"
  assert_exit 1 "$CHECK" --root "$r"
  assert_contains "BAD PATH: fixtures/name./x.yaml" -
}

test_trailing_space_fails() {
  local r; r="$(make_repo)"
  add_file "$r" "fixtures/name /x.yaml"
  assert_exit 1 "$CHECK" --root "$r"
}

test_non_git_root_fails() {
  local d; d="$(mktemp -d -p "$TEST_TMP")"
  assert_exit 2 "$CHECK" --root "$d"
}

run_tests
