#!/usr/bin/env bash
# Tests for tools/sync_description.sh. A stub docker on PATH stands for xacro: it prints the file
# named by STUB_URDF, so no image and no network are needed.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib.sh
. "$here/lib.sh"
SYNC="$REPO_ROOT/tools/sync_description.sh"

# make_core: a rover software checkout with a description package of one visual and one collision mesh.
make_core() {
  local d; d="$(make_repo)"
  mkdir -p "$d/description/urdf" "$d/description/meshes" "$d/bin"
  echo visual >"$d/description/meshes/arm.stl"
  echo collision >"$d/description/meshes/arm_collision.stl"
  echo unused >"$d/description/meshes/unused.stl"
  cat >"$d/description/urdf/rover.urdf.xacro" <<'URDF'
<robot name="t">
  <link name="arm">
    <visual>
      <geometry>
        <mesh filename="package://description/meshes/arm.stl" />
      </geometry>
    </visual>
    <collision>
      <geometry>
        <mesh filename="package://description/meshes/arm_collision.stl" />
      </geometry>
    </collision>
  </link>
</robot>
URDF
  # shellcheck disable=SC2016
  printf '#!/usr/bin/env bash\ncat "$STUB_URDF"\n' >"$d/bin/docker"
  chmod +x "$d/bin/docker"
  git -C "$d" add -A
  git -C "$d" -c user.name=t -c user.email=t@t commit -qm core
  echo "$d"
}

# sync <core> <out dir>
sync() {
  STUB_URDF="$1/description/urdf/rover.urdf.xacro" PATH="$1/bin:$PATH" bash "$SYNC" --dir "$2" "$1"
}

test_sync_keeps_only_visual_meshes_with_relative_names() {
  local c out; c="$(make_core)"; out="$c/out"
  assert_exit 0 sync "$c" "$out"
  assert_contains 'filename="meshes/arm.stl"' "$out/rover.urdf"
  assert_exit 1 grep -q -e collision -e 'package://' "$out/rover.urdf"
  assert_exit 0 test "$(ls "$out/meshes")" = arm.stl
  assert_contains "core $(git -C "$c" rev-parse HEAD)" "$out/VERSION"
  assert_exit 0 bash "$SYNC" --check --dir "$out"
  assert_contains "ok: VERSION matches the files" -
}

test_sync_removes_self_closing_and_one_line_collisions() {
  local c out; c="$(make_core)"; out="$c/out"
  cat >"$c/description/urdf/rover.urdf.xacro" <<'URDF'
<robot name="t">
  <link name="arm">
    <collision name="none"/>
    <visual><geometry><mesh filename="package://description/meshes/arm.stl" /></geometry></visual>
    <collision><geometry><box size="1 1 1"/></geometry></collision><visual name="kept"><geometry><sphere radius="1"/></geometry></visual><collision><geometry><box size="2 2 2"/></geometry></collision>
    <collision />
    <visual name="after"><geometry><sphere radius="2"/></geometry></visual>
  </link>
</robot>
URDF
  assert_exit 0 sync "$c" "$out"
  assert_exit 1 grep -q -e '<collision' -e 'box size' "$out/rover.urdf"
  assert_contains 'mesh filename="meshes/arm.stl"' "$out/rover.urdf"
  assert_contains 'name="kept"' "$out/rover.urdf"
  assert_contains 'name="after"' "$out/rover.urdf"
}

test_sync_marks_uncommitted_changes_of_the_description() {
  local c out; c="$(make_core)"; out="$c/out"
  echo changed >"$c/description/meshes/arm.stl"
  assert_exit 0 sync "$c" "$out"
  assert_contains "core $(git -C "$c" rev-parse HEAD)-dirty" "$out/VERSION"
}

test_sync_removes_a_mesh_that_is_no_longer_used() {
  local c out; c="$(make_core)"; out="$c/out"
  mkdir -p "$out/meshes"; echo old >"$out/meshes/old.stl"
  assert_exit 0 sync "$c" "$out"
  assert_exit 1 test -e "$out/meshes/old.stl"
}

test_sync_fails_on_a_missing_mesh() {
  local c; c="$(make_core)"
  rm "$c/description/meshes/arm.stl"
  assert_exit 1 sync "$c" "$c/out"
  assert_contains "arm.stl" -
}

test_sync_fails_on_a_scaled_visual_mesh() {
  local c; c="$(make_core)"
  sed -i 's|meshes/arm.stl"|meshes/arm.stl" scale="0.001 0.001 0.001"|' \
    "$c/description/urdf/rover.urdf.xacro"
  assert_exit 1 sync "$c" "$c/out"
  assert_contains "scale" -
}

test_check_fails_on_a_changed_mesh() {
  local c out; c="$(make_core)"; out="$c/out"
  assert_exit 0 sync "$c" "$out"
  echo more >>"$out/meshes/arm.stl"
  assert_exit 1 bash "$SYNC" --check --dir "$out"
}

test_check_fails_on_an_added_file() {
  local c out; c="$(make_core)"; out="$c/out"
  assert_exit 0 sync "$c" "$out"
  echo x >"$out/meshes/extra.stl"
  assert_exit 1 bash "$SYNC" --check --dir "$out"
}

test_committed_assets_match_their_version() {
  assert_exit 0 bash "$SYNC" --check
}

run_tests
