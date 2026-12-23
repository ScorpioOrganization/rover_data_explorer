// The committed r3v-renderer wasm build (public/r3v/, made by tools/build_r3v_renderer.sh) and the
// VERSION file next to it.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(import.meta.dirname, "../../../public/r3v");
const FILES = ["r3v_renderer.js", "r3v_renderer_bg.wasm"];

// What the licenses of the linked code require next to a distributed build.
const NOTICES = ["LICENSE", "LICENSE-APACHE", "NOTICE", "THIRD_PARTY_LICENSES"];

const read = (name: string) => readFileSync(join(dir, name), "utf8");
const versionLines = () => readFileSync(join(dir, "VERSION"), "utf8").trimEnd().split("\n");

describe("r3v wasm bundle", () => {
  it("VERSION lists the commit, the toolchain and both hashes", () => {
    const lines = versionLines();
    expect(lines).toHaveLength(2 + FILES.length);
    expect(lines[0]).toMatch(/^r3v-renderer [0-9a-f]{40}( \(with uncommitted changes\))?$/);
    expect(lines[1]).toMatch(/^rustc: .+, wasm-pack \d+\.\d+\.\d+$/);
    FILES.forEach((file, i) => {
      expect(lines[2 + i]).toMatch(new RegExp(`^[0-9a-f]{64}  ${file.replace(".", "\\.")}$`));
    });
  });

  it("hashes in VERSION match the files", () => {
    const actual = FILES.map((file) => {
      const hash = createHash("sha256").update(readFileSync(join(dir, file)));
      return `${hash.digest("hex")}  ${file}`;
    });
    expect(versionLines().slice(2)).toEqual(actual);
  });

  it("the commit is not marked uncommitted", () => {
    expect(versionLines()[0]).not.toContain("uncommitted");
  });

  it("the license notices ship with the build", () => {
    for (const name of NOTICES) expect(read(name).trim(), name).not.toBe("");
    expect(read("LICENSE")).toContain("MIT License");
    expect(read("LICENSE-APACHE")).toContain("Apache License");
    expect(read("NOTICE")).toContain("Copyright 2019 Google LLC");
    for (const crate of ["wgpu ", "wasm-bindgen ", "cgmath "]) {
      expect(read("THIRD_PARTY_LICENSES")).toContain(crate);
    }
  });
});
