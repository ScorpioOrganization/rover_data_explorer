import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "../app/stores/sessionStore";
import {
  Chip,
  CutStart,
  IconButton,
  Popover,
  Select,
  Switch,
  errorText,
  type SelectOption,
} from "../app/ui";
import type { CondMode } from "../model/generated/CondMode";
import type { Condition } from "../model/generated/Condition";
import type { Interval } from "../model/generated/Interval";
import { formatDuration } from "../model/time";
import { ConditionForm } from "./ConditionForm";
import { describeCondition, MODE_KEYS, MODES } from "./describe";
import "./conditions.css";

/**
 * One condition of the condition bar: its text (click to edit), the mode, the number of matched
 * intervals and their total length, an enable switch and an x. `intervals` is the matched time
 * over the whole session (none while unknown); `error` makes the chip red, and its reason is
 * shown on it, in its tooltip and in its accessible name.
 */
export function ConditionChip(p: {
  condition: Condition;
  intervals?: Interval[];
  error?: unknown;
  onChange(c: Condition): void;
  onRemove(): void;
}) {
  const { t } = useTranslation();
  const ctx = useSessionStore((s) => s.ctx);
  const [editing, setEditing] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const c = p.condition;
  const text = describeCondition(c, ctx);
  const hasError = p.error !== undefined && p.error !== null;
  const reason = hasError ? errorText(p.error, t("conditions.failed")) : undefined;
  const code = (p.error as { code?: unknown } | null | undefined)?.code;
  // area conditions come from a map brush (M3.6); the form edits comparisons only
  const editable = c.expr.type === "compare";

  const modeOptions: SelectOption<CondMode>[] = MODES.map((m) => ({
    value: m,
    label: t(MODE_KEYS[m]),
  }));
  const totalNs = (p.intervals ?? []).reduce((sum, iv) => sum + (iv.t1_ns - iv.t0_ns), 0);

  return (
    <div
      ref={anchor}
      role="group"
      aria-label={reason ? t("conditions.failedName", { text, reason }) : text}
      title={reason}
      data-error={hasError ? String(code ?? "unknown") : undefined}
      className={[
        "rde-cond",
        c.enabled ? "" : "rde-cond-disabled",
        hasError ? "rde-cond-has-error" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-testid={`condition-${c.id}`}
    >
      <Chip
        tone={hasError ? "error" : c.enabled ? "accent" : "default"}
        onClick={editable ? () => setEditing(true) : undefined}
        label={t("conditions.edit", { text })}
        // the text may be cut; this title hides the one of the group, so it has the reason too
        title={reason ? `${text}\n${reason}` : text}
        className="rde-cond-text"
      >
        <CutStart className="rde-mono">{text}</CutStart>
      </Chip>
      <Select
        label={t("conditions.mode.label")}
        value={c.mode}
        options={modeOptions}
        onChange={(mode) => p.onChange({ ...c, mode })}
        className="rde-cond-mode"
      />
      {c.enabled && p.intervals !== undefined && !hasError && (
        <span
          className="rde-cond-count"
          data-testid="interval-count"
          title={t("conditions.countTitle")}
        >
          {t("conditions.count", { count: p.intervals.length, length: formatDuration(totalNs) })}
        </span>
      )}
      {hasError && (
        <span role="status" className="rde-cond-error">
          {reason}
        </span>
      )}
      <Switch
        checked={c.enabled}
        label={t("conditions.enabled")}
        onChange={(enabled) => p.onChange({ ...c, enabled })}
      />
      <IconButton icon="close" size={12} label={t("ui.remove")} onClick={p.onRemove} />
      <Popover
        open={editing}
        onClose={() => setEditing(false)}
        anchorRef={anchor}
        label={t("conditions.editTitle")}
        className="rde-cond-popover"
      >
        <ConditionForm
          initial={c}
          onSubmit={(next) => {
            p.onChange(next);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      </Popover>
    </div>
  );
}
