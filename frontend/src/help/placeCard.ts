export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
type Size = Pick<Box, "width" | "height">;

/** Pixels between the anchor and the card, and between the card and the edge of the page. */
const GAP = 12;

/**
 * Where a card of size `card` goes next to `anchor` on a page of size `view`: below it, else
 * above, right or left of it, else in the middle of the page. The card never leaves the page.
 */
export function placeCard(anchor: Box, card: Size, view: Size): { left: number; top: number } {
  const clamp = (at: number, size: number, limit: number) =>
    Math.max(GAP, Math.min(at, limit - size - GAP));
  const left = clamp(anchor.left, card.width, view.width);
  const top = clamp(anchor.top, card.height, view.height);

  const below = anchor.top + anchor.height + GAP;
  if (below + card.height + GAP <= view.height) return { left, top: below };
  const above = anchor.top - card.height - GAP;
  if (above >= GAP) return { left, top: above };
  const right = anchor.left + anchor.width + GAP;
  if (right + card.width + GAP <= view.width) return { left: right, top };
  const before = anchor.left - card.width - GAP;
  if (before >= GAP) return { left: before, top };
  return { left: (view.width - card.width) / 2, top: (view.height - card.height) / 2 };
}
