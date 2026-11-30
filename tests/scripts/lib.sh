#!/usr/bin/env bash
# Assert helpers shared by tests/scripts/*_test.sh. Source this file; it does not run anything.
# A test is a function named test_*; run_tests runs every one in definition order and prints
# "PASS <name>" or "FAIL <name>" (with the reason on stderr). The script exits 1 after a failure.

TESTS_FAILED=0
LAST_OUTPUT=""   # combined stdout and stderr of the last assert_exit command

# Directory of the repository the tests belong to (tests/scripts/../..).
# shellcheck disable=SC2034   # used by the scripts that source this file
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"

# assert_exit <code> <cmd...>: run the command, expect the exit code, keep its output.
# Failing asserts call "exit", not "return": they end the running test (a subshell) wherever they
# are called from, even in contexts where set -e is ignored.
assert_exit() {
  local want="$1" got
  shift
  # "&& ... ||" keeps a non zero exit of the command from tripping set -e before it is compared.
  LAST_OUTPUT="$("$@" 2>&1)" && got=0 || got=$?
  if [ "$got" -ne "$want" ]; then
    echo "expected exit $want, got $got from: $*" >&2
    echo "$LAST_OUTPUT" >&2
    exit 1
  fi
}

# assert_contains <text> <file>: the file contains the text (fixed string).
# With "-" as the file, the output of the last assert_exit is searched.
assert_contains() {
  local text="$1" file="$2"
  if [ "$file" = "-" ]; then
    if ! grep -qF -- "$text" <<<"$LAST_OUTPUT"; then
      echo "output does not contain: $text" >&2
      echo "$LAST_OUTPUT" >&2
      exit 1
    fi
  elif ! grep -qF -- "$text" "$file"; then
    echo "$file does not contain: $text" >&2
    exit 1
  fi
}

# All temp dirs of a test script live below one dir that is removed when the script exits.
TEST_TMP="$(mktemp -d)"
trap 'rm -rf "$TEST_TMP"' EXIT

# Create an empty git repository in a new temp dir and print its path.
make_repo() {
  local d
  d="$(mktemp -d -p "$TEST_TMP")"
  git -C "$d" init -q
  echo "$d"
}

# run_tests: run every function whose name starts with test_, each in a subshell.
run_tests() {
  local name rc
  for name in $(declare -F | awk '{print $3}' | grep '^test_'); do
    # Plain statement, no "if" or "||" around the subshell: bash ignores set -e inside such a
    # context, and then only the last statement of a test would decide PASS or FAIL.
    ( set -e; "$name" )
    rc=$?
    if [ "$rc" -eq 0 ]; then
      echo "PASS $name"
    else
      echo "FAIL $name"
      TESTS_FAILED=1
    fi
  done
  return "$TESTS_FAILED"
}
