import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "../app/stores/sessionStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import { Button, HelpPopover, Popover } from "../app/ui";
import { useConditionIntervals } from "../data/useConditionIntervals";
import type { Condition } from "../model/generated/Condition";
import type { SchemaContext } from "../model/schemaContext";
import { ConditionChip } from "./ConditionChip";
import { ConditionForm } from "./ConditionForm";
import { conditionProblem } from "./operators";
import "./conditions.css";

/**
 * The error each chip shows. The server answers all conditions with one error, so it goes to the
 * chips whose condition the schema shows to be wrong (unknown field, unknown enum label, an
 * operator the field does not take); when none is, to every enabled chip. A condition the schema
 * shows to be wrong shows its error code also before (or without) a server answer.
 */
function chipErrors(
  conditions: Condition[],
  ctx: SchemaContext | null,
  serverError: unknown,
): Map<string, unknown> {
  const out = new Map<string, unknown>();
  let placed = false;
  for (const c of conditions) {
    const code = ctx ? conditionProblem(c, ctx) : null;
    if (code !== null) {
      out.set(c.id, { code });
      if (c.enabled) placed = true;
    }
  }
  if (serverError && !placed) {
    for (const c of conditions) if (c.enabled) out.set(c.id, serverError);
  }
  return out;
}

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
  const { byId, error } = useConditionIntervals();
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const errors = chipErrors(conditions, ctx, error);

  return (
    <div className="rde-condbar" data-panel="conditions" data-tour="conditions">
      <span className="rde-condbar-title">{t("conditions.title")}</span>
      <HelpPopover topic="panel.conditions" />
      <ul role="list" className="rde-condbar-list" aria-label={t("conditions.title")}>
        {conditions.map((c) => (
          <li key={c.id}>
            <ConditionChip
              condition={c}
              intervals={c.enabled ? byId[c.id] : undefined}
              error={errors.get(c.id)}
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
