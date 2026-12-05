import { describe, expect, it } from "vitest";
import { parseRoute, routeHash, type Route } from "./route";

describe("route", () => {
  it("parses sessions and workspace hashes and round trips", () => {
    expect(parseRoute("")).toEqual({ screen: "sessions" });
    expect(parseRoute("#")).toEqual({ screen: "sessions" });
    expect(parseRoute("#/sessions")).toEqual({ screen: "sessions" });
    expect(parseRoute("#/session/drive_1-0123456789ab")).toEqual({
      screen: "workspace",
      key: "drive_1-0123456789ab",
    });
    // unknown hashes and an empty key go to the picker
    expect(parseRoute("#/elsewhere")).toEqual({ screen: "sessions" });
    expect(parseRoute("#/session/")).toEqual({ screen: "sessions" });

    const routes: Route[] = [
      { screen: "sessions" },
      { screen: "workspace", key: "drive_1-0123456789ab" },
      { screen: "workspace", key: "odd key/with#chars" },
    ];
    for (const r of routes) expect(parseRoute(routeHash(r))).toEqual(r);
    expect(routeHash({ screen: "sessions" })).toBe("#/sessions");
    expect(routeHash({ screen: "workspace", key: "a-1" })).toBe("#/session/a-1");
  });
});
