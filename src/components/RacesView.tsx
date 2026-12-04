import { useMemo, useState } from 'react';
import {
  Calendar as CalendarIcon,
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
import { formatShortDate } from '../lib/format';

interface RacesViewProps {
  races: RaceEvent[];
  onRacesChange: (races: RaceEvent[]) => void;
}

const DISTANCE_PRESETS = ['5K', '10K', '10 Mi', 'Half Marathon', 'Marathon', '50K', 'Trail'];
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function toIsoDate(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getDaysUntil(dateIso: string): number {
  const today = new Date().toISOString().slice(0, 10);
  return Math.round(
    (new Date(`${dateIso}T12:00:00Z`).getTime() - new Date(`${today}T12:00:00Z`).getTime()) /
      86400_000
  );
}

function formatCountdown(days: number): string {
  if (days < 0) return `${Math.abs(days)}d ago`;
  if (days === 0) return 'Race Day';
  if (days === 1) return 'Tomorrow';
  if (days <= 14) return `in ${days} days`;
  const weeks = Math.floor(days / 7);
  const rem = days % 7;
  return rem === 0 ? `in ${weeks}w` : `in ${weeks}w ${rem}d`;
}

export function RacesView({ races, onRacesChange }: RacesViewProps) {
  const now = new Date();
  const todayIso = now.toISOString().slice(0, 10);

  const [viewYear, setViewYear] = useState(now.getFullYear());
  const [viewMonth, setViewMonth] = useState(now.getMonth()); // 0-11

  const [editingId, setEditingId] = useState<string | null>(null);
  const [date, setDate] = useState(todayIso);
  const [distance, setDistance] = useState('');
  const [name, setName] = useState('');
  const [goalTime, setGoalTime] = useState('');
  const [notes, setNotes] = useState('');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const racesByDate = useMemo(() => {
    const map = new Map<string, RaceEvent[]>();
    for (const r of races) {
      const existing = map.get(r.date) ?? [];
      existing.push(r);
      map.set(r.date, existing);
    }
    return map;
  }, [races]);

  const upcomingRaces = useMemo(
    () => races.filter((r) => r.date >= todayIso),
    [races, todayIso]
  );
  const pastRaces = useMemo(
    () => races.filter((r) => r.date < todayIso).reverse(),
    [races, todayIso]
  );

  // Build calendar cells for current viewMonth/viewYear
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
    if (!date) {
      setError('Pick a race date on the calendar or date input.');
      return;
    }
    if (!distance.trim()) {
      setError('Pick or type a race distance (e.g. 5K, Half Marathon).');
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
      setSavedNotice(editingId ? 'Race updated.' : 'Race added to calendar.');
      setTimeout(() => setSavedNotice(null), 2500);
      resetForm(date);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await api.deleteRace(id);
      onRacesChange(res.races);
      if (editingId === id) {
        resetForm(todayIso);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-12">
        {/* Interactive Monthly Calendar */}
        <section className="slop-card min-w-0 rounded-2xl bg-white p-4 sm:rounded-3xl sm:p-6 lg:col-span-7 xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slop-accent">
                <CalendarIcon className="h-3.5 w-3.5 shrink-0" />
                Race Calendar
              </div>
              <h2 className="mt-0.5 text-xl font-bold text-[#1E1B18] sm:text-2xl">{monthLabel}</h2>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => shiftMonth(-1)}
                aria-label="Previous month"
                className="slop-btn rounded-xl bg-white p-2 text-[#1E1B18] hover:bg-slop-highlight-soft"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewYear(now.getFullYear());
                  setViewMonth(now.getMonth());
                }}
                className="slop-btn rounded-xl bg-slop-highlight-soft px-3 py-1.5 text-xs font-bold text-[#1E1B18]"
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => shiftMonth(1)}
                aria-label="Next month"
                className="slop-btn rounded-xl bg-white p-2 text-[#1E1B18] hover:bg-slop-highlight-soft"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <p className="mt-2 text-xs font-medium text-stone-500">
            Click any date to schedule a race — Gemini automatically periodizes &amp; tapers around
            your upcoming races!
          </p>

          <div className="mt-4 grid grid-cols-7 gap-1 text-center text-[10px] font-bold uppercase tracking-wider text-stone-500 sm:gap-1.5 sm:text-[11px]">
            {WEEKDAY_SHORT.map((d) => (
              <div key={d} className="min-w-0 py-1">
                {d}
              </div>
            ))}
          </div>

          <div className="mt-1 grid grid-cols-7 gap-1 sm:gap-1.5">
            {calendarCells.map((cell, idx) => {
              if (!cell.day || !cell.iso) {
                return <div key={`empty-${idx}`} className="h-14 min-w-0 rounded-xl bg-stone-50/50 sm:h-20 sm:rounded-2xl" />;
              }
              const dayRaces = racesByDate.get(cell.iso) ?? [];
              const isToday = cell.iso === todayIso;
              const isSelected = cell.iso === date;

              return (
                <button
                  key={cell.iso}
                  type="button"
                  onClick={() => {
                    setDate(cell.iso!);
                    if (dayRaces.length === 1) {
                      startEditing(dayRaces[0]);
                    } else if (editingId) {
                      setEditingId(null);
                    }
                  }}
                  className={`flex h-14 w-full min-w-0 flex-col items-start justify-between overflow-hidden rounded-xl border-[1.5px] p-1 text-left transition sm:h-20 sm:rounded-2xl sm:p-1.5 ${
                    isSelected
                      ? 'border-[#1E1B18] bg-slop-highlight-soft shadow-[2px_2px_0px_#1E1B18]'
                      : dayRaces.length > 0
                        ? 'border-[#1E1B18] bg-[#FFE0F0]/70 hover:bg-[#FFE0F0]'
                        : isToday
                          ? 'border-slop-accent bg-slop-canvas'
                          : 'border-stone-200 bg-slop-canvas/60 hover:border-[#1E1B18] hover:bg-white'
                  }`}
                >
                  <div className="flex w-full min-w-0 items-center justify-between gap-0.5">
                    <span
                      className={`font-mono-num text-[11px] font-bold sm:text-xs ${
                        isToday
                          ? 'rounded-full bg-slop-accent px-1.5 py-0.5 text-[10px] text-white'
                          : 'text-[#1E1B18]'
                      }`}
                    >
                      {cell.day}
                    </span>
                    {dayRaces.length > 0 && <Flag className="h-2.5 w-2.5 shrink-0 text-slop-accent sm:h-3 sm:w-3" />}
                  </div>

                  {/* Mobile compact indicator */}
                  {dayRaces.length > 0 && (
                    <div className="flex w-full min-w-0 items-center sm:hidden">
                      <span className="block w-full truncate rounded border border-[#1E1B18] bg-slop-highlight px-1 text-[9px] font-bold leading-tight text-[#1E1B18]">
                        {dayRaces[0].distance}
                      </span>
                    </div>
                  )}

                  {/* Desktop race pills */}
                  <div className="hidden w-full space-y-0.5 overflow-hidden sm:block">
                    {dayRaces.slice(0, 2).map((r) => (
                      <div
                        key={r.id}
                        className="truncate rounded-md border border-[#1E1B18] bg-slop-highlight px-1 py-0.5 text-[10px] font-bold leading-tight text-[#1E1B18]"
                        title={`${r.name} (${r.distance})`}
                      >
                        {r.distance}
                      </div>
                    ))}
                    {dayRaces.length > 2 && (
                      <div className="text-[9px] font-bold text-stone-600">
                        +{dayRaces.length - 2} more
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Add / Edit Race Form */}
        <section className="slop-card min-w-0 rounded-2xl bg-slop-canvas p-4 sm:rounded-3xl sm:p-6 lg:col-span-5 xl:col-span-4">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-bold text-[#1E1B18]">
              {editingId ? 'Edit Race' : 'Add a Race'}
            </h2>
            {editingId && (
              <button
                type="button"
                onClick={() => resetForm(todayIso)}
                className="inline-flex items-center gap-1 rounded-lg border border-[#1E1B18] bg-white px-2 py-1 text-xs font-bold text-[#1E1B18]"
              >
                <X className="h-3 w-3" />
                Cancel
              </button>
            )}
          </div>

          {error && (
            <div className="mt-3 rounded-xl border-2 border-[#1E1B18] bg-[#FFC2E2] px-3 py-2 text-xs font-bold text-[#1E1B18]">
              {error}
            </div>
          )}

          {savedNotice && (
            <div className="mt-3 rounded-xl border-2 border-[#1E1B18] bg-[#C9F9DF] px-3 py-2 text-xs font-bold text-[#1E1B18]">
              {savedNotice}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            <div>
              <label className="block text-xs font-bold text-stone-700">Race Date *</label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  const parsed = new Date(`${e.target.value}T12:00:00`);
                  if (!Number.isNaN(parsed.getTime())) {
                    setViewYear(parsed.getFullYear());
                    setViewMonth(parsed.getMonth());
                  }
                }}
                className="mt-1 block w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 font-mono-num text-sm font-semibold focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-stone-700">Distance *</label>
              <input
                type="text"
                required
                value={distance}
                onChange={(e) => setDistance(e.target.value)}
                placeholder="e.g. 5K, Half Marathon, 15K Trail..."
                className="mt-1 w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 text-sm font-medium focus:outline-none"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {DISTANCE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setDistance(preset)}
                    className={`rounded-full border-[1.5px] border-[#1E1B18] px-2.5 py-0.5 text-[11px] font-bold transition ${
                      distance === preset
                        ? 'bg-slop-highlight text-[#1E1B18]'
                        : 'bg-white text-stone-700 hover:bg-slop-highlight-soft'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-stone-700">
                Race Name <span className="font-normal text-stone-500">(optional)</span>
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Lakefront Half, Turkey Trot..."
                className="mt-1 w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 text-sm focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-stone-700">
                Goal Time <span className="font-normal text-stone-500">(optional)</span>
              </label>
              <input
                type="text"
                value={goalTime}
                onChange={(e) => setGoalTime(e.target.value)}
                placeholder="e.g. 1:40:00 or sub-20"
                className="mt-1 w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 font-mono-num text-sm focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-stone-700">
                Notes <span className="font-normal text-stone-500">(optional)</span>
              </label>
              <textarea
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. A-race, hilly back half, B-race tune-up, practice race-day gels..."
                className="mt-1 w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 text-sm focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="slop-btn bg-slop-accent inline-flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-bold text-white disabled:opacity-60"
            >
              {editingId ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
              {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Add Race'}
            </button>
          </form>
        </section>
      </div>

      {/* Upcoming Races List */}
      <section className="slop-card min-w-0 rounded-2xl bg-white p-4 sm:rounded-3xl sm:p-6">
        <div className="flex items-center justify-between">
          <h3 className="text-xl font-bold text-[#1E1B18]">
            Upcoming Races ({upcomingRaces.length})
          </h3>
        </div>

        {upcomingRaces.length === 0 ? (
          <p className="py-8 text-center text-sm font-medium text-stone-500">
            No upcoming races scheduled yet. Click a day on the calendar above to add one.
          </p>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {upcomingRaces.map((race) => {
              const days = getDaysUntil(race.date);
              return (
                <div
                  key={race.id}
                  className="slop-card-sm flex min-w-0 flex-col justify-between gap-3 rounded-2xl bg-slop-canvas p-4"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full border-[1.5px] border-[#1E1B18] bg-slop-highlight px-2.5 py-0.5 text-xs font-bold text-[#1E1B18]">
                          {race.distance}
                        </span>
                        <span className="rounded-full border-[1.5px] border-[#1E1B18] bg-[#C9F9DF] px-2.5 py-0.5 font-mono-num text-[11px] font-bold text-[#1E1B18]">
                          {formatCountdown(days)}
                        </span>
                      </div>
                      <span className="font-mono-num text-xs font-bold text-stone-600">
                        {formatShortDate(race.date)}, {race.date.slice(0, 4)}
                      </span>
                    </div>

                    <h4 className="mt-2 break-words font-display text-lg font-bold text-[#1E1B18]">
                      {race.name}
                    </h4>

                    {race.goalTime && (
                      <div className="mt-1 break-words text-xs font-bold text-slop-accent">
                        Goal Time: <span className="font-mono-num">{race.goalTime}</span>
                      </div>
                    )}

                    {race.notes && (
                      <p className="mt-1.5 break-words text-xs leading-relaxed text-stone-700">{race.notes}</p>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2 border-t border-dashed border-stone-200 pt-2.5">
                    <button
                      type="button"
                      onClick={() => startEditing(race)}
                      className="slop-btn inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1 text-xs font-bold text-[#1E1B18] hover:bg-slop-highlight-soft"
                    >
                      <Pencil className="h-3 w-3" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(race.id)}
                      className="slop-btn inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1 text-xs font-bold text-stone-700 hover:bg-[#FFC2E2] hover:text-[#1E1B18]"
                    >
                      <Trash2 className="h-3 w-3" />
                      Remove
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Past Races */}
      {pastRaces.length > 0 && (
        <section className="slop-card rounded-2xl bg-white p-4 sm:rounded-3xl sm:p-6">
          <h3 className="text-lg font-bold text-[#1E1B18]">Past Races ({pastRaces.length})</h3>
          <div className="mt-3 divide-y-2 divide-dashed divide-stone-200">
            {pastRaces.map((race) => (
              <div
                key={race.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
              >
                <div className="min-w-0 flex-1 break-words">
                  <span className="rounded-full border border-[#1E1B18] bg-stone-100 px-2 py-0.5 font-bold text-stone-700">
                    {race.distance}
                  </span>{' '}
                  <strong className="ml-1 text-sm text-[#1E1B18]">{race.name}</strong>
                  <span className="ml-2 font-mono-num text-stone-500">{race.date}</span>
                  {race.goalTime && (
                    <span className="ml-2 text-stone-600">· Goal: {race.goalTime}</span>
                  )}
                  {race.notes && <p className="mt-1 text-stone-500">{race.notes}</p>}
                </div>
                <button
                  type="button"
                  onClick={() => handleDelete(race.id)}
                  className="shrink-0 rounded-lg border border-stone-300 px-2 py-1 text-[11px] font-bold text-stone-500 hover:bg-[#FFC2E2] hover:text-[#1E1B18]"
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
