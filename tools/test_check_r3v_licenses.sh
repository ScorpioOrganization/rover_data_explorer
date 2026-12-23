#!/usr/bin/env bash
# Tests tools/check_r3v_licenses.sh, the gate which keeps an unlicensed renderer out of published images.
set -u
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
failed=0
passed=0

check() { # name, expected exit, expected output part, file content
  printf '%s\n' "$4" > "$tmp/licenses"
  out=$("$here/check_r3v_licenses.sh" "$tmp/licenses" 2>&1)
  code=$?
  if [[ $code == "$2" && $out == *"$3"* ]]; then
    passed=$((passed + 1))
  else
    echo "FAIL $1: exit $code, output: $out"
    failed=1
  fi
}

check "renderer without license" 1 "r3v-renderer has no license" $'r3v-renderer: none\nr3v-voxelizer: MIT'
check "voxelizer without license" 1 "r3v-voxelizer has no license" $'r3v-renderer: MIT\nr3v-voxelizer: none'
check "both licensed" 0 "" $'r3v-renderer: MIT AND Apache-2.0\nr3v-voxelizer: MIT'
check "line missing" 1 "r3v-voxelizer has no license" 'r3v-renderer: MIT'

out=$("$here/check_r3v_licenses.sh" "$tmp/absent" 2>&1)
code=$?
if [[ $code == 1 && $out == *"cannot read"* && $out != *"no license"* ]]; then
  passed=$((passed + 1))
else
  echo "FAIL missing file: exit $code, output: $out"
  failed=1
fi

[[ $failed == 0 ]] && echo "$passed checks passed"
exit $failed
