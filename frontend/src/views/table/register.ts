// Registers the table view type; imported by src/app/plugins.ts through its glob.
import { registerView } from "../registry";
import { tableType } from "./index";

registerView(tableType);
