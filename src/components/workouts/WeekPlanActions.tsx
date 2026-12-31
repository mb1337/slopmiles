import { useState } from 'react';
import { CalendarX, CopyPlus, Download, Timer } from 'lucide-react';
import type { PlanDayChange } from '../../../shared/planEditing';
import type { TrainingWeek } from '../../../shared/trainingWeeks';
import type { UnitPreference } from '../../../shared/types';
import { weekFileChanges, weekToShare, writeWorkoutFile, type SharedFile } from '../../../shared/workoutFiles';
import { addToDay, canPlanDay, clearWeek, copyWeek, downloadText, plannedWorkout } from '../../lib/planDays';
import { ConfirmDialog } from '../ConfirmDialog';
import { ImportButton } from './ImportButton';
import { ImportDialog } from './PlanDialogs';
import { errorText, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from './WorkoutDialog';

/** Plans a whole week by hand: copies the one before it, or shares, imports and clears it. */
export function WeekPlanActions({
  week,
  previousWeek,
  units,
  className,
  onChangePlan,
  onOpenWorkouts,
}: {
  week: TrainingWeek;
  previousWeek: TrainingWeek | null;
  units: UnitPreference;
  className: string;
  /** Rejects when the plan wasn't changed. */
  onChangePlan: (days: PlanDayChange[]) => Promise<void>;
  /** Left out where the navigation has it. */
  onOpenWorkouts?: () => void;
}) {
  const [importing, setImporting] = useState<SharedFile | null>(null);
  const [confirming, setConfirming] = useState<{ title: string; text: string; action: string; changes: PlanDayChange[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shared = weekToShare(week);
  const copied = previousWeek && !week.isPastWeek ? copyWeek(previousWeek, week) : [];
  const cleared = week.isPastWeek ? [] : clearWeek(week);
  const clearedDates = new Set(cleared.map(({ date }) => date));
  const change = (changes: PlanDayChange[]) => {
    setError(null);
    onChangePlan(changes).catch((err: unknown) => setError(errorText(err)));
  };

  return (
    <>
      {onOpenWorkouts && (
        <button type="button" onClick={onOpenWorkouts} className={className}>
          <Timer aria-hidden="true" className="h-3.5 w-3.5" />
          Workouts
        </button>
      )}
      {copied.length > 0 && (
        <button
          type="button"
          onClick={() =>
            copied.some(({ date }) => clearedDates.has(date))
              ? setConfirming({
                  title: 'Copy last week?',
                  text: 'Its workouts replace the ones planned on the same days.',
                  action: 'Copy',
                  changes: copied,
                })
              : change(copied)
          }
          className={className}
        >
          <CopyPlus aria-hidden="true" className="h-3.5 w-3.5" />
          Copy last week
        </button>
      )}
      {!week.isPastWeek && (
        <ImportButton
          className={className}
          onRead={(file) => {
            setError(null);
            setImporting(file);
          }}
          onError={setError}
        />
      )}
      {shared && (
        <button
          type="button"
          onClick={() => downloadText('SlopMiles week.json', writeWorkoutFile(shared))}
          className={className}
        >
          <Download aria-hidden="true" className="h-3.5 w-3.5" />
          Save as file
        </button>
      )}
      {cleared.length > 0 && (
        <button
          type="button"
          onClick={() =>
            setConfirming({
              title: 'Clear this week?',
              text: 'This removes the workouts planned from today on. What you already did stays.',
              action: 'Clear',
              changes: cleared,
            })
          }
          className={className}
        >
          <CalendarX aria-hidden="true" className="h-3.5 w-3.5" />
          Clear week
        </button>
      )}
      {error && (
        <p role="alert" className="w-full px-2.5 text-xs font-semibold text-rose-700 dark:text-rose-400">
          {error}
        </p>
      )}
      {importing && (
        <ImportDialog
          file={importing}
          units={units}
          submitLabel={importing.kind === 'week' ? 'Add to This Week' : 'Add to the First Free Day'}
          note="Workouts from today on are replaced where the file has one. Paces are the ones in the file."
          onSubmit={async () => {
            if (importing.kind === 'week') {
              const changes = weekFileChanges(importing.days, week);
              if (changes.length === 0) throw new Error('The days in this file are over. Pick a later week.');
              return onChangePlan(changes);
            }
            const day = week.days.find((entry) => canPlanDay(entry) && !plannedWorkout(entry));
            if (!day) throw new Error('This week has no free day. Import the workout from Workouts instead.');
            return onChangePlan([addToDay(importing.workout, day.date)]);
          }}
          onClose={() => setImporting(null)}
        />
      )}
      <ConfirmDialog
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        title={confirming?.title ?? ''}
        actions={
          <>
            <button type="button" onClick={() => setConfirming(null)} className={SECONDARY_BUTTON_CLASS}>
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (confirming) change(confirming.changes);
                setConfirming(null);
              }}
              className={PRIMARY_BUTTON_CLASS}
            >
              {confirming?.action}
            </button>
          </>
        }
      >
        <p className="text-sm text-stone-600 dark:text-stone-400">{confirming?.text}</p>
      </ConfirmDialog>
    </>
  );
}
