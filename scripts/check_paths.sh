#!/usr/bin/env bash
# No tracked path may contain a character Windows cannot check out: : \ * ? " < > |
# or have a component that ends in a dot or a space.
# Usage: scripts/check_paths.sh [--root DIR]   (default: the repository of this script)
# Exit 2 when git fails. Exit 1 with "BAD PATH: <path>" for each offender.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
while [ $# -gt 0 ]; do
  case "$1" in
    --root) root="$2"; shift 2 ;;
    *) echo "usage: $0 [--root DIR]" >&2; exit 2 ;;
  esac
done

# The file list is read into a temp file first: the exit status of a process substitution is
# ignored by set -e, so a failing git (not a repository, unsafe directory) would pass silently.
list="$(mktemp)"
trap 'rm -f "$list"' EXIT
git -C "$root" ls-files --cached -z >"$list" || { echo "git ls-files failed in $root" >&2; exit 2; }

status=0
while IFS= read -r -d '' p; do
  case "$p" in
    *[':\*?"<>|']* | *'.'/* | *'.' | *' '/* | *' ')
      echo "BAD PATH: $p"
      status=1
      ;;
  esac
done <"$list"
exit "$status"
