import { i18nKey } from "../i18n/keys";

export type TourStepId =
  "sessions" | "tree" | "newview" | "timeline" | "conditions" | "export" | "templates";

export interface TourStep {
  id: TourStepId;
  /** Value of the `data-tour` attribute of the element the step points at. */
  anchor: TourStepId;
  /** i18n keys of the card. */
  titleKey: string;
  bodyKey: string;
}

/** The steps of the tour, in order. */
export const TOUR_STEPS: TourStep[] = [
  {
    id: "sessions",
    anchor: "sessions",
    titleKey: i18nKey.t("help.tour.sessions.title"),
    bodyKey: i18nKey.t("help.tour.sessions.body"),
  },
  {
    id: "tree",
    anchor: "tree",
    titleKey: i18nKey.t("help.tour.tree.title"),
    bodyKey: i18nKey.t("help.tour.tree.body"),
  },
  {
    id: "newview",
    anchor: "newview",
    titleKey: i18nKey.t("help.tour.newview.title"),
    bodyKey: i18nKey.t("help.tour.newview.body"),
  },
  {
    id: "timeline",
    anchor: "timeline",
    titleKey: i18nKey.t("help.tour.timeline.title"),
    bodyKey: i18nKey.t("help.tour.timeline.body"),
  },
  {
    id: "conditions",
    anchor: "conditions",
    titleKey: i18nKey.t("help.tour.conditions.title"),
    bodyKey: i18nKey.t("help.tour.conditions.body"),
  },
  {
    id: "export",
    anchor: "export",
    titleKey: i18nKey.t("help.tour.export.title"),
    bodyKey: i18nKey.t("help.tour.export.body"),
  },
  {
    id: "templates",
    anchor: "templates",
    titleKey: i18nKey.t("help.tour.templates.title"),
    bodyKey: i18nKey.t("help.tour.templates.body"),
  },
];
