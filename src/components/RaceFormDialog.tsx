import { useEffect, useId, useRef, useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import type { RaceEvent, RaceInsight } from '../../shared/types';
import type { RacePayload } from '../lib/api';
import { formatShortDate } from '../lib/format';

const DISTANCE_PRESETS = ['5K', '10K', '10 Mi', 'Half Marathon', 'Marathon', '50K', 'Trail'];

const LABEL_CLASS = 'block text-xs font-bold text-stone-700 dark:text-stone-300';
const INPUT_CLASS = 'slop-input mt-1 block w-full rounded-xl px-3 py-2 text-base sm:text-sm';

export interface RaceFormTarget {
  /** null adds a race. */
  race: RaceEvent | null;
  /** Opens with the cursor in the finish time. */
  focusResult?: boolean;
}

interface RaceFormDialogProps {
  target: RaceFormTarget | null;
  races: RaceEvent[];
  todayIso: string;
  suggestedResult?: RaceInsight['suggestedResult'];
  onClose: () => void;
  onSubmit: (payload: RacePayload & { date: string; distance: string }) => Promise<void>;
}

/** Adds or edits a race and, once it has been run, its result. */
export function RaceFormDialog({ target, onClose, ...props }: RaceFormDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pressedBackdropRef = useRef(false);
  const titleId = useId();
  const open = target !== null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // showModal picks the first control, and React's autoFocus runs before it.
      dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
    } else if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      // The event can arrive late, after the dialog has opened again for another race.
      onClose={(e) => {
        if (!e.currentTarget.open) onClose();
      }}
      // A drag that starts on the form (selecting text) and ends outside must not close it.
      onPointerDown={(e) => {
        pressedBackdropRef.current = e.target === dialogRef.current;
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current && pressedBackdropRef.current) onClose();
      }}
      className="slop-confirm-dialog slop-shoe-dialog rounded-2xl border border-black/[0.08] bg-slop-surface p-0 text-slop-ink shadow-2xl dark:border-white/[0.1]"
    >
      {target && (
        <RaceForm
          key={target.race?.id ?? 'new'}
          titleId={titleId}
          target={target}
          onClose={onClose}
          {...props}
        />
      )}
    </dialog>
  );
}

function RaceForm({
  titleId,
  target,
  races,
  todayIso,
  suggestedResult,
  onClose,
  onSubmit,
}: Omit<RaceFormDialogProps, 'target'> & { titleId: string; target: RaceFormTarget }) {
  const { race, focusResult } = target;
  const id = useId();
  const [date, setDate] = useState(race?.date ?? todayIso);
  const [distance, setDistance] = useState(race?.distance ?? '');
  const [name, setName] = useState(race && race.name !== race.distance ? race.name : '');
  const [goalTime, setGoalTime] = useState(race?.goalTime ?? '');
  const [finishTime, setFinishTime] = useState(race?.finishTime ?? '');
  const [finishRunId, setFinishRunId] = useState(race?.finishRunId);
  const [notes, setNotes] = useState(race?.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set when the user has been warned about a duplicate and submits the same race again.
  const [confirmedDuplicateKey, setConfirmedDuplicateKey] = useState<string | null>(null);

  const canHaveResult = Boolean(date) && date <= todayIso;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedDistance = distance.trim();
    if (!date) return setError('Pick a race date.');
    if (!trimmedDistance) return setError('Enter or select a race distance.');

    const fullName = name.trim() || trimmedDistance;
    const keyOf = (r: { date: string; distance: string; name: string }) =>
      [r.date, r.distance.trim().toLowerCase(), r.name.trim().toLowerCase()].join('|');
    const key = keyOf({ date, distance: trimmedDistance, name: fullName });
    const duplicate = races.find((r) => r.id !== race?.id && keyOf(r) === key);
    if (duplicate && confirmedDuplicateKey !== key) {
      setConfirmedDuplicateKey(key);
      return setError(
        `${duplicate.name} is already on ${formatShortDate(duplicate.date)}. ${
          race ? 'Save' : 'Add'
        } again to keep both.`
      );
    }

    const nextFinish = canHaveResult ? finishTime.trim() : '';
    setSaving(true);
    try {
      await onSubmit({
        date,
        distance: trimmedDistance,
        name: name.trim(),
        goalTime: goalTime.trim() || null,
        notes: notes.trim() || null,
        finishTime: nextFinish || null,
        ...(nextFinish && finishRunId ? { finishRunId } : {}),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  };

  return (
    <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-5 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <h1 id={titleId} className="font-display text-lg font-bold text-slop-ink">
          {race ? 'Edit Race' : 'Add Race'}
        </h1>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close dialog"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-stone-500 transition hover:bg-slop-panel hover:text-slop-ink dark:text-stone-400"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-rose-200 border-l-3 border-l-rose-500 bg-rose-50/75 px-3.5 py-2.5 text-xs font-semibold text-rose-900 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/50 dark:text-rose-200"
        >
          {error}
        </div>
      )}

      <form
        aria-labelledby={titleId}
        onSubmit={(e) => void handleSubmit(e)}
        noValidate
        className="mt-4 space-y-4"
      >
        <div>
          <label htmlFor={`${id}-date`} className={LABEL_CLASS}>
            Date
          </label>
          <input
            id={`${id}-date`}
            type="date"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={`${INPUT_CLASS} font-mono-num font-semibold`}
          />
        </div>

        <div>
          <label htmlFor={`${id}-distance`} className={LABEL_CLASS}>
            Distance
          </label>
          <input
            id={`${id}-distance`}
            type="text"
            required
            value={distance}
            onChange={(e) => setDistance(e.target.value)}
            placeholder="5K, Half Marathon..."
            className={`${INPUT_CLASS} font-medium`}
          />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {DISTANCE_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                aria-pressed={distance === preset}
                onClick={() => setDistance(preset)}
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
          <label htmlFor={`${id}-name`} className={LABEL_CLASS}>
            Name
          </label>
          <input
            id={`${id}-name`}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Lakefront Half"
            className={INPUT_CLASS}
          />
        </div>

        <div className={canHaveResult ? 'grid grid-cols-2 gap-3' : ''}>
          <div className="min-w-0">
            <label htmlFor={`${id}-goal`} className={LABEL_CLASS}>
              Goal Time
            </label>
            <input
              id={`${id}-goal`}
              type="text"
              value={goalTime}
              onChange={(e) => setGoalTime(e.target.value)}
              placeholder="1:40:00"
              className={`${INPUT_CLASS} font-mono-num`}
            />
          </div>
          {canHaveResult && (
            <div className="min-w-0">
              <label htmlFor={`${id}-finish`} className={LABEL_CLASS}>
                Finish Time
              </label>
              <input
                id={`${id}-finish`}
                type="text"
                data-initial-focus={focusResult || undefined}
                value={finishTime}
                onChange={(e) => {
                  setFinishTime(e.target.value);
                  setFinishRunId(undefined);
                }}
                placeholder="1:39:12"
                className={`${INPUT_CLASS} font-mono-num`}
              />
            </div>
          )}
          {canHaveResult &&
            suggestedResult &&
            race &&
            date === race.date &&
            distance.trim() === race.distance &&
            finishTime !== suggestedResult.finishTime && (
            <button
              type="button"
              onClick={() => {
                setFinishTime(suggestedResult.finishTime);
                setFinishRunId(suggestedResult.runId);
              }}
              className="col-span-2 justify-self-start rounded-lg border border-black/[0.08] bg-slop-panel px-2.5 py-1 text-xs font-bold text-stone-700 transition hover:bg-black/[0.05] dark:border-white/[0.09] dark:text-stone-300 dark:hover:bg-white/[0.08]"
            >
              Use {suggestedResult.finishTime} from your run
            </button>
          )}
        </div>

        <div>
          <label htmlFor={`${id}-notes`} className={LABEL_CLASS}>
            Notes
          </label>
          <textarea
            id={`${id}-notes`}
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={canHaveResult ? 'Even splits, warm day...' : 'A-race, hilly back half...'}
            className={INPUT_CLASS}
          />
        </div>

        <button
          type="submit"
          disabled={saving}
          className="slop-btn bg-slop-accent inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
        >
          {race ? (
            <Check aria-hidden="true" className="h-4 w-4" />
          ) : (
            <Plus aria-hidden="true" className="h-4 w-4" />
          )}
          {saving ? 'Saving...' : race ? 'Save Changes' : 'Add Race'}
        </button>
      </form>
    </div>
  );
}
