import { afterEach, describe, expect, it, vi } from "vitest";
import { newId } from "./ids";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The crypto of a page that is not a secure context (http to a host other than localhost). */
function insecureCrypto(): void {
  const real = globalThis.crypto;
  vi.stubGlobal("crypto", { getRandomValues: real.getRandomValues.bind(real) });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("newId", () => {
  it("is a version 4 UUID", () => {
    expect(newId()).toMatch(UUID_V4);
  });

  it("works without crypto.randomUUID (http page on another host than localhost)", () => {
    insecureCrypto();
    expect(globalThis.crypto.randomUUID).toBeUndefined();
    const a = newId();
    const b = newId();
    expect(a).toMatch(UUID_V4);
    expect(b).toMatch(UUID_V4);
    expect(a).not.toBe(b);
  });
});
