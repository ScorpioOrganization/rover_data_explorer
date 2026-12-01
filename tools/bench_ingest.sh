#!/usr/bin/env bash
# Times one ingest of a session with the release rde and prints the result on stdout.
# Usage (in the dev container): ./dev bash tools/bench_ingest.sh <session> [--threads n]
#                               [--profile p] [--cache-dir dir]
#
#   <session>        session directory or .tar.xz archive, relative to the repository root
#   --threads n      passed to rde ingest (default: the profile's)
#   --profile p      default or small, passed to rde ingest (default: default)
#   --cache-dir dir  cache directory to ingest into; it must not hold this session yet, else the
#                    run is a cache hit and the script fails. Default: a fresh temporary directory
#                    per run, removed at the end, so every run ingests from scratch.
#
# The script builds rde in release mode first (not timed), then runs
#   RUST_LOG=info rde ingest <session> --cache-dir <dir> --schemas /work/schemas [options]
# under /usr/bin/time -v. The output of rde (one line per entry, the summary and the info log on
# stderr, for an archive the line "archive passes: <n>") is passed through, followed by:
#   wall_s=<seconds>      wall clock time of the rde process (date before and after)
#   max_rss_kb=<kB>       maximum resident set size (/usr/bin/time -v)
#   bytes=<n>             size of the input on disk: the sum of all files of a directory (main and
#                         backup copies, .zst files as stored) or the size of the archive
#   MB_per_s=<rate>       bytes / 1,000,000 / wall_s
set -euo pipefail

usage() {
  echo "usage: $0 <session> [--threads n] [--profile p] [--cache-dir dir]" >&2
  exit 2
}

if [ $# -lt 1 ]; then usage; fi
SESSION="$1"
shift
OPTS=()
CACHE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --threads | --profile)
      [ $# -ge 2 ] || usage
      OPTS+=("$1" "$2")
      shift 2
      ;;
    --cache-dir)
      [ $# -ge 2 ] || usage
      CACHE="$2"
      shift 2
      ;;
    *) usage ;;
  esac
done
if [ ! -e "$SESSION" ]; then
  echo "no such session: $SESSION" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
TARGET="${CARGO_TARGET_DIR:-$ROOT/backend/target}"
(cd "$ROOT/backend" && cargo build -q --release -p rde-cli --bin rde)
RDE="$TARGET/release/rde"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
if [ -z "$CACHE" ]; then CACHE="$WORK/cache"; fi

if [ -d "$SESSION" ]; then
  BYTES="$(find "$SESSION" -type f -printf '%s\n' | awk '{ s += $1 } END { print s + 0 }')"
else
  BYTES="$(stat -c %s -- "$SESSION")"
fi

start="$(date +%s.%N)"
status=0
RUST_LOG=info /usr/bin/time -v -o "$WORK/time.txt" \
  "$RDE" ingest "$SESSION" --cache-dir "$CACHE" --schemas "$ROOT/schemas" "${OPTS[@]}" \
  > "$WORK/out.txt" || status=$?
end="$(date +%s.%N)"
cat "$WORK/out.txt"
if [ "$status" -ne 0 ]; then
  echo "rde ingest failed with exit code $status" >&2
  exit 1
fi
if grep -q '^cache hit ' "$WORK/out.txt"; then
  echo "cache hit: $CACHE holds this session already, the run measured nothing" >&2
  exit 1
fi

RSS="$(awk -F': ' '/Maximum resident set size/ { print $2 }' "$WORK/time.txt")"
awk -v s="$start" -v e="$end" -v b="$BYTES" -v r="$RSS" 'BEGIN {
  w = e - s
  printf "wall_s=%.2f\nmax_rss_kb=%d\nbytes=%d\nMB_per_s=%.2f\n", w, r, b, b / 1e6 / w
}'
