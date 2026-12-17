// Results of kind summary as the server sends them, for the tests of this folder.
import type { Table } from "apache-arrow";
import type { Aggregate } from "../../model/generated/Aggregate";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { TEST_SCHEMA, makeTable } from "../common2d";

export const ctx = makeSchemaContext(TEST_SCHEMA);
export const CURRENT = "vesc1_current.data";
export const STATE = "autonomy_manager_state.state";
export const LINK = "routerboard_base_link_2_4ghz.link_up";

type Row = [field: string, stat: string, value: number | null, label?: string];

export const CURRENT_ROWS: Row[] = [
  [CURRENT, "min", 10],
  [CURRENT, "max", 20],
  [CURRENT, "mean", 15],
  [CURRENT, "count", 360],
];
export const STATE_ROWS: Row[] = [
  [STATE, "count", 5],
  [STATE, "time_in_state", 10, "IDLE"],
  [STATE, "time_in_state", 80, "EXECUTE"],
  [STATE, "time_in_state", 10, "FINISH"],
  [STATE, "time_in_state", 80, "CANCEL"],
];

export function summaryTable(
  rows: Row[],
  missing: string[] = [],
  inWindow = 365,
  kept = inWindow,
): Table {
  return makeTable(
    {
      field: rows.map((r) => r[0]),
      stat: rows.map((r) => r[1]),
      value: rows.map((r) => r[2]),
      label: rows.map((r) => r[3] ?? ""),
    },
    {
      "rde.kind": "summary",
      "rde.downsampled": "false",
      "rde.base_entry": "",
      "rde.rows_in_window": String(inWindow),
      "rde.rows_after_conditions": String(kept),
      "rde.unmatched_series": "[]",
      "rde.bucket_ns": "0",
      "rde.missing_fields": missing.join(","),
    },
  );
}

export function summarySpec(...fields: [string, Aggregate?][]): ViewSpec {
  const spec = emptyViewSpec("summary");
  const y = fields.map(([field, aggregate]) => ({
    field,
    aggregate: aggregate ?? null,
    bin: null,
    time_format: null,
    use_stamp: false,
  }));
  return { ...addFieldToSpec(spec, CURRENT, "y"), encodings: { ...spec.encodings, y } };
}
