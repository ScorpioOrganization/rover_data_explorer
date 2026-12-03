import { useId, useState, type ReactNode } from "react";
import "./ui.css";

/** Shows `text` (translated) above the children on hover and keyboard focus. */
export function Tooltip(p: { text: string; children: ReactNode }) {
  const [shown, setShown] = useState(false);
  const id = useId();
  return (
    <span
      className="rde-tooltip-anchor"
      aria-describedby={shown ? id : undefined}
      onPointerEnter={() => setShown(true)}
      onPointerLeave={() => setShown(false)}
      onFocus={() => setShown(true)}
      onBlur={() => setShown(false)}
    >
      {p.children}
      {shown && (
        <span id={id} role="tooltip" className="rde-tooltip">
          {p.text}
        </span>
      )}
    </span>
  );
}
