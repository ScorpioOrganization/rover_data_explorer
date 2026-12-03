import type { ButtonHTMLAttributes } from "react";
import { Icon, type IconName } from "./icons";
import "./ui.css";

/** A button showing only an icon; `label` is translated text (accessible name and hover title). */
export function IconButton({
  icon,
  label,
  size,
  active,
  className,
  type = "button",
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  icon: IconName;
  label: string;
  size?: number;
  active?: boolean;
  ref?: React.Ref<HTMLButtonElement>;
}) {
  const classes = ["rde-icon-button", className].filter(Boolean).join(" ");
  return (
    <button
      type={type}
      className={classes}
      aria-label={label}
      title={label}
      data-active={active ? "true" : undefined}
      {...rest}
    >
      <Icon name={icon} size={size} />
    </button>
  );
}
