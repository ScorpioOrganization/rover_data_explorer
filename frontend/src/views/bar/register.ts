// Registers the bar view type with its marks; imported by src/app/plugins.ts through its glob.
import { barMark } from "../marks2d";
import { registerView } from "../registry";
import { barType } from "./index";

registerView({ ...barType, marks: [barMark] });
