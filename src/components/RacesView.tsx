import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Flag,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { RaceEvent } from '../../shared/types';
import { api } from '../lib/api';
import { formatShortDate, getTodayIsoInTimezone } from '../lib/format';

interface RacesViewProps {
  races: RaceEvent[];
  timezone?: string;
  onRacesChange: (races: RaceEvent[]) => void;
}

const DISTANCE_PRESETS = ['5K', '10K', '10 Mi', 'Half Marathon', 'Marathon', '50K', 'Trail'];
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function toIsoDate(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getDaysUntil(dateIso: string, todayIso: string): number {
  return Math.round(
    (new Date(`${dateIso}T12:00:00Z`).getTime() - new Date(`${todayIso}T12:00:00Z`).getTime()) /
      86400_000
  );
}

function formatCountdown(days: number): string {
  if (days < 0) return `${Math.abs(days)}d ago`;
  if (days === 0) return 'Race Day';
  if (days === 1) return 'Tomorrow';
  if (days <= 14) return `in ${days}d`;
  const weeks = Math.floor(days / 7);
  const rem = days % 7;
  return rem === 0 ? `in ${weeks}w` : `in ${weeks}w ${rem}d`;
}

export function RacesView({ races, timezone, onRacesChange }: RacesViewProps) {
  const formHeadingId = useId();
  const errorId = useId();
  const dateInputId = useId();
  const distanceInputId = useId();
  const nameInputId = useId();
  const goalTimeInputId = useId();
  const notesInputId = useId();
  const deleteDialogTitleId = useId();
  const deleteDialogDescId = useId();

  const dateInputRef = useRef<HTMLInputElement | null>(null);
  const distanceInputRef = useRef<HTMLInputElement | null>(null);
  const deleteDialogRef = useRef<HTMLDialogElement | null>(null);
  const cancelDeleteBtnRef = useRef<HTMLButtonElement | null>(null);

  const todayIso = useMemo(() => getTodayIsoInTimezone(timezone), [timezone]);
  const [todayYear, todayMonth] = useMemo(() => {
    const [y, m] = todayIso.split('-').map(Number);
    return [y || new Date().getFullYear(), (m || 1) - 1] as const;
  }, [todayIso]);

  const [viewYear, setViewYear] = useState<number>(todayYear);
  const [viewMonth, setViewMonth] = useState<number>(todayMonth);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [date, setDate] = useState(todayIso);
  const [distance, setDistance] = useState('');
  const [name, setName] = useState('');
  const [goalTime, setGoalTime] = useState('');
  const [notes, setNotes] = useState('');

  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pendingDeleteRace, setPendingDeleteRace] = useState<RaceEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const savedNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set when the user has been warned about a duplicate and submits the same race again.
  const [confirmedDuplicateKey, setConfirmedDuplicateKey] = useState<string | null>(null);

  useEffect(() => {
    cancelDeleteBtnRef.current?.setAttribute('autofocus', '');
  }, []);

  useEffect(() => {
    const dialog = deleteDialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      );
    };

    let pressedOutside = false;
    const handlePointerDown = (e: PointerEvent) => {
      if (!dialog.open) return;
      pressedOutside = isOutside(e);
    };
    const handlePointerUp = (e: PointerEvent) => {
      if (dialog.open && pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, []);

  const racesByDate = useMemo(() => Map.groupBy(races, (r) => r.date), [races]);

  const upcomingRaces = useMemo(
    () => races.filter((r) => r.date >= todayIso),
    [races, todayIso]
  );
  const pastRaces = useMemo(
    () => races.filter((r) => r.date < todayIso).toReversed(),
    [races, todayIso]
  );

  const calendarCells = useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<{ day: number | null; iso: string | null }> = [];
    for (let i = 0; i < firstDay; i++) {
      cells.push({ day: null, iso: null });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ day: d, iso: toIsoDate(viewYear, viewMonth, d) });
    }
    while (cells.length % 7 !== 0) {
      cells.push({ day: null, iso: null });
    }
    return cells;
  }, [viewYear, viewMonth]);

  const monthLabel = new Date(viewYear, viewMonth, 1).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const resetForm = (nextDate?: string) => {
    setEditingId(null);
    if (nextDate) setDate(nextDate);
    setDistance('');
    setName('');
    setGoalTime('');
    setNotes('');
    setError(null);
  };

  const startEditing = (race: RaceEvent) => {
    setEditingId(race.id);
    setDate(race.date);
    setDistance(race.distance);
    setName(race.name === race.distance ? '' : race.name);
    setGoalTime(race.goalTime ?? '');
    setNotes(race.notes ?? '');
    setError(null);

    const parsed = new Date(`${race.date}T12:00:00`);
    if (!Number.isNaN(parsed.getTime())) {
      setViewYear(parsed.getFullYear());
      setViewMonth(parsed.getMonth());
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    // Clear any earlier "Race added." so it never sits beside a new validation error.
    if (savedNoticeTimerRef.current) clearTimeout(savedNoticeTimerRef.current);
    setSavedNotice(null);
    if (!date) {
      setError('Pick a race date.');
      dateInputRef.current?.focus();
      return;
    }
    if (!distance.trim()) {
      setError('Enter or select a race distance.');
      distanceInputRef.current?.focus();
      return;
    }

    const trimmedDistance = distance.trim().toLowerCase();
    const trimmedName = (name.trim() || distance.trim()).toLowerCase();
    const duplicateKey = `${date}|${trimmedDistance}|${trimmedName}`;
    const duplicate = races.find(
      (r) =>
        r.id !== editingId &&
        r.date === date &&
        r.distance.trim().toLowerCase() === trimmedDistance &&
        r.name.trim().toLowerCase() === trimmedName
    );
    if (duplicate && confirmedDuplicateKey !== duplicateKey) {
      setConfirmedDuplicateKey(duplicateKey);
      setError(
        `${duplicate.name} is already on ${formatShortDate(duplicate.date)}. ${
          editingId ? 'Save' : 'Add'
        } again to keep both.`
      );
      return;
    }

    setSaving(true);
    try {
      const payload = {
        date,
        distance: distance.trim(),
        name: name.trim() || undefined,
        goalTime: goalTime.trim() || undefined,
        notes: notes.trim() || undefined,
      };
      const res = editingId
        ? await api.updateRace(editingId, payload)
        : await api.createRace(payload);
      onRacesChange(res.races);
      setSavedNotice(editingId ? 'Race updated.' : 'Race added.');
      savedNoticeTimerRef.current = setTimeout(() => setSavedNotice(null), 2500);
      setConfirmedDuplicateKey(null);
      resetForm(date);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      const res = await api.deleteRace(id);
      onRacesChange(res.races);
      if (editingId === id) {
        resetForm(todayIso);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId((curr) => (curr === id ? null : curr));
    }
  };

  const requestDeletePastRace = (race: RaceEvent) => {
    setPendingDeleteRace(race);
    const dialog = deleteDialogRef.current;
    if (dialog && !dialog.open) {
      dialog.returnValue = '';
      dialog.showModal();
    }
  };

  const handleDeleteDialogClose = () => {
    const dialog = deleteDialogRef.current;
    if (!dialog) return;
    const choice = dialog.returnValue;
    dialog.returnValue = '';
    if (choice === 'delete' && pendingDeleteRace) {
      void handleDelete(pendingDeleteRace.id);
    }
  };

  return (
    <div className="space-y-8">
      <h1 className="sr-only">Races</h1>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Monthly Calendar */}
        <section className="min-w-0 lg:col-span-7 xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-xl font-bold text-slop-ink">{monthLabel}</h2>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => shiftMonth(-1)}
                aria-label="Previous month"
                className="slop-btn rounded-lg border border-black/[0.09] p-1.5 text-stone-700 hover:bg-slop-panel dark:border-white/[0.1] dark:text-stone-300"
              >
                <ChevronLeft aria-hidden="true" className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewYear(todayYear);
                  setViewMonth(todayMonth);
                }}
                className="slop-btn rounded-lg border border-black/[0.09] px-3 py-1.5 text-xs font-bold text-slop-accent hover:bg-slop-soft-tint dark:border-white/[0.1]"
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => shiftMonth(1)}
                aria-label="Next month"
                className="slop-btn rounded-lg border border-black/[0.09] p-1.5 text-stone-700 hover:bg-slop-panel dark:border-white/[0.1] dark:text-stone-300"
              >
                <ChevronRight aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="mt-4 overflow-hidden rounded-xl border border-black/[0.09] dark:border-white/[0.1]">
            <div className="grid grid-cols-7 border-b border-black/[0.08] bg-slop-panel/80 text-center text-[0.6875rem] font-bold uppercase tracking-wider text-stone-500 dark:border-white/[0.08] dark:text-stone-400">
              {WEEKDAY_SHORT.map((d) => (
                <div key={d} className="min-w-0 py-2">
                  {d}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 bg-black/[0.06] gap-px dark:bg-white/[0.08]">
              {calendarCells.map((cell, idx) => {
                if (!cell.day || !cell.iso) {
                  return (
                    <div
                      key={`empty-${idx}`}
                      aria-hidden="true"
                      className="min-h-14 min-w-0 bg-slop-panel/45 sm:min-h-20"
                    />
                  );
                }
                const dayRaces = racesByDate.get(cell.iso) ?? [];
                const isToday = cell.iso === todayIso;
                const isSelected = cell.iso === date;

                return (
                  <button
                    key={cell.iso}
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={`${formatShortDate(cell.iso)}${dayRaces.length > 0 ? `, ${dayRaces.map((r) => r.name).join(', ')}` : ''}`}
                    onClick={() => {
                      setDate(cell.iso!);
                      if (dayRaces.length === 1) {
                        startEditing(dayRaces[0]);
                      } else if (editingId) {
                        setEditingId(null);
                      }
                    }}
                    className={`relative flex min-h-14 w-full min-w-0 flex-col items-start justify-between overflow-hidden p-1.5 text-left transition sm:min-h-20 sm:p-2 ${
                      isSelected
                        ? 'z-10 bg-slop-soft-tint/80 ring-2 ring-inset ring-slop-accent'
                        : dayRaces.length > 0
                          ? 'bg-rose-50/60 hover:bg-rose-50 dark:bg-rose-500/12 dark:hover:bg-rose-500/20'
                          : 'bg-slop-ground hover:bg-slop-panel/80'
                    }`}
                  >
                    <div className="flex w-full min-w-0 items-center justify-between gap-0.5">
                      <span
                        className={`font-mono-num text-[0.6875rem] font-bold sm:text-xs ${
                          isToday
                            ? 'bg-slop-accent rounded-md px-1.5 py-0.5 text-[0.625rem] text-white'
                            : 'text-slop-ink'
                        }`}
                      >
                        {cell.day}
                      </span>
                      {dayRaces.length > 0 && (
                        <Flag aria-hidden="true" className="h-2.5 w-2.5 shrink-0 text-slop-accent sm:h-3 sm:w-3" />
                      )}
                    </div>

                    {dayRaces.length > 0 && (
                      <div className="flex w-full min-w-0 items-center sm:hidden">
                        <span className="bg-slop-highlight block w-full truncate rounded px-1 text-[0.625rem] font-bold leading-tight text-slop-ink">
                          {dayRaces[0].distance}
                        </span>
                      </div>
                    )}

                    <div className="hidden w-full space-y-0.5 overflow-hidden sm:block">
                      {dayRaces.slice(0, 2).map((r) => (
                        <div
                          key={r.id}
                          className="bg-slop-highlight truncate rounded px-1.5 py-0.5 text-[0.625rem] font-bold leading-tight text-slop-ink"
                          title={`${r.name} (${r.distance})`}
                        >
                          {r.name || r.distance}
                        </div>
                      ))}
                      {dayRaces.length > 2 && (
                        <div className="text-[0.625rem] font-bold text-stone-600 dark:text-stone-400">
                          +{dayRaces.length - 2}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Add / Edit Race Form */}
        <section className="min-w-0 border-t border-black/[0.08] pt-6 dark:border-white/[0.08] lg:col-span-5 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0 xl:col-span-4">
          <div className="flex items-center justify-between">
            <h2 id={formHeadingId} className="font-display text-lg font-bold text-slop-ink">
              {editingId ? 'Edit Race' : 'Add Race'}
            </h2>
            {editingId && (
              <button
                type="button"
                onClick={() => resetForm(todayIso)}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-stone-600 hover:bg-slop-panel hover:text-slop-ink dark:text-stone-400"
              >
                <X aria-hidden="true" className="h-3 w-3" />
                Cancel
              </button>
            )}
          </div>

          {error && (
            <div
              id={errorId}
              role="alert"
              className="mt-3 rounded-xl border border-rose-200 border-l-3 border-l-rose-500 bg-rose-50/75 px-3.5 py-2.5 text-xs font-semibold text-rose-900 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/50 dark:text-rose-200"
            >
              {error}
            </div>
          )}

          {savedNotice && (
            <div
              role="status"
              aria-live="polite"
              className="mt-3 rounded-xl border border-emerald-200 border-l-3 border-l-emerald-500 bg-emerald-50/75 px-3.5 py-2.5 text-xs font-semibold text-emerald-900 dark:border-emerald-500/25 dark:border-l-emerald-400 dark:bg-emerald-950/50 dark:text-emerald-200"
            >
              {savedNotice}
            </div>
          )}

          <form
            aria-labelledby={formHeadingId}
            onSubmit={(e) => void handleSubmit(e)}
            noValidate
            className="mt-4 space-y-4"
          >
            <div>
              <label
                htmlFor={dateInputId}
                className="block text-xs font-bold text-stone-700 dark:text-stone-300"
              >
                Date
              </label>
              <input
                ref={dateInputRef}
                id={dateInputId}
                name="date"
                type="date"
                required
                aria-invalid={Boolean(error && !date)}
                aria-describedby={error && !date ? errorId : undefined}
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  if (error) setError(null);
                  const parsed = new Date(`${e.target.value}T12:00:00`);
                  if (!Number.isNaN(parsed.getTime())) {
                    setViewYear(parsed.getFullYear());
                    setViewMonth(parsed.getMonth());
                  }
                }}
                className="slop-input mt-1 block w-full rounded-xl px-3 py-2 font-mono-num text-base font-semibold sm:text-sm"
              />
            </div>

            <div>
              <label
                htmlFor={distanceInputId}
                className="block text-xs font-bold text-stone-700 dark:text-stone-300"
              >
                Distance
              </label>
              <input
                ref={distanceInputRef}
                id={distanceInputId}
                name="distance"
                type="text"
                required
                aria-invalid={Boolean(error && !distance.trim())}
                aria-describedby={error && !distance.trim() ? errorId : undefined}
                value={distance}
                onChange={(e) => {
                  setDistance(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="5K, Half Marathon..."
                className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base font-medium sm:text-sm"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {DISTANCE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={distance === preset}
                    onClick={() => {
                      setDistance(preset);
                      if (error) setError(null);
                    }}
                    className={`rounded-lg px-2.5 py-1 text-[0.6875rem] font-bold transition ${
                      distance === preset
                        ? 'bg-slop-accent text-white'
                        : 'border border-black/[0.08] bg-slop-panel text-stone-700 hover:bg-black/[0.05] dark:border-white/[0.09] dark:text-stone-300 dark:hover:bg-white/[0.08]'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label
                htmlFor={nameInputId}
                className="block text-xs font-bold text-stone-700 dark:text-stone-300"
              >
                Name
              </label>
              <input
                id={nameInputId}
                name="name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Lakefront Half"
                className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base sm:text-sm"
              />
            </div>

            <div>
              <label
                htmlFor={goalTimeInputId}
                className="block text-xs font-bold text-stone-700 dark:text-stone-300"
              >
                Goal Time
              </label>
              <input
                id={goalTimeInputId}
                name="goalTime"
                type="text"
                value={goalTime}
                onChange={(e) => setGoalTime(e.target.value)}
                placeholder="1:40:00"
                className="slop-input mt-1 w-full rounded-xl px-3 py-2 font-mono-num text-base sm:text-sm"
              />
            </div>

            <div>
              <label
                htmlFor={notesInputId}
                className="block text-xs font-bold text-stone-700 dark:text-stone-300"
              >
                Notes
              </label>
              <textarea
                id={notesInputId}
                name="notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="A-race, hilly back half..."
                className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base sm:text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="slop-btn bg-slop-accent inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
            >
              {editingId ? (
                <Check aria-hidden="true" className="h-4 w-4" />
              ) : (
                <Plus aria-hidden="true" className="h-4 w-4" />
              )}
              {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Add Race'}
            </button>
          </form>
        </section>
      </div>

      {/* Upcoming Races — clean editorial rows */}
      <section className="border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
        <h2 className="font-display text-lg font-bold text-slop-ink">
          Upcoming ({upcomingRaces.length})
        </h2>

        {upcomingRaces.length === 0 ? (
          <p className="mt-3 text-sm text-stone-500 dark:text-stone-400">
            No upcoming races scheduled.
          </p>
        ) : (
          <div className="mt-3 divide-y divide-black/[0.07] dark:divide-white/[0.08]">
            {upcomingRaces.map((race) => {
              const days = getDaysUntil(race.date, todayIso);
              return (
                <article
                  key={race.id}
                  className="flex flex-col gap-2.5 py-4 first:pt-2 sm:flex-row sm:items-start sm:justify-between sm:gap-6"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                      <h3 className="font-display break-words text-base font-bold text-slop-ink sm:text-lg">
                        {race.name}
                      </h3>
                      <span className="rounded-md bg-slop-soft-tint px-2 py-0.5 text-[11px] font-bold text-slop-accent">
                        {race.distance}
                      </span>
                      <span className="font-mono-num text-xs font-bold text-emerald-700 dark:text-emerald-400">
                        {formatCountdown(days)}
                      </span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-stone-500 dark:text-stone-400">
                      <span className="font-mono-num">
                        {formatShortDate(race.date)}, {race.date.slice(0, 4)}
                      </span>
                      {race.goalTime && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-num font-bold text-slop-ink">
                            Goal {race.goalTime}
                          </span>
                        </>
                      )}
                    </div>

                    {race.notes && (
                      <p className="mt-2 max-w-2xl break-words border-l-2 border-black/[0.1] pl-3 text-xs leading-relaxed text-stone-600 dark:border-white/[0.12] dark:text-stone-400">
                        {race.notes}
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => startEditing(race)}
                      aria-label={`Edit ${race.name}`}
                      className="slop-btn inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold text-stone-600 hover:bg-slop-panel hover:text-slop-ink dark:text-stone-400"
                    >
                      <Pencil aria-hidden="true" className="h-3 w-3" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(race.id)}
                      aria-label={`Remove ${race.name}`}
                      className="slop-btn inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold text-stone-500 hover:bg-rose-50 hover:text-rose-700 dark:text-stone-400 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                    >
                      <Trash2 aria-hidden="true" className="h-3 w-3" />
                      Remove
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Past Races */}
      {pastRaces.length > 0 && (
        <section className="border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
          <h2 className="font-display text-lg font-bold text-slop-ink">
            Past ({pastRaces.length})
          </h2>
          <div className="mt-3 divide-y divide-black/[0.07] dark:divide-white/[0.08]">
            {pastRaces.map((race) => (
              <div
                key={race.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
              >
                <div className="min-w-0 flex-1 break-words">
                  <span className="rounded-md bg-slop-panel px-2 py-0.5 font-bold text-stone-700 dark:text-stone-300">
                    {race.distance}
                  </span>
                  <strong className="ml-2 text-sm text-slop-ink">{race.name}</strong>
                  <span className="ml-2 font-mono-num text-stone-500 dark:text-stone-400">
                    {race.date}
                  </span>
                  {race.goalTime && (
                    <span className="ml-2 text-stone-500 dark:text-stone-400">· {race.goalTime}</span>
                  )}
                  {race.notes && (
                    <p className="mt-1 text-stone-500 dark:text-stone-400">{race.notes}</p>
                  )}
                </div>
                <button
                  type="button"
                  disabled={deletingId === race.id}
                  onClick={() => requestDeletePastRace(race)}
                  aria-label={`Delete ${race.name}`}
                  className="shrink-0 rounded-lg px-2.5 py-1 text-[0.6875rem] font-bold text-stone-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:text-stone-400 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                >
                  {deletingId === race.id ? 'Deleting...' : 'Delete'}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <dialog
        ref={deleteDialogRef}
        aria-labelledby={deleteDialogTitleId}
        aria-describedby={deleteDialogDescId}
        onClose={handleDeleteDialogClose}
        className="slop-confirm-dialog"
        {...({ closedby: 'any' } as Record<string, unknown>)}
      >
        <form method="dialog" className="p-5 sm:p-6">
          <h1 id={deleteDialogTitleId} className="font-display text-lg font-bold text-slop-ink">
            Delete past race?
          </h1>
          <p
            id={deleteDialogDescId}
            className="mt-2 break-words text-sm leading-relaxed text-stone-600 dark:text-stone-300"
          >
            {pendingDeleteRace && (
              <>
                Remove{' '}
                <strong className="font-semibold text-slop-ink">{pendingDeleteRace.name}</strong> (
                {pendingDeleteRace.name !== pendingDeleteRace.distance
                  ? `${pendingDeleteRace.distance}, `
                  : ''}
                {formatShortDate(pendingDeleteRace.date)}, {pendingDeleteRace.date.slice(0, 4)})
                from your race history? This can&apos;t be undone.
              </>
            )}
          </p>
          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              ref={cancelDeleteBtnRef}
              type="submit"
              value="cancel"
              className="slop-btn rounded-xl border border-black/[0.09] bg-slop-ground px-4 py-2 text-xs font-bold text-stone-700 hover:bg-slop-panel dark:border-white/[0.12] dark:text-stone-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              value="delete"
              className="slop-btn rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700"
            >
              Delete Race
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
