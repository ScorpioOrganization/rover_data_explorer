import type { ReactNode } from "react";

/**
 * Makes its content inert (no clicks, no focus) while `when` is true, without a box of its own in
 * the layout.
 */
export function Still(p: { when: boolean; children: ReactNode }) {
  return (
    <div style={{ display: "contents" }} inert={p.when}>
      {p.children}
    </div>
  );
}
