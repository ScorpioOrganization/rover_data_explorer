import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { Button } from "../../app/ui/Button";
import { errorText } from "../../app/ui/errorText";
import { Icon } from "../../app/ui/icons";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { fixTolerance, removeMissingTopics, type EmptyReason } from "./emptyReason";
import "./emptyState.css";

/**
 * Says why a view is empty and offers the fix as a button. A partial tolerance_too_small is drawn
 * as a banner (the renderer puts it above its chart); every other reason fills the view.
 */
export function ViewEmptyState(p: {
  reason: EmptyReason;
  spec: ViewSpec;
  onChange(next: ViewSpec): void;
}) {
  const { t } = useTranslation();
  const ctx = useSessionStore((s) => s.ctx);
  const resetWindow = useTimeStore((s) => s.resetWindow);
  const client = useQueryClient();
  const { reason, spec, onChange } = p;

  let text: string;
  let fix: { label: string; run(): void } | null = null;
  switch (reason.kind) {
    case "no_fields":
      text = t("empty.noFields");
      break;
    case "topic_missing":
      text = t("empty.topicMissing", { entries: reason.entries.join(", ") });
      if (ctx) {
        fix = {
          label: t("empty.removeMissing"),
          run: () => onChange(removeMissingTopics(spec, ctx)),
        };
      }
      break;
    case "topic_empty":
      text = t("empty.topicEmpty", { entries: reason.entries.join(", ") });
      break;
    case "no_data":
      text = t("empty.noData");
      fix = {
        label: t("empty.showWholeSession"),
        run: () => {
          // a pinned view does not follow the window
          if (spec.time.scope === "pinned") onChange({ ...spec, time: { scope: "global" } });
          resetWindow();
        },
      };
      break;
    case "all_excluded":
      text = t("empty.allExcluded");
      fix = {
        label: t("empty.ignoreConditions"),
        run: () => onChange({ ...spec, ignore_workspace_conditions: true }),
      };
      break;
    case "tolerance_too_small": {
      text = t("empty.toleranceTooSmall", { series: reason.series.join(", ") });
      const custom = spec.align !== null && spec.align.tolerance_s !== null;
      if (ctx) {
        fix = {
          label: custom ? t("empty.useDefaultTolerance") : t("empty.matchNearest"),
          run: () => onChange(fixTolerance(spec, ctx)),
        };
      }
      break;
    }
    case "error":
      text = errorText(reason.error);
      fix = {
        label: t("empty.retry"),
        // the query of this view (useViewData keys: ["view", session, spec without title, ...])
        run: () =>
          void client.invalidateQueries({
            predicate: (q) =>
              q.queryKey[0] === "view" && (q.queryKey[2] as { id?: unknown })?.id === spec.id,
          }),
      };
      break;
  }

  const banner = reason.kind === "tolerance_too_small" && reason.partial;
  const icon = reason.kind === "error" ? "error" : reason.kind === "no_fields" ? null : "warning";
  return (
    <div
      className={banner ? "rde-empty-banner" : "rde-empty-state"}
      role={reason.kind === "error" ? "alert" : "status"}
      data-reason={reason.kind}
      data-testid="empty-state"
    >
      {icon && <Icon name={icon} />}
      <span className="rde-empty-text">{text}</span>
      {fix && <Button onClick={fix.run}>{fix.label}</Button>}
    </div>
  );
}
