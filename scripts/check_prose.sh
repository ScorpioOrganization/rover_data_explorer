#!/usr/bin/env bash
# Prose uses plain characters: no en dash, em dash or curly quotes (U+2013, U+2014, U+2018,
# U+2019, U+201C, U+201D) in tracked *.md, frontend/src/i18n/**/*.json, schemas/**/*.yaml and
# templates/*.json. Other characters (for example the degree sign) are allowed.
# Usage: scripts/check_prose.sh [--root DIR]   (default: the repository of this script)
# Exit 2 when git fails. Exit 1 with "<file>:<line>: <char name>" for each occurrence.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
while [ $# -gt 0 ]; do
  case "$1" in
    --root) root="$2"; shift 2 ;;
    *) echo "usage: $0 [--root DIR]" >&2; exit 2 ;;
  esac
done

# UTF-8 bytes of the forbidden characters, searched byte wise so no locale is needed.
export LC_ALL=C
chars=($'\xe2\x80\x93' $'\xe2\x80\x94' $'\xe2\x80\x98' $'\xe2\x80\x99' $'\xe2\x80\x9c' $'\xe2\x80\x9d')
names=("EN DASH" "EM DASH" "LEFT SINGLE QUOTATION MARK" "RIGHT SINGLE QUOTATION MARK"
  "LEFT DOUBLE QUOTATION MARK" "RIGHT DOUBLE QUOTATION MARK")

# The file list is read into a temp file first: the exit status of a process substitution is
# ignored by set -e, so a failing git (not a repository, unsafe directory) would pass silently.
list="$(mktemp)"
trap 'rm -f "$list"' EXIT
git -C "$root" ls-files --cached -z >"$list" || { echo "git ls-files failed in $root" >&2; exit 2; }

status=0
while IFS= read -r -d '' f; do
  if [ ! -f "$root/$f" ]; then continue; fi
  for i in "${!chars[@]}"; do
    while IFS= read -r n; do
      echo "$f:$n: ${names[$i]}"
      status=1
    done < <(grep -nF -e "${chars[$i]}" -- "$root/$f" | cut -d: -f1 || true)
  done
done < <(grep -zE '(\.md|^frontend/src/i18n/(.*/)?[^/]*\.json|^schemas/(.*/)?[^/]*\.yaml|^templates/[^/]*\.json)$' "$list" || true)
exit "$status"
