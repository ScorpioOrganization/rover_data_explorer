// Registers the events and states view type; imported by src/app/plugins.ts through its glob.
import { registerView } from "../registry";
import { eventsType } from "./index";

registerView(eventsType);
