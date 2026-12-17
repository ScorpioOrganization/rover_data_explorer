import type { CSSProperties } from "react";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { EmptyReason } from "./emptyReason";
import { ViewEmptyState } from "./ViewEmptyState";
import "./viewNotes.css";

/** The notices on top of a chart: the banner of a partial result, then one line per note. */
export function ViewNotes(p: {
  reason: EmptyReason | null;
  notes: string[];
  spec: ViewSpec;
  onChange(next: ViewSpec): void;
  style: CSSProperties;
}) {
  return (
    <div className="rde-view-notes" style={p.style}>
      {p.reason && <ViewEmptyState reason={p.reason} spec={p.spec} onChange={p.onChange} />}
      {p.notes.map((note) => (
        <div key={note} className="rde-view-note">
          {note}
        </div>
      ))}
    </div>
  );
}
