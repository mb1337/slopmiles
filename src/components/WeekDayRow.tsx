import { Check, ChevronDown, Dumbbell, Flag, StickyNote } from 'lucide-react';
import type { ReactNode } from 'react';
import { workoutPlaceLabel } from '../../shared/courses';
import { shoeDisplayName } from '../../shared/runShoes';
import type { TrainingDay } from '../../shared/trainingWeeks';
import { dayWorkouts, dayWorkoutsInOrder } from '../../shared/doubles';
import type { DefaultWorkoutTimes, PlannedWorkout, ShoeWithStats, UnitPreference } from '../../shared/types';
import {
  describeSyncedStrength,
  formatScheduledTime12h,
  getSyncedStrength,
  hasSeparateStrengthAddon,
  isPartSkipped,
  isStrengthTrainingCompleted,
  isWorkoutCompleted,
  isWorkoutScheduleSettled,
  isWorkoutSettled,
  isWorkoutTitleCrossedOff,
  resolveWorkoutScheduledTime,
} from '../../shared/workoutUtils';
import { formatDistance, formatDistanceFromMeters, formatPace, WORKOUT_STYLES } from '../lib/format';
import { PlanBar } from './PlanBar';
import { ShoeThumbnail } from './ShoeThumbnail';
import { splitRowClass } from './SplitList';

const UNPLANNED_RUN_HEX = '#10B981';

/** A workout started by itself doesn't stand in for the planned one. */
export function isMissedDay(day: TrainingDay): boolean {
  const workouts = dayWorkouts(day.workout).filter((w) => w.workoutType !== 'rest' && !isPartSkipped(w, 'main'));
  return (
    day.isPast &&
    workouts.length > 0 &&
    workouts.every((w) => !w.completed) &&
    day.runs.every((run) => run.adHocWorkout)
  );
}

/** Minutes planned and minutes done, the two lengths a day's bar is drawn from. */
export function getDayMinutes(day: TrainingDay): { planned: number; done: number } {
  const { workout } = day;
  const workouts = dayWorkouts(workout);
  const planned = workouts.reduce((sum, w) => sum + (w.targetDurationMinutes || 0), 0);
  if (day.runs.length > 0) return { planned, done: Math.round(day.loggedMovingSeconds / 60) };
  if (!workout) {
    const seconds = day.adHocStrength.reduce((sum, strength) => sum + strength.durationSeconds, 0);
    return { planned, done: Math.round(seconds / 60) };
  }
  const strength = workout.workoutType === 'strength' ? getSyncedStrength(workout) : undefined;
  if (strength) return { planned, done: Math.round(strength.durationSeconds / 60) };
  // Checked off by hand: nothing was recorded, so it counts as done to plan.
  const isDone = (w: PlannedWorkout) => (w.workoutType === 'strength' ? isStrengthTrainingCompleted(w) : w.completed);
  return { planned, done: workouts.reduce((sum, w) => sum + (isDone(w) ? w.targetDurationMinutes || 0 : 0), 0) };
}

export function getDayTitle(day: TrainingDay): string {
  if (day.workout) return dayWorkoutsInOrder(day.workout).map(({ title }) => title).join(' + ');
  if (day.runs.length === 1) return day.runs[0].name;
  if (day.runs.length > 1) return `${day.runs[0].name} +${day.runs.length - 1}`;
  if (day.races.length > 0) return day.races[0].name;
  if (day.adHocStrength.length > 0) return day.adHocStrength[0].title;
  // No workout means the day sits outside any plan (planned rest days carry a 'rest' workout).
  return day.isPast ? 'No run' : 'Not planned';
}

/** When the day's workout is planned for, until it is done or missed. */
export function getDayScheduledTime(day: TrainingDay, defaultWorkoutTimes?: DefaultWorkoutTimes): string | null {
  const { workout } = day;
  if (!workout || day.runs.length > 0 || isMissedDay(day) || dayWorkouts(workout).every(isWorkoutSettled) || isWorkoutScheduleSettled(workout)) return null;
  return formatScheduledTime12h(resolveWorkoutScheduledTime(workout, defaultWorkoutTimes)) || null;
}

/**
 * One day of the week list. Every bar in the week shares one time scale, so the list doubles as a
 * chart of the week: the pale bar is the plan, and the solid bar is what was done.
 */
export function WeekDayRow({
  day,
  units,
  timezone,
  defaultWorkoutTimes,
  shoesById,
  scaleMinutes,
  isSelected,
  isSplit,
  detailId,
  onSelect,
}: {
  day: TrainingDay;
  units: UnitPreference;
  timezone?: string;
  defaultWorkoutTimes?: DefaultWorkoutTimes;
  shoesById: ReadonlyMap<string, ShoeWithStats>;
  /** Minutes a full-width bar stands for. */
  scaleMinutes: number;
  /** Shown beside the list, or opened below this row. */
  isSelected: boolean;
  /** The day opens beside the list instead of below its row. */
  isSplit: boolean;
  detailId: string;
  onSelect: () => void;
}) {
  const { workout } = day;
  const style = workout ? (WORKOUT_STYLES[workout.workoutType] ?? WORKOUT_STYLES.easy) : null;
  const hasRuns = day.runs.length > 0;
  const isMissed = isMissedDay(day);
  const workouts = dayWorkouts(workout);
  const isSkipped = workouts.length > 0 && workouts.every((w) => isPartSkipped(w, 'main'));
  const isCrossedOff = workouts.length > 0 && workouts.every(isWorkoutTitleCrossedOff);
  const doneCount = workouts.filter(isWorkoutCompleted).length;
  const isEmpty = !workout && !hasRuns && day.races.length === 0 && day.adHocStrength.length === 0;
  const isDone = workout ? doneCount === workouts.length : hasRuns || day.adHocStrength.length > 0;
  const { planned, done } = getDayMinutes(day);
  // A run on a rest day is extra, not rest, so it takes the unplanned color.
  const barHex = style && workout?.workoutType !== 'rest' ? style.hex : UNPLANNED_RUN_HEX;
  const syncedStrength =
    workout?.workoutType === 'strength' && !hasRuns ? getSyncedStrength(workout) : undefined;
  const scheduledTime = getDayScheduledTime(day, defaultWorkoutTimes);
  const shoeId = day.runs.find((run) => run.shoeId && shoesById.has(run.shoeId))?.shoeId;
  const shoe = shoeId ? shoesById.get(shoeId) : undefined;

  const meta: ReactNode[] = [];
  if (isMissed) meta.push(<span className="font-bold text-rose-700 dark:text-rose-400">Missed</span>);
  if (isSkipped) meta.push(<span className="font-bold">Skipped</span>);
  else if (workouts.length > 1 && (doneCount > 0 || workouts.some((w) => isPartSkipped(w, 'main')))) {
    const skippedCount = workouts.filter((w) => isPartSkipped(w, 'main')).length;
    meta.push(skippedCount > 0 ? '1 skipped' : `${doneCount} of ${workouts.length} done`);
  }
  if (style) meta.push(<span className={`font-semibold ${style.text}`}>{style.label}</span>);
  if (scheduledTime) meta.push(scheduledTime);
  if (day.runs.length === 1 && day.runs[0].averageSpeedMps > 0) {
    meta.push(formatPace(day.runs[0].averageSpeedMps, units));
  }
  if (syncedStrength) meta.push(describeSyncedStrength(syncedStrength, timezone).summary[0]);
  if (workout && !hasRuns && workoutPlaceLabel(workout)) meta.push(workoutPlaceLabel(workout));

  const targetKm = workouts.reduce((sum, w) => sum + (w.targetDistanceKm || 0), 0);
  // A logged run shows its own time, even when it rounds down to nothing.
  const minutes = hasRuns ? done : done || planned;
  const distance = hasRuns
    ? formatDistanceFromMeters(day.loggedDistanceMeters, units)
    : targetKm > 0
      ? `~${formatDistance(targetKm, units)}`
      : null;

  return (
    <button
      type="button"
      aria-expanded={isSplit ? undefined : isSelected}
      aria-current={isSplit && isSelected ? 'true' : undefined}
      aria-controls={isSelected ? detailId : undefined}
      onClick={onSelect}
      className={splitRowClass(isSplit, isSelected)}
    >
      <span className={`w-9 shrink-0 text-center ${day.isToday ? 'text-slop-accent' : 'text-slop-ink'}`}>
        <span
          className={`block text-xs font-semibold ${day.isToday ? '' : 'text-stone-500 dark:text-stone-400'}`}
        >
          {day.isToday ? 'Today' : day.dayOfWeek.slice(0, 3)}
        </span>
        <span className="font-display block text-xl font-semibold leading-tight tabular-nums">
          {Number(day.date.slice(8, 10))}
        </span>
      </span>

      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span
            className={`text-sm ${isSelected && !isSplit ? 'min-w-0 break-words' : 'truncate'} ${
              isEmpty
                ? 'text-stone-500 dark:text-stone-400'
                : isMissed || isSkipped || isCrossedOff
                  ? 'font-bold text-stone-500 dark:text-stone-400'
                  : 'font-bold text-slop-ink'
            } ${isCrossedOff ? 'line-through' : ''}`}
          >
            {getDayTitle(day)}
          </span>
          {isDone && (
            <>
              <Check
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 stroke-[3] text-emerald-600 dark:text-emerald-400"
              />
              <span className="sr-only">Done</span>
            </>
          )}
        </span>

        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
          <span className="truncate">
            {meta.map((part, index) => (
              <span key={index}>
                {index > 0 && ' · '}
                {part}
              </span>
            ))}
          </span>
          {day.races.length > 0 && (
            <span
              title={day.races[0].name}
              className="inline-flex min-w-0 items-center gap-1 font-semibold text-fuchsia-800 dark:text-fuchsia-300"
            >
              <Flag aria-hidden="true" className="h-3 w-3 shrink-0" />
              <span className="truncate">{day.races[0].name}</span>
            </span>
          )}
          {workout && hasSeparateStrengthAddon(workout) && (
            <span
              className={`shrink-0 ${
                workout.strengthCompleted
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-violet-600 dark:text-violet-400'
              }`}
            >
              <Dumbbell aria-hidden="true" className="h-3.5 w-3.5" />
              <span className="sr-only">
                {workout.strengthCompleted ? 'Strength add-on done' : 'Strength add-on to do'}
              </span>
            </span>
          )}
          {day.runs.some((run) => (run.notes?.length ?? 0) > 0) && (
            <span className="shrink-0 text-sky-700 dark:text-sky-400">
              <StickyNote aria-hidden="true" className="h-3.5 w-3.5" />
              <span className="sr-only">Has a note</span>
            </span>
          )}
          {shoe && (
            <span title={shoeDisplayName(shoe)} className="inline-flex shrink-0">
              <ShoeThumbnail shoe={shoe} size="xs" />
              <span className="sr-only">Shoe: {shoeDisplayName(shoe)}</span>
            </span>
          )}
        </span>

        <PlanBar planned={planned} done={done} scale={scaleMinutes} color={barHex} />
      </span>

      {/* As tall as the row, and the same width in each, so the bars beside it keep one scale. */}
      <span className="flex w-[5.25rem] shrink-0 flex-col items-end whitespace-nowrap text-stone-500 dark:text-stone-400">
        {(minutes > 0 || hasRuns) && (
          <span className="text-xs font-semibold">
            <span
              className={`font-mono-num text-[1.75rem] font-bold leading-8 ${
                done > 0 ? 'text-slop-ink' : 'text-stone-600 dark:text-stone-400'
              }`}
            >
              {minutes}
            </span>{' '}
            min
          </span>
        )}
        {distance && <span className="font-mono-num text-sm font-semibold leading-4">{distance}</span>}
      </span>

      {!isSplit && (
        <ChevronDown
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 text-stone-400 transition-transform duration-200 motion-reduce:transition-none dark:text-stone-500 ${
            isSelected ? 'rotate-180' : ''
          }`}
        />
      )}
    </button>
  );
}
