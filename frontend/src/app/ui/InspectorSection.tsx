import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { HelpTopicId } from "../../help/topics";
import { HelpPopover } from "./HelpPopover";
import { Icon } from "./icons";
import "./ui.css";

// Open or closed state per section id, kept while the inspector switches between views.
const openState = new Map<string, boolean>();

/** A collapsible section of the inspector with a title (i18n key) and a "?" help popover. */
export function InspectorSection(p: {
  id: string;
  title: string;
  help: HelpTopicId;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(() => openState.get(p.id) ?? p.defaultOpen ?? true);
  const bodyId = useId();
  const toggle = () => {
    openState.set(p.id, !open);
    setOpen(!open);
  };
  return (
    <section
      className="rde-inspector-section"
      data-inspector-section={p.id}
      data-open={open ? "true" : "false"}
    >
      <div className="rde-inspector-section-header">
        <button
          type="button"
          className="rde-inspector-section-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={toggle}
        >
          <Icon name="chevron-down" size={14} />
          <span>{t(p.title)}</span>
        </button>
        <HelpPopover topic={p.help} />
      </div>
      {open && (
        <div id={bodyId} className="rde-inspector-section-body">
          {p.children}
        </div>
      )}
    </section>
  );
}
