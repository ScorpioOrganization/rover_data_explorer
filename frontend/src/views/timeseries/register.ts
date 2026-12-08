// Registers the time series view type; imported by src/app/plugins.ts through its glob.
import { registerView } from "../registry";
import { timeSeriesType } from "./index";

registerView(timeSeriesType);
