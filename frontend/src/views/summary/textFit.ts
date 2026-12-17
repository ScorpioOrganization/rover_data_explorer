// Text that has to fit a width without a layout engine: SVG neither wraps nor cuts it.

/** Widths in parts of the font size, of a wide sans serif font (so a narrower one fits too). */
const NARROW = 0.4;
const DIGIT = 0.64;
const LETTER = 0.69;
const WIDE = 1;
/** Bold letters are wider by this factor. */
const BOLD = 1.13;

function charWidth(c: string): number {
  if (/[ijlIftr.,:;'|!()[\] -]/.test(c)) return NARROW;
  if (/[mwMWOQGD@%&]/.test(c) || c > "ɏ") return WIDE;
  return /[0-9a-z]/.test(c) ? DIGIT : LETTER;
}

/** An upper estimate of the width of a text in pixels, at a font size in pixels. */
export function textWidth(s: string, size: number, bold = false): number {
  let sum = 0;
  for (const c of s) sum += charWidth(c);
  return sum * size * (bold ? BOLD : 1);
}

/** How many of the characters fit `width`, at least one. */
function fitting(chars: string[], width: number, size: number, bold: boolean): number {
  let n = 1;
  while (n < chars.length && textWidth(chars.slice(0, n + 1).join(""), size, bold) <= width) n++;
  return n;
}

/** The text, cut with "..." when it is wider than `width`. */
export function fit(s: string, width: number, size: number): string {
  if (textWidth(s, size) <= width) return s;
  const chars = [...s];
  const n = fitting(chars, width - textWidth("...", size), size, false);
  return `${chars.slice(0, n).join("")}...`;
}

/** The text in lines of at most `width`, broken at any character. */
export function wrap(s: string, width: number, size: number, bold = false): string[] {
  const lines: string[] = [];
  let rest = [...s];
  while (rest.length > 0) {
    const n = fitting(rest, width, size, bold);
    lines.push(rest.slice(0, n).join(""));
    rest = rest.slice(n);
  }
  return lines;
}
