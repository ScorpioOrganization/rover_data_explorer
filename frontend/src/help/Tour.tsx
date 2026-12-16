import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Button, useEscapeLayer } from "../app/ui";
import { placeCard, type Box } from "./placeCard";
import { useHelpStore } from "./store";
import { TOUR_STEPS, type TourStep } from "./tourSteps";
import "./help.css";

/** Pixels the ring stands out around the anchor. */
const RING = 4;
/** How often the anchor is looked up again: it can appear (a session opens), move or go away. */
const FOLLOW_MS = 200;

interface Layout {
  ring: Box;
  card: { left: number; top: number };
}

const overlap = (a: Box, b: Box) =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

/** The smallest box around `boxes`. */
function around(boxes: Box[]): Box {
  const left = Math.min(...boxes.map((b) => b.left));
  const top = Math.min(...boxes.map((b) => b.top));
  const right = Math.max(...boxes.map((b) => b.left + b.width));
  const bottom = Math.max(...boxes.map((b) => b.top + b.height));
  return { left, top, width: right - left, height: bottom - top };
}

function layoutFor(anchor: string, card: HTMLElement): Layout | null {
  const el = document.querySelector(`[data-tour="${anchor}"]`);
  const r = el?.getBoundingClientRect();
  if (!r || r.width === 0 || r.height === 0) return null; // missing, or in a hidden column
  const ring = {
    left: r.left - RING,
    top: r.top - RING,
    width: r.width + 2 * RING,
    height: r.height + 2 * RING,
  };
  const own = { width: card.offsetWidth, height: card.offsetHeight };
  const view = { width: window.innerWidth, height: window.innerHeight };
  const usual = placeCard(ring, own, view);
  // A step can tell to open a menu, which opens where the card is: the card then goes next to both.
  const covering = [...document.querySelectorAll(".rde-popover")]
    .map((p) => p.getBoundingClientRect())
    .filter((p) => overlap(p, { ...usual, ...own }));
  if (covering.length === 0) return { ring, card: usual };
  return { ring, card: placeCard(around([ring, ...covering]), own, view) };
}

const same = (a: Layout | null, b: Layout | null) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The tour: a card per step next to the element with `data-tour=<anchor>`, which is ringed while
 * the rest of the page is dimmed. The page stays usable, so a step can be tried at once. Without
 * its anchor on the page a step is shown in the middle.
 */
export function Tour() {
  const index = useHelpStore((s) => s.tourStep);
  const step = index === null ? undefined : TOUR_STEPS[index];
  if (index === null || !step) return null;
  return <TourCard index={index} step={step} />;
}

function TourCard({ index, step }: { index: number; step: TourStep }) {
  const { t } = useTranslation();
  const { next, back, endTour } = useHelpStore.getState();
  const card = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const titleId = useId();
  const bodyId = useId();

  useEscapeLayer(true, endTour);

  useLayoutEffect(() => {
    const place = () => {
      if (!card.current) return;
      const now = layoutFor(step.anchor, card.current);
      setLayout((old) => (same(old, now) ? old : now));
    };
    place();
    const timer = window.setInterval(place, FOLLOW_MS);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [step.anchor]);

  // Focus goes to the card, and back to where it was when the tour ends.
  useEffect(() => {
    const el = card.current;
    const before = document.activeElement;
    el?.focus();
    return () => {
      const active = document.activeElement;
      const lost = !active || active === document.body || el?.contains(active);
      if (lost && before instanceof HTMLElement) before.focus();
    };
  }, []);

  // Back is disabled on the first step and would drop the focus it has.
  const goBack = () => {
    back();
    if (index === 1) card.current?.focus();
  };

  const last = index === TOUR_STEPS.length - 1;
  return createPortal(
    <div className="rde-tour">
      {layout ? (
        <div className="rde-tour-ring" data-testid="tour-ring" style={layout.ring} />
      ) : (
        <div className="rde-tour-dim" />
      )}
      <div
        ref={card}
        role="dialog"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        className="rde-tour-card"
        data-placement={layout ? "anchor" : "center"}
        style={layout?.card}
      >
        <header>
          <h2 id={titleId}>{t(step.titleKey)}</h2>
          <span className="rde-tour-count">
            {t("help.tour.count", { n: index + 1, total: TOUR_STEPS.length })}
          </span>
        </header>
        <p id={bodyId} aria-live="polite">
          {t(step.bodyKey)}
        </p>
        <footer>
          <Button variant="ghost" onClick={endTour}>
            {t("help.tour.skip")}
          </Button>
          <Button disabled={index === 0} onClick={goBack}>
            {t("help.tour.back")}
          </Button>
          <Button variant="primary" onClick={next}>
            {last ? t("help.tour.done") : t("help.tour.next")}
          </Button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
