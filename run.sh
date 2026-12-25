#!/usr/bin/env bash
# Starts Rover Data Explorer (RDE) in Docker. Needs only Docker with Compose v2 (and git for the
# rebuild check). Usage: ./run.sh [start|demo|dev|stop|logs]   (default: start)
#   start  build the image when it is missing or outdated, start RDE, open the browser
#   demo   like start, but with demo data (the sample session and trimmed real sessions from
#          fixtures/) copied to ./.rde_demo/data, with its own cache in ./.rde_demo/cache. For
#          trying RDE without your own data; RDE_DATA_DIR and RDE_CACHE_DIR are ignored
#   dev    developer mode: Vite dev server with live reload plus cargo watch (docs/development.md)
#   stop   stop RDE and the dev services
#   logs   follow the server log (`logs dev` follows the dev services)
#
# Settings (environment variables; all documented in docs/configuration.md):
#   RDE_DATA_DIR        host folder with the recorder sessions, mounted read only. Default ~/rover_data
#                       (ignored by demo)
#   RDE_CACHE_DIR       host folder for RDE's own cache, the only place RDE writes. Default ./.rde_cache
#                       (ignored by demo)
#   RDE_PORT            host port. Default 8080
#   RDE_PUBLISH_ADDRESS host address the port is published on: IPv4, or IPv6 in brackets. Default
#                       127.0.0.1 (this machine only). RDE has no login: publishing it on another
#                       address shows every session to whoever reaches it
#   RDE_HTTPS=1         serve https with a self signed certificate kept in the cache folder
#   RDE_ALLOWED_HOSTS   host names and addresses the server accepts besides localhost, comma
#                       separated. Set, it replaces the allowed_hosts list of rde.toml
#   RDE_PROFILE         resource profile: default or small. Default default
#   RDE_NO_BROWSER=1    do not open a browser
#   RDE_DRY_RUN=1       print the docker commands, run nothing, create nothing
#   RDE_HEALTH_TIMEOUT  seconds to wait for the server to become healthy. Default 60
#
# Exit codes: 0 ok, 1 bad usage or setting, 2 Docker missing, 3 Docker daemon not running,
# 4 port in use, 5 server did not become healthy.
set -euo pipefail

CALLER_DIR="$PWD"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
cd "$ROOT"

IMAGE=rde:local                  # image built from docker/Dockerfile (compose.yml names it too)
CONTAINER=rde                    # container_name in docker/compose.yml
DEV_PORT=5173                    # Vite dev server port, published by docker/compose.dev.yml
COMPOSE=(docker compose -p rde -f docker/compose.yml)
COMPOSE_DEV=(docker compose -f docker/compose.dev.yml)

# is_set <value>: true when the value is non empty and not 0.
is_set() { [ -n "${1:-}" ] && [ "$1" != 0 ]; }

DRY_RUN=""
if is_set "${RDE_DRY_RUN:-}"; then DRY_RUN=1; fi

die() { # die <exit code> <message>
  local code="$1"
  shift
  echo "$*" >&2
  exit "$code"
}

usage() {
  cat >&2 <<'USAGE'
usage: ./run.sh [start|demo|dev|stop|logs]
  start        build if needed, start RDE and open http://localhost:8080 (default)
  demo         like start, with demo data from fixtures/ (no data of your own needed)
  dev          developer mode with live reload on http://localhost:5173
  stop         stop RDE and the dev services
  logs [dev]   follow the log of RDE (or of the dev services)
Settings are environment variables, see docs/configuration.md. Among them:
  RDE_HTTPS=1          serve https and open https://localhost:<port>
  RDE_PUBLISH_ADDRESS  host address the port is published on, default 127.0.0.1. RDE has no login:
                       publishing it on another address shows every session to whoever reaches it
  RDE_ALLOWED_HOSTS    names and addresses other machines use for this one, comma separated
USAGE
}

# abs_path <path>: absolute form; a relative path is relative to where the script was called.
abs_path() {
  local p="$1"
  case "$p" in
    /*) ;;
    *) p="$CALLER_DIR/$p" ;;
  esac
  while [ "${#p}" -gt 1 ] && [ "${p%/}" != "$p" ]; do p="${p%/}"; done
  printf '%s\n' "$p"
}

# run_docker <args...>: run docker, or print the command (with the environment) in a dry run.
run_docker() {
  if [ -n "$DRY_RUN" ]; then
    local v
    for v in RDE_DATA_DIR RDE_CACHE_DIR RDE_PORT RDE_PROFILE RDE_UID RDE_GID RDE_PUBLISH_ADDRESS RDE_TLS__ENABLED; do
      if [ -n "${!v:-}" ]; then printf '%s=%q ' "$v" "${!v}"; fi
    done
    # Set and empty counts: it empties the list of rde.toml.
    if [ -n "${RDE_ALLOWED_HOSTS+set}" ]; then printf 'RDE_ALLOWED_HOSTS=%q ' "$RDE_ALLOWED_HOSTS"; fi
    printf 'docker'
    printf ' %q' "$@"
    echo
  else
    docker "$@"
  fi
}

check_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    die 2 "Docker is not installed. Install Docker (https://docs.docker.com/get-docker/) and run ./run.sh again."
  fi
  if ! docker info >/dev/null 2>&1; then
    die 3 "Docker is installed but not running. Start Docker (Docker Desktop or the docker service) and run ./run.sh again."
  fi
  if ! docker compose version >/dev/null 2>&1; then
    die 2 "Docker Compose v2 is not installed ('docker compose' does not work). Update Docker or install the compose plugin."
  fi
}

# port_in_use <port> <address>: true when something accepts connections on <address>:<port>.
port_in_use() { (exec 3<>"/dev/tcp/$2/$1") 2>/dev/null; }

check_port() { # check_port <port> <hint> [<address>]
  if port_in_use "$1" "${3:-127.0.0.1}"; then
    die 4 "Port $1 is already in use; $2"
  fi
}

verb="${1:-start}"

# Settings, resolved to absolute paths. Exported because the compose files read them.
RDE_PORT="${RDE_PORT:-8080}"
case "$RDE_PORT" in
  '' | *[!0-9]*) die 1 "RDE_PORT must be a number between 1 and 65535 (got '$RDE_PORT')." ;;
esac
if [ "$RDE_PORT" -lt 1 ] || [ "$RDE_PORT" -gt 65535 ]; then
  die 1 "RDE_PORT must be a number between 1 and 65535 (got '$RDE_PORT')."
fi
DEMO_DIR="$ROOT/.rde_demo"       # demo mode: data copied from fixtures/ (data) and RDE's cache (cache)
if [ "$verb" = demo ]; then
  # Demo means demo data: the folders of the environment are not used.
  if [ -n "${RDE_DATA_DIR:-}" ] || [ -n "${RDE_CACHE_DIR:-}" ]; then
    echo "demo: ignoring RDE_DATA_DIR and RDE_CACHE_DIR (demo data and its own cache are used)" >&2
  fi
  RDE_DATA_DIR="$DEMO_DIR/data"
  RDE_CACHE_DIR="$DEMO_DIR/cache"
else
  RDE_DATA_DIR="$(abs_path "${RDE_DATA_DIR:-${HOME:-}/rover_data}")"
  RDE_CACHE_DIR="$(abs_path "${RDE_CACHE_DIR:-$ROOT/.rde_cache}")"
fi
RDE_PROFILE="${RDE_PROFILE:-default}"
RDE_PUBLISH_ADDRESS="${RDE_PUBLISH_ADDRESS:-127.0.0.1}"
# URL_HOST is what the printed address names, PROBE_HOST what the port check connects to.
URL_HOST=localhost
PROBE_HOST=127.0.0.1
case "$RDE_PUBLISH_ADDRESS" in
  127.0.0.1 | 0.0.0.0 | '[::]') ;;
  '[::1]') PROBE_HOST=::1 ;;
  *)
    if [[ ! "$RDE_PUBLISH_ADDRESS" =~ ^([0-9]{1,3}(\.[0-9]{1,3}){3}|\[[0-9a-fA-F:.]+\])$ ]]; then
      die 1 "RDE_PUBLISH_ADDRESS must be an IP address, IPv6 in brackets (got '$RDE_PUBLISH_ADDRESS')."
    fi
    URL_HOST="$RDE_PUBLISH_ADDRESS"
    PROBE_HOST="${RDE_PUBLISH_ADDRESS#[}"
    PROBE_HOST="${PROBE_HOST%]}"
    # Never added for the user: allowed_hosts guards against DNS rebinding.
    if [ "$verb" = start ] || [ "$verb" = demo ]; then
      echo "$RDE_PUBLISH_ADDRESS must be in allowed_hosts, else the server answers 403: set RDE_ALLOWED_HOSTS or allowed_hosts in docker/rde.toml." >&2
    fi
    ;;
esac
# Only RDE_HTTPS decides here, so the printed address matches what the server speaks.
if is_set "${RDE_HTTPS:-}"; then
  SCHEME=https
  export RDE_TLS__ENABLED=true
else
  SCHEME=http
  unset RDE_TLS__ENABLED
fi
RDE_UID="$(id -u)"
RDE_GID="$(id -g)"
HEALTH_TIMEOUT="${RDE_HEALTH_TIMEOUT:-60}"
# Digits only: bash arithmetic would take any other text as a variable name or evaluate it.
case "$HEALTH_TIMEOUT" in
  '' | *[!0-9]* | 0 | 0[0-9]*) die 1 "RDE_HEALTH_TIMEOUT must be a number of seconds, 1 or more (got '$HEALTH_TIMEOUT')." ;;
esac
GIT_REV=""
if [ -e "$ROOT/.git" ]; then GIT_REV="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || true)"; fi
export RDE_DATA_DIR RDE_CACHE_DIR RDE_PORT RDE_PROFILE RDE_UID RDE_GID GIT_REV RDE_PUBLISH_ADDRESS

# Creates the data and cache folders as the calling user (Docker would create them as root).
create_dirs() {
  if [ ! -d "$RDE_DATA_DIR" ]; then
    mkdir -p "$RDE_DATA_DIR"
    echo "Created empty data folder $RDE_DATA_DIR. Put recorder sessions into it, or set RDE_DATA_DIR to the folder that holds them."
  fi
  mkdir -p "$RDE_CACHE_DIR"
}

# need_build: true when the image is missing or built from another commit than HEAD.
need_build() {
  docker image inspect "$IMAGE" >/dev/null 2>&1 || return 0
  [ -n "$GIT_REV" ] || return 1 # not a git checkout: nothing to compare
  local label
  label="$(docker image inspect -f '{{ index .Config.Labels "rde.git_rev" }}' "$IMAGE" 2>/dev/null || true)"
  [ "$label" != "$GIT_REV" ]
}

# container_running: true when the RDE container is already up.
container_running() {
  [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || true)" = true ]
}

# wait_healthy: poll once a second until the container is healthy; false on timeout. "unhealthy"
# does not end the wait: the image's health check reports it after a few failed tries while the
# server may still be starting (slow machine), so RDE_HEALTH_TIMEOUT alone decides.
wait_healthy() {
  local i status
  for ((i = 0; i < HEALTH_TIMEOUT; i++)); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || true)"
    if [ "$status" = healthy ]; then return 0; fi
    sleep 1
  done
  HEALTH_FAILURE="The server did not become healthy within $HEALTH_TIMEOUT s."
  return 1
}

open_browser() { # open_browser <url>
  if is_set "${RDE_NO_BROWSER:-}"; then return 0; fi
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$1" >/dev/null 2>&1 || true
  elif command -v open >/dev/null 2>&1; then
    open "$1" >/dev/null 2>&1 || true
  fi
}

cmd_start() {
  local url="$SCHEME://$URL_HOST:$RDE_PORT"
  if [ -n "$DRY_RUN" ]; then
    echo "# dry run: build first when the image $IMAGE is missing or built from another commit"
    run_docker "${COMPOSE[@]:1}" build
    run_docker "${COMPOSE[@]:1}" up -d
    echo "Dry run: nothing started. RDE would run at $url"
    return 0
  fi
  check_docker
  create_dirs
  if ! container_running; then
    check_port "$RDE_PORT" "set RDE_PORT to another port, for example RDE_PORT=8081 ./run.sh" "$PROBE_HOST"
  fi
  if need_build; then
    echo "Building the image $IMAGE (the first build takes several minutes)..."
    "${COMPOSE[@]}" build
  fi
  "${COMPOSE[@]}" up -d
  if ! wait_healthy; then
    echo "$HEALTH_FAILURE Last log lines:" >&2
    "${COMPOSE[@]}" logs --tail 20 >&2 || true
    "${COMPOSE[@]}" down >/dev/null 2>&1 || true
    exit 5
  fi
  echo "Rover Data Explorer is running at $url"
  if [ "$verb" = demo ]; then
    echo "demo data: $RDE_DATA_DIR (synthetic sample + trimmed real sessions)"
    echo "Stop it with ./run.sh stop"
  else
    echo "Sessions are read from $RDE_DATA_DIR. Stop it with ./run.sh stop"
  fi
  open_browser "$url"
}

# run_step <command...>: run the command, or print it in a dry run.
run_step() {
  if [ -n "$DRY_RUN" ]; then
    printf '%q ' "$@"
    echo
  else
    "$@"
  fi
}

# cmd_demo: rebuild the demo data folder from the fixtures (so it always matches the checkout and
# is never edited by hand), then start exactly like `start`. The folder itself is kept and only its
# content replaced: a running demo container has it bind mounted, and a new folder would not show.
# A running RDE container is stopped before the folder is emptied.
cmd_demo() {
  local fx="$ROOT/fixtures" f
  if [ -z "$(ls "$fx"/sample/*.tar.xz 2>/dev/null)" ] || [ ! -d "$fx/real/local-v1" ]; then
    die 1 "The demo data is missing: fixtures/sample and fixtures/real/local-v1 are not in $ROOT."
  fi
  if [ -n "$DRY_RUN" ]; then
    echo "# dry run: stop RDE when it runs, then rebuild the demo data folder from the fixtures"
    run_docker "${COMPOSE[@]:1}" stop
  else
    check_docker
    # A running container has the folder mounted: stop it first so it never serves the folder
    # half emptied. The start below brings it up again on the new content.
    if container_running; then
      echo "Stopping the running RDE before the demo data is replaced..."
      "${COMPOSE[@]}" stop
    fi
  fi
  run_step mkdir -p "$RDE_DATA_DIR"
  run_step find "$RDE_DATA_DIR" -mindepth 1 -delete
  for f in "$fx"/sample/*.tar.xz; do run_step cp -R "$f" "$RDE_DATA_DIR/"; done
  run_step cp -R "$fx/real/local-v1/." "$RDE_DATA_DIR/"
  # Present once the drive_short_v3 fixture exists (a data dir with one session); skipped otherwise.
  if [ -d "$fx/generated/drive_short_v3" ]; then
    run_step cp -R "$fx/generated/drive_short_v3/." "$RDE_DATA_DIR/"
  fi
  cmd_start
}

cmd_dev() {
  local url="http://localhost:$DEV_PORT"
  if [ -n "$DRY_RUN" ]; then
    run_docker "${COMPOSE_DEV[@]:1}" up -d backend-dev web-dev
    echo "Dry run: nothing started. The dev server would run at $url"
    return 0
  fi
  check_docker
  create_dirs
  if [ -z "$("${COMPOSE_DEV[@]}" ps -q web-dev 2>/dev/null || true)" ]; then
    check_port "$RDE_PORT" "set RDE_PORT to another port, for example RDE_PORT=8081 ./run.sh dev"
    check_port "$DEV_PORT" "stop the program that uses it (the Vite dev server needs it)"
  fi
  "${COMPOSE_DEV[@]}" up -d backend-dev web-dev
  echo "Rover Data Explorer (dev mode) is starting at $url"
  echo "The first start installs packages and compiles the server, which takes a few minutes; follow it with ./run.sh logs dev"
  echo "Sessions are read from $RDE_DATA_DIR. Stop it with ./run.sh stop"
  open_browser "$url"
}

cmd_stop() {
  if [ -n "$DRY_RUN" ]; then
    run_docker "${COMPOSE[@]:1}" down
    run_docker "${COMPOSE_DEV[@]:1}" rm -sf backend-dev web-dev
    return 0
  fi
  check_docker
  "${COMPOSE[@]}" down
  "${COMPOSE_DEV[@]}" rm -sf backend-dev web-dev
}

cmd_logs() {
  if [ "${1:-}" = dev ]; then
    run_docker "${COMPOSE_DEV[@]:1}" logs -f backend-dev web-dev
  else
    run_docker "${COMPOSE[@]:1}" logs -f
  fi
}

case "$verb" in
  start) cmd_start ;;
  demo) cmd_demo ;;
  dev) cmd_dev ;;
  stop) cmd_stop ;;
  logs)
    if [ -z "$DRY_RUN" ]; then check_docker; fi
    cmd_logs "${2:-}"
    ;;
  -h | --help | help) usage ;;
  *)
    usage
    exit 1
    ;;
esac
