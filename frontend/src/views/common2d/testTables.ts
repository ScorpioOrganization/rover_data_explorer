// Arrow tables for the tests of the 2D views, built with the types the server sends: Float64 for
// numbers, Int64 for bigint (apache-arrow 21 reads Int64 back as bigint), Utf8 for strings.
import { Float64, Int64, Table, Utf8, vectorFromArray, type Vector } from "apache-arrow";
import { arrowTable } from "../../test/arrow";

type ColValue = number | string | bigint | null;

function vector(values: ColValue[]): Vector {
  const first = values.find((v) => v !== null);
  if (typeof first === "bigint") return vectorFromArray(values as (bigint | null)[], new Int64());
  if (typeof first === "string") return vectorFromArray(values as (string | null)[], new Utf8());
  return vectorFromArray(values as (number | null)[], new Float64());
}

/**
 * A table of the given columns (same length) with schema metadata `meta`. A column of bigint is
 * Int64, of strings Utf8, of numbers (or only nulls) Float64.
 */
export function makeTable(
  cols: Record<string, (number | string | bigint | null)[]>,
  meta: Record<string, string> = {},
): Table {
  return arrowTable(
    Object.fromEntries(Object.entries(cols).map(([name, values]) => [name, vector(values)])),
    meta,
  );
}
