// Registers the 3D scene view type with its mark; imported by src/app/plugins.ts through its glob.
import { registerView } from "../registry";
import { scene3dType } from "./index";
import { mark3d } from "./mark3d";

registerView({ ...scene3dType, marks: [mark3d] });
