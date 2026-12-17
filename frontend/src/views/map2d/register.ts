// Registers the Map 2D view type with its marks; imported by src/app/plugins.ts through its glob.
import { heatmapMark, pathMark } from "../marks2d";
import { registerView } from "../registry";
import { map2dType } from "./index";

registerView({ ...map2dType, marks: [pathMark, heatmapMark] });
