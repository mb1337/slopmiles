const SUPPORTS_NATIVE_SWITCH =
  typeof HTMLInputElement !== 'undefined' && 'switch' in HTMLInputElement.prototype;

interface ToggleSwitchProps {
  id?: string;
  name?: string;
  checked: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
  onChange: (checked: boolean) => void;
}

export function ToggleSwitch({
  id,
  name,
  checked,
  disabled = false,
  ariaLabel,
  className = '',
  onChange,
}: ToggleSwitchProps) {
  return (
    <input
      id={id}
      name={name}
      type="checkbox"
      checked={checked}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={(e) => onChange(e.target.checked)}
      {...(SUPPORTS_NATIVE_SWITCH
        ? ({ switch: '' } as Record<string, string>)
        : { role: 'switch' as const })}
      className={`${SUPPORTS_NATIVE_SWITCH ? 'cursor-pointer' : 'slop-switch-fallback'} ${className}`.trim()}
    />
  );
}
