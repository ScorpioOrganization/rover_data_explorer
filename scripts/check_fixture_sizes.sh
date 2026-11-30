#!/usr/bin/env bash
# Size limits for committed files (MB means 1,000,000 bytes):
#   - no tracked file above 2,000,000 bytes unless listed in scripts/size_allowlist.txt
#   - tracked files under fixtures/ together at most 20,000,000 bytes
# "Tracked" means in the git index (committed or staged), so the check also guards `git add`.
# Usage: scripts/check_fixture_sizes.sh [--root DIR]   (default: the repository of this script)
# Exit 2 when git fails. Exit 1 with "FILE TOO BIG: <path> (<bytes> > 2000000)" or "FIXTURES TOO BIG: <bytes> > 20000000".
set -euo pipefail

# Per file limit in bytes.
MAX_FILE=2000000
# Limit in bytes for the sum of all tracked files below fixtures/.
MAX_FIXTURES=20000000

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
while [ $# -gt 0 ]; do
  case "$1" in
    --root) root="$2"; shift 2 ;;
    *) echo "usage: $0 [--root DIR]" >&2; exit 2 ;;
  esac
done

# Allowlist: one repo relative path per line, '#' starts a comment, a line ending in '/'
# allows every file below that directory.
allow=()
if [ -f "$root/scripts/size_allowlist.txt" ]; then
  while IFS= read -r line; do
    line="${line%%#*}"
    line="$(echo "$line" | tr -d '[:space:]')"
    if [ -n "$line" ]; then allow+=("$line"); fi
  done <"$root/scripts/size_allowlist.txt"
fi

is_allowed() {
  local f="$1" entry
  for entry in "${allow[@]+"${allow[@]}"}"; do
    if [ "$f" = "$entry" ]; then return 0; fi
    case "$entry" in
      */) if [[ "$f" == "$entry"* ]]; then return 0; fi ;;
    esac
  done
  return 1
}

# The file list is read into a temp file first: the exit status of a process substitution is
# ignored by set -e, so a failing git (not a repository, unsafe directory) would pass silently.
list="$(mktemp)"
trap 'rm -f "$list"' EXIT
git -C "$root" ls-files --cached -z >"$list" || { echo "git ls-files failed in $root" >&2; exit 2; }

status=0
fixtures_total=0
while IFS= read -r -d '' f; do
  if [ ! -f "$root/$f" ]; then continue; fi   # staged for deletion, or a gitlink
  size="$(wc -c <"$root/$f")"
  size="${size//[[:space:]]/}"
  if [ "$size" -gt "$MAX_FILE" ] && ! is_allowed "$f"; then
    echo "FILE TOO BIG: $f ($size > $MAX_FILE)"
    status=1
  fi
  case "$f" in
    fixtures/*) fixtures_total=$((fixtures_total + size)) ;;
  esac
done <"$list"

if [ "$fixtures_total" -gt "$MAX_FIXTURES" ]; then
  echo "FIXTURES TOO BIG: $fixtures_total > $MAX_FIXTURES"
  status=1
fi
exit "$status"
