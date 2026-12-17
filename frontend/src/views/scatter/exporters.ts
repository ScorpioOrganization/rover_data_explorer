// The exports of a scatter: the image it shows and its rows at full resolution.
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { dataExporters, imageExporters } from "../exporters";

export const scatterExporters = [...imageExporters<ViewSpec>(), ...dataExporters<ViewSpec>()];
