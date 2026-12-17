// Registers the summary view type with its marks; imported by src/app/plugins.ts through its glob.
import { summaryMark } from "../marks2d";
import { registerView } from "../registry";
import { summaryType } from "./index";

registerView({ ...summaryType, marks: [summaryMark] });
