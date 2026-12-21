/** On/off switch (role="switch"), 52x30 px. `<Toggle checked={v} onChange={setV} label="All day" />` */
export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange?: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      class={`fd-toggle${checked ? ' on' : ''}`}
      onClick={() => onChange?.(!checked)}
    >
      <span class="fd-toggle-knob" />
    </button>
  );
}
