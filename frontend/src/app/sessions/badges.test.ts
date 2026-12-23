import { describe, expect, it } from "vitest";
import i18n from "../../i18n";
import { summary } from "../../test/fixtures/sessions";
import { BADGE_KEYS, sessionBadges, WARNING_CODES } from "./badges";

describe("badges", () => {
  it("shows folder, zst and version badges", () => {
    const s = summary({ kind: "dir", contains_zst: true, formats: ["rdm-yaml-v1", "rdm-yaml-v3"] });
    expect(sessionBadges(s)).toEqual([
      "sessions.badge.folder",
      "sessions.badge.zst",
      "sessions.badge.v1",
      "sessions.badge.v3",
    ]);
  });

  it("shows .tar.xz and no zst badge when unknown", () => {
    const s = summary({ kind: "tar_xz", contains_zst: null, formats: [] });
    expect(sessionBadges(s)).toEqual(["sessions.badge.tarxz"]);
    expect(sessionBadges({ ...s, contains_zst: false })).toEqual(["sessions.badge.tarxz"]);
  });

  it("adds the synthetic badge for the sample session", () => {
    const s = summary({ kind: "tar_xz", contains_zst: null, formats: [], is_sample: true });
    expect(sessionBadges(s)).toEqual(["sessions.badge.synthetic", "sessions.badge.tarxz"]);
  });

  it("ignores formats without a known version", () => {
    const s = summary({ formats: ["rdm-yaml-v2", "something-else", "rdm-yaml-v9"] });
    expect(sessionBadges(s)).toEqual(["sessions.badge.folder", "sessions.badge.v2"]);
  });

  it("has a catalog text for every badge and warning code", () => {
    for (const key of BADGE_KEYS) expect(i18n.exists(key), key).toBe(true);
    for (const code of WARNING_CODES) {
      expect(i18n.exists(`sessions.warning.${code}`), code).toBe(true);
    }
    expect(WARNING_CODES).toHaveLength(15);
  });
});
