// The words of the tiles, shared by the view and its image.
import type { TFunction } from "i18next";
import { AGGREGATES } from "../../builder/ChipMenu";
import { formatDurationS } from "../common2d";
import type { TileState } from "./tiles";

/** The name of a statistic, as in the menu that chooses it. */
export function statName(stat: string, t: TFunction): string {
  const key = AGGREGATES.find(([id]) => id === stat)?.[1];
  return key ? t(key) : stat;
}

export const stateText = (s: TileState, t: TFunction) => ({
  time: formatDurationS(s.seconds, t),
  percent: t("summary.percent", { value: s.percent }),
});
