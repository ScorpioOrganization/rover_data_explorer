import { useRef, type ReactNode } from "react";
import { IconButton } from "../ui";

/** Narrowest and widest side column in px, and the step of one arrow key on the resize handle. */
const MIN_WIDTH = 180;
const MAX_WIDTH = 640;
const KEY_STEP = 16;

const clamp = (w: number) => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w)));

/**
 * A side column of the workspace (data tree at the start, inspector at the end) with a button that
 * hides and shows it and, while shown, a handle that resizes it by drag or arrow keys. `labels`
 * are translated text.
 */
export function SideColumn(p: {
  side: "start" | "end";
  open: boolean;
  width: number;
  onToggle(): void;
  onResize(width: number): void;
  labels: { hide: string; show: string; resize: string };
  children: ReactNode;
}) {
  // Moving towards the docking area widens the column: right for the start column, left for the end.
  const grow = p.side === "start" ? 1 : -1;
  const drag = useRef<{ x: number; width: number } | null>(null);

  const toggle = (
    <IconButton
      icon="chevron-down"
      className="rde-column-toggle"
      data-side={p.side}
      data-open={p.open}
      label={p.open ? p.labels.hide : p.labels.show}
      onClick={p.onToggle}
    />
  );

  const handle = p.open && (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={p.labels.resize}
      aria-valuenow={p.width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      tabIndex={0}
      className="rde-column-resize"
      onKeyDown={(e) => {
        const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (dir === 0) return;
        // the arrow keys also step the playhead (keyboard.ts): not while resizing
        e.preventDefault();
        e.stopPropagation();
        p.onResize(clamp(p.width + dir * grow * KEY_STEP));
      }}
      onPointerDown={(e) => {
        drag.current = { x: e.clientX, width: p.width };
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) p.onResize(clamp(d.width + (e.clientX - d.x) * grow));
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
    />
  );

  const column = p.open && (
    <aside className="rde-workspace-side" style={{ width: p.width }}>
      {p.children}
    </aside>
  );

  return p.side === "start" ? (
    <>
      {column}
      <div className="rde-column-edge">
        {toggle}
        {handle}
      </div>
    </>
  ) : (
    <>
      <div className="rde-column-edge">
        {toggle}
        {handle}
      </div>
      {column}
    </>
  );
}
