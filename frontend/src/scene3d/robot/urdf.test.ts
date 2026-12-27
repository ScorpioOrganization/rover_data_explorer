import { describe, expect, it } from "vitest";
import { linearColor, linkNames, meshUrl, visualColor } from "./urdf";

describe("urdf link names", () => {
  it("lists the links of the robot, and not the ones a joint names", () => {
    const xml = `<robot name="r"><link name="base_footprint"/><link name="arm"/>
      <joint name="j"><parent link="base_footprint"/><child link="arm"/></joint></robot>`;
    expect(linkNames(xml)).toEqual(["base_footprint", "arm"]);
    expect(linkNames("not xml <")).toEqual([]);
  });
});

describe("urdf mesh urls", () => {
  it("resolves relative mesh names against /robot/", () => {
    expect(meshUrl("meshes/base_link.stl")).toBe("/robot/meshes/base_link.stl");
    expect(meshUrl("meshes/a b#.stl")).toBe("/robot/meshes/a%20b%23.stl");
  });

  it("rejects absolute and parent paths", () => {
    for (const name of [
      "/etc/passwd",
      "//host/a.stl",
      "http://host/a.stl",
      "file:///a.stl",
      "package://description/meshes/a.stl",
      "../a.stl",
      "meshes/../../a.stl",
      "meshes\\..\\a.stl",
      "meshes/%2e%2e/a.stl/..",
      "",
    ]) {
      expect(() => meshUrl(name), name).toThrow();
    }
  });
});

describe("urdf colours", () => {
  it("takes the colour of the visual, else of the named material, and makes it linear", () => {
    const named = [{ name: "dark", color: { rgba: [0, 0.5, 1, 1] } }];
    const inline = visualColor({ name: "x", color: { rgba: [0.5, 0, 0, 1] } }, named);
    expect(inline[0]).toBeCloseTo(0.214, 3);
    const byName = visualColor({ name: "dark", color: null }, named);
    expect(byName).toEqual(linearColor([0, 0.5, 1]));
  });

  it("is a light grey without a material", () => {
    expect(visualColor(null, [])).toEqual(linearColor([0.7, 0.7, 0.7]));
  });
});
