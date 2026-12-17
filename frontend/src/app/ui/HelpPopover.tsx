import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { helpKeys, type HelpTopicId } from "../../help/topics";
import { IconButton } from "./IconButton";
import { Popover } from "./Popover";
import "./ui.css";

/** A "?" button that opens a short explanation of a help topic; Escape closes it. */
export function HelpPopover(p: { topic: HelpTopicId }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const { title, body } = helpKeys(p.topic);
  return (
    <>
      <IconButton
        ref={anchor}
        icon="help"
        size={14}
        label={t("ui.help.open")}
        className="rde-help-button"
        data-help-topic={p.topic}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      />
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchor}
        labelledBy={titleId}
        className="rde-help-popover"
      >
        <h3 id={titleId} className="rde-help-title">
          {t(title)}
        </h3>
        <p className="rde-help-body">{t(body)}</p>
      </Popover>
    </>
  );
}
