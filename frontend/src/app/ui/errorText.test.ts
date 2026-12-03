import { describe, expect, it } from "vitest";
import { englishCatalog } from "../../i18n/catalog";
import { errorText } from "./errorText";

const errors = (englishCatalog() as { errors: Record<string, string> }).errors;

describe("errorText", () => {
  it("translates known codes and falls back to errors.unknown", () => {
    expect(errorText({ code: "session_not_found" })).toBe(errors.session_not_found);
    expect(errorText({ code: "forbidden_host" })).toBe(errors.forbidden_host);
    expect(errorText({ code: "no_such_code" })).toBe(errors.unknown);
    expect(errorText({ code: "" })).toBe(errors.unknown);
  });
});
