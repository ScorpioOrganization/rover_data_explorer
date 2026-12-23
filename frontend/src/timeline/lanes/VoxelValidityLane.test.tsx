import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { makeSchemaContext } from "../../model/schemaContext";
import { arrowResponse, arrowTable, f64, i64, utf8 } from "../../test/arrow";
import { mockFetch } from "../../test/fetchMock";
import { S0, at, testSchema } from "../../test/fixtures/schema";
import { withQueryClient } from "../../test/withQueryClient";
import { useEventLanes } from "../events";
import "../register";
import { Timeline } from "../Timeline";
import "../voxels/register";

const KEY = testSchema.session_key;
const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  lanes: useEventLanes.getState(),
};

beforeEach(() => {
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useEventLanes.setState(initial.lanes, true);
  useSessionStore.setState({ key: KEY, schema: testSchema, ctx: makeSchemaContext(testSchema) });
  useTimeStore.getState().init({ t0_ns: S0, t1_ns: at(600) });
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

type Row = [lane: string, t0: number, t1: number, label: string];
const validity = (t0: number, t1: number, label: string): Row => [
  "voxel_validity:vox",
  at(t0),
  at(t1),
  label,
];
const resolution = (t: number, label: string): Row => ["voxel_resolution:vox", at(t), at(t), label];

/** At 1000 px over 600 s. */
const ROWS: Row[] = [
  validity(0, 60, "valid"),
  validity(60, 120, "sequence_gap"),
  validity(120, 300, "valid"),
  validity(300, 360, "new_session"),
  validity(360, 600, "valid"),
  resolution(0, "0.02 m"),
  resolution(120, "0.02 m"),
  resolution(360, "0.08 m"),
];

function show(rows: Row[]) {
  mockFetch({
    [`GET /api/v1/sessions/${KEY}/timeline-events`]: () =>
      arrowResponse(
        arrowTable({
          lane: utf8(rows.map((r) => r[0])),
          t0_ns: i64(rows.map((r) => r[1])),
          t1_ns: i64(rows.map((r) => r[2])),
          label: utf8(rows.map((r) => r[3])),
          value: f64(rows.map(() => 1)),
        }),
      ),
  });
  render(withQueryClient(<Timeline />));
}

/** The blocks in the order of their time. */
const blocks = async () =>
  (await screen.findAllByTestId(/^voxel-span-/)).sort((a, b) => box(a)[0]! - box(b)[0]!);
const box = (el: Element) => [Number(el.getAttribute("x")), Number(el.getAttribute("width"))];

describe("VoxelValidityLane", () => {
  it("draws invalid intervals hatched and valid ones solid", async () => {
    show(ROWS);
    const spans = await blocks();
    expect(spans.map((s) => s.getAttribute("data-valid"))).toEqual([
      "true",
      "false",
      "true",
      "false",
      "true",
    ]);
    expect(box(spans[1]!)).toEqual([100, 100]);
    const pattern = screen.getByTestId("timeline-lane-voxels").querySelector("pattern");
    expect(pattern).not.toBeNull();
    expect(spans[1]!.getAttribute("fill")).toBe(`url(#${pattern?.id})`);
    expect(spans[0]!.hasAttribute("fill")).toBe(false);
    expect(screen.getByText("Voxel map")).toBeVisible();
  });

  it("names the reason in the tooltip", async () => {
    show(ROWS);
    const titles = (await blocks()).map((s) => s.querySelector("title")?.textContent);
    expect(titles).toEqual([
      "Voxel map recorded",
      "No voxel map: messages of the voxel map are missing",
      "Voxel map recorded",
      "No voxel map: the voxel mapper was restarted and has not sent the whole map yet",
      "Voxel map recorded",
    ]);
  });

  it("marks resolution changes", async () => {
    show(ROWS);
    await blocks();
    const marks = screen.getAllByTestId("voxel-resolution");
    // the first segment and one with the same edge are no changes
    expect(marks.map((m) => m.querySelector("title")?.textContent)).toEqual([
      "Voxel edge changes to 0.08 m",
    ]);
    expect(Number(marks[0]!.getAttribute("x1"))).toBe(600);
  });

  it("keeps a gap shorter than a pixel visible, on top of the valid time", async () => {
    show([
      validity(0, 100, "valid"),
      validity(100, 100.1, "sequence_gap"),
      validity(100.1, 600, "valid"),
    ]);
    const drawn = await screen.findAllByTestId(/^voxel-span-/);
    // the last one is drawn over the others
    expect(drawn.map((s) => s.getAttribute("data-valid"))).toEqual(["true", "true", "false"]);
    expect(box(drawn[2]!)[1]).toBeGreaterThanOrEqual(3);
  });

  it("names a row for each voxel stream when there are more than one", async () => {
    const other: Row = ["voxel_validity:vox_b", at(0), at(600), "valid"];
    show([...ROWS, other]);
    await blocks();
    expect(screen.getAllByTestId("timeline-row-name").map((e) => e.textContent)).toEqual([
      "vox",
      "vox_b",
    ]);
  });

  it("draws nothing for a session without voxels", async () => {
    show([["counter:errors_counter.data", at(1), at(1), "+1"]]);
    await waitFor(() => expect(screen.getByTestId("marker-0")).toBeInTheDocument());
    expect(screen.queryByTestId("timeline-lane-voxels")).toBeNull();
    expect(screen.queryByText("Voxel map")).toBeNull();
  });
});
