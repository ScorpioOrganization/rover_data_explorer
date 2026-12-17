import type { TFunction } from "i18next";
import type { SkipReason } from "../../model/generated/SkipReason";

/** Why a part of a template is left out, in words. */
export function reasonText(r: SkipReason, t: TFunction): string {
  return r.type === "unbound"
    ? t("template_dialog.reason.unbound", { label: t(r.label_key) })
    : t("template_dialog.reason.missing_field", { field: r.field });
}
