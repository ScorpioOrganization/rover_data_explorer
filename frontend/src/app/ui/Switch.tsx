import "./ui.css";

/** An on and off switch; `label` is translated text shown next to it. */
export function Switch(p: {
  checked: boolean;
  onChange(checked: boolean): void;
  label: string;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={p.checked}
      disabled={p.disabled}
      className="rde-switch"
      data-testid={p.testId}
      onClick={() => p.onChange(!p.checked)}
    >
      <span className="rde-switch-track" aria-hidden="true">
        <span className="rde-switch-thumb" />
      </span>
      <span className="rde-switch-label">{p.label}</span>
    </button>
  );
}
