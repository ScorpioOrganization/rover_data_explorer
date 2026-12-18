// Test data of the events view: the test session plus a warnings counter and a bool topic, and
// Events results (interfaces.md "Query result layouts") as the server sends them. Used by tests only.
import type { Table } from "apache-arrow";
import type { SessionSchema } from "../../model/generated/SessionSchema";
import type { TopicInfo } from "../../model/generated/TopicInfo";
import { makeSchemaContext } from "../../model/schemaContext";
import { arrowTable, i64, utf8 } from "../../test/arrow";
import { at, fieldInfo, testSchema } from "../../test/fixtures/schema";

const errorsTopic = testSchema.topics.find((t) => t.entry === "errors_counter") as TopicInfo;

export const eventsSchema: SessionSchema = {
  ...testSchema,
  topics: [
    ...testSchema.topics,
    {
      ...errorsTopic,
      entry: "warnings_counter",
      fields: [fieldInfo("warnings_counter.data", "int", { role: "counter", min: 0, max: 9 })],
    },
    {
      ...errorsTopic,
      entry: "estop",
      full_type: "std_msgs/Bool",
      short_type: "Bool",
      fields: [fieldInfo("estop.data", "bool")],
    },
  ],
};

export const eventsCtx = makeSchemaContext(eventsSchema);

/** One row of an Events result; times in seconds since the session start. */
export interface EventRow {
  lane: string;
  s0: number;
  s1: number;
  label: string;
  value: number | null;
  /** Texts of the Tooltip fields at s0, by FieldRef. */
  tips?: Record<string, string | null>;
}

/** An Events result of `rows` with the rde.* metadata (overridden by `meta`). */
export function eventsTable(rows: EventRow[], meta: Record<string, string> = {}): Table {
  return arrowTable(
    {
      lane: utf8(rows.map((r) => r.lane)),
      t0_ns: i64(rows.map((r) => at(r.s0))),
      t1_ns: i64(rows.map((r) => at(r.s1))),
      label: utf8(rows.map((r) => r.label)),
      value: i64(rows.map((r) => r.value)),
      ...Object.fromEntries(
        [...new Set(rows.flatMap((r) => Object.keys(r.tips ?? {})))].map((f) => [
          `tooltip:${f}`,
          utf8(rows.map((r) => r.tips?.[f] ?? null)),
        ]),
      ),
    },
    {
      "rde.kind": "events",
      "rde.downsampled": "false",
      "rde.base_entry": "",
      "rde.rows_in_window": String(rows.length),
      "rde.rows_after_conditions": String(rows.length),
      "rde.unmatched_series": "[]",
      "rde.bucket_ns": "0",
      "rde.truncated": "false",
      "rde.total_rows": String(rows.length),
      ...meta,
    },
  );
}

/** Autonomy state bands and counter markers in the window 100 s to 200 s. */
export const sampleRows: EventRow[] = [
  { lane: "autonomy_manager_state.state", s0: 90, s1: 130, label: "EXECUTE", value: 1 },
  { lane: "autonomy_manager_state.state", s0: 130, s1: 170, label: "HALT", value: 2 },
  { lane: "autonomy_manager_state.state", s0: 170, s1: 250, label: "RESUME", value: 3 },
  { lane: "errors_counter.data", s0: 150, s1: 150, label: "+1", value: 2 },
  { lane: "warnings_counter.data", s0: 160, s1: 160, label: "+2", value: 4 },
];
