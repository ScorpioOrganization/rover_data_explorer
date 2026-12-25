#!/usr/bin/env bash
# Tests for run.sh. A stub `docker` first on PATH logs every call to $STUB_LOG and answers
# according to STUB_* variables, so nothing is started. Run: ./dev bash tests/run/run_sh_test.sh
#
# Stub variables: STUB_INFO_RC (exit code of `docker info`), STUB_IMAGE=missing (no image),
# STUB_REV (value of the image label rde.git_rev; default: HEAD of the test project),
# STUB_HEALTH (health status of the container, default healthy), STUB_HEALTH_SEQ (comma separated
# statuses, one per poll, the last repeats), STUB_RUNNING (true: container up).
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=../scripts/lib.sh
. "$here/../scripts/lib.sh"

# Stub docker: logs "CMD <args>", one "ARG <arg>" per argument and the RDE_* and GIT_REV environment.
write_stub_docker() {
  cat >"$1" <<'STUB'
#!/usr/bin/env bash
{
  echo "CMD $*"
  for a in "$@"; do echo "ARG $a"; done
  env | grep -E '^(RDE_|GIT_REV)' | sed 's/^/ENV /' || true
} >>"$STUB_LOG"
case "$1" in
  info) exit "${STUB_INFO_RC:-0}" ;;
  image)
    if [ "${STUB_IMAGE:-present}" = missing ]; then exit 1; fi
    if [ "$2" = inspect ] && [ "$3" = -f ]; then
      echo "${STUB_REV:-$(git -C "$STUB_PROJECT" rev-parse HEAD 2>/dev/null)}"
    fi
    exit 0 ;;
  inspect)
    case "$*" in
      *Health*)
        if [ -n "${STUB_HEALTH_SEQ:-}" ]; then
          # Comma separated statuses, one per call; the last one repeats.
          n="$(cat "$STUB_LOG.health" 2>/dev/null || echo 0)"
          IFS=, read -ra seq <<<"$STUB_HEALTH_SEQ"
          i=$((n < ${#seq[@]} ? n : ${#seq[@]} - 1))
          echo "${seq[$i]}"
          echo $((n + 1)) >"$STUB_LOG.health"
        else
          echo "${STUB_HEALTH:-healthy}"
        fi ;;
      *Running*) echo "${STUB_RUNNING:-false}" ;;
    esac
    exit 0 ;;
  *) exit 0 ;;
esac
STUB
  chmod +x "$1"
}

# Prints a TCP port nothing listens on.
free_port() {
  python3 -I -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'
}

# new_case: a fresh project (git repository with run.sh and one commit), a stub docker on PATH
# and the environment of a normal start. Sets T (case dir) and P (project dir).
new_case() {
  T="$(mktemp -d -p "$TEST_TMP")"
  P="$T/project"
  mkdir -p "$P" "$T/bin"
  git -C "$P" init -q
  cp "$REPO_ROOT/run.sh" "$P/run.sh"
  git -C "$P" add run.sh
  git -C "$P" -c user.name=t -c user.email=t@t commit -q -m init
  write_stub_docker "$T/bin/docker"
  export STUB_LOG="$T/docker.log" STUB_PROJECT="$P"
  : >"$STUB_LOG"
  export PATH="$T/bin:$PATH"
  export RDE_NO_BROWSER=1
  export RDE_DATA_DIR="$T/data" RDE_CACHE_DIR="$T/cache"
  mkdir -p "$RDE_DATA_DIR"
  RDE_PORT="$(free_port)"
  export RDE_PORT
  unset RDE_DRY_RUN RDE_PROFILE RDE_HEALTH_TIMEOUT RDE_HTTPS RDE_PUBLISH_ADDRESS RDE_TLS__ENABLED RDE_ALLOWED_HOSTS
}

# assert_not_contains <text> <file>: the file does not contain the text (fixed string).
assert_not_contains() {
  if grep -qF -- "$1" "$2"; then
    echo "$2 contains, but must not: $1" >&2
    cat "$2" >&2
    exit 1
  fi
}

test_docker_missing_exit_2() {
  new_case
  # A PATH with the tools run.sh needs but no docker.
  mkdir "$T/nodocker"
  for tool in id git mkdir dirname date sleep uname cat stat; do ln -s "$(command -v "$tool")" "$T/nodocker/$tool"; done
  assert_exit 2 env PATH="$T/nodocker" "$BASH" "$P/run.sh"
  assert_contains "Docker is not installed" -
}

test_daemon_down_exit_3() {
  new_case
  export STUB_INFO_RC=1
  assert_exit 3 "$P/run.sh"
  assert_contains "Docker is installed but not running" -
  assert_not_contains " up " "$STUB_LOG"
}

test_port_busy_exit_4() {
  new_case
  local ready="$T/port" pid
  # A listener on the chosen port, as another program would hold it.
  python3 -I -c '
import socket, sys, time
s = socket.socket()
s.bind(("127.0.0.1", 0))
s.listen(1)
open(sys.argv[1], "w").write(str(s.getsockname()[1]))
time.sleep(60)
' "$ready" &
  pid=$!
  for _ in $(seq 50); do [ -s "$ready" ] && break; sleep 0.1; done
  RDE_PORT="$(cat "$ready")"
  export RDE_PORT
  local rc=0
  assert_exit 4 "$P/run.sh" || rc=$?
  kill "$pid" 2>/dev/null || true
  [ "$rc" -eq 0 ] || exit "$rc"
  assert_contains "Port $RDE_PORT is already in use; set RDE_PORT" -
  assert_not_contains " up " "$STUB_LOG"
}

test_running_container_skips_port_check() {
  # Starting again while RDE already runs must not report its own port as busy.
  new_case
  export STUB_RUNNING=true
  assert_exit 0 "$P/run.sh"
}

test_invalid_port_exit_1() {
  new_case
  RDE_PORT=http
  export RDE_PORT
  assert_exit 1 "$P/run.sh"
  assert_contains "RDE_PORT must be a number" -
}

test_invalid_health_timeout_exit_1() {
  local v
  for v in abc 0 '1 2' inject; do
    new_case
    RDE_HEALTH_TIMEOUT="$v"
    # Bash arithmetic would run the command substitution inside the subscript.
    if [ "$v" = inject ]; then RDE_HEALTH_TIMEOUT="x[\$(touch $T/pwned)]"; fi
    export RDE_HEALTH_TIMEOUT
    assert_exit 1 "$P/run.sh"
    assert_contains "RDE_HEALTH_TIMEOUT must be a number" -
    if [ -e "$T/pwned" ]; then echo "RDE_HEALTH_TIMEOUT was evaluated" >&2; exit 1; fi
  done
}

test_builds_when_image_missing() {
  new_case
  export STUB_IMAGE=missing
  assert_exit 0 "$P/run.sh"
  assert_contains "compose -p rde -f docker/compose.yml build" "$STUB_LOG"
}

test_rebuilds_when_git_rev_differs() {
  new_case
  export STUB_REV=old
  assert_exit 0 "$P/run.sh"
  assert_contains "compose -p rde -f docker/compose.yml build" "$STUB_LOG"
  assert_contains "ENV GIT_REV=$(git -C "$P" rev-parse HEAD)" "$STUB_LOG"
}

test_no_build_when_rev_matches() {
  new_case
  assert_exit 0 "$P/run.sh"
  assert_not_contains "compose -p rde -f docker/compose.yml build" "$STUB_LOG"
  assert_contains "compose -p rde -f docker/compose.yml up -d" "$STUB_LOG"
}

test_rev_check_skipped_outside_git() {
  new_case
  rm -rf "$P/.git"
  export STUB_REV=old
  assert_exit 0 "$P/run.sh"
  assert_not_contains "compose -p rde -f docker/compose.yml build" "$STUB_LOG"
}

test_data_dir_with_spaces() {
  new_case
  export RDE_DATA_DIR="$T/My Data"
  mkdir -p "$RDE_DATA_DIR"
  assert_exit 0 "$P/run.sh"
  assert_contains "ENV RDE_DATA_DIR=$T/My Data" "$STUB_LOG"
}

test_missing_data_dir_created_with_notice() {
  new_case
  rmdir "$RDE_DATA_DIR"
  assert_exit 0 "$P/run.sh"
  [ -d "$RDE_DATA_DIR" ] || { echo "data dir was not created" >&2; exit 1; }
  assert_contains "Created empty data folder $RDE_DATA_DIR" -
}

test_default_data_dir_is_rover_data_in_home() {
  new_case
  unset RDE_DATA_DIR
  export HOME="$T/home"
  mkdir -p "$HOME"
  assert_exit 0 "$P/run.sh"
  [ -d "$HOME/rover_data" ] || { echo "\$HOME/rover_data was not created" >&2; exit 1; }
  assert_contains "ENV RDE_DATA_DIR=$HOME/rover_data" "$STUB_LOG"
}

test_default_cache_dir_is_in_project() {
  new_case
  unset RDE_CACHE_DIR
  assert_exit 0 "$P/run.sh"
  [ -d "$P/.rde_cache" ] || { echo "./.rde_cache was not created" >&2; exit 1; }
  assert_contains "ENV RDE_CACHE_DIR=$P/.rde_cache" "$STUB_LOG"
}

test_relative_dirs_resolved_against_caller() {
  new_case
  mkdir -p "$T/elsewhere"
  cd "$T/elsewhere"
  export RDE_DATA_DIR=rel_data RDE_CACHE_DIR=rel_cache
  assert_exit 0 "$P/run.sh"
  assert_contains "ENV RDE_DATA_DIR=$T/elsewhere/rel_data" "$STUB_LOG"
  assert_contains "ENV RDE_CACHE_DIR=$T/elsewhere/rel_cache" "$STUB_LOG"
}

test_cache_dir_owned_by_user() {
  new_case
  assert_exit 0 "$P/run.sh"
  [ "$(stat -c %u "$RDE_CACHE_DIR")" = "$(id -u)" ] || { echo "cache dir not owned by caller" >&2; exit 1; }
  assert_contains "ENV RDE_UID=$(id -u)" "$STUB_LOG"
  assert_contains "ENV RDE_GID=$(id -g)" "$STUB_LOG"
  # The container must run as that user; compose.yml is where it is applied (the text is literal).
  # shellcheck disable=SC2016
  assert_contains 'user: "${RDE_UID:?set by ./run.sh}:${RDE_GID:?set by ./run.sh}"' "$REPO_ROOT/docker/compose.yml"
}

test_profile_and_port_passed() {
  new_case
  export RDE_PROFILE=small
  assert_exit 0 "$P/run.sh"
  assert_contains "ENV RDE_PROFILE=small" "$STUB_LOG"
  assert_contains "ENV RDE_PORT=$RDE_PORT" "$STUB_LOG"
}

test_prints_url() {
  new_case
  RDE_PORT=8080
  export RDE_PORT
  assert_exit 0 "$P/run.sh"
  assert_contains "Rover Data Explorer is running at http://localhost:8080" -
}

test_unhealthy_exit_5() {
  new_case
  export STUB_HEALTH=starting RDE_HEALTH_TIMEOUT=2
  assert_exit 5 "$P/run.sh"
  assert_contains "did not become healthy within 2 s" -
  assert_contains "compose -p rde -f docker/compose.yml down" "$STUB_LOG"
}

test_unhealthy_then_healthy_succeeds() {
  # The image's health check may report unhealthy while a slow machine still starts the server;
  # only RDE_HEALTH_TIMEOUT ends the wait.
  new_case
  export STUB_HEALTH_SEQ=starting,unhealthy,unhealthy,healthy RDE_HEALTH_TIMEOUT=10
  assert_exit 0 "$P/run.sh"
  assert_contains "Rover Data Explorer is running at" -
  assert_not_contains "compose -p rde -f docker/compose.yml down" "$STUB_LOG"
}

test_stays_unhealthy_exit_5() {
  new_case
  export STUB_HEALTH=unhealthy RDE_HEALTH_TIMEOUT=2
  assert_exit 5 "$P/run.sh"
  assert_contains "did not become healthy within 2 s" -
  assert_contains "compose -p rde -f docker/compose.yml down" "$STUB_LOG"
}

test_opens_browser_unless_disabled() {
  new_case
  printf '#!/bin/sh\necho "$@" >>"%s/opened"\n' "$T" >"$T/bin/xdg-open"
  chmod +x "$T/bin/xdg-open"
  unset RDE_NO_BROWSER
  assert_exit 0 "$P/run.sh"
  assert_contains "http://localhost:$RDE_PORT" "$T/opened"
  rm "$T/opened"
  RDE_NO_BROWSER=1 assert_exit 0 "$P/run.sh"
  [ ! -e "$T/opened" ] || { echo "browser opened with RDE_NO_BROWSER=1" >&2; exit 1; }
}

test_stop_runs_compose_down() {
  new_case
  assert_exit 0 "$P/run.sh" stop
  assert_contains "compose -p rde -f docker/compose.yml down" "$STUB_LOG"
  assert_contains "compose -f docker/compose.dev.yml rm -sf backend-dev web-dev" "$STUB_LOG"
}

test_logs_follows_compose_logs() {
  new_case
  assert_exit 0 "$P/run.sh" logs
  assert_contains "compose -p rde -f docker/compose.yml logs -f" "$STUB_LOG"
}

test_unknown_verb_exit_1() {
  new_case
  assert_exit 1 "$P/run.sh" frobnicate
  assert_contains "usage:" -
}

test_dry_run_prints_commands_only() {
  new_case
  rmdir "$RDE_DATA_DIR"
  assert_exit 0 env RDE_DRY_RUN=1 "$P/run.sh"
  assert_contains "docker compose -p rde -f docker/compose.yml up -d" -
  [ ! -s "$STUB_LOG" ] || { echo "docker was called in a dry run" >&2; exit 1; }
  [ ! -e "$RDE_DATA_DIR" ] || { echo "dry run created the data dir" >&2; exit 1; }
}

# add_demo_fixtures: the fixtures `demo` copies, as small stand ins, in the project of new_case.
add_demo_fixtures() {
  mkdir -p "$P/fixtures/sample" "$P/fixtures/real/local-v1/00000000000000000002_2026-03-31_20_58_00"
  echo archive >"$P/fixtures/sample/00000000000000000000_2026-11-29_10_00_00.tar.xz"
  echo yaml >"$P/fixtures/real/local-v1/00000000000000000002_2026-03-31_20_58_00/robot_pose.yaml"
}

test_demo_dry_run_prints_copy_and_demo_dirs() {
  new_case
  add_demo_fixtures
  assert_exit 0 env RDE_DRY_RUN=1 "$P/run.sh" demo
  assert_contains "demo: ignoring RDE_DATA_DIR and RDE_CACHE_DIR" -
  assert_contains "cp -R $P/fixtures/sample/00000000000000000000_2026-11-29_10_00_00.tar.xz $P/.rde_demo/data/" -
  assert_contains "cp -R $P/fixtures/real/local-v1/. $P/.rde_demo/data/" -
  assert_contains "RDE_DATA_DIR=$P/.rde_demo/data RDE_CACHE_DIR=$P/.rde_demo/cache" -
  assert_contains "docker compose -p rde -f docker/compose.yml up -d" -
  [ ! -s "$STUB_LOG" ] || { echo "docker was called in a dry run" >&2; exit 1; }
  [ ! -e "$P/.rde_demo" ] || { echo "dry run created .rde_demo" >&2; exit 1; }
  [ ! -e "$P/fixtures/generated" ] || { echo "test setup is wrong" >&2; exit 1; }
}

test_demo_copies_fixtures_and_starts_on_demo_dirs() {
  new_case
  add_demo_fixtures
  assert_exit 0 "$P/run.sh" demo
  assert_contains "demo data: $P/.rde_demo/data (synthetic sample + trimmed real sessions)" -
  assert_contains "ENV RDE_DATA_DIR=$P/.rde_demo/data" "$STUB_LOG"
  assert_contains "ENV RDE_CACHE_DIR=$P/.rde_demo/cache" "$STUB_LOG"
  [ -f "$P/.rde_demo/data/00000000000000000000_2026-11-29_10_00_00.tar.xz" ] || { echo "sample archive not copied" >&2; exit 1; }
  [ -f "$P/.rde_demo/data/00000000000000000002_2026-03-31_20_58_00/robot_pose.yaml" ] || { echo "local-v1 session not copied" >&2; exit 1; }
  [ -d "$P/.rde_demo/cache" ] || { echo "demo cache not created" >&2; exit 1; }
}

# checksums <dir...>: one line per file (path and content checksum) and per dir, sorted.
checksums() {
  find "$@" -print0 | sort -z | while IFS= read -r -d '' f; do
    if [ -f "$f" ]; then printf '%s %s\n' "$(cksum <"$f")" "$f"; else printf 'dir %s\n' "$f"; fi
  done
}

test_demo_leaves_user_folders_untouched() {
  new_case
  add_demo_fixtures
  mkdir -p "$RDE_DATA_DIR/session_a" "$RDE_CACHE_DIR/sessions/a-000000000000"
  echo data >"$RDE_DATA_DIR/session_a/robot_pose.yaml"
  echo meta >"$RDE_CACHE_DIR/sessions/a-000000000000/meta.json"
  local before
  before="$(checksums "$RDE_DATA_DIR" "$RDE_CACHE_DIR")"
  assert_exit 0 "$P/run.sh" demo
  [ "$(checksums "$RDE_DATA_DIR" "$RDE_CACHE_DIR")" = "$before" ] || {
    echo "demo changed the folders of RDE_DATA_DIR or RDE_CACHE_DIR" >&2
    exit 1
  }
}

test_demo_rerun_while_the_demo_runs_stops_it_first() {
  new_case
  add_demo_fixtures
  assert_exit 0 env RDE_DRY_RUN=1 "$P/run.sh" demo
  local stop copy
  stop="$(grep -n "docker compose -p rde -f docker/compose.yml stop" <<<"$LAST_OUTPUT" | head -1 | cut -d: -f1)"
  copy="$(grep -n "^cp -R" <<<"$LAST_OUTPUT" | head -1 | cut -d: -f1)"
  if [ -z "$stop" ] || [ -z "$copy" ] || [ "$stop" -ge "$copy" ]; then
    echo "dry run must print the stop before the copy" >&2
    echo "$LAST_OUTPUT" >&2
    exit 1
  fi
  # A running container is stopped before its mounted folder is emptied, then started again.
  assert_exit 0 env STUB_RUNNING=true "$P/run.sh" demo
  assert_contains "CMD compose -p rde -f docker/compose.yml stop" "$STUB_LOG"
  [ "$(grep -n "^CMD compose.* stop" "$STUB_LOG" | head -1 | cut -d: -f1)" -lt \
    "$(grep -n "^CMD compose.* up -d" "$STUB_LOG" | head -1 | cut -d: -f1)" ] || {
    echo "the stop must come before the start" >&2
    exit 1
  }
}

test_demo_rerun_without_a_running_container_does_not_stop() {
  new_case
  add_demo_fixtures
  assert_exit 0 "$P/run.sh" demo
  assert_not_contains "CMD compose -p rde -f docker/compose.yml stop" "$STUB_LOG"
}

test_demo_ignores_explicit_dirs_with_one_notice() {
  new_case
  add_demo_fixtures
  assert_exit 0 "$P/run.sh" demo
  assert_contains "demo: ignoring RDE_DATA_DIR and RDE_CACHE_DIR" -
  [ "$(grep -c "ignoring" <<<"$LAST_OUTPUT")" = 1 ] || { echo "expected one notice" >&2; exit 1; }
  assert_not_contains "ENV RDE_DATA_DIR=$T/data" "$STUB_LOG"
}

test_demo_rebuilds_data_dir_and_keeps_the_folder() {
  new_case
  add_demo_fixtures
  assert_exit 0 env -u RDE_DATA_DIR -u RDE_CACHE_DIR "$P/run.sh" demo
  ! grep -qF ignoring <<<"$LAST_OUTPUT" || { echo "unexpected notice: $LAST_OUTPUT" >&2; exit 1; }
  echo mine >"$P/.rde_demo/data/edited_by_hand"
  mkdir -p "$P/.rde_demo/data/stale_session"
  local inode
  inode="$(stat -c %i "$P/.rde_demo/data")"
  assert_exit 0 env -u RDE_DATA_DIR -u RDE_CACHE_DIR "$P/run.sh" demo
  [ ! -e "$P/.rde_demo/data/edited_by_hand" ] || { echo "old demo file kept" >&2; exit 1; }
  [ ! -e "$P/.rde_demo/data/stale_session" ] || { echo "old demo folder kept" >&2; exit 1; }
  [ -f "$P/.rde_demo/data/00000000000000000000_2026-11-29_10_00_00.tar.xz" ] || { echo "sample archive missing" >&2; exit 1; }
  # A running demo container has the folder bind mounted, so it must stay the same folder.
  [ "$(stat -c %i "$P/.rde_demo/data")" = "$inode" ] || { echo "the demo data folder was replaced" >&2; exit 1; }
}

test_demo_copies_drive_short_v3_when_present() {
  new_case
  add_demo_fixtures
  mkdir -p "$P/fixtures/generated/drive_short_v3/00000000000000000001_2026-11-29_11_00_00"
  echo yaml >"$P/fixtures/generated/drive_short_v3/00000000000000000001_2026-11-29_11_00_00/robot_pose.yaml"
  assert_exit 0 "$P/run.sh" demo
  [ -f "$P/.rde_demo/data/00000000000000000001_2026-11-29_11_00_00/robot_pose.yaml" ] || { echo "drive_short_v3 not copied" >&2; exit 1; }
}

test_demo_without_fixtures_exit_1() {
  new_case
  assert_exit 1 "$P/run.sh" demo
  assert_contains "The demo data is missing" -
  assert_not_contains " up " "$STUB_LOG"
}

test_demo_honours_port_and_profile() {
  new_case
  add_demo_fixtures
  assert_exit 0 env RDE_PROFILE=small "$P/run.sh" demo
  assert_contains "ENV RDE_PROFILE=small" "$STUB_LOG"
  assert_contains "ENV RDE_PORT=$RDE_PORT" "$STUB_LOG"
  assert_contains "http://localhost:$RDE_PORT" -
}

test_dev_prints_vite_url() {
  new_case
  assert_exit 0 env RDE_DRY_RUN=1 "$P/run.sh" dev
  assert_contains "http://localhost:5173" -
  assert_contains "docker/compose.dev.yml" -
  assert_contains "backend-dev web-dev" -
}

test_dev_starts_both_services_with_same_dirs() {
  new_case
  assert_exit 0 "$P/run.sh" dev
  assert_contains "compose -f docker/compose.dev.yml up -d backend-dev web-dev" "$STUB_LOG"
  assert_contains "ENV RDE_DATA_DIR=$RDE_DATA_DIR" "$STUB_LOG"
  assert_contains "ENV RDE_CACHE_DIR=$RDE_CACHE_DIR" "$STUB_LOG"
  [ "$(stat -c %u "$RDE_CACHE_DIR")" = "$(id -u)" ] || { echo "cache dir not owned by caller" >&2; exit 1; }
  assert_contains "http://localhost:5173" -
}

test_dev_port_busy_exit_4() {
  new_case
  local ready="$T/port" pid
  python3 -I -c '
import socket, sys, time
s = socket.socket()
s.bind(("127.0.0.1", 5173))
s.listen(1)
open(sys.argv[1], "w").write("ok")
time.sleep(60)
' "$ready" 2>/dev/null &
  pid=$!
  for _ in $(seq 50); do [ -s "$ready" ] && break; sleep 0.1; done
  if [ ! -s "$ready" ]; then kill "$pid" 2>/dev/null || true; echo "port 5173 is taken here, cannot test" >&2; exit 1; fi
  local rc=0
  assert_exit 4 "$P/run.sh" dev || rc=$?
  kill "$pid" 2>/dev/null || true
  [ "$rc" -eq 0 ] || exit "$rc"
  assert_contains "Port 5173 is already in use" -
}

test_https_off_by_default() {
  local v
  for v in '' 0; do
    new_case
    export RDE_HTTPS="$v"
    # Only RDE_HTTPS turns it on in the run script: the printed address must match the server.
    export RDE_TLS__ENABLED=true
    assert_exit 0 "$P/run.sh"
    assert_contains "running at http://localhost:$RDE_PORT" -
    assert_not_contains "ENV RDE_TLS__ENABLED" "$STUB_LOG"
  done
}

test_https_sets_tls_and_opens_https() {
  new_case
  printf '#!/bin/sh\necho "$@" >>"%s/opened"\n' "$T" >"$T/bin/xdg-open"
  chmod +x "$T/bin/xdg-open"
  unset RDE_NO_BROWSER
  export RDE_HTTPS=1
  assert_exit 0 "$P/run.sh"
  assert_contains "Rover Data Explorer is running at https://localhost:$RDE_PORT" -
  assert_contains "ENV RDE_TLS__ENABLED=true" "$STUB_LOG"
  assert_contains "https://localhost:$RDE_PORT" "$T/opened"
  assert_exit 0 env RDE_DRY_RUN=1 "$P/run.sh"
  assert_contains "RDE_TLS__ENABLED=true" -
  assert_contains "https://localhost:$RDE_PORT" -
}

test_publish_address_defaults_to_this_machine() {
  new_case
  assert_exit 0 "$P/run.sh"
  assert_contains "ENV RDE_PUBLISH_ADDRESS=127.0.0.1" "$STUB_LOG"
  # compose.yml is where it is applied (the text is literal).
  # shellcheck disable=SC2016
  assert_contains '"${RDE_PUBLISH_ADDRESS:-127.0.0.1}:${RDE_PORT:-8080}:8080"' "$REPO_ROOT/docker/compose.yml"
}

test_publish_address_passed() {
  local v
  for v in 0.0.0.0 '[::]'; do
    new_case
    export RDE_PUBLISH_ADDRESS="$v"
    assert_exit 0 "$P/run.sh"
    assert_contains "ENV RDE_PUBLISH_ADDRESS=$v" "$STUB_LOG"
    assert_contains "running at http://localhost:$RDE_PORT" -
  done
  # One address of this machine: localhost does not reach it.
  new_case
  export RDE_PUBLISH_ADDRESS=192.0.2.7 RDE_HTTPS=1
  assert_exit 0 "$P/run.sh"
  assert_contains "running at https://192.0.2.7:$RDE_PORT" -
}

test_invalid_publish_address_exit_1() {
  local v
  for v in localhost '127.0.0.1 ' '0.0.0.0:80' '::' 'a;b'; do
    new_case
    export RDE_PUBLISH_ADDRESS="$v"
    assert_exit 1 "$P/run.sh"
    assert_contains "RDE_PUBLISH_ADDRESS must be an IP address" -
    assert_not_contains " up " "$STUB_LOG"
  done
}

test_help_says_there_is_no_login() {
  new_case
  assert_exit 0 "$P/run.sh" help
  assert_contains "RDE_HTTPS=1" -
  assert_contains "RDE_PUBLISH_ADDRESS" -
  assert_contains "RDE has no login" -
  assert_contains "shows every session to whoever reaches it" -
}

test_allowed_hosts_passed_through() {
  new_case
  assert_exit 0 "$P/run.sh"
  # Unset stays unset (the list of rde.toml holds) and nothing is added for the user.
  assert_not_contains "ENV RDE_ALLOWED_HOSTS" "$STUB_LOG"
  assert_not_contains "allowed_hosts" <(printf '%s' "$LAST_OUTPUT")
  export RDE_ALLOWED_HOSTS=rde.lan,192.0.2.7
  assert_exit 0 "$P/run.sh"
  assert_contains "ENV RDE_ALLOWED_HOSTS=rde.lan,192.0.2.7" "$STUB_LOG"
  assert_exit 0 env RDE_DRY_RUN=1 "$P/run.sh"
  assert_contains "RDE_ALLOWED_HOSTS=rde.lan" -
  # One address of this machine: the server refuses it until it is in the list.
  new_case
  export RDE_PUBLISH_ADDRESS=192.0.2.7
  assert_exit 0 "$P/run.sh"
  assert_contains "192.0.2.7 must be in allowed_hosts" -
  assert_not_contains "ENV RDE_ALLOWED_HOSTS" "$STUB_LOG"
  assert_exit 0 "$P/run.sh" help
  assert_contains "RDE_ALLOWED_HOSTS" -
  # compose.yml passes it on only when it is set (no value).
  assert_exit 0 grep -qE '^      RDE_ALLOWED_HOSTS: +(#.*)?$' "$REPO_ROOT/docker/compose.yml"
}

run_tests
