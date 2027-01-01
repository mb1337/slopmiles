import { canHaveSecondRun } from '../../shared/doubles';
import { isHandBuilt, type PlanDayChange } from '../../shared/planEditing';
import { addDaysIso, type TrainingDay, type TrainingWeek } from '../../shared/trainingWeeks';
import type { PlannedWorkout, WeeklyReportRecord, WorkoutTemplate } from '../../shared/types';
import { isPlanDone } from '../../shared/workoutFiles';
import { normalizeStrengthAddon } from '../../shared/workoutUtils';

/** The day's workout, unless it only rests. */
export function plannedWorkout({ workout }: Pick<TrainingDay, 'workout'>): PlannedWorkout | null {
  return workout && (workout.workoutType !== 'rest' || normalizeStrengthAddon(workout.strengthAddon)) ? workout : null;
}

export const canPlanDay = (day: TrainingDay) => !day.isPast && !isPlanDone(day);

/** What a workout would take the place of. A run and strength fit on one day. */
export function replacedBy(workout: WorkoutTemplate, day: Pick<TrainingDay, 'workout'>): string | null {
  const planned = plannedWorkout(day);
  if (!planned) return null;
  if (workout.workoutType === 'strength') {
    return planned.workoutType === 'strength' ? planned.title : normalizeStrengthAddon(planned.strengthAddon) || null;
  }
  return planned.workoutType === 'strength' || planned.workoutType === 'rest' ? null : planned.title;
}

/** Whether the day's run could have the workout as a second one. The first may be done already. */
export const canAddSecondRun = (workout: WorkoutTemplate, day: Pick<TrainingDay, 'workout' | 'isPast'>): boolean =>
  !day.isPast &&
  workout.workoutType !== 'strength' &&
  day.workout !== null &&
  canHaveSecondRun(day.workout) &&
  !day.workout.secondRun;

export const addToDay = (workout: WorkoutTemplate, date: string): PlanDayChange =>
  workout.workoutType === 'strength' ? { date, strength: workout } : { date, workout };

/** A day that has a workout gives it in return. */
export function moveDay(from: string, to: TrainingDay): PlanDayChange[] {
  return [
    { date: to.date, from },
    plannedWorkout(to) ? { date: from, from: to.date } : { date: from, clear: true },
  ];
}

/** Last week's workouts on the same days, where nothing was done yet. */
export function copyWeek(previous: Pick<TrainingWeek, 'days'>, week: Pick<TrainingWeek, 'days'>): PlanDayChange[] {
  const planned = new Set(previous.days.filter(plannedWorkout).map(({ date }) => date));
  return week.days
    .filter((day) => canPlanDay(day) && planned.has(addDaysIso(day.date, -7)))
    .map(({ date }) => ({ date, from: addDaysIso(date, -7) }));
}

export const clearWeek = (week: Pick<TrainingWeek, 'days'>): PlanDayChange[] =>
  week.days.filter((day) => canPlanDay(day) && plannedWorkout(day)).map(({ date }) => ({ date, clear: true }));

/** How many workouts the athlete planned by hand from today on, which the coach would replace. */
export function countHandBuilt(reports: WeeklyReportRecord[], todayIso: string): number {
  return reports
    .filter(isHandBuilt)
    .flatMap(({ analysis }) => analysis.plan)
    .filter(({ date }) => date >= todayIso).length;
}

/** Saves a file from the browser, also over plain HTTP. */
export function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
