/**
 * Plans the athlete writes: putting workouts on days, moving and clearing them. The coach isn't
 * involved. One day has one workout, and strength and a second run can be added to a run.
 */
import { toWorkoutCourse } from './courses.js';
import { asSecondRun, canHaveSecondRun } from './doubles.js';
import { resolveZones, type AthleteZones } from './targetZones.js';
import { addDaysIso, getDayOfWeekName } from './trainingWeeks.js';
import type {
  DefaultWorkoutTimes,
  MeasuredCourse,
  PlannedWorkout,
  StrengthStructure,
  WeeklyReportRecord,
  WorkoutStep,
  WorkoutStructure,
  WorkoutTemplate,
} from './types.js';
import { flattenStrengthStructure } from './workoutStructure.js';
import { parseWorkoutTemplate } from './workoutTemplates.js';
import { getWeekdayKeyFromDateIso, isValidIsoDate, normalizeStrengthAddon } from './workoutUtils.js';

/** A week the athlete planned by hand: a report without a review, so every client can show it. */
export const isHandBuilt = (report: Pick<WeeklyReportRecord, 'generatorMode'>): boolean =>
  report.generatorMode === 'manual';

/**
 * One day of `PUT /api/plan-days`. All days of a request change together, from what was planned
 * before it, so two days can trade places.
 */
export type PlanDayChange =
  /** Leaves nothing on the day. */
  | { date: string; clear: true }
  /**
   * What is planned on another day. It's a move when `from` changes in the same request, and
   * otherwise a copy, without results and notes.
   */
  | { date: string; from: string }
  /**
   * Left out keeps what the day has, and `null` removes it. `editing` is the ID of the workout that
   * `workout` or `secondRun` is a new version of, which keeps its time and notes. On a day without a
   * run yet, `secondRun` becomes the day's workout.
   */
  | {
      date: string;
      workout?: WorkoutTemplate | null;
      strength?: WorkoutTemplate | null;
      secondRun?: WorkoutTemplate | null;
      editing?: string;
    };

export const MAX_PLAN_DAY_CHANGES = 14;
/** How far ahead a workout can be planned. */
export const MAX_PLAN_AHEAD_DAYS = 370;

export class PlanEditError extends Error {}

const fail = (message: string): never => {
  throw new PlanEditError(message);
};

function parseTemplate(raw: unknown): WorkoutTemplate | null | undefined {
  if (raw === undefined || raw === null) return raw;
  const parsed = parseWorkoutTemplate(raw);
  return parsed.ok ? parsed.workout : fail(parsed.error);
}

/** Checks the days of a request. Throws a `PlanEditError` with a message for the athlete. */
export function parsePlanDayChanges(raw: unknown, todayIso: string): PlanDayChange[] {
  if (!Array.isArray(raw) || raw.length === 0) return fail('Provide the days to change.');
  if (raw.length > MAX_PLAN_DAY_CHANGES) {
    return fail(`Change at most ${MAX_PLAN_DAY_CHANGES} days at once.`);
  }
  const lastDate = addDaysIso(todayIso, MAX_PLAN_AHEAD_DAYS);
  const seen = new Set<string>();
  return raw.map((entry: unknown): PlanDayChange => {
    const day = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const date = typeof day.date === 'string' && isValidIsoDate(day.date) ? day.date : null;
    if (!date) return fail('Each day needs a date (YYYY-MM-DD).');
    if (seen.has(date)) return fail('Each day can change only once.');
    seen.add(date);
    if (date < todayIso) return fail("Days that are over can't be changed.");
    if (date > lastDate) return fail('Plan at most a year ahead.');
    if (day.clear === true) return { date, clear: true };
    if (day.from !== undefined) {
      return typeof day.from === 'string' && isValidIsoDate(day.from) && day.from !== date
        ? { date, from: day.from }
        : fail('"from" must be another day (YYYY-MM-DD).');
    }
    const workout = parseTemplate(day.workout);
    const strength = parseTemplate(day.strength);
    const secondRun = parseTemplate(day.secondRun);
    if (workout === undefined && strength === undefined && secondRun === undefined) {
      return fail('Each day needs a workout.');
    }
    if (secondRun?.workoutType === 'strength') return fail('"secondRun" must be a run.');
    if (strength && strength.workoutType !== 'strength') return fail('"strength" must be a strength workout.');
    if (strength && workout?.workoutType === 'strength') return fail('A day can have only one strength workout.');
    return {
      date,
      ...(workout !== undefined ? { workout } : {}),
      ...(strength !== undefined ? { strength } : {}),
      ...(secondRun !== undefined ? { secondRun } : {}),
      ...(typeof day.editing === 'string' ? { editing: day.editing } : {}),
    };
  });
}

/**
 * About how long a workout takes, in minutes; 0 when there's nothing to go by. Mirrors
 * `WorkoutTemplate.estimatedMinutes` in ios/SlopMilesRun/WorkoutTemplate.swift.
 */
export function estimateTemplateMinutes(workout: WorkoutTemplate): number {
  if (workout.targetDurationMinutes) return workout.targetDurationMinutes;
  const seconds = workout.strengthStructure
    ? // Open-ended sets take about 40 seconds.
      flattenStrengthStructure(workout.strengthStructure).reduce(
        (sum, step) => sum + (step.durationSeconds ?? 40),
        0
      )
    : workout.structure
      ? structureSeconds(workout.structure)
      : 0;
  return seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : 0;
}

function structureSeconds({ warmup, blocks, cooldown }: WorkoutStructure): number {
  const time = (step: WorkoutStep, speed: number): number => {
    if (step.durationSeconds) return step.durationSeconds;
    if (!step.distanceMeters) return 0;
    const target = ((step.minSpeedMps ?? 0) + (step.maxSpeedMps ?? 0)) / 2;
    return step.distanceMeters / (target || speed);
  };
  const main = blocks.reduce(
    (total, block) =>
      total +
      Math.max(1, block.repeat) *
        block.steps.reduce((sum, step) => sum + time(step, step.purpose === 'recovery' ? 2.2 : 3.3), 0),
    0
  );
  return (warmup ? time(warmup, 2.7) : 0) + main + (cooldown ? time(cooldown, 2.7) : 0);
}

interface Strength {
  title: string;
  structure?: StrengthStructure;
}

/** The strength of a day, whether it's the day's workout or added to one. */
function strengthOf(workout: PlannedWorkout | null): Strength | null {
  if (!workout) return null;
  const title =
    workout.workoutType === 'strength' ? workout.title : normalizeStrengthAddon(workout.strengthAddon);
  if (!title) return null;
  return {
    title,
    ...(workout.strengthStructure ? { structure: workout.strengthStructure } : {}),
  };
}

const isStrengthOnly = (workout: PlannedWorkout) =>
  workout.workoutType === 'strength' || workout.workoutType === 'rest';

export interface PlanEditContext {
  /** What is planned on a day now. */
  planned(date: string): PlannedWorkout | null;
  courses: readonly MeasuredCourse[];
  defaultTimes: DefaultWorkoutTimes;
  /** For the paces and heart rates of steps that have only a zone. */
  athlete(): AthleteZones;
  newId(): string;
}

/** What each changed day has afterwards; `null` for a day with nothing on it. */
export function applyPlanDayChanges(
  changes: readonly PlanDayChange[],
  context: PlanEditContext
): Map<string, PlannedWorkout | null> {
  const changeByDate = new Map(changes.map((day) => [day.date, day]));
  const fromCount = new Map<string, number>();
  for (const day of changes) {
    if ('from' in day) fromCount.set(day.from, (fromCount.get(day.from) ?? 0) + 1);
  }
  const isVacated = (date: string) => {
    const entry = changeByDate.get(date);
    return Boolean(
      entry && !(('strength' in entry || 'secondRun' in entry) && entry.workout === undefined)
    );
  };
  const onDay = (
    date: string,
    fields: Omit<PlannedWorkout, 'date' | 'dayOfWeek' | 'scheduledTime'>,
    time?: PlannedWorkout | null
  ): PlannedWorkout => {
    const day: PlannedWorkout = {
      ...fields,
      date,
      dayOfWeek: getDayOfWeekName(date),
      ...(time?.scheduledTimeCustomized && time.scheduledTime
        ? { scheduledTime: time.scheduledTime, scheduledTimeCustomized: true }
        : { scheduledTime: context.defaultTimes[getWeekdayKeyFromDateIso(date)] }),
    };
    return day.secondRun ? { ...day, secondRun: asSecondRun(day.secondRun, day) } : day;
  };
  /** The day with that second run, or none. Without a run to follow, it's the day's own. */
  const withSecondRun = (workout: PlannedWorkout | null, second: PlannedWorkout | null): PlannedWorkout | null => {
    if (!second) {
      if (!workout) return null;
      const { secondRun: _second, ...alone } = workout;
      return alone;
    }
    if (!workout) return second;
    return canHaveSecondRun(workout)
      ? { ...workout, secondRun: asSecondRun(second, workout) }
      : withStrength(second, strengthOf(workout));
  };
  const fromTemplate = (date: string, template: WorkoutTemplate, edited: PlannedWorkout | null) => {
    const workout = resolveZones(template, context.athlete);
    const course = workout.courseId
      ? context.courses.find(({ id, track }) => id === workout.courseId && !track)
      : undefined;
    return onDay(
      date,
      {
        id: edited?.id ?? context.newId(),
        title: workout.title,
        workoutType: workout.workoutType,
        targetDistanceKm: workout.targetDistanceKm ?? 0,
        targetDurationMinutes: estimateTemplateMinutes(workout),
        targetPaceDescription: workout.targetPaceDescription ?? '',
        targetHrZone: workout.targetHrZone ?? '',
        details: '',
        rationale: '',
        ...(workout.structure ? { structure: workout.structure } : {}),
        ...(workout.strengthStructure ? { strengthStructure: workout.strengthStructure } : {}),
        ...(workout.treadmill ? { treadmill: true as const } : {}),
        ...(workout.track ? { track: true as const } : {}),
        ...(course ? { course: toWorkoutCourse(course) } : {}),
        ...(edited?.athleteNotes ? { athleteNotes: edited.athleteNotes } : {}),
      },
      edited
    );
  };
  const withStrength = (workout: PlannedWorkout, strength: Strength | null): PlannedWorkout => {
    const {
      strengthAddon: _addon,
      strengthStructure: _structure,
      strengthCompleted: _completed,
      strengthCompletionSource: _source,
      matchedStrength: _matched,
      skipped,
      ...others
    } = workout;
    const stillSkipped = skipped?.filter((part) => part !== 'strength');
    const run = { ...others, ...(stillSkipped?.length ? { skipped: stillSkipped } : {}) };
    return strength
      ? {
          ...run,
          strengthAddon: strength.title,
          ...(strength.structure ? { strengthStructure: strength.structure } : {}),
        }
      : run;
  };
  /** A copy is planned anew, so its zones are what they are now. */
  const renewed = <Workout extends { structure?: WorkoutStructure }>(workout: Workout): Workout =>
    resolveZones(workout, context.athlete, { renew: true });
  const isDone = (workout: PlannedWorkout | null) =>
    Boolean(workout && workout.workoutType !== 'rest' && workout.completed);

  const change = (day: PlanDayChange): PlannedWorkout | null => {
    const now = context.planned(day.date);
    const second = now?.secondRun ?? null;
    if ('clear' in day || 'from' in day) {
      if (second?.completed) return fail("A workout that's already done can't be changed.");
      return changeFirst(day, now);
    }
    const { secondRun, ...rest } = day;
    const wouldLoseStrength =
      secondRun && now && !canHaveSecondRun(now) && (isDone(now) || Boolean(now.strengthCompleted));
    if ((secondRun !== undefined && second?.completed) || wouldLoseStrength) {
      return fail("A workout that's already done can't be changed.");
    }
    // The rest of the day, which stays as it is when only the second run changes.
    const first =
      day.workout === undefined && day.strength === undefined ? withSecondRun(now, null) : changeFirst(rest, now);
    if (secondRun === undefined) return withSecondRun(first, second);
    return withSecondRun(
      first,
      secondRun && fromTemplate(day.date, secondRun, second && second.id === day.editing ? second : null)
    );
  };

  const changeFirst = (day: PlanDayChange, now: PlannedWorkout | null): PlannedWorkout | null => {
    const { date } = day;
    const keepsWorkout = 'strength' in day && day.workout === undefined;
    if ((isDone(now) && !(keepsWorkout && now && !isStrengthOnly(now))) || now?.strengthCompleted) {
      return fail("A workout that's already done can't be changed.");
    }
    if ('clear' in day) return null;

    if ('from' in day) {
      const source = context.planned(day.from);
      if (!source || (source.workoutType === 'rest' && !strengthOf(source))) return null;
      // On another day it's planned again.
      const { skipped: _skipped, secondRun, ...first } = source;
      const planned: PlannedWorkout = first;
      if (isVacated(day.from) && fromCount.get(day.from) === 1) {
        const { skipped: _secondSkipped, ...second } = secondRun ?? {};
        return onDay(date, secondRun ? { ...planned, secondRun: second as PlannedWorkout } : planned, source);
      }
      const {
        completed: _completed,
        completionSource: _source,
        matchedRun: _run,
        matchedRuns: _runs,
        strengthCompleted: _strengthCompleted,
        strengthCompletionSource: _strengthSource,
        matchedStrength: _matchedStrength,
        athleteNotes: _notes,
        rationale: _rationale,
        ...copied
      } = planned;
      const copy = renewed(copied);
      if (source.workoutType === 'strength') {
        const { strengthAddon: _addon, ...standalone } = copy;
        return onDay(date, { ...standalone, id: context.newId(), rationale: '' }, source);
      }
      const run = withStrength(
        onDay(date, { ...copy, id: context.newId(), rationale: '' }, source),
        strengthOf(source)
      );
      if (!secondRun) return run;
      const {
        completed: _secondCompleted,
        completionSource: _secondSource,
        matchedRun: _secondRun,
        matchedRuns: _secondRuns,
        skipped: _secondSkipped,
        athleteNotes: _secondNotes,
        ...second
      } = secondRun;
      return withSecondRun(run, { ...renewed(second), id: context.newId(), rationale: '' });
    }

    const kept = strengthOf(now);
    const strength: Strength | null | undefined =
      day.strength === undefined
        ? undefined
        : day.strength && {
            title: day.strength.title,
            ...(day.strength.strengthStructure ? { structure: day.strength.strengthStructure } : {}),
          };

    if (day.workout) {
      const edited = day.editing && now?.id === day.editing ? now : null;
      const workout = fromTemplate(date, day.workout, edited);
      if (day.workout.workoutType === 'strength') return workout;
      return withStrength(workout, strength === undefined ? kept : strength);
    }
    const run = day.workout === undefined && now && !isStrengthOnly(now) ? now : null;
    if (run) return withStrength(run, strength ?? null);
    // Strength alone is the day's workout.
    if (day.strength) return fromTemplate(date, day.strength, null);
    if (strength === null || !kept) return null;
    return fromTemplate(
      date,
      {
        title: kept.title,
        workoutType: 'strength',
        ...(kept.structure ? { strengthStructure: kept.structure } : {}),
      },
      null
    );
  };

  return new Map(changes.map((day) => [day.date, change(day)]));
}
