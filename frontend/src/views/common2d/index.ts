// The shared kit of the 2D views (map, scatter, bar, histogram, summary).
export { numCol, strCol, tableMeta } from "./arrow";
export { axisValue, fieldAxis, type TimeDisplay } from "./axis";
export { VIRIDIS, categoricalColor, categoryIndex } from "./colors";
export { equalScaleRanges, niceWidth, scaleBar, type Bounds } from "./scale";
export { OTHER_SPLIT, cellsFromTable, splitName, splitOrder, type Cell } from "./cells";
export { formatDurationS } from "./duration";
export { binsRaisedNote, onBinsOf } from "./binSize";
export { colorBar, colorValue, onScale } from "./colorScale";
export { drawCell, type RenderItem } from "./drawCell";
export { hasValue, isCategorical, isNumeric } from "./fields";
export { isBinnedTable, pointColumns, type PointColumns } from "./points";
export {
  aggregateLine,
  aggregateName,
  rangeLine,
  readoutLines,
  tooltipElement,
  type TooltipTable,
} from "./readout";
export { tooltipSpecs, type TooltipLayer } from "./tooltipSpecs";
export { boolText, isPlainNumber, isState, unitOf } from "./values";
export { TEST_SCHEMA } from "./testSchema";
export { makeTable } from "./testTables";
