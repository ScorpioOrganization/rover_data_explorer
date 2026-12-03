// Theme colours from the CSS variables of src/app/theme.css, for code that cannot use CSS
// (ECharts options, canvas). Read at call time, so a changed theme applies to the next chart.

function cssVar(style: CSSStyleDeclaration, name: string): string {
  return style.getPropertyValue(name).trim();
}

export function themeColors(): {
  accent: string;
  panel: string;
  bg: string;
  text: string;
  border: string;
  error: string;
  warn: string;
  categorical: string[];
} {
  const style = getComputedStyle(document.documentElement);
  return {
    accent: cssVar(style, "--rde-accent"),
    panel: cssVar(style, "--rde-panel"),
    bg: cssVar(style, "--rde-bg"),
    text: cssVar(style, "--rde-text"),
    border: cssVar(style, "--rde-border"),
    error: cssVar(style, "--rde-error"),
    warn: cssVar(style, "--rde-warn"),
    categorical: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => cssVar(style, `--rde-c${i}`)),
  };
}
