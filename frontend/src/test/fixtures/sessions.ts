// Session list rows for tests of the session picker and the shell.
import type { SessionSummary } from "../../model/generated/SessionSummary";

/** A session row; `over` replaces fields. */
export function summary(over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    key: "drive_a-000000000001",
    name: "drive_a",
    kind: "dir",
    size_bytes: 5 * 1024 * 1024 + 300 * 1024,
    start_local: "2026-11-29T10:00:00",
    status: { type: "ingested" },
    warnings: [],
    relative_path: "drive_a",
    duration_s: 252,
    formats: ["rdm-yaml-v3"],
    contains_zst: false,
    topic_count: 12,
    has_voxels: true,
    is_sample: false,
    ...over,
  };
}
