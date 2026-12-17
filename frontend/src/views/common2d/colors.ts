// Colours of the 2D views.

/** 9 stops of the viridis scale, dark blue (low) to yellow (high). */
export const VIRIDIS: readonly string[] = [
  "#440154",
  "#472d7b",
  "#3b528b",
  "#2c728e",
  "#21918c",
  "#28ae80",
  "#5ec962",
  "#addc30",
  "#fde725",
];

const CATEGORIES = 8;

/** The place (0 to 7) of the i-th categorical colour, also in themeColors().categorical. */
export const categoryIndex = (i: number) =>
  ((Math.trunc(i) % CATEGORIES) + CATEGORIES) % CATEGORIES;

/** The i-th categorical colour, "var(--rde-c1)" to "var(--rde-c8)", cycling after the eighth. */
export const categoricalColor = (i: number) => `var(--rde-c${categoryIndex(i) + 1})`;
