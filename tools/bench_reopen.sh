#!/usr/bin/env bash
# Times the reopen of an ingested session: seconds from starting rde-server until
# GET /api/v1/sessions/{key}/schema first answers 200.
# Usage (in the dev container): ./dev bash tools/bench_reopen.sh <data dir> <cache dir> [key]
#
#   <data dir>   data directory the session was ingested from (RDE_DATA_DIR of the server)
#   <cache dir>  cache directory that holds the ingested session (RDE_CACHE_DIR)
#   [key]        session key; default: the only session of <cache dir>/sessions with a schema.json
#
# The script builds rde-server in release mode first (not timed), then starts it with
# RDE_DATA_DIR, RDE_CACHE_DIR, RDE_SCHEMAS_DIR=/work/schemas and RDE_BIND=127.0.0.1:$PORT
# (environment PORT, default 18080), polls the schema every 10 ms with curl and prints
#   key=<session key>
#   reopen_s=<seconds>
# The server is stopped at the end; its log is printed on stderr when the schema never answers
# 200 within 60 s.
set -euo pipefail

if [ $# -lt 2 ] || [ $# -gt 3 ] || [ ! -d "$1" ] || [ ! -d "$2" ]; then
  echo "usage: $0 <data dir> <cache dir> [key]" >&2
  exit 2
fi
DATA="$(cd "$1" && pwd -P)"
CACHE="$(cd "$2" && pwd -P)"
PORT="${PORT:-18080}"
if [ $# -eq 3 ]; then
  KEY="$3"
else
  shopt -s nullglob
  keys=()
  for f in "$CACHE"/sessions/*/schema.json; do keys+=("$(basename "$(dirname "$f")")"); done
  if [ "${#keys[@]}" -ne 1 ]; then
    echo "expected one ingested session in $CACHE/sessions, found ${#keys[@]}; pass the key" >&2
    exit 2
  fi
  KEY="${keys[0]}"
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
TARGET="${CARGO_TARGET_DIR:-$ROOT/backend/target}"
(cd "$ROOT/backend" && cargo build -q --release -p rde-server --bin rde-server)
SERVER="$TARGET/release/rde-server"

WORK="$(mktemp -d)"
pid=""
cleanup() {
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

URL="http://127.0.0.1:$PORT/api/v1/sessions/$KEY/schema"
start="$(date +%s.%N)"
RDE_DATA_DIR="$DATA" RDE_CACHE_DIR="$CACHE" RDE_SCHEMAS_DIR="$ROOT/schemas" \
  RDE_BIND="127.0.0.1:$PORT" "$SERVER" > "$WORK/server.log" 2>&1 &
pid=$!
code=""
deadline=$(($(date +%s) + 60))
while [ "$(date +%s)" -lt "$deadline" ]; do
  code="$(curl -s -o /dev/null -w '%{http_code}' "$URL" || true)"
  if [ "$code" = "200" ]; then break; fi
  sleep 0.01
done
end="$(date +%s.%N)"
if [ "$code" != "200" ]; then
  echo "no 200 from $URL within 60 s (last status: $code); server log:" >&2
  cat "$WORK/server.log" >&2
  exit 1
fi
echo "key=$KEY"
awk -v s="$start" -v e="$end" 'BEGIN { printf "reopen_s=%.3f\n", e - s }'
