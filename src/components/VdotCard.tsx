import { useId, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import type { FitnessResponse, UnitPreference, VdotHistoryEntry, VdotRecord } from '../../shared/types';
import { formatClock } from '../../shared/format';
import {
  VDOT_MAX,
  VDOT_MIN,
  VDOT_SOURCE_LABELS,
  VDOT_STALE_DAYS,
  isVdotStale,
} from '../../shared/vdot';
import { api } from '../lib/api';
import { formatPace, formatShortDate } from '../lib/format';

interface VdotCardProps {
  currentVdot: VdotRecord | null;
  history: VdotHistoryEntry[];
  predictions: FitnessResponse['predictions'];
  todayIso: string;
  units: UnitPreference;
  onChange: (next: VdotRecord | null) => void;
  onError: (message: string) => void;
}

/**
 * The athlete's current VDOT, the race times it predicts, and its change history. The coach also
 * sets it from chat, weekly reviews, and assessments.
 */
export function VdotCard({
  currentVdot,
  history,
  predictions,
  todayIso,
  units,
  onChange,
  onError,
}: VdotCardProps) {
  const headingId = useId();
  const valueId = useId();
  const detailId = useId();
  const dateId = useId();

  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [value, setValue] = useState('');
  const [detail, setDetail] = useState('');
  const [effortDate, setEffortDate] = useState(todayIso);

  const startEditing = () => {
    setValue(currentVdot ? currentVdot.value.toFixed(1) : '');
    setDetail('');
    setEffortDate(todayIso);
    setEditing(true);
  };

  const parsedValue = Number(value);
  const valueValid = value.trim() !== '' && parsedValue >= VDOT_MIN && parsedValue <= VDOT_MAX;

  const handleSave = async () => {
    if (!valueValid) return;
    setBusy(true);
    try {
      const res = await api.saveVdot({
        value: parsedValue,
        ...(detail.trim() ? { detail: detail.trim() } : {}),
        effortDate,
      });
      onChange(res.currentVdot);
      setEditing(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    setBusy(true);
    try {
      await api.clearVdot();
      onChange(null);
      setEditing(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const stale = currentVdot ? isVdotStale(currentVdot, todayIso) : false;

  return (
    <section aria-labelledby={headingId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="font-display text-lg font-bold text-slop-ink">
          VDOT &amp; Predicted Times
        </h2>
        {!editing && (
          <button
            type="button"
            onClick={startEditing}
            className="slop-btn rounded-xl border border-black/[0.09] px-3 py-1.5 text-xs font-bold text-stone-700 transition hover:bg-slop-panel dark:border-white/[0.12] dark:text-stone-200"
          >
            {currentVdot ? 'Edit' : 'Set VDOT'}
          </button>
        )}
      </div>

      {!editing &&
        (currentVdot ? (
          <div className="mt-3 grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] md:gap-8">
            <div className="min-w-0">
              <div className="flex items-baseline gap-2">
                <span className="font-mono-num text-4xl font-bold text-slop-ink">
                  {currentVdot.value.toFixed(1)}
                </span>
                <span className="text-xs font-bold text-stone-500 dark:text-stone-400">VDOT</span>
              </div>
              <p className="mt-1 break-words text-sm text-stone-700 dark:text-stone-300">
                {currentVdot.detail} · {formatShortDate(currentVdot.effortDate)}
              </p>
              <p className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">
                {VDOT_SOURCE_LABELS[currentVdot.source]}, set by{' '}
                {currentVdot.setBy === 'coach' ? 'your coach' : 'you'}. It anchors your training
                paces.
              </p>
              {stale && (
                <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-300">
                  <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  Based on an effort over {Math.round(VDOT_STALE_DAYS / 7)} weeks old.
                </p>
              )}
            </div>
            <div className="min-w-0">
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
              {predictions.map((p) => (
                <div key={p.label} className="min-w-0">
                  <dt className="text-xs font-medium text-stone-500 dark:text-stone-400">
                    {p.label}
                  </dt>
                  <dd className="font-mono-num mt-0.5 text-lg font-bold text-slop-ink">
                    {formatClock(p.seconds)}
                  </dd>
                  <dd className="font-mono-num text-xs text-stone-500 dark:text-stone-400">
                    {formatPace(p.distanceMeters / p.seconds, units)}
                  </dd>
                </div>
              ))}
              </dl>
              <p className="mt-2.5 text-xs text-stone-500 dark:text-stone-400">
                What you could race now, if you&apos;ve trained for the distance.
              </p>
            </div>
          </div>
        ) : (
          <p className="mt-3 max-w-2xl text-sm text-stone-600 dark:text-stone-400">
            No VDOT yet. Add a recent race result below, let your coach set one, or enter it now to
            see predicted race times.
          </p>
        ))}

      {!editing && history.length > 0 && (
        <details className="group mt-3">
          <summary className="cursor-pointer text-xs font-bold text-stone-600 hover:text-slop-ink dark:text-stone-400">
            History ({history.length} {history.length === 1 ? 'change' : 'changes'})
          </summary>
          <ol className="mt-2 divide-y divide-black/[0.06] border-t border-black/[0.06] dark:divide-white/[0.08] dark:border-white/[0.08]">
            {history.slice(0, 12).map((entry, i) => {
              const older = history.slice(i + 1).find((h) => h.value !== null);
              const delta =
                entry.value !== null && older?.value != null ? entry.value - older.value : null;
              return (
                <li key={entry.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-1.5 text-xs">
                  <span className="w-14 shrink-0 font-mono-num text-stone-500 dark:text-stone-400">
                    {formatShortDate(entry.recordedAt)}
                  </span>
                  {entry.value === null ? (
                    <span className="text-stone-600 dark:text-stone-400">Cleared</span>
                  ) : (
                    <>
                      <span className="font-mono-num font-bold text-slop-ink">{entry.value.toFixed(1)}</span>
                      {delta !== null && Math.abs(delta) >= 0.05 && (
                        <span
                          className={`font-mono-num font-bold ${
                            delta > 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-amber-800 dark:text-amber-300'
                          }`}
                        >
                          {delta > 0 ? '+' : ''}
                          {delta.toFixed(1)}
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate text-stone-700 dark:text-stone-300">
                        {entry.detail}
                      </span>
                    </>
                  )}
                  <span className="text-stone-500 dark:text-stone-400">
                    {entry.setBy === 'coach' ? 'Coach' : 'You'}
                  </span>
                </li>
              );
            })}
          </ol>
        </details>
      )}

      {editing && (
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-4">
          <div className="min-w-0">
            <label htmlFor={valueId} className="block text-xs font-bold text-stone-700 dark:text-stone-300">
              VDOT
            </label>
            <input
              id={valueId}
              type="number"
              inputMode="decimal"
              step={0.1}
              min={VDOT_MIN}
              max={VDOT_MAX}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              aria-invalid={value.trim() !== '' && !valueValid}
              className="slop-input mt-1 w-full rounded-xl px-3 py-2 font-mono-num text-base font-semibold text-slop-ink sm:text-sm"
            />
          </div>
          <div className="min-w-0 sm:col-span-2">
            <label htmlFor={detailId} className="block text-xs font-bold text-stone-700 dark:text-stone-300">
              Based on
            </label>
            <input
              id={detailId}
              type="text"
              value={detail}
              onChange={(e) => setDetail(e.target.value)}
              placeholder="Turkey Trot 5K in 19:57"
              className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base text-slop-ink sm:text-sm"
            />
          </div>
          <div className="min-w-0">
            <label htmlFor={dateId} className="block text-xs font-bold text-stone-700 dark:text-stone-300">
              Effort date
            </label>
            <input
              id={dateId}
              type="date"
              max={todayIso}
              value={effortDate}
              onChange={(e) => setEffortDate(e.target.value)}
              className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base text-slop-ink sm:text-sm"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:col-span-4">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!valueValid || busy}
              className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              {busy && <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />}
              Save
            </button>
            <button
              type="button"
              onClick={() => setEditing(false)}
              disabled={busy}
              className="slop-btn rounded-xl border border-black/[0.09] px-3 py-2 text-xs font-bold text-stone-700 transition hover:bg-slop-panel disabled:opacity-50 dark:border-white/[0.12] dark:text-stone-200"
            >
              Cancel
            </button>
            {currentVdot && (
              <button
                type="button"
                onClick={() => void handleClear()}
                disabled={busy}
                className="slop-btn ml-auto rounded-xl px-3 py-2 text-xs font-bold text-rose-700 transition hover:bg-rose-50 disabled:opacity-50 dark:text-rose-300 dark:hover:bg-rose-500/15"
              >
                Clear VDOT
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
