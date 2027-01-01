import { useState } from 'react';
import { ArrowLeftRight, Bookmark, CalendarX, Download, Dumbbell, Pencil, Plus, Shuffle } from 'lucide-react';
import { canHaveSecondRun } from '../../../shared/doubles';
import type { PlanDayChange } from '../../../shared/planEditing';
import type { TrainingDay } from '../../../shared/trainingWeeks';
import type { UnitPreference, WorkoutTemplate } from '../../../shared/types';
import { plannedWorkoutTemplate, strengthAddonTemplate, workoutFileName, writeWorkoutFile } from '../../../shared/workoutFiles';
import { addToDay, canPlanDay, downloadText, moveDay, plannedWorkout } from '../../lib/planDays';
import { useWorkoutLibrary } from '../../lib/useWorkoutLibrary';
import { api } from '../../lib/api';
import { newId } from '../../lib/newId';
import { PickDayDialog, PickWorkoutDialog } from './PlanDialogs';
import { errorText, QUIET_BUTTON_CLASS } from './WorkoutDialog';
import { WorkoutEditorDialog } from './WorkoutEditorDialog';

type Open =
  | { kind: 'pick' | 'move'; isSecondRun?: boolean }
  | {
      kind: 'edit';
      workout: WorkoutTemplate | null;
      editing?: string;
      isAddedStrength?: boolean;
      isSecondRun?: boolean;
    };

/** Plans a day by hand: adds, changes, moves and clears its workout. */
export function DayPlanActions(props: {
  day: TrainingDay;
  /** Where its workout can move. */
  days: TrainingDay[];
  units: UnitPreference;
  /** Rejects when the plan wasn't changed. */
  onChangePlan: (days: PlanDayChange[]) => Promise<void>;
}) {
  const [open, setOpen] = useState<Open | null>(null);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);
  const { day, onChangePlan } = props;
  const planned = plannedWorkout(day);
  const second = planned?.secondRun;
  // The first may be done already, and the second still to plan.
  const canPlanSecond = !day.isPast && planned !== null && canHaveSecondRun(planned) && !second?.completed;
  const canPlanFirst = canPlanDay(day);
  if (!canPlanFirst && !canPlanSecond) return null;
  const workout = planned && plannedWorkoutTemplate(planned);
  const strength = planned && strengthAddonTemplate(planned);

  const change = (changes: PlanDayChange[]) => {
    setMessage(null);
    onChangePlan(changes).catch((err: unknown) => setMessage({ text: errorText(err), isError: true }));
  };
  const show = (next: Open) => {
    setMessage(null);
    setOpen(next);
  };

  return (
    <div>
      <div className="-ml-2.5 flex flex-wrap">
        {canPlanFirst && (
          <button type="button" onClick={() => show({ kind: 'pick' })} className={QUIET_BUTTON_CLASS}>
            {planned ? <Shuffle aria-hidden="true" className="h-3.5 w-3.5" /> : <Plus aria-hidden="true" className="h-3.5 w-3.5" />}
            {planned ? 'Add or swap' : 'Add workout'}
          </button>
        )}
        {canPlanSecond && (
          <>
            <button
              type="button"
              onClick={() =>
                show(
                  second
                    ? { kind: 'edit', workout: plannedWorkoutTemplate(second), editing: second.id, isSecondRun: true }
                    : { kind: 'pick', isSecondRun: true }
                )
              }
              className={QUIET_BUTTON_CLASS}
            >
              {second ? <Pencil aria-hidden="true" className="h-3.5 w-3.5" /> : <Plus aria-hidden="true" className="h-3.5 w-3.5" />}
              {second ? 'Edit second run' : 'Add second run'}
            </button>
            {second && (
              <button
                type="button"
                onClick={() => change([{ date: day.date, secondRun: null }])}
                className={QUIET_BUTTON_CLASS}
              >
                Remove second run
              </button>
            )}
          </>
        )}
        {canPlanFirst && workout && (
          <button
            type="button"
            onClick={() => show({ kind: 'edit', workout, editing: planned.id })}
            className={QUIET_BUTTON_CLASS}
          >
            <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
            Edit
          </button>
        )}
        {canPlanFirst && strength && (
          <>
            <button
              type="button"
              onClick={() => show({ kind: 'edit', workout: strength, isAddedStrength: true })}
              className={QUIET_BUTTON_CLASS}
            >
              <Dumbbell aria-hidden="true" className="h-3.5 w-3.5" />
              Edit strength
            </button>
            {workout && (
              <button
                type="button"
                onClick={() => change([{ date: day.date, strength: null }])}
                className={QUIET_BUTTON_CLASS}
              >
                Remove strength
              </button>
            )}
          </>
        )}
        {canPlanFirst && planned && (
          <>
            <button type="button" onClick={() => show({ kind: 'move' })} className={QUIET_BUTTON_CLASS}>
              <ArrowLeftRight aria-hidden="true" className="h-3.5 w-3.5" />
              Move
            </button>
            {workout && (
              <>
                <SaveToLibraryButton workout={workout} onMessage={(text, isError) => setMessage({ text, isError })} />
                <button
                  type="button"
                  onClick={() => downloadText(workoutFileName(workout.title), writeWorkoutFile({ kind: 'workout', workout }))}
                  className={QUIET_BUTTON_CLASS}
                >
                  <Download aria-hidden="true" className="h-3.5 w-3.5" />
                  Save as file
                </button>
              </>
            )}
            <button type="button" onClick={() => change([{ date: day.date, clear: true }])} className={QUIET_BUTTON_CLASS}>
              <CalendarX aria-hidden="true" className="h-3.5 w-3.5" />
              Clear day
            </button>
          </>
        )}
      </div>
      {message && (
        <p
          role={message.isError ? 'alert' : 'status'}
          className={`mt-1 text-xs font-semibold ${
            message.isError ? 'text-rose-700 dark:text-rose-400' : 'text-stone-600 dark:text-stone-400'
          }`}
        >
          {message.text}
        </p>
      )}
      {open && <DayPlanDialogs {...props} open={open} setOpen={setOpen} />}
    </div>
  );
}

function SaveToLibraryButton({
  workout,
  onMessage,
}: {
  workout: WorkoutTemplate;
  onMessage: (text: string, isError: boolean) => void;
}) {
  const [isSaving, setIsSaving] = useState(false);
  return (
    <button
      type="button"
      disabled={isSaving}
      onClick={async () => {
        setIsSaving(true);
        try {
          await api.saveWorkout(newId(), workout);
          onMessage('Saved to My Workouts.', false);
        } catch (err) {
          onMessage(errorText(err), true);
        } finally {
          setIsSaving(false);
        }
      }}
      className={QUIET_BUTTON_CLASS}
    >
      <Bookmark aria-hidden="true" className="h-3.5 w-3.5" />
      Save to My Workouts
    </button>
  );
}

/** Rendered only while one is open, so the library loads when it's needed. */
function DayPlanDialogs({
  day,
  days,
  units,
  onChangePlan,
  open,
  setOpen,
}: Parameters<typeof DayPlanActions>[0] & { open: Open; setOpen: (next: Open | null) => void }) {
  const library = useWorkoutLibrary();
  const planned = plannedWorkout(day);
  const close = () => setOpen(null);
  switch (open.kind) {
    case 'pick':
      return (
        <PickWorkoutDialog
          title={`${open.isSecondRun ? 'Second run' : 'Workout'} for ${day.dayOfWeek}`}
          runsOnly={open.isSecondRun}
          note={
            !open.isSecondRun && planned && planned.workoutType !== 'strength' && planned.workoutType !== 'rest'
              ? `Another run replaces “${planned.title}”. Strength is added to it.`
              : undefined
          }
          library={library}
          units={units}
          onPick={(workout) =>
            onChangePlan([open.isSecondRun ? { date: day.date, secondRun: workout } : addToDay(workout, day.date)])
          }
          onNew={() => setOpen({ kind: 'edit', workout: null, isSecondRun: open.isSecondRun })}
          onClose={close}
        />
      );
    case 'move':
      return (
        <PickDayDialog
          title="Move Workout"
          intro="A day that has a workout gives it in return."
          days={days.filter(({ date }) => date !== day.date)}
          onPick={(target) => onChangePlan(moveDay(day.date, target))}
          onClose={close}
        />
      );
    case 'edit':
      return (
        <WorkoutEditorDialog
          title={open.workout ? 'Edit Workout' : 'New Workout'}
          workout={open.workout}
          units={units}
          courses={library.courses}
          submitLabel={open.workout ? 'Save' : `Add to ${day.dayOfWeek}`}
          lockType={open.isAddedStrength === true}
          runsOnly={open.isSecondRun}
          onSubmit={(workout) =>
            onChangePlan([
              open.isSecondRun
                ? { date: day.date, secondRun: workout, ...(open.editing ? { editing: open.editing } : {}) }
                : open.isAddedStrength && workout.workoutType === 'strength'
                ? { date: day.date, strength: workout }
                : open.editing
                  ? { date: day.date, workout, editing: open.editing }
                  : addToDay(workout, day.date),
            ])
          }
          onClose={close}
        />
      );
  }
}
