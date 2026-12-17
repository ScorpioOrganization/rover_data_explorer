#!/usr/bin/env bash
# End to end tests of the UI in real browsers (docs/development.md, "End to end tests").
# Usage: ./docker/e2e.sh [spec]   for example ./docker/e2e.sh e2e/v01-debug-drive.spec.ts
#
# Installs the frontend dependencies (./dev pnpm install), builds the release image as rde:e2e,
# starts it with generated fixtures as its read only data folder (docker/compose.e2e.yml), the sample
# session, the templates of the checkout and a fresh cache,
# runs Playwright (Chromium and Firefox, docker/compose.e2e.yml) against http://rde-app:8080, then
# stops everything. The exit code is Playwright's. Reports and traces of failures are written to
# frontend/test-results/ (gitignored).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
COMPOSE=(docker compose -f "$ROOT/docker/compose.e2e.yml")

"$ROOT/dev" pnpm install --frozen-lockfile

export GIT_REV E2E_UID E2E_GID
GIT_REV="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
E2E_UID="$(id -u)"
E2E_GID="$(id -g)"

"${COMPOSE[@]}" build app

cleanup() { "${COMPOSE[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup

args=(node_modules/.bin/playwright test)
if [ $# -gt 0 ]; then args+=("$@"); fi
status=0
"${COMPOSE[@]}" run --rm playwright "${args[@]}" || status=$?
if [ "$status" -ne 0 ]; then
  echo "e2e: FAILED (exit $status); app log:" >&2
  "${COMPOSE[@]}" logs --no-color --tail 200 app >&2 || true
fi
exit "$status"
