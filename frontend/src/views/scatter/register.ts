// Registers the scatter view type with its marks; imported by src/app/plugins.ts through its glob.
import { heatmapMark, scatterMark } from "../marks2d";
import { registerView } from "../registry";
import { scatterType } from "./index";

registerView({ ...scatterType, marks: [scatterMark, heatmapMark] });
