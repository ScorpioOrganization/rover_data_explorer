#!/usr/bin/env bash
# Usage: check_r3v_licenses.sh <file>. Fails while r3v-renderer or r3v-voxelizer has no license in <file>
# (lines "<name>: <SPDX expression or none>"). A job that publishes an image with the renderer
# has to run it first (there is no such job yet).
set -u
file=${1:?usage: check_r3v_licenses.sh <licenses file>}
status=0
[[ -r $file ]] || { echo "cannot read $file"; exit 1; }
for name in r3v-renderer r3v-voxelizer; do
  value=$(sed -n "s/^$name: *//p" "$file")
  if [[ -z $value || $value == none ]]; then
    echo "$name has no license"
    status=1
  fi
done
exit $status
