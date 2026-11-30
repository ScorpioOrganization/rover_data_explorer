#!/usr/bin/env bash
# Tests for .dockerignore: dependency and build directories are excluded at every depth, not only
# at the context root (frontend/node_modules would otherwise be copied over the lockfile install
# by `COPY frontend/ ./` in docker/Dockerfile).
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib.sh
. "$here/lib.sh"
FILE="$REPO_ROOT/.dockerignore"

test_node_modules_excluded_at_any_depth() { assert_contains '**/node_modules' "$FILE"; }
test_dist_excluded_at_any_depth() { assert_contains '**/dist' "$FILE"; }
test_target_excluded_at_any_depth() { assert_contains '**/target' "$FILE"; }

run_tests
