// The exports of a histogram: the image it shows and its rows.
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { dataExporters, imageExporters } from "../exporters";

export const histogramExporters = [...imageExporters<ViewSpec>(), ...dataExporters<ViewSpec>()];
