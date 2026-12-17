import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "../app/stores/sessionStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import { Button, HelpPopover, Popover } from "../app/ui";
import { useConditionIntervals } from "../data/useConditionIntervals";
import { chipError } from "./chipError";
import { ConditionChip } from "./ConditionChip";
import { ConditionForm } from "./ConditionForm";
import "./conditions.css";

/**
 * The condition bar (region `conditionbar`): a chip per workspace condition with its matched
 * time over the whole session, and "+ Condition".
 */
export function ConditionBar() {
  const { t } = useTranslation();
  const conditions = useWorkspaceStore((s) => s.conditions);
  const addCondition = useWorkspaceStore((s) => s.addCondition);
  const updateCondition = useWorkspaceStore((s) => s.updateCondition);
  const removeCondition = useWorkspaceStore((s) => s.removeCondition);
  const ctx = useSessionStore((s) => s.ctx);
  const evaluated = useConditionIntervals();
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);

  return (
    <div className="rde-condbar" data-panel="conditions" data-tour="conditions">
      <span className="rde-condbar-title">{t("conditions.title")}</span>
      <HelpPopover topic="panel.conditions" />
      <ul role="list" className="rde-condbar-list" aria-label={t("conditions.title")}>
        {conditions.map((c) => (
          <li key={c.id}>
            <ConditionChip
              condition={c}
              intervals={c.enabled ? evaluated.byId[c.id] : undefined}
              error={chipError(c, ctx, evaluated)}
              onChange={(next) => updateCondition(c.id, () => next)}
              onRemove={() => removeCondition(c.id)}
            />
          </li>
        ))}
      </ul>
      {conditions.length === 0 && <span className="rde-cond-muted">{t("conditions.none")}</span>}
      <Button ref={addButton} aria-expanded={adding} onClick={() => setAdding((a) => !a)}>
        {t("conditions.add")}
      </Button>
      <Popover
        open={adding}
        onClose={() => setAdding(false)}
        anchorRef={addButton}
        label={t("conditions.addTitle")}
        align="end"
        className="rde-cond-popover"
      >
        <ConditionForm
          onSubmit={(c) => {
            addCondition(c);
            setAdding(false);
          }}
          onCancel={() => setAdding(false)}
        />
      </Popover>
    </div>
  );
}
