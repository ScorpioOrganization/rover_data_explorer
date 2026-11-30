#!/usr/bin/env bash
# Tests for scripts/check_fixture_sizes.sh.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib.sh
. "$here/lib.sh"
CHECK="$REPO_ROOT/scripts/check_fixture_sizes.sh"

# make_file <repo> <relative path> <bytes>: create a file of that size and git add it.
make_file() {
  mkdir -p "$(dirname "$1/$2")"
  head -c "$3" /dev/zero >"$1/$2"
  git -C "$1" add -- "$2"
}

test_file_above_2mb_fails() {
  local r; r="$(make_repo)"
  make_file "$r" fixtures/a.bin 2000001
  assert_exit 1 "$CHECK" --root "$r"
  assert_contains "FILE TOO BIG: fixtures/a.bin (2000001 > 2000000)" -
}

test_file_of_exactly_2mb_passes() {
  local r; r="$(make_repo)"
  make_file "$r" fixtures/a.bin 2000000
  assert_exit 0 "$CHECK" --root "$r"
}

test_fixtures_total_above_20mb_fails() {
  local r i; r="$(make_repo)"
  for i in 1 2 3 4 5 6 7 8 9 10 11; do make_file "$r" "fixtures/f$i.bin" 1900000; done
  assert_exit 1 "$CHECK" --root "$r"
  assert_contains "FIXTURES TOO BIG: 20900000 > 20000000" -
}

test_allowlisted_file_passes() {
  local r; r="$(make_repo)"
  make_file "$r" frontend/public/big.glb 2500000
  mkdir -p "$r/scripts"
  printf '# comment\nfrontend/public/big.glb  # trailing comment\n' >"$r/scripts/size_allowlist.txt"
  assert_exit 0 "$CHECK" --root "$r"
}

test_allowlisted_directory_passes() {
  local r; r="$(make_repo)"
  make_file "$r" frontend/public/robot/meshes/body.glb 2500000
  mkdir -p "$r/scripts"
  printf 'frontend/public/robot/meshes/\n' >"$r/scripts/size_allowlist.txt"
  assert_exit 0 "$CHECK" --root "$r"
}

test_untracked_file_ignored() {
  local r; r="$(make_repo)"
  mkdir -p "$r/fixtures"
  head -c 2500000 /dev/zero >"$r/fixtures/untracked.bin"
  assert_exit 0 "$CHECK" --root "$r"
}

test_non_git_root_fails() {
  local d; d="$(mktemp -d -p "$TEST_TMP")"
  assert_exit 2 "$CHECK" --root "$d"
}

run_tests
