import i18n from "../../i18n";

/**
 * UI text of an error: t("errors.<code>") for anything with a string `code` (an ApiError, a
 * `{ code }`); an unknown code or any other thrown value gives `fallback`, else
 * t("errors.unknown").
 */
export function errorText(e: unknown, fallback?: string): string {
  const code = (e as { code?: unknown } | null | undefined)?.code;
  const key = `errors.${String(code)}`;
  if (typeof code === "string" && /^\w+$/.test(code) && i18n.exists(key)) return i18n.t(key);
  return fallback ?? i18n.t("errors.unknown");
}
