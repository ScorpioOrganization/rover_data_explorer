// The exports of a summary: the tiles as an image and the rows of the result.
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { dataExporters, imageExporters } from "../exporters";

export const summaryExporters = [...imageExporters<ViewSpec>(), ...dataExporters<ViewSpec>()];
