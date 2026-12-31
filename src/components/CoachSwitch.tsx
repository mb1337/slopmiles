import { useId, useState } from 'react';
import type { AppSettings, SchedulerStatus } from '../../shared/types';
import { api, AuthRequiredError } from '../lib/api';
import { ConfirmDialog } from './ConfirmDialog';
import { ToggleSwitch } from './ToggleSwitch';
import { PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from './workouts/WorkoutDialog';

/** Turns the AI coach on or off. Before it takes over, it says what happens to a plan made by hand. */
export function CoachSwitch({
  settings,
  handBuiltCount,
  onUpdated,
}: {
  settings: AppSettings;
  /** Workouts planned by hand from today on. */
  handBuiltCount: number;
  onUpdated: (next: AppSettings, scheduler?: SchedulerStatus) => void;
}) {
  const id = useId();
  const [isAsking, setIsAsking] = useState(false);
  const [keeps, setKeeps] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isOn = settings.coachEnabled !== false;

  const save = async (coachEnabled: boolean, keepPlannedWorkouts = false) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.updateSettings({ coachEnabled, keepPlannedWorkouts });
      onUpdated(res.settings, res.scheduler);
      setIsAsking(false);
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      setError(err instanceof Error ? err.message : String(err));
      setIsAsking(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <label htmlFor={id} className="font-display block cursor-pointer text-lg font-bold text-slop-ink">
            AI Coach
          </label>
          <p className="mt-1 max-w-prose text-sm text-stone-600 dark:text-stone-400">
            {isOn
              ? 'Reviews your week, plans the next one and answers in Chat, with the AI provider below. Turn it off to plan by yourself. Nothing is deleted.'
              : 'Off: nothing is sent to an AI, and you plan by yourself. Turned on, it reviews your week, plans the next one and answers in Chat, with the AI provider you set up below.'}
          </p>
        </div>
        <ToggleSwitch
          id={id}
          checked={isOn}
          disabled={busy}
          onChange={(on) => (on && handBuiltCount > 0 ? setIsAsking(true) : void save(on))}
          className="mt-1"
        />
      </div>
      {error && (
        <p role="alert" className="mt-2 text-xs font-semibold text-rose-700 dark:text-rose-400">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={isAsking}
        onClose={() => setIsAsking(false)}
        title="Let the coach plan your weeks?"
        actions={
          <>
            <button type="button" onClick={() => setIsAsking(false)} className={SECONDARY_BUTTON_CLASS}>
              Cancel
            </button>
            <button type="button" disabled={busy} onClick={() => void save(true, keeps)} className={PRIMARY_BUTTON_CLASS}>
              Turn On
            </button>
          </>
        }
      >
        <p className="text-sm text-stone-600 dark:text-stone-400">
          You have {handBuiltCount === 1 ? 'a workout' : `${handBuiltCount} workouts`} planned from today on. The
          coach’s plan replaces what you planned on the same days. You can still change its plan.
        </p>
        <label className="mt-3 flex items-start gap-2 text-sm font-semibold text-slop-ink">
          <input type="checkbox" checked={keeps} onChange={(e) => setKeeps(e.target.checked)} className="mt-0.5" />
          Save them to My Workouts first
        </label>
      </ConfirmDialog>
    </div>
  );
}
