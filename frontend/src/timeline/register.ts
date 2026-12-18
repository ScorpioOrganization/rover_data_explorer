// The timeline region and its M2 lanes (availability 10, autonomy state 20, errors and warnings
// 30, conditions 40). Order 50 is kept for the voxel lane, registered by M6 from its own folder.
import { registerRegion } from "../app/regions";
import { useSessionStore } from "../app/stores/sessionStore";
import { i18nKey } from "../i18n/keys";
import { useEventLanes } from "./events";
import { AUTONOMY_STATE_LANE, registerTimelineLane } from "./lanes";
import {
  AVAILABILITY_ROW_PX,
  AvailabilityLane,
  currentAvailabilityEntries,
} from "./lanes/AvailabilityLane";
import { AutonomyLane } from "./lanes/AutonomyLane";
import {
  CONDITION_ROW_PX,
  CONDITION_SUMMARY_PX,
  ConditionsLane,
  enabledConditionCount,
} from "./lanes/ConditionsLane";
import { MarkersLane } from "./lanes/MarkersLane";
import { Timeline } from "./Timeline";

registerRegion("timeline", Timeline);

registerTimelineLane({
  id: "availability",
  order: 10,
  label: i18nKey.t("timeline.lane.availability"),
  get height() {
    return currentAvailabilityEntries().length * AVAILABILITY_ROW_PX;
  },
  rows: currentAvailabilityEntries,
  visible: () => currentAvailabilityEntries().length > 0,
  Component: AvailabilityLane,
});

registerTimelineLane({
  id: "autonomy",
  order: 20,
  label: i18nKey.t("timeline.lane.autonomy"),
  height: 16,
  visible: () => useEventLanes.getState().lanes.has(AUTONOMY_STATE_LANE),
  Component: AutonomyLane,
});

registerTimelineLane({
  id: "markers",
  order: 30,
  label: i18nKey.t("timeline.lane.markers"),
  height: 14,
  visible: () => useSessionStore.getState().key !== null,
  Component: MarkersLane,
});

registerTimelineLane({
  id: "conditions",
  order: 40,
  label: i18nKey.t("timeline.lane.conditions"),
  get height() {
    return CONDITION_SUMMARY_PX + enabledConditionCount() * CONDITION_ROW_PX + 1;
  },
  visible: () => enabledConditionCount() > 0,
  Component: ConditionsLane,
});
