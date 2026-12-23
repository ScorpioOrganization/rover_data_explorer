import { beforeEach, describe, expect, it } from "vitest";
import "../../app/plugins";
import { useSessionStore } from "../../app/stores/sessionStore";
import { HELP_TOPIC_IDS } from "../../help/topics";
import { NO_ENCODINGS, emptyViewSpec } from "../../model/viewSpec";
import { voxelCtx, voxelSchema } from "../../test/voxels";
import { testCtx } from "../../test/viewTypes";
import { TEST_SCHEMA } from "../common2d/testSchema";
import { makeSchemaContext } from "../../model/schemaContext";
import { getViewType, markOf } from "../registry";
import { voxelEntry } from "./index";

const initialSession = useSessionStore.getState();
beforeEach(() => useSessionStore.setState(initialSession, true));

const plain = makeSchemaContext(TEST_SCHEMA);
// the second entry sorts first
const ctx = voxelCtx("voxels_b", "voxels_a");

function type() {
  const t = getViewType("scene3d");
  if (!t) throw new Error("no scene3d type");
  return t;
}
function mark() {
  const [m] = type().marks;
  if (!m) throw new Error("no mark");
  return m;
}

describe("scene3d view type", () => {
  it("registers kind scene3d", () => {
    expect(type().marks.map((m) => m.id)).toEqual(["3d"]);
    expect(type().shelves.map((s) => s.id)).toEqual(["color"]);
  });

  it("has help topic view.scene3d", () => {
    expect(type().help).toBe("view.scene3d");
    expect(HELP_TOPIC_IDS).toContain("view.scene3d");
  });

  it("accepts an empty encoding", () => {
    expect(type().accepts(NO_ENCODINGS, ctx)).toBe(true);
  });

  it("reads the voxel entry from align.base", () => {
    const spec = type().defaults(ctx);
    expect(spec.align?.base).toBe("voxels_a");
    expect(voxelEntry(spec)).toBe("voxels_a");
    expect(voxelEntry(type().defaults(plain))).toBeNull();
    expect(voxelEntry(emptyViewSpec("scene3d"))).toBeNull();
  });

  it("defaults colorMode to height and mapTime to playhead", () => {
    expect(type().defaults(ctx).style).toEqual({
      colorMode: "height",
      mapTime: "playhead",
      showRobot: true,
      showPath: true,
      showMarkers: true,
      cropEdgeM: 12,
    });
  });

  it("offers PNG and no SVG", () => {
    expect(type().exporters.map((e) => e.id)).toEqual(["png"]);
  });

  it("asks nothing of /query", () => {
    const spec = type().defaults(testCtx);
    expect(type().asked?.(spec)).toBeNull();
  });
});

describe("3d mark", () => {
  it("accepts when the session has a voxel_stream topic", () => {
    expect(mark().accepts(NO_ENCODINGS, ctx)).toBe(true);
  });

  it("does not accept without one", () => {
    expect(mark().accepts(NO_ENCODINGS, plain)).toBe(false);
  });

  it("apply makes a scene3d view and keeps id and title", () => {
    const from = { ...emptyViewSpec("timeseries"), title: "Mine" };
    const to = mark().apply(from, ctx);
    expect(to).toMatchObject({ kind: "scene3d", id: from.id, title: "Mine" });
    expect(to.align?.base).toBe("voxels_a");
    useSessionStore.setState({ key: "k", schema: voxelSchema("v"), ctx: voxelCtx("v") });
    expect(markOf(to)).toBe("3d");
  });
});
