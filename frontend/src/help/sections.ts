import { i18nKey } from "../i18n/keys";

export type HelpSectionId =
  | "getting_started"
  | "building_view"
  | "time_alignment"
  | "conditions"
  | "exporting"
  | "shortcuts"
  | "about_data";

// Title and body of each section; the keys are written out so that the catalog test counts them.
const KEYS: Record<HelpSectionId, { title: string; body: string }> = {
  getting_started: {
    title: i18nKey.t("help.section.getting_started.title"),
    body: i18nKey.t("help.section.getting_started.body"),
  },
  building_view: {
    title: i18nKey.t("help.section.building_view.title"),
    body: i18nKey.t("help.section.building_view.body"),
  },
  time_alignment: {
    title: i18nKey.t("help.section.time_alignment.title"),
    body: i18nKey.t("help.section.time_alignment.body"),
  },
  conditions: {
    title: i18nKey.t("help.section.conditions.title"),
    body: i18nKey.t("help.section.conditions.body"),
  },
  exporting: {
    title: i18nKey.t("help.section.exporting.title"),
    body: i18nKey.t("help.section.exporting.body"),
  },
  shortcuts: {
    title: i18nKey.t("help.section.shortcuts.title"),
    body: i18nKey.t("help.section.shortcuts.body"),
  },
  about_data: {
    title: i18nKey.t("help.section.about_data.title"),
    body: i18nKey.t("help.section.about_data.body"),
  },
};

/** The sections of the help sheet, in order. */
export const HELP_SECTIONS: HelpSectionId[] = [
  "getting_started",
  "building_view",
  "time_alignment",
  "conditions",
  "exporting",
  "shortcuts",
  "about_data",
];

/** Catalog keys of a section. */
export function sectionKeys(id: HelpSectionId): { title: string; body: string } {
  return KEYS[id];
}
