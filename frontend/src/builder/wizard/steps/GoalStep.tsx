import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "../../../app/ui/icons";
import { i18nKey } from "../../../i18n/keys";
import type { SchemaContext } from "../../../model/schemaContext";
import { positionTopics } from "../../../views/map2d/defaults";
import { voxelEntries } from "../../../views/scene3d/mark3d";
import { fieldChoices, type WizardGoal } from "../answers";

/** The goals in the order of docs/ui/README.md "New view". */
const GOALS: { id: WizardGoal; icon: IconName; label: string; hint: string }[] = [
  {
    id: "over_time",
    icon: "line",
    label: i18nKey.t("wizard.goal.over_time"),
    hint: i18nKey.t("wizard.goal.over_time_hint"),
  },
  {
    id: "over_position",
    icon: "heatmap",
    label: i18nKey.t("wizard.goal.over_position"),
    hint: i18nKey.t("wizard.goal.over_position_hint"),
  },
  {
    id: "compare",
    icon: "scatter",
    label: i18nKey.t("wizard.goal.compare"),
    hint: i18nKey.t("wizard.goal.compare_hint"),
  },
  {
    id: "distribution",
    icon: "histogram",
    label: i18nKey.t("wizard.goal.distribution"),
    hint: i18nKey.t("wizard.goal.distribution_hint"),
  },
  {
    id: "map3d",
    icon: "cube",
    label: i18nKey.t("wizard.goal.map3d"),
    hint: i18nKey.t("wizard.goal.map3d_hint"),
  },
  {
    id: "table",
    icon: "table",
    label: i18nKey.t("wizard.goal.table"),
    hint: i18nKey.t("wizard.goal.table_hint"),
  },
  {
    id: "events",
    icon: "events",
    label: i18nKey.t("wizard.goal.events"),
    hint: i18nKey.t("wizard.goal.events_hint"),
  },
];

/** The i18n key of why the session has no view for a goal; null when it has. */
function refusal(goal: WizardGoal, ctx: SchemaContext): string | null {
  if (goal === "map3d") {
    return voxelEntries(ctx).length > 0 ? null : i18nKey.t("wizard.goal.no_voxels");
  }
  if (goal === "over_position" && positionTopics(ctx).length === 0) {
    return i18nKey.t("wizard.goal.no_position");
  }
  return fieldChoices(goal, ctx).length === 0 ? i18nKey.t("wizard.goal.no_fields") : null;
}

/** One card per goal; a goal the session cannot show is disabled and says why. */
export function GoalStep(p: {
  goal: WizardGoal | null;
  ctx: SchemaContext;
  onPick(goal: WizardGoal): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="rde-wizard-goals">
      {GOALS.map(({ id, icon, label, hint }) => {
        const reason = refusal(id, p.ctx);
        return (
          <button
            key={id}
            type="button"
            className="rde-wizard-goal"
            aria-pressed={p.goal === id}
            disabled={reason !== null}
            onClick={() => p.onPick(id)}
          >
            <Icon name={icon} size={24} />
            <span>
              <strong>{t(label)}</strong>
              <span className="rde-wizard-hint">{t(reason ?? hint)}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
