import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../app/ui/Button";
import { Icon } from "../app/ui/icons";
import { Popover } from "../app/ui/Popover";
import { Switch } from "../app/ui/Switch";
import { chipError } from "../conditions/chipError";
import { ConditionChip } from "../conditions/ConditionChip";
import { ConditionForm } from "../conditions/ConditionForm";
import { useViewConditionIntervals } from "../data/useConditionIntervals";
import type { Condition } from "../model/generated/Condition";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import { removeFieldFromSpec } from "../model/viewSpec";
import type { ShelfDef } from "../views/types";
import { ShelfFrame } from "./ShelfFrame";

/** The draft a dropped field starts the form with: a comparison of that field. */
function draftOf(field: string): Partial<Condition> {
  return { expr: { type: "compare", field, op: "==", value: null } };
}

/**
 * The Filter shelf: the view's own conditions as chips, "+ Filter" (the condition form; a field
 * dropped on the shelf opens it with that field) and the switch that makes the view ignore the
 * workspace conditions.
 */
export function FilterShelf(p: {
  def: ShelfDef | undefined;
  spec: ViewSpec;
  ctx: SchemaContext;
  onChange(next: ViewSpec): void;
}) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLDivElement>(null);
  // undefined: form closed; otherwise the draft it opened with
  const [draft, setDraftState] = useState<Partial<Condition> | undefined>(undefined);
  // a new draft (a drop while the form is open) starts a new form
  const [serial, setSerial] = useState(0);
  const setDraft = (d: Partial<Condition> | undefined) => {
    setDraftState(d);
    if (d !== undefined) setSerial((n) => n + 1);
  };
  const spec = p.spec;
  // for the errors of the chips; the request of the bands, in the views that draw them
  const evaluated = useViewConditionIntervals(
    spec,
    spec.filters.some((c) => c.enabled),
  );

  const setFilter = (i: number, c: Condition) =>
    p.onChange({ ...spec, filters: spec.filters.map((f, j) => (j === i ? c : f)) });

  return (
    <ShelfFrame
      id="filter"
      def={p.def}
      spec={spec}
      ctx={p.ctx}
      onField={(field) => setDraft(draftOf(field))}
      pick={false}
    >
      <div ref={anchor} className="rde-filter-shelf">
        {spec.filters.map((c, i) => (
          <ConditionChip
            key={c.id}
            condition={c}
            error={chipError(c, p.ctx, evaluated)}
            onChange={(next) => setFilter(i, next)}
            onRemove={() => p.onChange(removeFieldFromSpec(spec, "filter", i))}
          />
        ))}
        {p.def && (
          <Button
            variant="ghost"
            aria-label={t("shelves.filter.addLabel")}
            onClick={() => setDraft({})}
          >
            <Icon name="add" size={14} />
            {t("shelves.filter.add")}
          </Button>
        )}
        <Switch
          checked={spec.ignore_workspace_conditions}
          label={t("shelves.filter.ignoreWorkspace")}
          onChange={(on) => p.onChange({ ...spec, ignore_workspace_conditions: on })}
        />
      </div>
      <Popover
        open={draft !== undefined}
        onClose={() => setDraft(undefined)}
        anchorRef={anchor}
        label={t("shelves.filter.formTitle")}
        className="rde-filter-popover"
      >
        <ConditionForm
          key={serial}
          initial={draft}
          onSubmit={(c) => {
            p.onChange({ ...spec, filters: [...spec.filters, c] });
            setDraft(undefined);
          }}
          onCancel={() => setDraft(undefined)}
        />
      </Popover>
    </ShelfFrame>
  );
}
