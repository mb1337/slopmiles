import { useId } from 'react';
import { Clock } from 'lucide-react';
import type { DefaultWorkoutTimes, WeekdayKey } from '../../shared/types';
import { normalizeDefaultWorkoutTimes, normalizeScheduledTime } from '../../shared/workoutUtils';

interface DefaultWorkoutTimesEditorProps {
  value?: DefaultWorkoutTimes | null;
  disabled?: boolean;
  onChange: (patch: Partial<DefaultWorkoutTimes>) => void;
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
        {ORDERED_WEEKDAYS.map((day) => {
          const inputId = `${baseId}-${day.key}`;
          return (
            <div key={day.key} className="min-w-0">
              <label
                htmlFor={inputId}
                className="block text-[0.6875rem] font-bold uppercase tracking-wider text-stone-600 dark:text-stone-400"
              >
                {day.fullLabel}
              </label>
              <input
                id={inputId}
                name={`defaultWorkoutTime_${day.key}`}
                type="time"
                disabled={disabled}
                value={times[day.key]}
                onChange={(e) => {
                  const normalized = normalizeScheduledTime(e.target.value);
                  if (normalized) {
                    onChange({ [day.key]: normalized });
                  }
                }}
                className="slop-input mt-1 w-full rounded-xl px-2.5 py-1.5 font-mono-num text-base font-semibold text-slop-ink disabled:opacity-55 sm:text-sm"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
