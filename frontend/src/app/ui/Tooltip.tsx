import { cloneElement, isValidElement, useId, useState, type ReactElement } from "react";
import "./ui.css";

/**
 * Shows `text` (translated) above the child on hover and keyboard focus. The child (one element,
 * the trigger) gets `aria-describedby` pointing at the tooltip while it is shown.
 */
export function Tooltip(p: {
  text: string;
  children: ReactElement<{ "aria-describedby"?: string }>;
}) {
  const [shown, setShown] = useState(false);
  const id = useId();
  const child = p.children;
  const own = isValidElement(child) ? child.props["aria-describedby"] : undefined;
  const describedBy = [own, shown ? id : undefined].filter(Boolean).join(" ") || undefined;
  return (
    <span
      className="rde-tooltip-anchor"
      onPointerEnter={() => setShown(true)}
      onPointerLeave={() => setShown(false)}
      onFocus={() => setShown(true)}
      onBlur={() => setShown(false)}
    >
      {cloneElement(child, { "aria-describedby": describedBy })}
      {shown && (
        <span id={id} role="tooltip" className="rde-tooltip">
          {p.text}
        </span>
      )}
    </span>
  );
}
