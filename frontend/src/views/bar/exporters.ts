// The exports of a bar chart: the image it shows and its rows.
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { dataExporters, imageExporters } from "../exporters";

export const barExporters = [...imageExporters<ViewSpec>(), ...dataExporters<ViewSpec>()];
