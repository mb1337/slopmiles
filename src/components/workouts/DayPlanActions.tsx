import { useState, type ReactNode } from 'react';
import { ArrowLeftRight, Dumbbell, Pencil, Plus, Trash2 } from 'lucide-react';
import type { PlanDayChange } from '../../../shared/planEditing';
import { athleteZones } from '../../../shared/targetZones';
import type { TrainingDay } from '../../../shared/trainingWeeks';
import type { PlannedWorkout, UnitPreference, WorkoutTemplate } from '../../../shared/types';
import { plannedWorkoutTemplate, strengthAddonTemplate } from '../../../shared/workoutFiles';
import { normalizeStrengthAddon } from '../../../shared/workoutUtils';
import { formatShortDate } from '../../lib/format';
import { addToDay, canAddSecondRun, canPlanDay, moveDay, replacedBy } from '../../lib/planDays';
import { useWorkoutLibrary } from '../../lib/useWorkoutLibrary';
import type { Action } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { PickDayDialog, PickWorkoutDialog } from './PlanDialogs';
import { errorText, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from './WorkoutDialog';
import { WorkoutEditorDialog } from './WorkoutEditorDialog';

/** What it takes to change a plan by hand. */
export interface DayPlanning {
  /** Where a day's workout can move. */
  days: TrainingDay[];
  units: UnitPreference;
  /** The athlete's current VDOT. */
  vdot?: number;
  /** From the athlete's profile. */
  maxHeartRate?: number | null;
  /** Rejects when the plan wasn't changed. */
  onChangePlan: (days: PlanDayChange[]) => Promise<void>;
}

/**
 * Edits, moves and removes a planned workout, or the strength added to one, until it's done. Mirrors
 * `WorkoutActions` in the iOS app. `dialogs` has to be on the page.
 */
export function usePlannedWorkoutActions({
  day,
  workout,
  isAddedStrength,
  isDone,
  planning,
}: {
  day: TrainingDay;
  workout: PlannedWorkout;
  isAddedStrength: boolean;
  isDone: boolean;
  /** Missing when the plan can't be changed. */
  planning?: DayPlanning;
}): { actions: Action[]; dialogs: ReactNode } {
  const [open, setOpen] = useState<'edit' | 'move' | 'addStrength' | null>(null);
  const [confirmsRemoval, setConfirmsRemoval] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!planning) return { actions: [], dialogs: null };

  const { date } = day;
  const { onChangePlan, units, vdot, maxHeartRate } = planning;
  const isSecondRun = day.workout?.secondRun?.id === workout.id;
  const isRest = workout.workoutType === 'rest';
  const template = isAddedStrength ? strengthAddonTemplate(workout) : plannedWorkoutTemplate(workout);
  const show = (next: typeof open) => {
    setError(null);
    setOpen(next);
  };

  const actions: Action[] = [];
  if (day.workoutReportId && !day.isPast && !isDone && !workout.strengthCompleted) {
    if (template) actions.push({ label: 'Edit', Icon: Pencil, run: () => show('edit') });
    if (!isAddedStrength && !isSecondRun && !isRest) {
      if (canPlanDay(day)) actions.push({ label: 'Move', Icon: ArrowLeftRight, run: () => show('move') });
      if (workout.workoutType !== 'strength' && !normalizeStrengthAddon(workout.strengthAddon)) {
        actions.push({ label: 'Add Strength', Icon: Dumbbell, run: () => show('addStrength') });
      }
    }
    if (isAddedStrength || !isRest) {
      actions.push({
        label: 'Remove',
        Icon: Trash2,
        isDestructive: true,
        run: () => {
          setError(null);
          setConfirmsRemoval(true);
        },
      });
    }
  }

  const close = () => setOpen(null);
  const remove = () => {
    setConfirmsRemoval(false);
    onChangePlan([
      isSecondRun ? { date, secondRun: null } : isAddedStrength ? { date, strength: null } : { date, workout: null },
    ]).catch((err: unknown) => setError(errorText(err)));
  };
  const name = isAddedStrength ? normalizeStrengthAddon(workout.strengthAddon) : workout.title;

  return {
    actions,
    dialogs: (
      <>
        {error && (
          <p role="alert" className="text-xs font-semibold text-rose-700 dark:text-rose-400">
            {error}
          </p>
        )}
        {open === 'edit' && template && (
          <EditDialog
            workout={template}
            units={units}
            vdot={vdot}
            maxHeartRate={maxHeartRate}
            lockType={isAddedStrength}
            runsOnly={isSecondRun}
            onSubmit={(edited) =>
              onChangePlan([
                isSecondRun
                  ? { date, secondRun: edited, editing: workout.id }
                  : isAddedStrength
                    ? { date, strength: edited }
                    : { date, workout: edited, editing: workout.id },
              ])
            }
            onClose={close}
          />
        )}
        {open === 'move' && (
          <PickDayDialog
            title="Move Workout"
            intro="If the other day has a workout, the two trade places."
            days={planning.days.filter((other) => other.date !== date)}
            onPick={(target) => onChangePlan(moveDay(date, target))}
            onClose={close}
          />
        )}
        {open === 'addStrength' && <AddWorkoutDialogs day={day} planning={planning} isStrength onClose={close} />}
        <ConfirmDialog
          open={confirmsRemoval}
          onClose={() => setConfirmsRemoval(false)}
          title={`Remove “${name}” from ${day.dayOfWeek}, ${formatShortDate(date)}?`}
          actions={
            <>
              <button type="button" onClick={() => setConfirmsRemoval(false)} className={SECONDARY_BUTTON_CLASS}>
                Cancel
              </button>
              <button type="button" onClick={remove} className={PRIMARY_BUTTON_CLASS}>
                Remove
              </button>
            </>
          }
        />
      </>
    ),
  };
}

/** For a day without a workout. */
export function AddWorkoutButton({ day, planning }: { day: TrainingDay; planning: DayPlanning }) {
  const [open, setOpen] = useState(false);
  if (!canPlanDay(day) || (day.workout && day.workout.workoutType !== 'rest')) return null;
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="slop-btn inline-flex min-h-9.5 items-center gap-2 rounded-[0.6875rem] bg-slop-panel px-3 text-sm font-bold text-slop-ink pointer-coarse:min-h-11"
      >
        <Plus aria-hidden="true" className="h-4 w-4 stroke-[2.4]" />
        Add a Workout
      </button>
      {open && <AddWorkoutDialogs day={day} planning={planning} onClose={() => setOpen(false)} />}
    </div>
  );
}

// These are rendered only while open, so the library loads when it's needed.

function EditDialog(
  props: Pick<
    Parameters<typeof WorkoutEditorDialog>[0],
    'workout' | 'units' | 'vdot' | 'maxHeartRate' | 'lockType' | 'runsOnly' | 'onSubmit' | 'onClose'
  >
) {
  const { courses } = useWorkoutLibrary();
  return <WorkoutEditorDialog {...props} title="Edit Workout" courses={courses} submitLabel="Save" />;
}

/** Picks a workout for the day, or builds one. */
function AddWorkoutDialogs({
  day,
  planning: { units, vdot, maxHeartRate, onChangePlan },
  isStrength = false,
  onClose,
}: {
  day: TrainingDay;
  planning: DayPlanning;
  /** To add to the day's run. */
  isStrength?: boolean;
  onClose: () => void;
}) {
  const library = useWorkoutLibrary();
  const [isNew, setIsNew] = useState(false);
  const add = (workout: WorkoutTemplate, asSecondRun: boolean) =>
    onChangePlan([asSecondRun ? { date: day.date, secondRun: workout } : addToDay(workout, day.date)]);
  return isNew ? (
    <WorkoutEditorDialog
      title="New Workout"
      workout={null}
      newType={isStrength ? 'strength' : 'easy'}
      lockType={isStrength}
      units={units}
      vdot={vdot}
      maxHeartRate={maxHeartRate}
      courses={library.courses}
      submitLabel={`Add to ${day.dayOfWeek}`}
      replaces={(workout) => {
        const title = replacedBy(workout, day);
        return title ? { title, canAddSecondRun: canAddSecondRun(workout, day) } : null;
      }}
      onSubmit={add}
      onClose={onClose}
    />
  ) : (
    <PickWorkoutDialog
      title={`${isStrength ? 'Strength' : 'Workout'} for ${day.dayOfWeek}`}
      day={day}
      library={library}
      units={units}
      athlete={athleteZones(vdot, maxHeartRate, null)}
      strengthOnly={isStrength}
      onPick={add}
      onNew={() => setIsNew(true)}
      onClose={onClose}
    />
  );
}
