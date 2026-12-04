import { beforeEach, describe, expect, it } from "vitest";
import { apiErrorResponse, mockFetch } from "../../test/fetchMock";
import { testSchema } from "../../test/fixtures/schema";
import { useSessionStore } from "./sessionStore";

const initial = useSessionStore.getState();
const KEY = testSchema.session_key;
const path = `/api/v1/sessions/${KEY}/schema`;

beforeEach(() => {
  useSessionStore.setState(initial, true);
});

const st = () => useSessionStore.getState();

describe("sessionStore", () => {
  it("open loads the schema and builds the context; close clears them", async () => {
    mockFetch({ [`GET ${path}`]: () => Response.json(testSchema) });
    const opening = st().open(KEY);
    expect(st().key).toBe(KEY);
    expect(st().schema).toBeNull();
    await opening;
    expect(st().schema).toEqual(testSchema);
    expect(st().ctx?.holdS("vesc1_temperature")).toBe(25);
    st().close();
    expect(st()).toMatchObject({ key: null, schema: null, ctx: null });
  });

  it("open rejects with the API error and leaves no session open", async () => {
    mockFetch({ [`GET ${path}`]: () => apiErrorResponse(409, "stale") });
    await expect(st().open(KEY)).rejects.toMatchObject({ code: "stale" });
    expect(st()).toMatchObject({ key: null, schema: null, ctx: null });
  });

  it("a later open wins over an earlier one still loading", async () => {
    let release: (r: Response) => void = () => {};
    const other = { ...testSchema, session_key: "other" };
    mockFetch({
      [`GET ${path}`]: () => new Promise<Response>((r) => (release = r)),
      "GET /api/v1/sessions/other/schema": () => Response.json(other),
    });
    const first = st().open(KEY);
    await st().open("other");
    release(Response.json(testSchema));
    await first;
    expect(st().key).toBe("other");
    expect(st().schema?.session_key).toBe("other");
  });

  it("follows ingest events per session key", () => {
    st().onIngestEvent("a", { type: "started", entries: 0 });
    expect(st().ingest.a).toEqual({ progress: 0, warnings: [] });
    st().onIngestEvent("a", { type: "progress", fraction: 0.25 });
    st().onIngestEvent("a", { type: "entry_done", entry: "robot_pose", records: 60 });
    const warning = { code: "cut_tail", count: 1, detail: "" };
    st().onIngestEvent("a", { type: "warning", entry: "robot_pose", warning });
    st().onIngestEvent("b", { type: "progress", fraction: 0.9 });
    expect(st().ingest.a).toEqual({ progress: 0.25, warnings: [warning] });
    st().onIngestEvent("a", { type: "progress", fraction: 1 });
    st().onIngestEvent("a", { type: "finished", ok: true });
    expect(st().ingest.a).toEqual({ progress: 1, warnings: [warning], finished: true, ok: true });
    expect(st().ingest.b).toEqual({ progress: 0.9, warnings: [] });
    // a new ingest of the same key starts over
    st().onIngestEvent("a", { type: "started", entries: 12 });
    expect(st().ingest.a).toEqual({ progress: 0, warnings: [] });
    st().onIngestEvent("c", { type: "finished", ok: false });
    expect(st().ingest.c).toEqual({ progress: 0, warnings: [], finished: true, ok: false });
  });
});
