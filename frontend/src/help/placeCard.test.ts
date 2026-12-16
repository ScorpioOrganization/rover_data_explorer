import { describe, expect, it } from "vitest";
import { placeCard } from "./placeCard";

const view = { width: 1000, height: 600 };
const card = { width: 300, height: 150 };

describe("placeCard", () => {
  it("goes below the anchor, inside the page", () => {
    expect(placeCard({ left: 100, top: 10, width: 80, height: 30 }, card, view)).toEqual({
      left: 100,
      top: 52,
    });
    // an anchor at the right edge: the card is moved in
    expect(placeCard({ left: 950, top: 10, width: 40, height: 30 }, card, view).left).toBe(688);
  });

  it("goes above when there is no room below", () => {
    expect(placeCard({ left: 0, top: 400, width: 1000, height: 200 }, card, view)).toEqual({
      left: 12,
      top: 238,
    });
  });

  it("goes to the side of a panel that is as tall as the page", () => {
    expect(placeCard({ left: 0, top: 50, width: 250, height: 550 }, card, view)).toEqual({
      left: 262,
      top: 50,
    });
    expect(placeCard({ left: 700, top: 50, width: 300, height: 550 }, card, view)).toEqual({
      left: 388,
      top: 50,
    });
  });

  it("stays in the middle of an anchor that fills the page", () => {
    expect(placeCard({ left: 0, top: 0, width: 1000, height: 600 }, card, view)).toEqual({
      left: 350,
      top: 225,
    });
  });
});
