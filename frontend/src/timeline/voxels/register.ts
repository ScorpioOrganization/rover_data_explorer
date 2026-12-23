// The voxel validity lane of the timeline (order 50, the place timeline/register.ts keeps free).
import { i18nKey } from "../../i18n/keys";
import { useEventLanes } from "../events";
import { registerTimelineLane } from "../lanes";
import { VOXEL_ROW_PX, VoxelValidityLane, voxelEntries } from "../lanes/VoxelValidityLane";

registerTimelineLane({
  id: "voxels",
  order: 50,
  label: i18nKey.t("timeline.voxels.lane"),
  // a name per stream only when there is more than one to tell apart
  get rows() {
    const entries = voxelEntries(useEventLanes.getState().lanes);
    return entries.length > 1 ? () => entries : undefined;
  },
  get height() {
    return voxelEntries(useEventLanes.getState().lanes).length * VOXEL_ROW_PX;
  },
  visible: () => voxelEntries(useEventLanes.getState().lanes).length > 0,
  Component: VoxelValidityLane,
});
