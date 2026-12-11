import { useEffect, useRef, useState } from 'react';
import { Clock, Plus, X } from 'lucide-react';
import type { DefaultWorkoutTimes, WeekdayKey } from '../../shared/types';
import {
  formatScheduledTime12h,
  normalizeDefaultWorkoutTimes,
  normalizeScheduledTime,
} from '../../shared/workoutUtils';

interface DefaultWorkoutTimesEditorProps {
  value?: DefaultWorkoutTimes | null;
  disabled?: boolean;
  /** May return a promise; the editor keeps showing the edit until it settles. */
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

const WEEKDAY_INDEX = new Map(ORDERED_WEEKDAYS.map((d, i) => [d.key, i]));

interface TimeRow {
  id: string;
  time: string;
  days: WeekdayKey[];
  /** A row the user added that has no days yet (lives only in local state). */
  isNew: boolean;
}

/** "Weekdays", "Weekend", "Every day", "Mon–Thu", "Mon, Wed, Fri"… */
function describeDays(days: WeekdayKey[]): string {
  if (days.length === 0) return 'No days';
  if (days.length === 7) return 'Every day';
  const idx = days.map((d) => WEEKDAY_INDEX.get(d) ?? 0).sort((a, b) => a - b);
  const key = idx.join(',');
  if (key === '0,1,2,3,4') return 'Weekdays';
  if (key === '5,6') return 'Weekend';
  const isRun = idx.every((n, i) => i === 0 || n === idx[i - 1] + 1);
  if (isRun && idx.length >= 3) {
    return `${ORDERED_WEEKDAYS[idx[0]].shortLabel}–${ORDERED_WEEKDAYS[idx[idx.length - 1]].shortLabel}`;
  }
  return idx.map((n) => ORDERED_WEEKDAYS[n].shortLabel).join(', ');
}

/** One-line summary such as "Weekdays 7:00 AM · Weekend 8:00 AM". */
export function summarizeDefaultWorkoutTimes(value?: DefaultWorkoutTimes | null): string {
  const times = normalizeDefaultWorkoutTimes(value);
  const grouped = new Map<string, WeekdayKey[]>();
  for (const { key } of ORDERED_WEEKDAYS) {
    const list = grouped.get(times[key]);
    if (list) list.push(key);
    else grouped.set(times[key], [key]);
  }
  return [...grouped]
    .map(([time, days]) => `${describeDays(days)} ${formatScheduledTime12h(time)}`)
    .join(' · ');
}

function pickUnusedTime(used: Set<string>): string {
  for (let minutes = 5 * 60; minutes < 24 * 60; minutes += 30) {
    const t = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    if (!used.has(t)) return t;
  }
  return '12:00';
}

/**
 * Days are grouped into one row per distinct time. Editing a row's time
 * updates all of its days at once; tapping a dimmed day in a row moves that
 * day to the row's time. Grouping is derived from the saved times, so
 * nothing new is stored.
 */
export function DefaultWorkoutTimesEditor({
  value,
  disabled = false,
  onChange,
  heading = 'Default Workout Times',
  description = 'New and upcoming workouts use these local times per weekday unless customized on an individual day.',
  compact = false,
}: DefaultWorkoutTimesEditorProps) {
  const saved = normalizeDefaultWorkoutTimes(value);
  // Optimistic edits shown until their save settles.
  const [overrides, setOverrides] = useState<Partial<DefaultWorkoutTimes>>({});
  const [newRows, setNewRows] = useState<Array<{ id: string; time: string }>>([]);
  const nextNewRowId = useRef(0);
  const slotOrderRef = useRef<string[]>([]);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // Save in order, so a slow earlier response can't overwrite a later edit.
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());

  const applyPatch = (patch: Partial<DefaultWorkoutTimes>) => {
    setOverrides((prev) => ({ ...prev, ...patch }));
    const run = saveQueue.current.then(() => onChangeRef.current(patch));
    saveQueue.current = run.catch(() => undefined);
    return run.finally(() => {
      setOverrides((prev) => {
        const next = { ...prev };
        for (const [day, time] of Object.entries(patch) as Array<[WeekdayKey, string]>) {
          if (next[day] === time) delete next[day];
        }
        return next;
      });
    });
  };

  const times: DefaultWorkoutTimes = { ...saved, ...overrides };
  const grouped = new Map<string, WeekdayKey[]>();
  for (const { key } of ORDERED_WEEKDAYS) {
    const list = grouped.get(times[key]);
    if (list) list.push(key);
    else grouped.set(times[key], [key]);
  }
  const candidates = new Map<string, TimeRow>();
  // Map keeps insertion order, so rows start out ordered by their first weekday.
  // Derived rows are keyed by that weekday, which stays stable while a row's
  // time is edited.
  for (const [time, days] of grouped) {
    candidates.set(`t:${time}`, { id: days[0], time, days, isNew: false });
  }
  for (const r of newRows) {
    candidates.set(r.id, { id: r.id, time: r.time, days: [], isNew: true });
  }
  // Keep rows where they were on screen so the row you just touched doesn't
  // jump under the pointer: known slots first, then anything new.
  const slotOrder = [
    ...new Set([...slotOrderRef.current.filter((k) => candidates.has(k)), ...candidates.keys()]),
  ];
  slotOrderRef.current = slotOrder;
  const rows = slotOrder.map((k) => candidates.get(k)!);

  const renameSlot = (from: string, to: string) => {
    slotOrderRef.current = slotOrderRef.current.map((k) => (k === from ? to : k));
  };

  const addRow = () => {
    const used = new Set([...grouped.keys(), ...newRows.map((r) => r.time)]);
    const id = `new-${nextNewRowId.current++}`;
    setNewRows((prev) => [...prev, { id, time: pickUnusedTime(used) }]);
  };

  const moveDayToRow = (day: WeekdayKey, row: TimeRow) => {
    if (row.isNew) {
      renameSlot(row.id, `t:${row.time}`);
      setNewRows((prev) => prev.filter((r) => r.id !== row.id));
    }
    void applyPatch({ [day]: row.time });
  };

  const setRowTime = (row: TimeRow, next: string) => {
    if (row.isNew) {
      setNewRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, time: next } : r)));
      return;
    }
    renameSlot(`t:${row.time}`, `t:${next}`);
    return applyPatch(Object.fromEntries(row.days.map((d) => [d, next])));
  };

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

      <div className={`space-y-2 ${compact ? 'mt-2.5' : ''}`}>
        {rows.map((row) => {
          const summary = describeDays(row.days);
          return (
            <div
              key={row.id}
              role="group"
              aria-label={row.isNew ? 'New time' : `${summary} at ${formatScheduledTime12h(row.time)}`}
              className="flex flex-col gap-2 rounded-xl border border-black/[0.07] bg-slop-panel/60 p-2 sm:flex-row sm:items-center sm:gap-3 dark:border-white/[0.08]"
            >
              <div className="flex items-center gap-2 sm:w-40 sm:shrink-0">
                <TimeField
                  ariaLabel={row.isNew ? 'Time for new row' : `Time for ${summary}`}
                  value={row.time}
                  disabled={disabled}
                  onCommit={(next) => setRowTime(row, next)}
                />
                {row.isNew && (
                  <button
                    type="button"
                    onClick={() => setNewRows((prev) => prev.filter((r) => r.id !== row.id))}
                    aria-label="Remove new time"
                    className="shrink-0 rounded-lg p-1.5 text-stone-500 transition hover:bg-black/[0.05] hover:text-slop-ink dark:text-stone-400 dark:hover:bg-white/[0.08]"
                  >
                    <X aria-hidden="true" className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="grid min-w-0 flex-1 grid-cols-7 gap-1">
                {ORDERED_WEEKDAYS.map((day) => {
                  const inRow = row.days.includes(day.key);
                  return (
                    <button
                      key={day.key}
                      type="button"
                      aria-pressed={inRow}
                      disabled={disabled}
                      title={inRow ? undefined : `Move ${day.fullLabel} to ${formatScheduledTime12h(row.time)}`}
                      aria-label={
                        inRow
                          ? `${day.fullLabel}, ${formatScheduledTime12h(row.time)}`
                          : `Move ${day.fullLabel} to ${formatScheduledTime12h(row.time)}`
                      }
                      onClick={() => {
                        if (!inRow) moveDayToRow(day.key, row);
                      }}
                      className={`min-w-0 rounded-lg py-1.5 text-[0.6875rem] font-bold transition disabled:opacity-55 ${
                        inRow
                          ? 'cursor-default bg-slop-accent text-white'
                          : 'border border-dashed border-black/[0.12] text-stone-400 hover:border-solid hover:border-slop-accent hover:bg-slop-panel hover:text-slop-ink dark:border-white/[0.14] dark:text-stone-500 dark:hover:text-slop-ink'
                      }`}
                    >
                      {day.shortLabel}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p className="text-xs text-stone-500 dark:text-stone-400">
          {rows.length > 1
            ? 'Tap a dimmed day to move it to that row’s time.'
            : `Every day at ${formatScheduledTime12h(rows[0].time)}. Add a time to give some days a different one.`}
        </p>
        <button
          type="button"
          onClick={addRow}
          disabled={disabled || rows.length >= 7}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-slop-accent transition hover:bg-black/[0.04] disabled:opacity-55 dark:hover:bg-white/[0.06]"
        >
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          Add time
        </button>
      </div>
    </div>
  );
}

interface TimeFieldProps {
  ariaLabel: string;
  value: string;
  disabled: boolean;
  onCommit: (next: string) => void | Promise<unknown>;
}

/**
 * Desktop browsers fire `input` (and `change`) on every segment keystroke of a
 * time field (hour, minute, AM/PM). Saving on each one let the server value
 * snap the field back mid-edit, so we hold a local draft and only commit on
 * blur or Enter.
 */
function TimeField({ ariaLabel, value, disabled, onCommit }: TimeFieldProps) {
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
    <input
      type="time"
      aria-label={ariaLabel}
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
      className="slop-input w-full min-w-0 rounded-xl px-2.5 py-1.5 font-mono-num text-base font-semibold text-slop-ink disabled:opacity-55 sm:text-sm"
    />
  );
}
