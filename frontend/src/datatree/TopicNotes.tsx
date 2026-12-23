import type { TFunction } from "i18next";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton, Popover } from "../app/ui";
import type { JsonValue } from "../model/generated/serde_json/JsonValue";
import type { TopicInfo } from "../model/generated/TopicInfo";
import type { TopicNote } from "../model/generated/TopicNote";

// Notes that only describe the timing or the clock resolution of every topic; any other note, or
// a topic without a message type, is something to look at.
const PLAIN_CODES = new Set([
  "timing_periodic",
  "timing_on_change",
  "receive_time_resolution",
  "derived_from_voxel_map",
]);

/** True for a table RDE computed itself (the coverage of a voxel map): it has no message type. */
export function isDerivedTopic(topic: TopicInfo): boolean {
  return topic.notes.some((n) => n.code === "derived_from_voxel_map");
}

/** True when the topic has a note other than timing and resolution, or its type is unknown. */
export function needsAttention(topic: TopicInfo): boolean {
  return (
    (topic.full_type === null && !isDerivedTopic(topic)) ||
    topic.notes.some((n) => !PLAIN_CODES.has(n.code))
  );
}

// Literal keys, so the catalog test finds them.
function decidedByText(t: TFunction, value: string): string {
  switch (value) {
    case "data":
      return t("datatree.decidedBy.data");
    case "semantics":
      return t("datatree.decidedBy.semantics");
    case "manifest":
      return t("datatree.decidedBy.manifest");
    default:
      return value;
  }
}

function paramValue(t: TFunction, key: string, v: JsonValue): string | number {
  if (typeof v === "number") return Number.isInteger(v) ? v : Number(v.toPrecision(6));
  if (typeof v === "string") return key === "decided_by" ? decidedByText(t, v) : v;
  if (Array.isArray(v)) return v.map((x) => paramValue(t, key, x)).join(", ");
  if (v === null || v === undefined) return "";
  return JSON.stringify(v);
}

/** The translated text of a note: `topics.note.<code>` with its params. */
export function noteText(t: TFunction, note: TopicNote): string {
  const params: Record<string, string | number> = {};
  const raw = note.params;
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (v !== undefined) params[k] = paramValue(t, k, v);
    }
  }
  const key = `topics.note.${note.code}`;
  return t(key, {
    // plural forms of "{{count}} messages"
    count: 0,
    ...params,
    defaultValue: t("datatree.notes.unknown", { code: note.code }),
  });
}

/** The notes icon of a topic row; its popover lists every note of the topic. */
export function TopicNotes(p: {
  topic: TopicInfo;
  /** In the Tab order (the tree's Tab stop row); else reached by a click only (tabindex -1). */
  tabbable?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const attention = needsAttention(p.topic);
  return (
    <>
      <IconButton
        ref={anchor}
        icon="notes"
        size={14}
        label={t("datatree.notes.open", { entry: p.topic.entry })}
        className="rde-notes-button"
        tabIndex={p.tabbable === false ? -1 : undefined}
        data-warn={attention || undefined}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      />
      {/* React events bubble through the portal: keep clicks in the popover from the tree row. */}
      <span
        className="rde-contents"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <Popover
          open={open}
          onClose={() => setOpen(false)}
          anchorRef={anchor}
          labelledBy={titleId}
          className="rde-notes-popover"
        >
          <h3 id={titleId} className="rde-help-title">
            {t("datatree.notes.title", { entry: p.topic.entry })}
          </h3>
          <ul className="rde-notes-list">
            {p.topic.full_type === null && !isDerivedTopic(p.topic) && (
              <li>{t("datatree.notes.unknownType")}</li>
            )}
            {p.topic.notes.map((n, i) => (
              <li key={`${n.code}#${i}`}>{noteText(t, n)}</li>
            ))}
          </ul>
        </Popover>
      </span>
    </>
  );
}
