// The docking area region and the New view menu items (imported by src/app/plugins.ts).
import { registerRegion } from "../regions";
import { DockingArea } from "./DockingArea";
import { registerNewViewItems } from "./newView";

registerRegion("docking", DockingArea);
registerNewViewItems();
