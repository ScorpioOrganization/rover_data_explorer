#!/usr/bin/env bash
# Tests for scripts/check_prose.sh.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib.sh
. "$here/lib.sh"
CHECK="$REPO_ROOT/scripts/check_prose.sh"

# add_text <repo> <relative path> <printf format>: create the file and git add it.
add_text() {
  mkdir -p "$(dirname "$1/$2")"
  # shellcheck disable=SC2059   # the format is a literal with \x escapes on purpose
  printf "$3" >"$1/$2"
  git -C "$1" add -- "$2"
}

test_long_dash_fails() {
  local r; r="$(make_repo)"
  add_text "$r" a.md 'one \xe2\x80\x94 two\n'
  assert_exit 1 "$CHECK" --root "$r"
  assert_contains "a.md:1: EM DASH" -
}

test_en_dash_and_quotes_fail() {
  local r; r="$(make_repo)"
  add_text "$r" docs/b.md 'ok\n\xe2\x80\x93\n\xe2\x80\x98\xe2\x80\x99\n\xe2\x80\x9c\xe2\x80\x9d\n'
  assert_exit 1 "$CHECK" --root "$r"
  assert_contains "docs/b.md:2: EN DASH" -
  assert_contains "docs/b.md:3: LEFT SINGLE QUOTATION MARK" -
  assert_contains "docs/b.md:3: RIGHT SINGLE QUOTATION MARK" -
  assert_contains "docs/b.md:4: LEFT DOUBLE QUOTATION MARK" -
  assert_contains "docs/b.md:4: RIGHT DOUBLE QUOTATION MARK" -
}

test_ascii_passes() {
  local r; r="$(make_repo)"
  add_text "$r" a.md 'plain text - with a hyphen\n'
  assert_exit 0 "$CHECK" --root "$r"
}

test_degree_sign_allowed() {
  local r; r="$(make_repo)"
  add_text "$r" frontend/src/i18n/en.json '{"deg": "90\xc2\xb0"}\n'
  assert_exit 0 "$CHECK" --root "$r"
}

test_long_dash_in_i18n_schema_template_fails() {
  local r; r="$(make_repo)"
  add_text "$r" frontend/src/i18n/en.json '{"a": "x\xe2\x80\x94y"}\n'
  add_text "$r" frontend/src/i18n/en/ui.json '{"ui": "x\xe2\x80\x94y"}\n'
  add_text "$r" schemas/semantics/units.yaml 'a: x\xe2\x80\x94y\n'
  add_text "$r" templates/t.json '{"a": "x\xe2\x80\x94y"}\n'
  assert_exit 1 "$CHECK" --root "$r"
  assert_contains "frontend/src/i18n/en.json:1: EM DASH" -
  assert_contains "frontend/src/i18n/en/ui.json:1: EM DASH" -
  assert_contains "schemas/semantics/units.yaml:1: EM DASH" -
  assert_contains "templates/t.json:1: EM DASH" -
}

test_other_file_types_ignored() {
  local r; r="$(make_repo)"
  add_text "$r" src/main.rs '// a \xe2\x80\x94 b\n'
  assert_exit 0 "$CHECK" --root "$r"
}

test_non_git_root_fails() {
  local d; d="$(mktemp -d -p "$TEST_TMP")"
  assert_exit 2 "$CHECK" --root "$d"
}

run_tests
