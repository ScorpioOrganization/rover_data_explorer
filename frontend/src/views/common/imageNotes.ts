// The notices of a view as text in its exported image: a picture leaves the application, so it has
// to say itself that it shows a part of the points or larger cells.
import { themeColors } from "../../app/ui/themeColors";
import type { EChartsOption } from "./echarts";
import { textWidth } from "./textWidth";

const FONT_PX = 12;
const LINE_PX = 16;
/** Space left and right of the text, and below it. */
const MARGIN_PX = 8;

/** `text` in lines of at most `width` pixels, broken between words. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const longer = line ? `${line} ${word}` : word;
    if (line && textWidth(longer, FONT_PX) > width) {
      lines.push(line);
      line = word;
    } else {
      line = longer;
    }
  }
  return [...lines, line];
}

/**
 * The option of an image of `width` x `height` with `notes` below the chart, and the height of the
 * image with them. The chart keeps its size.
 */
export function withNotes(
  option: EChartsOption,
  notes: string[],
  width: number,
  height: number,
): { option: EChartsOption; height: number } {
  if (notes.length === 0) return { option, height };
  const lines = notes.flatMap((note) => wrap(note, width - 2 * MARGIN_PX));
  const extra = lines.length * LINE_PX + MARGIN_PX;
  const grid = option.grid as { bottom?: number } | undefined;
  return {
    option: {
      ...option,
      grid: { ...grid, bottom: (grid?.bottom ?? 0) + extra },
      title: {
        text: lines.join("\n"),
        left: MARGIN_PX,
        bottom: MARGIN_PX,
        padding: 0,
        textStyle: {
          color: themeColors().text,
          fontSize: FONT_PX,
          fontWeight: "normal",
          lineHeight: LINE_PX,
        },
      },
    },
    height: height + extra,
  };
}
