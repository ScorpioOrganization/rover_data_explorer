#!/usr/bin/env bash
# Measures the sessions of a rover_data_manager data dir and prints CSV on stdout:
#   session,entry,file,bytes,records,duration_s,bytes_per_hour,compressed
# Usage (in the dev container): ./dev bash tools/measure_sessions.sh <data dir>
#
# One row per file of a session (main and backup twin, each counted). Columns:
#   session         session directory name, or the archive name without .tar.xz
#   entry           entry name (file name without .backup and .yaml or .yaml.zst); the pseudo
#                   entries "(archive)" and "(session-xz9)" are totals of a whole session
#   file            file name
#   bytes           size of the plain text (a .zst file is decompressed with zstdcat)
#   records         number of "  - timestamp: " lines (a file cut in the middle counts what it has)
#   duration_s      duration of the session: last record timestamp of any file minus the earliest
#                   start_timestamp, in seconds (the same value on every row of a session)
#   bytes_per_hour  bytes / duration_s * 3600; empty when the duration is 0
#   compressed      bytes of the file with zstd level 3 (a .zst file: its size on disk); for the
#                   (archive) row the size of the .tar.xz and bytes is its uncompressed size
#                   (xz -l); for the (session-xz9) row the size of tar piped to xz -9
# Archives (.tar.xz) are unpacked into a temporary directory and measured like sessions, plus one
# (archive) row. Entries that are neither session directories nor archives are ignored.
set -euo pipefail

if [ $# -ne 1 ] || [ ! -d "$1" ]; then
  echo "usage: $0 <data dir>" >&2
  exit 2
fi
DATA="$1"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
RAW="$WORK/raw.csv"
: > "$RAW"

# plain <file>: the text of a file, decompressed when it is .zst (a cut zst still yields its data).
plain() {
  case "$1" in
    *.zst) zstdcat -- "$1" 2>/dev/null || true ;;
    *) cat -- "$1" ;;
  esac
}

# measure_dir <session name> <dir>: appends one raw row per file, plus the (session-xz9) row.
# Raw row: session,entry,file,bytes,records,start_ns,last_ns,compressed
measure_dir() {
  local name="$1" dir="$2" f base entry bytes stats compressed
  for f in "$dir"/*.yaml "$dir"/*.yaml.zst; do
    [ -f "$f" ] || continue
    base="$(basename "$f")"
    entry="${base%.zst}"
    entry="${entry%.yaml}"
    entry="${entry%.backup}"
    bytes="$(plain "$f" | wc -c)"
    stats="$(plain "$f" | awk '
      /^  start_timestamp: / { start = $2 }
      /^  - timestamp: / { n++; last = $3 }
      END { printf "%d,%s,%s", n, start, last }')"
    case "$f" in
      *.zst) compressed="$(stat -c %s -- "$f")" ;;
      *) compressed="$(zstd -3 -q -c -- "$f" | wc -c)" ;;
    esac
    echo "$name,$entry,$base,$bytes,$stats,$compressed" >> "$RAW"
  done
  local total xz
  total="$(for f in "$dir"/*.yaml "$dir"/*.yaml.zst; do [ -f "$f" ] && plain "$f" | wc -c; done | awk '{ s += $1 } END { print s + 0 }')"
  xz="$(tar -C "$(dirname "$dir")" -cf - -- "$(basename "$dir")" | xz -9 -c | wc -c)"
  echo "$name,(session-xz9),tar.xz -9,$total,,,,$xz" >> "$RAW"
}

shopt -s nullglob
for entry in "$DATA"/*; do
  base="$(basename "$entry")"
  case "$base" in
    *.deleting | *.partial) continue ;;
    *.tar.xz)
      name="${base%.tar.xz}"
      xz_size="$(stat -c %s -- "$entry")"
      plain_size="$(xz --robot -l -- "$entry" | awk -F'\t' '$1 == "totals" { print $5 }')"
      echo "$name,(archive),$base,$plain_size,,,,$xz_size" >> "$RAW"
      mkdir -p "$WORK/unpack"
      tar -C "$WORK/unpack" -xf "$entry"
      if [ -d "$WORK/unpack/$name" ]; then
        measure_dir "$name" "$WORK/unpack/$name"
      fi
      rm -rf "$WORK/unpack"
      ;;
    *)
      if [ -d "$entry" ]; then measure_dir "$base" "$entry"; fi
      ;;
  esac
done

echo "session,entry,file,bytes,records,duration_s,bytes_per_hour,compressed"
awk -F, '
  # pass 1: duration per session from the files that have records
  NR == FNR {
    if ($6 != "" && $7 != "" && $5 > 0) {
      if (!($1 in lo) || $6 + 0 < lo[$1]) lo[$1] = $6 + 0
      if (!($1 in hi) || $7 + 0 > hi[$1]) hi[$1] = $7 + 0
    }
    next
  }
  {
    dur = ($1 in hi) ? (hi[$1] - lo[$1]) / 1e9 : 0
    bph = (dur > 0 && $2 != "(archive)") ? sprintf("%.0f", $4 / dur * 3600) : ""
    d = (dur > 0) ? sprintf("%.3f", dur) : ""
    printf "%s,%s,%s,%s,%s,%s,%s,%s\n", $1, $2, $3, $4, $5, d, bph, $8
  }' "$RAW" "$RAW"
