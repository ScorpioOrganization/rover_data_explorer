// Format badges, warning codes and text helpers of a session row.
import { i18nKey } from "../../i18n/keys";
import type { SessionSummary } from "../../model/generated/SessionSummary";

/** Every badge key sessionBadges can return (each has a text in sessions.json). */
export const BADGE_KEYS = [
  i18nKey.t("sessions.badge.folder"),
  i18nKey.t("sessions.badge.tarxz"),
  i18nKey.t("sessions.badge.zst"),
  i18nKey.t("sessions.badge.v1"),
  i18nKey.t("sessions.badge.v2"),
  i18nKey.t("sessions.badge.v3"),
  i18nKey.t("sessions.badge.v4"),
  i18nKey.t("sessions.badge.synthetic"),
] as const;

/** Warning codes of docs/api.md "Session warnings"; each has sessions.warning.<code>. */
export const WARNING_CODES = [
  "leftover_directory",
  "cut_tail",
  "truncated_stream",
  "used_backup",
  "plain_and_zst",
  "bad_record",
  "unreadable_entry",
  "manifest_unreadable",
  "old_format",
  "unresolved_type",
  "clock_backwards",
  "voxel_history_break",
  "voxel_cache_failed",
  "voxel_level_left_out",
  "archive_damaged",
] as const;

const VERSION_BADGES: Record<string, (typeof BADGE_KEYS)[number]> = {
  "1": "sessions.badge.v1",
  "2": "sessions.badge.v2",
  "3": "sessions.badge.v3",
  "4": "sessions.badge.v4",
};

/**
 * i18n keys of the badges of a session: that it is the synthetic sample, how it is stored,
 * "contains .zst" only when known to be true (contains_zst is null for archives), then one
 * per recorder format version of its topics (formats such as "rdm-yaml-v3"; empty before ingest),
 * lowest first.
 */
export function sessionBadges(s: SessionSummary): string[] {
  const badges: string[] = s.is_sample ? ["sessions.badge.synthetic"] : [];
  badges.push(s.kind === "dir" ? "sessions.badge.folder" : "sessions.badge.tarxz");
  if (s.contains_zst === true) badges.push("sessions.badge.zst");
  const versions = new Set<string>();
  for (const f of s.formats) {
    const badge = VERSION_BADGES[/-v(\d+)$/.exec(f)?.[1] ?? ""];
    if (badge) versions.add(badge);
  }
  badges.push(...[...versions].sort());
  return badges;
}

/**
 * The start time of a session as written in its name (`start_local`, ISO 8601 rover local time
 * without a zone): "2026-11-29 10:00:00". Null when the name has none.
 */
export function formatStartLocal(startLocal: string | null): string | null {
  if (!startLocal) return null;
  return startLocal.replace("T", " ").replace(/\.\d+$/, "");
}

/** The size in MiB with one decimal, "5.3". */
export function formatMiB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}
