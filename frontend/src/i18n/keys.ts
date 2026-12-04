/**
 * Marks a catalog key that is passed as data (MenuItem.label, ViewType.label, Exporter.label) and
 * translated where it is shown. `i18nKey.t("area.name")` returns the key unchanged; the call form
 * lets the catalog test (catalog.test.ts) count the key as used.
 */
export const i18nKey = { t: (key: string): string => key };
