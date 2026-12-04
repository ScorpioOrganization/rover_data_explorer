// Drag and drop of fields from the data tree onto shelves and views.
import type { DragEvent } from "react";

/** MIME type of a dragged field; the data is JSON {"field": "<FieldRef>"}. */
export const FIELD_MIME = "application/x-rde-field";

/** Starts a copy drag of `field` (a FieldRef or "@time"). */
export function setFieldDrag(e: DragEvent, field: string): void {
  e.dataTransfer.setData(FIELD_MIME, JSON.stringify({ field }));
  e.dataTransfer.effectAllowed = "copy";
}

/** The FieldRef of a field drag, or null when the drag carries something else. */
export function readFieldDrag(e: DragEvent): string | null {
  const raw = e.dataTransfer.getData(FIELD_MIME);
  if (raw === "") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && "field" in parsed) {
      const field = (parsed as { field: unknown }).field;
      return typeof field === "string" ? field : null;
    }
  } catch {
    // not JSON: not ours
  }
  return null;
}
