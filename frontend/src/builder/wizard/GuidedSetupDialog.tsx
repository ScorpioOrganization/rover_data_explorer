import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { Button } from "../../app/ui/Button";
import { Dialog } from "../../app/ui/Dialog";
import { HelpPopover } from "../../app/ui/HelpPopover";
import { i18nKey } from "../../i18n/keys";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import "../../views/common/formFields.css";
import { fieldsReady, suggestTitle, type WizardAnswers, type WizardGoal } from "./answers";
import { FieldsStep } from "./steps/FieldsStep";
import { GoalStep } from "./steps/GoalStep";
import { PreviewStep } from "./steps/PreviewStep";
import { SummaryStep } from "./steps/SummaryStep";
import { wizardToSpec } from "./wizardToSpec";
import "./wizard.css";

const STEPS = ["goal", "fields", "summary", "preview"] as const;
type Step = (typeof STEPS)[number];

/** i18n keys of the headings. */
const HEADING: Record<Step, string> = {
  goal: i18nKey.t("wizard.step.goal"),
  fields: i18nKey.t("wizard.step.fields"),
  summary: i18nKey.t("wizard.step.summary"),
  preview: i18nKey.t("wizard.step.preview"),
};

/** Guided setup: goal, fields, summary, preview; the new view then continues in the inspector. */
export function GuidedSetupDialog(p: { open: boolean; onClose(): void }) {
  const ctx = useSessionStore((s) => s.ctx);
  // mounted only while open, so it starts at the goals each time
  return p.open && ctx ? <Wizard ctx={ctx} onClose={p.onClose} /> : null;
}

function Wizard({ ctx, onClose }: { ctx: SchemaContext; onClose(): void }) {
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>("goal");
  const [answers, setAnswers] = useState<WizardAnswers | null>(null);
  // the view of the preview; Create adds this very one
  const [draft, setDraft] = useState<ViewSpec | null>(null);
  // null until the user types one: the suggested title follows the answers
  const [typedTitle, setTypedTitle] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // the 3D map has no fields to choose
  const steps = STEPS.filter((s) => s !== "fields" || answers?.goal !== "map3d");
  const index = steps.indexOf(step);

  // the button that was pressed is gone: keep the focus in the dialog, at the new heading
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else heading.current?.focus();
  }, [step]);

  const pickGoal = (goal: WizardGoal) => {
    if (answers?.goal !== goal) {
      setAnswers({ goal, fields: [] });
      setTypedTitle(null);
    }
    setStep(goal === "map3d" ? "summary" : "fields");
  };
  const next = () => {
    if (!answers) return;
    if (step === "summary") {
      const title = typedTitle ?? suggestTitle(answers, ctx, t);
      setDraft({ ...wizardToSpec(answers, ctx), title });
    }
    setStep(steps[index + 1] ?? step);
  };
  const create = () => {
    if (!draft) return;
    const ws = useWorkspaceStore.getState();
    ws.selectView(ws.addView({ ...draft, title: draft.title.trim() }));
    onClose();
  };

  const footer = (
    <>
      {step === "goal" ? (
        <Button onClick={onClose}>{t("wizard.cancel")}</Button>
      ) : (
        <Button onClick={() => setStep(steps[index - 1] ?? step)}>{t("wizard.back")}</Button>
      )}
      {(step === "fields" || step === "summary") && (
        <Button variant="primary" disabled={!answers || !fieldsReady(answers)} onClick={next}>
          {t("wizard.next")}
        </Button>
      )}
      {step === "preview" && (
        <Button variant="primary" onClick={create}>
          {t("wizard.create")}
        </Button>
      )}
    </>
  );

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("wizard.title.dialog")}
      footer={footer}
      className="rde-wizard"
    >
      <div className="rde-wizard-heading">
        <h3 ref={heading} tabIndex={-1}>
          {t(HEADING[step])}
        </h3>
        <HelpPopover topic="builder.wizard" />
        <span className="rde-wizard-progress">
          {t("wizard.step.progress", { step: index + 1, total: steps.length })}
        </span>
      </div>
      {step === "goal" && <GoalStep goal={answers?.goal ?? null} ctx={ctx} onPick={pickGoal} />}
      {step === "fields" && answers && (
        <FieldsStep answers={answers} ctx={ctx} onChange={setAnswers} />
      )}
      {step === "summary" && answers && (
        <SummaryStep answers={answers} ctx={ctx} onChange={setAnswers} />
      )}
      {step === "preview" && draft && (
        <PreviewStep
          spec={draft}
          ctx={ctx}
          title={draft.title}
          onTitle={(title) => {
            setTypedTitle(title);
            setDraft({ ...draft, title });
          }}
        />
      )}
    </Dialog>
  );
}
