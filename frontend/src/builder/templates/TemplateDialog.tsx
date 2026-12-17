import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { exportWorkspace } from "../../app/persistence/exportMenu";
import { workspaceLoaded, workspaceSavingOff } from "../../app/persistence/useWorkspacePersistence";
import { useSessionStore } from "../../app/stores/sessionStore";
import { Button } from "../../app/ui/Button";
import { Dialog } from "../../app/ui/Dialog";
import { errorText } from "../../app/ui/errorText";
import { HelpPopover } from "../../app/ui/HelpPopover";
import { showToast } from "../../app/ui/Toast";
import { bindTemplate, listTemplates } from "../../data/api";
import type { BindResult } from "../../model/generated/BindResult";
import type { SkipReason } from "../../model/generated/SkipReason";
import type { TemplateMeta } from "../../model/generated/TemplateMeta";
import { applyTemplate } from "./applyTemplate";
import { reasonText } from "./reasons";
import { ReplaceConfirm, replacedContent } from "./ReplaceConfirm";
import "./templates.css";

/** How often the dialog looks whether the saved workspace has loaded, in ms. */
const LOADED_POLL_MS = 200;

/** Nothing is kept from the last time the dialog was open: an edited template file counts at once. */
const FRESH = { staleTime: 0, gcTime: 0 };

/** From template: the templates of the server with what each shows of the open session. */
export function TemplateDialog(p: { open: boolean; onClose(): void }) {
  const key = useSessionStore((s) => s.key);
  if (!p.open || key === null) return null;
  // The key drops an open question with its session: the template was bound for that one.
  return <Templates key={key} sessionKey={key} onClose={p.onClose} />;
}

/** True once the saved workspace of the session has loaded (it would replace a template). */
function useLoaded(key: string): boolean {
  const [, look] = useState(0);
  const loaded = workspaceLoaded(key);
  useEffect(() => {
    if (loaded) return;
    const id = setInterval(() => look((n) => n + 1), LOADED_POLL_MS);
    return () => clearInterval(id);
  }, [loaded]);
  return loaded;
}

function Templates({ sessionKey, onClose }: { sessionKey: string; onClose(): void }) {
  const { t } = useTranslation();
  const loaded = useLoaded(sessionKey);
  const [asked, setAsked] = useState<BindResult | null>(null);
  const list = useQuery({ queryKey: ["templates"], queryFn: listTemplates, ...FRESH });
  const metas = (list.data ?? []).flatMap((w) => w.template ?? []);
  const binds = useQueries({
    queries: metas.map((m) => ({
      queryKey: ["template-bind", sessionKey, m.id],
      queryFn: () => bindTemplate(sessionKey, m.id),
      ...FRESH,
    })),
  });

  const apply = (result: BindResult) => {
    setAsked(null);
    if (applyTemplate(sessionKey, result)) onClose();
    else showToast(t("template_dialog.not_ready"), "warn");
  };
  const choose = (result: BindResult) => {
    if (replacedContent() !== null || workspaceSavingOff(sessionKey)) setAsked(result);
    else apply(result);
  };

  return (
    <Dialog open onClose={onClose} title={t("template_dialog.title")} className="rde-templates">
      <div className="rde-templates-intro">
        <span>{t("template_dialog.intro")}</span>
        <HelpPopover topic="builder.templates" />
      </div>
      {list.isPending && <p>{t("template_dialog.loading")}</p>}
      {list.error && <p role="alert">{errorText(list.error)}</p>}
      {list.data && metas.length === 0 && <p>{t("template_dialog.none")}</p>}
      <ul className="rde-templates-list">
        {metas.map((meta, i) => (
          <TemplateCard
            key={meta.id}
            meta={meta}
            result={binds[i]?.data ?? null}
            error={binds[i]?.error ?? null}
            loaded={loaded}
            onApply={choose}
          />
        ))}
      </ul>
      <ReplaceConfirm
        open={asked !== null}
        replaced={replacedContent()}
        savingOff={workspaceSavingOff(sessionKey)}
        onCancel={() => setAsked(null)}
        onReplace={() => asked && apply(asked)}
        onExport={() => {
          exportWorkspace();
          if (asked) apply(asked);
        }}
      />
    </Dialog>
  );
}

/** One template: what it is for, what it shows of this session and what is left out, and why. */
function TemplateCard(p: {
  meta: TemplateMeta;
  result: BindResult | null;
  error: Error | null;
  loaded: boolean;
  onApply(result: BindResult): void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const { meta, result, error } = p;
  const title = t(meta.title_key);
  const empty = result !== null && result.workspace.views.length === 0;
  const reasons = (list: SkipReason[]) => list.map((r) => reasonText(r, t)).join("; ");
  return (
    <li className="rde-template" aria-labelledby={titleId}>
      <div className="rde-template-text">
        <h3 id={titleId}>{title}</h3>
        <p>{t(meta.description_key)}</p>
        {error && <p role="alert">{errorText(error)}</p>}
        {!result && !error && <p>{t("template_dialog.checking")}</p>}
        {result && (
          <>
            <p>
              <strong>
                {t("template_dialog.views", { count: result.workspace.views.length })}
              </strong>
            </p>
            <LeftOut
              heading={t("template_dialog.skipped", { count: result.skipped_views.length })}
              lines={result.skipped_views.map((v) => `${v.title}: ${reasonText(v.reason, t)}`)}
            />
            <LeftOut
              heading={t("template_dialog.partial", { count: result.partial_views.length })}
              lines={result.partial_views.map((v) => `${v.title}: ${reasons(v.dropped)}`)}
            />
            <LeftOut
              heading={t("template_dialog.conditions", { count: result.skipped_conditions.length })}
              lines={result.skipped_conditions.map((c) => reasonText(c.reason, t))}
            />
          </>
        )}
        {empty && <p>{t("template_dialog.nothing_fits")}</p>}
        {!p.loaded && <p>{t("template_dialog.not_ready")}</p>}
      </div>
      <Button
        variant="primary"
        aria-label={t("template_dialog.apply_named", { title })}
        disabled={result === null || empty || !p.loaded}
        onClick={() => result && p.onApply(result)}
      >
        {t("template_dialog.apply")}
      </Button>
    </li>
  );
}

function LeftOut(p: { heading: string; lines: string[] }) {
  if (p.lines.length === 0) return null;
  return (
    <div className="rde-template-left-out">
      <p>{p.heading}</p>
      <ul>
        {p.lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
