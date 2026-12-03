import type { ButtonHTMLAttributes } from "react";
import "./ui.css";

export type ButtonVariant = "default" | "primary" | "ghost";

/** A button; children are translated text. `type` defaults to "button". */
export function Button({
  variant = "default",
  className,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  ref?: React.Ref<HTMLButtonElement>;
}) {
  const classes = ["rde-button", `rde-button-${variant}`, className].filter(Boolean).join(" ");
  return <button type={type} className={classes} {...rest} />;
}
