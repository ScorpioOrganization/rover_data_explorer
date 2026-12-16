// The exports of a map: the image it shows and its rows at full resolution.
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { dataExporters, imageExporters } from "../exporters";

export const map2dExporters = [...imageExporters<ViewSpec>(), ...dataExporters<ViewSpec>()];
