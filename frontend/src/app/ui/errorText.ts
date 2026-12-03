import i18n from "../../i18n";

/** UI text of an API error: t("errors.<code>"), an unknown code gives t("errors.unknown"). */
export function errorText(e: { code: string }): string {
  const key = `errors.${e.code}`;
  if (e.code && /^\w+$/.test(e.code) && i18n.exists(key)) return i18n.t(key);
  return i18n.t("errors.unknown");
}
