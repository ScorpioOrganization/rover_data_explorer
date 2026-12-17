// The exports of a bar chart: the image it shows and its rows.
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { dataExporters, imageExporters } from "../exporters";
import { askedSpec } from "./defaults";

export const barExporters = [...imageExporters<ViewSpec>(), ...dataExporters<ViewSpec>(askedSpec)];
