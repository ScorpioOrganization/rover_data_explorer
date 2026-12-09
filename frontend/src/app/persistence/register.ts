// Workspace autosave (a session effect) and the header Export menu; imported by
// src/app/plugins.ts through its glob.
import { registerSessionEffect } from "../regions";
import { registerExportMenu } from "./exportMenu";
import { useWorkspacePersistence } from "./useWorkspacePersistence";

registerSessionEffect("persistence", useWorkspacePersistence);
registerExportMenu();
