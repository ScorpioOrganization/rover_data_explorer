// Registers the histogram view type with its marks; imported by src/app/plugins.ts through its glob.
import { histogramMark } from "../marks2d";
import { registerView } from "../registry";
import { histogramType } from "./index";

registerView({ ...histogramType, marks: [histogramMark] });
