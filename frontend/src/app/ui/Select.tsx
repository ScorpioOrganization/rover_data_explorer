import "./ui.css";

export interface SelectOption<T extends string> {
  value: T;
  /** Translated text. */
  label: string;
  disabled?: boolean;
}

/** A native drop down list; `label` is translated text (accessible name). */
export function Select<T extends string>(p: {
  value: T;
  options: readonly SelectOption<T>[];
  onChange(value: T): void;
  label: string;
  disabled?: boolean;
  className?: string;
  testId?: string;
}) {
  return (
    <select
      className={["rde-select", p.className].filter(Boolean).join(" ")}
      aria-label={p.label}
      value={p.value}
      disabled={p.disabled}
      data-testid={p.testId}
      onChange={(e) => p.onChange(e.target.value as T)}
    >
      {p.options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
