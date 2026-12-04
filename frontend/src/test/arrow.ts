// Arrow tables for tests: columns built with explicit types, schema metadata (the rde.* keys of
// query results) and the IPC stream bytes the server sends.
import {
  Float64,
  Int64,
  RecordBatch,
  Schema,
  Table,
  Uint32,
  Uint64,
  Utf8,
  tableToIPC,
  vectorFromArray,
  type Vector,
} from "apache-arrow";

const big = (vals: (number | null)[]) => vals.map((v) => (v === null ? null : BigInt(v)));

export const f64 = (vals: (number | null)[]) => vectorFromArray(vals, new Float64());
export const i64 = (vals: (number | null)[]) => vectorFromArray(big(vals), new Int64());
export const u64 = (vals: (number | null)[]) => vectorFromArray(big(vals), new Uint64());
export const u32 = (vals: (number | null)[]) => vectorFromArray(vals, new Uint32());
export const utf8 = (vals: (string | null)[]) => vectorFromArray(vals, new Utf8());

/** A table of the given columns (same length) with schema metadata `meta`. */
export function arrowTable(cols: Record<string, Vector>, meta: Record<string, string> = {}): Table {
  const plain = new Table(cols);
  const schema = new Schema(plain.schema.fields, new Map(Object.entries(meta)));
  return new Table(
    schema,
    plain.batches.map((b) => new RecordBatch(schema, b.data)),
  );
}

/** The Arrow IPC stream of a table, as the server answers a query. */
export function arrowBytes(t: Table): Uint8Array {
  return tableToIPC(t, "stream");
}

/** A Response with the IPC stream of `t` and the Arrow content type. */
export function arrowResponse(t: Table): Response {
  return new Response(arrowBytes(t).slice(), {
    status: 200,
    headers: { "Content-Type": "application/vnd.apache.arrow.stream" },
  });
}
