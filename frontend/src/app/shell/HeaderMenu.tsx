import { useRef, useState } from "react";
import { Button, Menu, type MenuItem } from "../ui";

/**
 * A header button that opens a menu of `items`. `label` is translated text; without items the
 * button is disabled.
 */
export function HeaderMenu(p: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={anchor}
        variant="ghost"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={p.items.length === 0}
        onClick={() => setOpen((o) => !o)}
      >
        {p.label}
      </Button>
      <Menu
        items={p.items}
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchor}
        label={p.label}
      />
    </>
  );
}
