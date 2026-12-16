// The tiles as an SVG file: text and boxes with the colours written out, so it needs no CSS.
import type { TFunction } from "i18next";
import { themeColors } from "../../app/ui/themeColors";
import { stateText, statName } from "./labels";
import type { Tile } from "./tiles";

const TILE = 270;
const GAP = 12;
const PAD = 12;
const LINE = 18;
const BAR = 14;
/** Characters of 12 px text that fit next to each other in a tile, and in a state name. */
const TITLE_CHARS = 36;
const STATE_CHARS = 18;

const escape = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

const shorten = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 3)}...` : s);

function text(x: number, y: number, s: string, attrs = ""): string {
  return `<text x="${x}" y="${y}" ${attrs}>${escape(s)}</text>`;
}

const END = 'text-anchor="end"';

/** The content of one tile from its top left corner (0, 0), and its height. */
function drawTile(tile: Tile, t: TFunction): { body: string; height: number } {
  const colors = themeColors();
  const out: string[] = [];
  const right = TILE - PAD;
  let y = PAD + 12;
  for (let i = 0; i < tile.title.length; i += TITLE_CHARS) {
    out.push(text(PAD, y, tile.title.slice(i, i + TITLE_CHARS), 'font-weight="bold"'));
    y += LINE;
  }
  const only = tile.stats.length === 1 && tile.states.length === 0 ? tile.stats[0] : undefined;
  if (tile.missing) {
    out.push(text(PAD, y, t("summary.not_in_session"), `fill="${colors.warn}"`));
    y += LINE;
  } else if (tile.stats.length === 0 && tile.states.length === 0) {
    out.push(text(PAD, y, t("summary.no_value")));
    y += LINE;
  } else if (only) {
    out.push(text(PAD, y + 16, only.text, 'font-size="26"'));
    out.push(text(PAD, y + 36, statName(only.stat, t)));
    y += 36 + LINE;
  } else {
    for (const s of tile.stats) {
      out.push(text(PAD, y, statName(s.stat, t)), text(right, y, s.text, END));
      y += LINE;
    }
  }
  if (tile.states.length > 0) {
    const n = Math.max(1, colors.categorical.length);
    const color = (code: number) => colors.categorical[Math.abs(code) % n] ?? colors.text;
    const full = TILE - 2 * PAD;
    const bar = `y="${y - 8}" height="${BAR}"`;
    out.push(`<rect x="${PAD}" width="${full}" ${bar} fill="${colors.bg}"/>`);
    let x = PAD;
    for (const s of tile.states) {
      const width = Math.min(PAD + full - x, (full * s.percent) / 100);
      out.push(
        `<rect data-state="" x="${x}" width="${width.toFixed(2)}" ${bar} fill="${color(s.code)}"/>`,
      );
      x += width;
    }
    y += BAR + 10;
    for (const s of tile.states) {
      const { time, percent } = stateText(s, t);
      out.push(
        `<rect x="${PAD}" y="${y - 9}" width="10" height="10" fill="${color(s.code)}"/>`,
        text(PAD + 16, y, shorten(s.label, STATE_CHARS)),
        text(right - 52, y, time, END),
        text(right, y, percent, END),
      );
      y += LINE;
    }
  }
  return { body: out.join(""), height: y };
}

/** The tiles in rows of `columns` (default 3) with `footer` below, as an SVG document. */
export function tilesToSvg(
  tiles: Tile[],
  t: TFunction,
  o: { columns?: number; footer?: string } = {},
): string {
  const colors = themeColors();
  const columns = Math.max(1, Math.min(o.columns ?? 3, tiles.length));
  const drawn = tiles.map((tile) => drawTile(tile, t));
  const out: string[] = [];
  let top = GAP;
  for (let i = 0; i < drawn.length; i += columns) {
    const row = drawn.slice(i, i + columns);
    const height = Math.max(...row.map((d) => d.height));
    row.forEach((d, column) => {
      const left = GAP + column * (TILE + GAP);
      out.push(
        `<g transform="translate(${left} ${top})">`,
        `<rect width="${TILE}" height="${height}" rx="4" fill="${colors.panel}" stroke="${colors.border}"/>`,
        `${d.body}</g>`,
      );
    });
    top += height + GAP;
  }
  if (o.footer) {
    out.push(text(GAP, top + 6, o.footer));
    top += LINE;
  }
  const width = GAP + columns * (TILE + GAP);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${top}" ` +
    `viewBox="0 0 ${width} ${top}" font-family="system-ui, sans-serif" font-size="12" ` +
    `fill="${colors.text}"><rect width="100%" height="100%" fill="${colors.bg}"/>${out.join("")}</svg>`
  );
}

/** Pixels of a PNG per CSS pixel. */
const PNG_SCALE = 2;

/** Draws an SVG document to a PNG file. */
export async function svgToPng(svg: string): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth * PNG_SCALE;
    canvas.height = image.naturalHeight * PNG_SCALE;
    canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((done, fail) =>
      canvas.toBlob((b) => (b ? done(b) : fail(new Error("no PNG of the summary"))), "image/png"),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
