#!/usr/bin/env bash
# Tests for ./dev with RDE_DRY_RUN=1: it prints the docker command instead of running it.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib.sh
. "$here/lib.sh"
DEV="$REPO_ROOT/dev"
export RDE_DRY_RUN=1

test_cargo_runs_in_backend() {
  assert_exit 0 "$DEV" cargo test -p x
  assert_contains "run --rm" -
  assert_contains "-w /work/backend" -
  assert_contains "rust cargo test -p x" -
  assert_contains "--user $(id -u):$(id -g)" -
}

test_pnpm_runs_in_frontend() {
  assert_exit 0 "$DEV" pnpm vitest run a.test.ts
  assert_contains "-w /work/frontend" -
  assert_contains "node pnpm vitest run a.test.ts" -
}

test_node_runs_in_frontend() {
  assert_exit 0 "$DEV" node --version
  assert_contains "-w /work/frontend" -
  assert_contains "node node --version" -
}

test_rde_wraps_cargo_run() {
  assert_exit 0 "$DEV" rde sessions list
  assert_contains "-w /work/backend" -
  assert_contains "rust cargo run -q --release -p rde-cli --bin rde -- sessions list" -
}

test_rde_fixtures_wraps_cargo_run() {
  assert_exit 0 "$DEV" rde-fixtures --out x
  assert_contains "rust cargo run -q --release -p rde-fixtures -- --out x" -
}

test_bash_runs_in_work() {
  assert_exit 0 "$DEV" bash -c true
  assert_contains "-w /work " -
  assert_contains "rust bash -c true" -
}

test_data_dir_mounted_read_only() {
  assert_exit 0 env RDE_DEV_DATA=/tmp/x "$DEV" bash -c true
  assert_contains "/tmp/x:/data:ro" -
}

test_missing_workdir_created_by_caller() {
  # Fake docker on PATH: "image inspect" succeeds, anything else only records the call.
  local r bin; r="$(make_repo)"; bin="$(mktemp -d -p "$TEST_TMP")"
  printf '#!/bin/sh\nexit 0\n' >"$bin/docker"; chmod +x "$bin/docker"
  cp "$DEV" "$r/dev"
  assert_exit 0 env -u RDE_DRY_RUN PATH="$bin:$PATH" "$r/dev" cargo build
  [ -d "$r/backend" ] || { echo "backend/ was not created" >&2; exit 1; }
  [ -O "$r/backend" ] || { echo "backend/ is not owned by the caller" >&2; exit 1; }
  assert_exit 0 env -u RDE_DRY_RUN PATH="$bin:$PATH" "$r/dev" pnpm install
  [ -O "$r/frontend" ] || { echo "frontend/ is not owned by the caller" >&2; exit 1; }
}

test_relative_data_dir_rejected() {
  assert_exit 2 env RDE_DEV_DATA=relative/dir "$DEV" bash -c true
  assert_contains "RDE_DEV_DATA must be an absolute path" -
}

test_unknown_command_exits_2() {
  assert_exit 2 "$DEV" unknown
  assert_contains "usage:" -
}

test_no_arguments_exits_2() {
  assert_exit 2 "$DEV"
  assert_contains "usage:" -
}

test_worktree_mounts_git_common_dir() {
  local main wt
  main="$(make_repo)"
  wt="$(mktemp -d -p "$TEST_TMP")/wt"
  cp "$DEV" "$main/dev"
  git -C "$main" add dev
  git -C "$main" -c user.name=t -c user.email=t@t commit -q -m init
  git -C "$main" worktree add -q --detach "$wt"
  # In a normal checkout there is no extra mount.
  assert_exit 0 "$main/dev" cargo build
  if grep -qF "$main/.git:$main/.git" <<<"$LAST_OUTPUT"; then
    echo "plain checkout must not mount the git dir twice" >&2
    return 1
  fi
  # In a worktree the common git dir is mounted at the same absolute path.
  assert_exit 0 "$wt/dev" cargo build
  assert_contains "$(cd "$main" && pwd -P)/.git:$(cd "$main" && pwd -P)/.git" -
}

test_worktree_uses_own_cargo_target_dir() {
  local main wt
  main="$(make_repo)"
  wt="$(mktemp -d -p "$TEST_TMP")/wt-a"
  cp "$DEV" "$main/dev"
  git -C "$main" add dev
  git -C "$main" -c user.name=t -c user.email=t@t commit -q -m init
  git -C "$main" worktree add -q --detach "$wt"
  # A plain checkout keeps the compose default target dir.
  assert_exit 0 "$main/dev" cargo build
  if grep -qF "CARGO_TARGET_DIR=" <<<"$LAST_OUTPUT"; then
    echo "plain checkout must not override CARGO_TARGET_DIR" >&2
    return 1
  fi
  # Each worktree builds into its own directory of the shared volume.
  assert_exit 0 "$wt/dev" cargo build
  assert_contains "CARGO_TARGET_DIR=/cargo-target/worktrees/wt-a" -
}

run_tests
