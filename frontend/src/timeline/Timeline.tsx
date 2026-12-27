// The global timeline (region "timeline", docs/ui/README.md "Timeline"): play controls and axis
// switches, the time axis over the whole session with the window brush and the playhead, and the
// registered lanes below it.
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { inPopover, useShortcut } from "../app/keyboard";
import { useSessionStore } from "../app/stores/sessionStore";
import { useTimeStore } from "../app/stores/timeStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import { errorText, HelpPopover, Switch } from "../app/ui";
import { Axis } from "./Axis";
import { Brush } from "./Brush";
import { useEventLanes, useTimelineEventsSync } from "./events";
import { useTimelineLanes } from "./lanes";
import { PlayControls } from "./PlayControls";
import { Playhead } from "./Playhead";
import { makeScale } from "./scale";
import { usePlayback } from "./usePlayback";
import "./timeline.css";

/** Height of the axis row (brush and playhead handle) in px. */
const AXIS_PX = 24;
/** Space between lanes in px. */
const LANE_GAP_PX = 3;
/** Width of the plot in px while it cannot be measured (no layout yet, tests). */
const DEFAULT_WIDTH_PX = 1000;
/**
 * Widgets that use Space and the arrow keys themselves (data tree, field picker, menus, sliders,
 * resize handles), and modal dialogs, which cover the timeline: a key there is not a timeline
 * shortcut.
 */
const OWN_KEYS_SELECTOR =
  "[role=tree], [role=treeitem], [role=listbox], [role=option], [role=menu], [role=menuitem], " +
  "[role=slider], [role=separator], [aria-modal=true]";

/** Whether a key event belongs to the focused widget or an open popover, not to the timeline shortcuts. */
function handledElsewhere(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || inPopover(e)) return true;
  return e.target instanceof Element && e.target.closest(OWN_KEYS_SELECTOR) !== null;
}

/** The width of an element in px, followed with a ResizeObserver where there is one. */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH_PX);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 0) setWidth(w);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** The names of the rows of a lane, one per row height; a long name is cut, its title has it all. */
function RowNames(p: { label: string; rows: string[] }) {
  return (
    <div className="rde-timeline-rows" role="group" aria-label={p.label}>
      {p.rows.map((row) => (
        <div
          key={row}
          className="rde-timeline-row-name"
          data-testid="timeline-row-name"
          title={row}
        >
          {row}
        </div>
      ))}
    </div>
  );
}

export function Timeline() {
  const { t } = useTranslation();
  const session = useTimeStore((s) => s.session);
  const win = useTimeStore((s) => s.window);
  const utc = useTimeStore((s) => s.utc);
  const all = useTimelineLanes();
  // visible() and height of the lanes read these: render again when they change (see
  // TimelineLaneDef.visible; a lane that reads another store needs a line here)
  useWorkspaceStore((s) => s.views);
  useWorkspaceStore((s) => s.conditions);
  const ctx = useSessionStore((s) => s.ctx);
  useEventLanes((s) => s.lanes);
  const events = useTimelineEventsSync();
  const mode = useTimeStore((s) => s.timeMode);
  const [plotRef, width] = useWidth<HTMLDivElement>();
  usePlayback();

  const time = useTimeStore.getState;
  useShortcut("Space", (e) => {
    if (handledElsewhere(e)) return;
    e.preventDefault(); // no page scroll
    time().togglePlay();
  });
  useShortcut("ArrowLeft", (e) => {
    if (handledElsewhere(e)) return;
    e.preventDefault();
    time().step(-1);
  });
  useShortcut("ArrowRight", (e) => {
    if (handledElsewhere(e)) return;
    e.preventDefault();
    time().step(1);
  });

  if (!session) return null;
  // since start counts from the recorded start, as in every view (session is widened by
  // sessionWindow)
  const startNs = ctx?.startNs ?? session.t0_ns;
  const scale = makeScale(session, width);
  const lanes = all.filter((l) => l.visible());
  const tops: number[] = [];
  let y = AXIS_PX + LANE_GAP_PX;
  for (const l of lanes) {
    tops.push(y);
    y += l.height + LANE_GAP_PX;
  }
  const height = y;
  const wx0 = win ? scale.x(win.t0_ns) : 0;
  const wx1 = win ? scale.x(win.t1_ns) : width;

  return (
    <section
      className="rde-timeline"
      aria-label={t("timeline.title")}
      data-panel="timeline"
      data-tour="timeline"
    >
      <div className="rde-timeline-bar">
        <PlayControls startNs={startNs} />
        <Switch
          checked={mode === "since_start"}
          onChange={(on) => time().setTimeMode(on ? "since_start" : "clock")}
          label={t("timeline.sinceStart")}
        />
        <Switch checked={utc} onChange={(on) => time().setUtc(on)} label={t("timeline.utc")} />
        <HelpPopover topic="panel.timeline" />
        {events.data?.truncated && (
          <span className="rde-timeline-note" data-tone="warn">
            {t("timeline.truncated", { shown: events.data.rows, total: events.data.totalRows })}
          </span>
        )}
        {events.error && (
          <span className="rde-timeline-note" data-tone="error" role="alert">
            {t("timeline.eventsFailed", { reason: errorText(events.error) })}
          </span>
        )}
      </div>
      <div className="rde-timeline-body">
        <div className="rde-timeline-labels" style={{ paddingTop: AXIS_PX + LANE_GAP_PX }}>
          {lanes.map((l) => (
            <div
              key={l.id}
              className="rde-timeline-label"
              style={{ height: l.height, marginBottom: LANE_GAP_PX }}
            >
              {l.rows ? <RowNames label={t(l.label)} rows={l.rows()} /> : t(l.label)}
            </div>
          ))}
        </div>
        {/* on the plot, not the SVG: the playhead handle lies over the SVG, and a double click on
            the axis row ends on it, as the first click moves the playhead there */}
        <div className="rde-timeline-plot" ref={plotRef} onDoubleClick={() => time().resetWindow()}>
          <svg width={width} height={height} className="rde-timeline-svg">
            <Axis
              scale={scale}
              axisHeight={AXIS_PX}
              height={height}
              mode={mode}
              utc={utc}
              startNs={startNs}
            />
            {lanes.map((l, i) => (
              <g
                key={l.id}
                data-testid={`timeline-lane-${l.id}`}
                transform={`translate(0, ${tops[i]})`}
              >
                <l.Component scale={scale} width={width} height={l.height} />
              </g>
            ))}
            {win && (
              <g className="rde-timeline-dim" pointerEvents="none">
                <rect x={0} y={AXIS_PX} width={Math.max(0, wx0)} height={height - AXIS_PX} />
                <rect
                  x={wx1}
                  y={AXIS_PX}
                  width={Math.max(0, width - wx1)}
                  height={height - AXIS_PX}
                />
              </g>
            )}
            <Brush scale={scale} height={AXIS_PX} />
          </svg>
          <Playhead scale={scale} axisHeight={AXIS_PX} height={height} />
        </div>
      </div>
    </section>
  );
}
