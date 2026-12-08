interface NavIconProps {
  active?: boolean;
  className?: string;
}

export function TrackHomeIcon({ active = false, className = 'h-5 w-5 shrink-0' }: NavIconProps) {
  const stroke = active ? 'var(--slop-accent)' : 'var(--slop-nav-stroke)';
  const fill = active ? 'var(--slop-accent-soft)' : 'var(--slop-nav-fill)';
  const dot = active ? 'var(--slop-accent)' : 'var(--slop-nav-dot)';

  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="2.5" y="5.5" width="19" height="13" rx="6.5" fill={fill} stroke={stroke} strokeWidth="1.9" />
      <rect
        x="6"
        y="9"
        width="12"
        height="6"
        rx="3"
        stroke={stroke}
        strokeWidth="1.5"
        strokeDasharray="2.5 2"
      />
      <circle cx="17.5" cy="7.5" r="2.2" fill={dot} stroke="var(--slop-surface)" strokeWidth="1" />
    </svg>
  );
}

export function CoachWhistleIcon({ active = false, className = 'h-5 w-5 shrink-0' }: NavIconProps) {
  const stroke = active ? 'var(--slop-accent)' : 'var(--slop-nav-stroke)';
  const fill = active ? 'var(--slop-accent-soft)' : 'var(--slop-nav-fill)';
  const dot = active ? 'var(--slop-accent)' : 'var(--slop-nav-dot)';

  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4.5 13.5C4.5 10.2 7.2 7.8 10.6 7.8H19.5V11.2L15.4 12.2C15.5 12.6 15.6 13 15.6 13.5C15.6 16.6 13.1 19 10 19C6.9 19 4.5 16.6 4.5 13.5Z"
        fill={fill}
        stroke={stroke}
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <circle cx="10" cy="13.5" r="1.8" fill={dot} />
      <path d="M13 4.2L14 5.8M17.2 3.8L16.5 5.6" stroke={dot} strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function RacePennantIcon({ active = false, className = 'h-5 w-5 shrink-0' }: NavIconProps) {
  const stroke = active ? 'var(--slop-accent)' : 'var(--slop-nav-stroke)';
  const fill = active ? 'var(--slop-accent-soft)' : 'var(--slop-nav-fill)';
  const dot = active ? 'var(--slop-accent)' : 'var(--slop-nav-dot)';

  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 20V4.5" stroke={stroke} strokeWidth="2" strokeLinecap="round" />
      <path
        d="M6 5.2C9.5 3.8 12.5 6.8 16.2 5.4C17.8 4.8 19 5.3 19.5 5.8V13.2C16.2 14.5 12.5 11.7 6 13.4V5.2Z"
        fill={fill}
        stroke={stroke}
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <path
        d="M11 7.6L11.6 9.1L13.2 9.2L12 10.2L12.4 11.7L11 10.9L9.6 11.7L10 10.2L8.8 9.2L10.4 9.1L11 7.6Z"
        fill={dot}
      />
    </svg>
  );
}

export function HistoryMedalIcon({ active = false, className = 'h-5 w-5 shrink-0' }: NavIconProps) {
  const stroke = active ? 'var(--slop-accent)' : 'var(--slop-nav-stroke)';
  const fill = active ? 'var(--slop-accent-soft)' : 'var(--slop-nav-fill)';
  const dot = active ? 'var(--slop-accent)' : 'var(--slop-nav-dot)';

  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M8.5 14L7 20.5L12 18.2L17 20.5L15.5 14"
        fill={fill}
        stroke={stroke}
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="9.5" r="5.5" fill={fill} stroke={stroke} strokeWidth="1.9" />
      <path
        d="M10.2 9.6L11.5 10.9L14.2 8.1"
        stroke={dot}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function RoadmapIcon({ active = false, className = 'h-5 w-5 shrink-0' }: NavIconProps) {
  const stroke = active ? 'var(--slop-accent)' : 'var(--slop-nav-stroke)';
  const fill = active ? 'var(--slop-accent-soft)' : 'var(--slop-nav-fill)';
  const dot = active ? 'var(--slop-accent)' : 'var(--slop-nav-dot)';

  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M5.5 18.5C5.5 14.5 9 14.5 12 12C15 9.5 18.5 9.5 18.5 5.5"
        stroke={stroke}
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray="2.8 2.4"
      />
      <circle cx="5.5" cy="18.5" r="2.6" fill={fill} stroke={stroke} strokeWidth="1.9" />
      <circle cx="12" cy="12" r="2.2" fill={fill} stroke={stroke} strokeWidth="1.8" />
      <circle cx="18.5" cy="5.5" r="2.8" fill={dot} stroke={stroke} strokeWidth="1.8" />
    </svg>
  );
}

export function AssessmentsIcon({ active = false, className = 'h-5 w-5 shrink-0' }: NavIconProps) {
  const stroke = active ? 'var(--slop-accent)' : 'var(--slop-nav-stroke)';
  const fill = active ? 'var(--slop-accent-soft)' : 'var(--slop-nav-fill)';
  const dot = active ? 'var(--slop-accent)' : 'var(--slop-nav-dot)';

  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect
        x="4.5"
        y="4.5"
        width="15"
        height="16.5"
        rx="3.2"
        fill={fill}
        stroke={stroke}
        strokeWidth="1.9"
      />
      <path
        d="M9 4.5V3.5C9 2.95 9.45 2.5 10 2.5H14C14.55 2.5 15 2.95 15 3.5V4.5"
        stroke={stroke}
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path
        d="M8.5 13.5L10.8 11.2L12.8 13L15.8 9.5"
        stroke={dot}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M8.5 17H15.5"
        stroke={stroke}
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SettingsDialIcon({ active = false, className = 'h-5 w-5 shrink-0' }: NavIconProps) {
  const stroke = active ? 'var(--slop-accent)' : 'var(--slop-nav-stroke)';
  const fill = active ? 'var(--slop-accent-soft)' : 'var(--slop-nav-fill)';
  const dot = active ? 'var(--slop-accent)' : 'var(--slop-nav-dot)';

  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 7H20M4 12H20M4 17H20" stroke={stroke} strokeWidth="1.9" strokeLinecap="round" />
      <circle cx="9" cy="7" r="2.6" fill={fill} stroke={stroke} strokeWidth="1.9" />
      <circle cx="15.5" cy="12" r="2.6" fill={dot} stroke={stroke} strokeWidth="1.8" />
      <circle cx="10.5" cy="17" r="2.6" fill={fill} stroke={stroke} strokeWidth="1.9" />
    </svg>
  );
}

export function FieldNotesIcon({ className = 'h-4 w-4 shrink-0' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect
        x="4"
        y="3.5"
        width="16"
        height="17"
        rx="3.5"
        fill="var(--slop-accent-soft)"
        stroke="var(--slop-accent)"
        strokeWidth="1.8"
      />
      <path
        d="M8.5 8.5H15.5M8.5 12H15.5M8.5 15.5H12.5"
        stroke="var(--slop-accent)"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}
