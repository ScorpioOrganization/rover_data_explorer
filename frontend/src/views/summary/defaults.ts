// What a new summary shows and which encodings it takes.
import { isTime } from "../../model/fieldRef";
import type { Encodings } from "../../model/generated/Encodings";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { emptyViewSpec } from "../../model/viewSpec";

/** No fields: which numbers matter depends on the question. */
export const defaults = (): ViewSpec => emptyViewSpec("summary");

/** True with fields on Y (not Time) and nothing on X and Split. */
export function accepts(enc: Encodings): boolean {
  if (enc.x !== null || enc.split !== null) return false;
  return enc.y.length > 0 && enc.y.every((y) => !isTime(y.field));
}
