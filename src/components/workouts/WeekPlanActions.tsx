import { useState } from 'react';
import { CalendarX, CopyPlus, Download, FileUp, Timer } from 'lucide-react';
import type { PlanDayChange } from '../../../shared/planEditing';
import type { TrainingWeek } from '../../../shared/trainingWeeks';
import type { UnitPreference } from '../../../shared/types';
import { weekFileChanges, weekToShare, writeWorkoutFile, type SharedFile } from '../../../shared/workoutFiles';
import { addToDay, canPlanDay, clearWeek, copyWeek, downloadText, plannedWorkout } from '../../lib/planDays';
import { ActionMenu, type Action } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { useImportFile } from './ImportButton';
import { ImportDialog } from './PlanDialogs';
import { errorText, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from './WorkoutDialog';

/**
 * A menu of what can be done with a whole week. It can be planned by hand: copied from the one
 * before it, shared, imported and cleared.
 */
export function WeekPlanActions({
  week,
  previousWeek,
  units,
  canPlan,
  before,
  after,
  onChangePlan,
  onError,
  onOpenWorkouts,
}: {
  week: TrainingWeek;
  previousWeek: TrainingWeek | null;
  units: UnitPreference;
  /** Without it, only `before` and `after` are shown. */
  canPlan: boolean;
  /** Other actions around the ones for planning. */
  before: Action[];
  after: Action[];
  /** Rejects when the plan wasn't changed. */
  onChangePlan: (days: PlanDayChange[]) => Promise<void>;
  /** Called with null when an earlier error no longer matters. */
  onError: (message: string | null) => void;
  /** Left out where the navigation has it. */
  onOpenWorkouts?: () => void;
}) {
  const [importing, setImporting] = useState<SharedFile | null>(null);
  const [confirming, setConfirming] = useState<{ title: string; text: string; action: string; changes: PlanDayChange[] } | null>(null);
  const importFile = useImportFile({
    onRead: (file) => {
      onError(null);
      setImporting(file);
    },
    onError,
  });
  const change = (changes: PlanDayChange[]) => {
    onError(null);
    onChangePlan(changes).catch((err: unknown) => onError(errorText(err)));
  };

  const planning: Action[] = [];
  if (canPlan) {
    const shared = weekToShare(week);
    const copied = previousWeek && !week.isPastWeek ? copyWeek(previousWeek, week) : [];
    const cleared = week.isPastWeek ? [] : clearWeek(week);
    const clearedDates = new Set(cleared.map(({ date }) => date));
    if (onOpenWorkouts) planning.push({ label: 'Workouts', Icon: Timer, run: onOpenWorkouts });
    if (copied.length > 0) {
      planning.push({
        label: 'Copy last week',
        Icon: CopyPlus,
        run: () =>
          copied.some(({ date }) => clearedDates.has(date))
            ? setConfirming({
                title: 'Copy last week?',
                text: 'Its workouts replace the ones planned on the same days.',
                action: 'Copy',
                changes: copied,
              })
            : change(copied),
      });
    }
    if (!week.isPastWeek) planning.push({ label: 'Import', Icon: FileUp, run: importFile.pick });
    if (shared) {
      planning.push({
        label: 'Save as file',
        Icon: Download,
        run: () => downloadText('SlopMiles week.json', writeWorkoutFile(shared)),
      });
    }
    if (cleared.length > 0) {
      planning.push({
        label: 'Clear week',
        Icon: CalendarX,
        isDestructive: true,
        run: () =>
          setConfirming({
            title: 'Clear this week?',
            text: 'This removes the workouts planned from today on. What you already did stays.',
            action: 'Clear',
            changes: cleared,
          }),
      });
    }
  }
  const actions = [...before, ...planning, ...after];

  return (
    <>
      {actions.length > 0 && (
        <ActionMenu
          actions={actions}
          label="Week options"
          unreadLabel={actions.find(({ unreadLabel }) => unreadLabel)?.unreadLabel}
          className="-mr-2.5 h-10 w-10 rounded-lg text-slop-accent hover:bg-slop-panel pointer-coarse:h-11 pointer-coarse:w-11"
        />
      )}
      {importFile.input}
      {importing && (
        <ImportDialog
          file={importing}
          units={units}
          submitLabel={importing.kind === 'week' ? 'Add to This Week' : 'Add to the First Free Day'}
          note="Workouts from today on are replaced where the file has one. Zones, such as Easy or Z2, use your own VDOT and heart rate. Other paces are the ones in the file."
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
