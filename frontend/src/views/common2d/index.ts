// The shared kit of the 2D views (map, scatter, bar, histogram, summary).
export { numCol, strCol, tableMeta } from "./arrow";
export { axisValue, fieldAxis, type TimeDisplay } from "./axis";
export { VIRIDIS, categoricalColor, categoryIndex } from "./colors";
export { equalScaleRanges, niceWidth, scaleBar, type Bounds } from "./scale";
export { cellsFromTable, splitName, type Cell } from "./cells";
export { formatDurationS } from "./duration";
export { binsRaisedNote } from "./binSize";
export { colorBar, colorValue, onScale } from "./colorScale";
export { drawCell, type RenderItem } from "./drawCell";
export { isBinnedTable, pointColumns, type PointColumns } from "./points";
export { readoutLines, tooltipElement, type TooltipTable } from "./readout";
export { tooltipSpecs, type TooltipLayer } from "./tooltipSpecs";
export { boolText, isState, unitOf } from "./values";
export { TEST_SCHEMA } from "./testSchema";
export { makeTable } from "./testTables";
