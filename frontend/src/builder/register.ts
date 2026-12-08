// The inspector region (mark, shelves, show me, align on, style, export of the selected view);
// imported by src/app/plugins.ts through its glob.
import { registerRegion } from "../app/regions";
import { Inspector } from "./Inspector";

registerRegion("inspector", Inspector);
