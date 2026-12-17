import { describe, expect, it } from "vitest";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec } from "../../model/viewSpec";
import { defaults } from "../map2d/defaults";
import { TEST_SCHEMA } from "./testSchema";
import { tooltipSpecs } from "./tooltipSpecs";

const ctx = makeSchemaContext(TEST_SCHEMA);
const SIGNAL = "routerboard_base_link_2_4ghz.signal_dbm";

const plain = (field: string) => ({
  field,
  aggregate: null,
  bin: null,
  time_format: null,
  use_stamp: false,
});

describe("tooltipSpecs", () => {
  const binned = () => {
    const spec = addFieldToSpec(defaults(ctx), SIGNAL, "color");
    const bin = { width: 2 };
    const e = spec.encodings;
    return {
      ...spec,
      encodings: {
        ...e,
        x: e.x && { ...e.x, bin },
        y: e.y.map((y) => ({ ...y, bin })),
        color: e.color && { ...e.color, aggregate: "mean" as const },
      },
      align: {
        base: "routerboard_base_link_2_4ghz",
        method: "nearest" as const,
        tolerance_s: null,
      },
    };
  };

  it("reads each Tooltip field as the colour of the same rows", () => {
    const spec = addFieldToSpec(defaults(ctx), "ping_2_4_ghz.data", "tooltip");
    const [tip] = tooltipSpecs(spec, ctx);
    expect(tip?.spec.encodings.color?.field).toBe("ping_2_4_ghz.data");
    // the base of the main view, or the rows would be the ones of the ping topic
    expect(tip?.spec.align?.base).toBe("robot_pose");
    expect(tooltipSpecs(defaults(ctx), ctx)).toEqual([]);
  });

  it("a Tooltip query keeps the base topic and the header stamps of the main one", () => {
    const tooltip = { ...plain("ping_2_4_ghz.data"), use_stamp: true };
    const spec = binned();
    const e = spec.encodings;
    const color = e.color && { ...e.color, use_stamp: true };
    const own = { ...plain(SIGNAL), aggregate: "max" as const };
    const [ping, signal] = tooltipSpecs(
      { ...spec, encodings: { ...e, color, tooltip: [tooltip, own] } },
      ctx,
    );
    // the radio topic stays in the query and on its stamps; ping is on them in no other query
    expect(ping?.spec.encodings.size).toMatchObject({ field: SIGNAL, use_stamp: true });
    expect(ping?.spec.encodings.color).toMatchObject({ use_stamp: false });
    expect(signal?.spec.encodings.color).toMatchObject({ aggregate: "max", use_stamp: true });
  });

  it("a Tooltip query has an id per field and aggregate", () => {
    const tooltip = [
      { ...plain(SIGNAL), aggregate: "min" as const },
      { ...plain(SIGNAL), aggregate: "max" as const },
      { ...plain(SIGNAL), aggregate: "max" as const },
    ];
    const spec = defaults(ctx);
    const tips = tooltipSpecs({ ...spec, encodings: { ...spec.encodings, tooltip } }, ctx);
    expect(tips.map((l) => l.encoding.aggregate)).toEqual(["min", "max"]);
    expect(new Set(tips.map((l) => l.id)).size).toBe(2);
  });

  it("only the first Y decides the base topic", () => {
    const spec = defaults(ctx);
    const y = [...spec.encodings.y, plain("vesc1_current.data")];
    const [tip] = tooltipSpecs(
      { ...spec, encodings: { ...spec.encodings, y, tooltip: [plain("ping_2_4_ghz.data")] } },
      ctx,
    );
    expect(tip?.spec.encodings.y).toHaveLength(1);
    expect(tip?.spec.align?.base).toBe("robot_pose");
  });
});
