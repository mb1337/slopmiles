import { useEffect, useId, useState } from 'react';
import { AlertTriangle, Gauge, RefreshCw } from 'lucide-react';
import type { VdotHistoryEntry, VdotRecord } from '../../shared/types';
import {
  VDOT_MAX,
  VDOT_MIN,
  VDOT_SOURCE_LABELS,
  VDOT_STALE_DAYS,
  isVdotStale,
} from '../../shared/vdot';
import { api } from '../lib/api';
import { formatShortDate, getTodayIsoInTimezone } from '../lib/format';

interface VdotSettingsCardProps {
  currentVdot: VdotRecord | null;
  timezone?: string;
  onChange: (next: VdotRecord | null) => void;
  onError: (message: string) => void;
}

/**
 * Shows and edits the athlete's current VDOT and its change history. The coach also sets this on
 * its own from chat, weekly reviews, and assessments, so the card re-reads the server's value on
 * mount and whenever the current value changes.
 */
export function VdotSettingsCard({ currentVdot, timezone, onChange, onError }: VdotSettingsCardProps) {
  const valueId = useId();
  const detailId = useId();
  const dateId = useId();
  const todayIso = getTodayIsoInTimezone(timezone);

  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [value, setValue] = useState('');
  const [detail, setDetail] = useState('');
  const [effortDate, setEffortDate] = useState(todayIso);
  const [history, setHistory] = useState<VdotHistoryEntry[]>([]);

  const currentUpdatedAt = currentVdot?.updatedAt ?? null;
  useEffect(() => {
    let active = true;
    api
      .getVdot()
      .then((res) => {
        if (!active) return;
        setHistory(res.history);
        if ((res.currentVdot?.updatedAt ?? null) !== currentUpdatedAt) {
          onChange(res.currentVdot);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
    // Re-read when the current value changes (e.g. the coach updated it in chat).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUpdatedAt]);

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
      setHistory(res.history);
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
      const res = await api.clearVdot();
      setHistory(res.history);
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
    <div className="mt-7 border-l-2 border-sky-500/70 pl-4 sm:pl-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-display text-base font-bold text-sky-950 dark:text-sky-200">
          <Gauge aria-hidden="true" className="h-4 w-4 shrink-0 text-sky-700 dark:text-sky-400" />
          Fitness (VDOT)
        </div>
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
          <div className="mt-3">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="font-mono-num text-3xl font-bold text-slop-ink">
                {currentVdot.value.toFixed(1)}
              </span>
              <span className="text-sm text-stone-700 dark:text-stone-300">
                {VDOT_SOURCE_LABELS[currentVdot.source]} · {currentVdot.detail} ·{' '}
                {formatShortDate(currentVdot.effortDate)}
              </span>
            </div>
            <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
              Set by {currentVdot.setBy === 'coach' ? 'your coach' : 'you'} on{' '}
              {formatShortDate(currentVdot.updatedAt)}. The coach updates this on its own
              when races or workouts show your fitness has changed.
            </p>
            {stale && (
              <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-300">
                <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
                Based on an effort over {Math.round(VDOT_STALE_DAYS / 7)} weeks old.
              </p>
            )}
          </div>
        ) : (
          <p className="mt-3 text-sm text-stone-600 dark:text-stone-400">
            No VDOT yet. The coach sets one from a race or time trial and uses it for target paces, or
            you can enter one now.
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
    </div>
  );
}
