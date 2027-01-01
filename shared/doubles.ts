/**
 * Days with two runs. The second one is a whole workout of its own, kept in the day's workout as
 * `secondRun`, so a day is still one entry of the plan, like strength that's added to a run.
 */
import type { PlannedWorkout } from './types.js';

type Day = PlannedWorkout | null | undefined;

/** A day's workouts: the one that the day is known by, and then its second run. */
export function dayWorkouts(day: Day): PlannedWorkout[] {
  return day ? [day, ...(day.secondRun ? [day.secondRun] : [])] : [];
}

/** The same, in the order they're planned for. */
export function dayWorkoutsInOrder(day: Day): PlannedWorkout[] {
  const time = (workout: PlannedWorkout) => workout.scheduledTime ?? '';
  return dayWorkouts(day).sort((a, b) => (time(a) && time(b) ? time(a).localeCompare(time(b)) : 0));
}

export const allWorkouts = (plan: readonly PlannedWorkout[]): PlannedWorkout[] => plan.flatMap(dayWorkouts);

export const findWorkout = (plan: readonly PlannedWorkout[], id: string): PlannedWorkout | undefined =>
  allWorkouts(plan).find((workout) => workout.id === id);

/** The plan with every workout changed, second runs too. */
export function mapWorkouts(
  plan: readonly PlannedWorkout[],
  change: (workout: PlannedWorkout) => PlannedWorkout
): PlannedWorkout[] {
  return plan.map((day) => {
    const changed = change(day);
    return day.secondRun ? { ...changed, secondRun: change(day.secondRun) } : changed;
  });
}

/** Strength and rest have no second run: a run that's added to them is the day's first. */
export const canHaveSecondRun = (day: Pick<PlannedWorkout, 'workoutType'>): boolean =>
  day.workoutType !== 'rest' && day.workoutType !== 'strength';

/** When a second run is planned for, until the athlete says otherwise. */
export const secondRunTime = (firstTime: string | undefined): string =>
  firstTime && firstTime >= '14:00' ? '07:00' : '17:00';

/** The workout as the second run of a day, which goes by the day's date. */
export function asSecondRun(workout: PlannedWorkout, day: PlannedWorkout): PlannedWorkout {
  const { secondRun: _second, strengthAddon: _addon, strengthStructure: _structure, ...run } = workout;
  return {
    ...run,
    date: day.date,
    dayOfWeek: day.dayOfWeek,
    scheduledTime:
      workout.scheduledTimeCustomized && workout.scheduledTime
        ? workout.scheduledTime
        : secondRunTime(day.scheduledTime),
  };
}
