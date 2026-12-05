import { describe, expect, it } from "vitest";
import { ApiError } from "../../data/api";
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

  it("takes any thrown value: the code of an error object, else errors.unknown", () => {
    expect(errorText(new ApiError(404, "session_not_found", "gone"))).toBe(
      errors.session_not_found,
    );
    expect(errorText(new Error("boom"))).toBe(errors.unknown);
    expect(errorText({ code: 42 })).toBe(errors.unknown);
    expect(errorText("session_not_found")).toBe(errors.unknown);
    expect(errorText(null)).toBe(errors.unknown);
    expect(errorText(undefined)).toBe(errors.unknown);
  });
});
