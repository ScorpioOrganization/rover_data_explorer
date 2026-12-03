import type { InputHTMLAttributes } from "react";
import "./ui.css";

/**
 * A one line text field. `label` is translated text (accessible name), `placeholder` too.
 * `mono` uses the monospace font, for field names and values.
 */
export function TextInput({
  value,
  onChange,
  label,
  mono,
  className,
  type = "text",
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  value: string;
  onChange(value: string): void;
  label: string;
  mono?: boolean;
  ref?: React.Ref<HTMLInputElement>;
}) {
  const classes = ["rde-input", mono ? "rde-mono" : "", className].filter(Boolean).join(" ");
  return (
    <input
      type={type}
      className={classes}
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      {...rest}
    />
  );
}
