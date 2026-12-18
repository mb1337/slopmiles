import { useId, useRef, useState } from 'react';
import type { StravaRun, UnitPreference } from '../../shared/types';
import {
  formatDistanceInputValue,
  getBaseRunValues,
  hasCorrectedDistance,
  parseDistanceInputToMeters,
} from '../../shared/runCorrections';
import { formatDistanceFromMeters, formatPace } from '../lib/format';

/** Inline form to enter or edit the exact treadmill distance for a logged run. */
export function TreadmillDistanceEditor({
  run,
  units,
  onSave,
  onClose,
}: {
  run: StravaRun;
  units: UnitPreference;
  /** Rejects when the save fails, keeping the form open with the entered value. */
  onSave: (distanceMeters: number) => Promise<void>;
  onClose: () => void;
}) {
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const base = getBaseRunValues(run);
  const initialValue = hasCorrectedDistance(run)
    ? formatDistanceInputValue(run.distanceMeters, units)
    : '';
  const placeholder = formatDistanceInputValue(base.distanceMeters, units) || (units === 'mi' ? '5.00' : '8.00');

  const [raw, setRaw] = useState(initialValue);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedMeters = parseDistanceInputToMeters(raw, units);
  const previewPace =
    parsedMeters && run.movingTimeSeconds > 0
      ? formatPace(parsedMeters / run.movingTimeSeconds, units)
      : null;

  const invalidMessage = `Enter a valid distance in ${units} (for example, ${placeholder}).`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!parsedMeters) {
      setError(invalidMessage);
      inputRef.current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(parsedMeters);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      noValidate
      className="mt-3 max-w-md border-l-2 border-amber-500/80 py-1.5 pl-3.5"
    >
      <label
        htmlFor={inputId}
        className="block text-xs font-bold text-slop-ink"
      >
        Treadmill distance ({units})
      </label>
      <p id={hintId} className="mt-0.5 text-[11px] text-stone-500 dark:text-stone-400">
        Watch recorded{' '}
        <span className="font-mono-num font-semibold">
          {formatDistanceFromMeters(base.distanceMeters, units, 2)}
        </span>
      </p>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <div className="relative flex items-center">
          <input
            ref={inputRef}
            id={inputId}
            name="distance"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="done"
            autoFocus
            disabled={saving}
            value={raw}
            placeholder={placeholder}
            aria-invalid={error ? 'true' : 'false'}
            aria-describedby={error ? `${hintId} ${errorId}` : hintId}
            onChange={(e) => {
              setRaw(e.target.value);
              if (error) setError(null);
            }}
            onBlur={() => {
              if (raw.trim() && !parseDistanceInputToMeters(raw, units)) {
                setError(invalidMessage);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !saving) {
                e.preventDefault();
                onClose();
              }
            }}
            className={`slop-input w-32 rounded-xl py-1.5 pl-3 pr-9 font-mono-num text-base font-bold text-slop-ink disabled:opacity-60 pointer-coarse:min-h-11 sm:text-sm ${
              error ? '!border-rose-500 dark:!border-rose-400' : ''
            }`}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-3 font-mono-num text-xs font-semibold text-stone-400 dark:text-stone-500"
          >
            {units}
          </span>
        </div>

        {previewPace && (
          <span className="font-mono-num text-xs font-semibold text-stone-600 dark:text-stone-300">
            Avg pace {previewPace}
          </span>
        )}
      </div>

      {error && (
        <p id={errorId} role="alert" className="mt-1.5 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </p>
      )}

      <div className="mt-2.5 flex items-center gap-2">
        <button
          type="submit"
          disabled={saving}
          className="slop-btn bg-slop-accent inline-flex min-h-9 items-center rounded-xl px-3.5 py-1.5 text-xs font-bold text-white disabled:opacity-45 pointer-coarse:min-h-11"
        >
          {saving ? 'Saving…' : 'Save distance'}
        </button>
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          className="slop-btn inline-flex min-h-9 items-center rounded-xl px-3 py-1.5 text-xs font-bold text-stone-600 hover:bg-slop-panel disabled:opacity-45 pointer-coarse:min-h-11 dark:text-stone-300"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
