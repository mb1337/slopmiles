import { useEffect, useId, useRef, useState } from 'react';
import { Clock } from 'lucide-react';
import type { DefaultWorkoutTimes, WeekdayKey } from '../../shared/types';
import { normalizeDefaultWorkoutTimes, normalizeScheduledTime } from '../../shared/workoutUtils';

interface DefaultWorkoutTimesEditorProps {
  value?: DefaultWorkoutTimes | null;
  disabled?: boolean;
  /** May return a promise; the field keeps showing the edited time until it settles. */
  onChange: (patch: Partial<DefaultWorkoutTimes>) => void | Promise<unknown>;
  heading?: string;
  description?: string;
  compact?: boolean;
}

const ORDERED_WEEKDAYS: ReadonlyArray<{ key: WeekdayKey; shortLabel: string; fullLabel: string }> = [
  { key: 'monday', shortLabel: 'Mon', fullLabel: 'Monday' },
  { key: 'tuesday', shortLabel: 'Tue', fullLabel: 'Tuesday' },
  { key: 'wednesday', shortLabel: 'Wed', fullLabel: 'Wednesday' },
  { key: 'thursday', shortLabel: 'Thu', fullLabel: 'Thursday' },
  { key: 'friday', shortLabel: 'Fri', fullLabel: 'Friday' },
  { key: 'saturday', shortLabel: 'Sat', fullLabel: 'Saturday' },
  { key: 'sunday', shortLabel: 'Sun', fullLabel: 'Sunday' },
];

export function DefaultWorkoutTimesEditor({
  value,
  disabled = false,
  onChange,
  heading = 'Default Workout Times',
  description = 'New and upcoming workouts use these local times per weekday unless customized on an individual day.',
  compact = false,
}: DefaultWorkoutTimesEditorProps) {
  const baseId = useId();
  const times = normalizeDefaultWorkoutTimes(value);

  return (
    <div className={compact ? '' : 'space-y-3'}>
      {heading && (
        <div>
          <div className="flex items-center gap-1.5 text-xs font-bold text-slop-ink sm:text-sm">
            <Clock aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-slop-accent" />
            <span>{heading}</span>
          </div>
          {description && (
            <p className="mt-0.5 text-xs leading-relaxed text-stone-500 dark:text-stone-400">
              {description}
            </p>
          )}
        </div>
      )}

      <div
        className={`grid grid-cols-2 gap-2.5 sm:grid-cols-4 ${compact ? 'mt-2.5' : ''}`}
      >
        {ORDERED_WEEKDAYS.map((day) => (
          <WeekdayTimeField
            key={day.key}
            id={`${baseId}-${day.key}`}
            name={`defaultWorkoutTime_${day.key}`}
            label={day.fullLabel}
            value={times[day.key]}
            disabled={disabled}
            onCommit={(next) => onChange({ [day.key]: next })}
          />
        ))}
      </div>
    </div>
  );
}

interface WeekdayTimeFieldProps {
  id: string;
  name: string;
  label: string;
  value: string;
  disabled: boolean;
  onCommit: (next: string) => void | Promise<unknown>;
}

/**
 * Desktop browsers fire `input` on every segment keystroke of a time field
 * (hour, minute, AM/PM). Saving on each one let the server value snap the
 * field back mid-edit, so we hold a local draft and only commit on blur or
 * Enter. (Native `change` also fires per segment on desktop Chrome.)
 */
function WeekdayTimeField({ id, name, label, value, disabled, onCommit }: WeekdayTimeFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  draftRef.current = draft;
  const valueRef = useRef(value);
  valueRef.current = value;
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  const inFlightRef = useRef<string | null>(null);

  const commit = useRef(async () => {
    const pending = draftRef.current;
    // Enter followed by blur would otherwise save the same edit twice.
    if (pending === null || pending === inFlightRef.current) return;
    const normalized = normalizeScheduledTime(pending);
    if (normalized && normalized !== valueRef.current) {
      inFlightRef.current = pending;
      try {
        await onCommitRef.current(normalized);
      } catch {
        // The caller reports errors; fall through and show the saved value.
      } finally {
        inFlightRef.current = null;
      }
    }
    // Drop the draft unless the user has kept editing since this commit started.
    setDraft((current) => (current === pending ? null : current));
  }).current;

  // Save an unfinished edit if the field goes away (e.g. navigating) while focused.
  useEffect(() => () => void commit(), [commit]);

  return (
    <div className="min-w-0">
      <label
        htmlFor={id}
        className="block text-[0.6875rem] font-bold uppercase tracking-wider text-stone-600 dark:text-stone-400"
      >
        {label}
      </label>
      <input
        id={id}
        name={name}
        type="time"
        disabled={disabled}
        value={draft ?? value}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void commit();
          } else if (e.key === 'Escape' && draft !== null) {
            e.preventDefault();
            setDraft(null);
          }
        }}
        className="slop-input mt-1 w-full rounded-xl px-2.5 py-1.5 font-mono-num text-base font-semibold text-slop-ink disabled:opacity-55 sm:text-sm"
      />
    </div>
  );
}
