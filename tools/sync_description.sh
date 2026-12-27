#!/usr/bin/env bash
# Copies the robot model of the 3D view from the rover software's description package into
# frontend/public/robot-local/ (ignored by git, served at /robot/ in place of the stand-in): the URDF made by xacro, without collision geometry
# and with mesh names relative to it, the visual meshes, and VERSION (the core revision and the
# sha256 of every file). core is only read.
# Usage: tools/sync_description.sh [--dir DIR] <path to core>   sync (Docker, needs the network
#                                                                when the image lacks xacro)
#        tools/sync_description.sh --check [--dir DIR]           the files match VERSION
# Settings (environment variables):
#   RDE_XACRO_IMAGE   the ROS image that runs xacro. Default: ros:humble-ros-base, by digest.
#                     ros-humble-xacro is installed in the throwaway container when it lacks it.
set -euo pipefail
export LC_ALL=C

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
IMAGE="${RDE_XACRO_IMAGE:-ros:humble-ros-base@sha256:c9216ad36f6d7c69994cb192df28f6d325766dc2e0851f0c2809f438d7e5c221}"
URDF=rover.urdf

usage() {
  echo "usage: $0 [--dir DIR] <path to core> | --check [--dir DIR]" >&2
  exit 2
}

out="$ROOT/frontend/public/robot-local"
check=0
core=""
while [ $# -gt 0 ]; do
  case "$1" in
    --check) check=1; shift ;;
    --dir) [ $# -ge 2 ] || usage; out="$2"; shift 2 ;;
    -*) usage ;;
    *) core="$1"; shift ;;
  esac
done

# The hash lines of every file of a robot folder but VERSION, sorted by name.
hashes() {
  (cd "$1" && find . -type f ! -name VERSION -printf '%P\n' | sort | xargs -r -d '\n' sha256sum)
}

if [ "$check" -eq 1 ]; then
  if [ ! -f "$out/VERSION" ]; then
    echo "no VERSION in $out" >&2
    exit 1
  fi
  if ! diff <(tail -n +2 "$out/VERSION") <(hashes "$out") >&2; then
    echo "VERSION does not match the files; run $0 <path to core>" >&2
    exit 1
  fi
  echo "ok: VERSION matches the files"
  exit 0
fi

[ -n "$core" ] || usage
description="$(cd "$core/description" && pwd -P)"
rev="$(git -C "$core" rev-parse HEAD)"
if [ -n "$(git --no-optional-locks -C "$core" status --porcelain -- description)" ]; then rev="$rev-dirty"; fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/meshes"

# Only the URDF goes to stdout.
# shellcheck disable=SC2016
docker run --rm -v "$description:/description:ro" "$IMAGE" bash -c '
  set -e
  source /opt/ros/humble/setup.bash
  if ! command -v xacro >/dev/null; then
    { apt-get update && apt-get install -y --no-install-recommends ros-humble-xacro; } >&2
    source /opt/ros/humble/setup.bash
  fi
  xacro /description/urdf/rover.urdf.xacro
' >"$tmp/xacro.urdf"

# Collision geometry is not drawn. A tag may be on one line, several to a line or self closing;
# one named in a comment does not count, so comments are matched first and kept.
perl -0pe 's{(<!--.*?-->)|[ \t]*(?:<collision\b[^>]*/>|<collision\b[^>]*>.*?</collision\s*>)[ \t]*\n?}
    {$1 // ""}ges;
  s{package://description/meshes/}{meshes/}g' "$tmp/xacro.urdf" >"$tmp/$URDF"
rm "$tmp/xacro.urdf"

if grep -q 'package://' "$tmp/$URDF"; then
  echo "a mesh of another package: $(grep -m 1 'package://' "$tmp/$URDF")" >&2
  exit 1
fi
if grep -q '<mesh [^>]*scale=' "$tmp/$URDF"; then
  echo "a mesh with a scale, which the 3D view does not apply" >&2
  exit 1
fi
while IFS= read -r mesh; do
  case "$mesh" in
    */* | ..*) echo "unexpected mesh name: $mesh" >&2; exit 1 ;;
  esac
  cp "$description/meshes/$mesh" "$tmp/meshes/$mesh"
done < <(grep -o 'filename="meshes/[^"]*"' "$tmp/$URDF" | sed 's|^filename="meshes/||; s|"$||' | sort -u)

{ echo "core $rev"; hashes "$tmp"; } >"$tmp/VERSION"

mkdir -p "$out"
rm -rf "$out/meshes"
cp -r "$tmp/meshes" "$tmp/$URDF" "$tmp/VERSION" "$out/"
chmod -R u=rwX,go=rX "$out"
echo "synced core $rev to $out"
