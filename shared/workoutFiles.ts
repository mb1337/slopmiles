/**
 * Workouts by themselves: a planned one without its day, and JSON files to share. Mirrors
 * ios/SlopMiles/Models/PlanTemplates.swift and WorkoutFile.swift; tests/fixtures/workout-files has
 * files that both must read the same way.
 */
import type { PlanDayChange } from './planEditing.js';
import { withoutZoneRanges } from './targetZones.js';
import type { TrainingDay, TrainingWeek } from './trainingWeeks.js';
import type { PlannedWorkout, WorkoutTemplate } from './types.js';
import { parseWorkoutTemplate, TEMPLATE_LIMITS, TEMPLATE_WORKOUT_TYPES } from './workoutTemplates.js';
import { hasSeparateStrengthAddon, normalizeStrengthAddon } from './workoutUtils.js';

/**
 * The day's workout by itself, to edit, save or share. Null for rest and cross-training, which
 * aren't built in the app. What the coach wrote about it stays behind.
 */
export function plannedWorkoutTemplate(planned: PlannedWorkout): WorkoutTemplate | null {
  if (!TEMPLATE_WORKOUT_TYPES.includes(planned.workoutType)) return null;
  const raw = {
    title: planned.title.trim().slice(0, TEMPLATE_LIMITS.title),
    workoutType: planned.workoutType,
    targetDurationMinutes: planned.targetDurationMinutes,
    targetDistanceKm: planned.targetDistanceKm,
    targetPaceDescription: planned.targetPaceDescription?.slice(0, TEMPLATE_LIMITS.text),
    targetHrZone: planned.targetHrZone?.slice(0, TEMPLATE_LIMITS.text),
    treadmill: planned.treadmill,
    track: planned.track,
    courseId: planned.course?.id,
  };
  const { structure, strengthStructure } = planned;
  // The steps say how long it is. The day's figures are an estimate from them.
  const withSteps = parseWorkoutTemplate({ ...raw, structure, strengthStructure });
  if (withSteps.ok) {
    const { targetDurationMinutes: _minutes, targetDistanceKm: _km, ...bySteps } = withSteps.workout;
    return bySteps.structure || bySteps.strengthStructure ? bySteps : withSteps.workout;
  }
  // The coach may write longer steps than the editor takes.
  const plain = parseWorkoutTemplate(raw);
  return plain.ok ? plain.workout : null;
}

/** The strength added to a run. */
export function strengthAddonTemplate(planned: PlannedWorkout): WorkoutTemplate | null {
  if (!hasSeparateStrengthAddon(planned)) return null;
  const raw = {
    title: normalizeStrengthAddon(planned.strengthAddon)?.slice(0, TEMPLATE_LIMITS.title),
    workoutType: 'strength',
  };
  for (const candidate of [{ ...raw, strengthStructure: planned.strengthStructure }, raw]) {
    const parsed = parseWorkoutTemplate(candidate);
    if (parsed.ok) return parsed.workout;
  }
  return null;
}

const FORMAT = 'slopmiles';
const VERSION = 1;
/** Far more than the longest workout needs. */
export const MAX_WORKOUT_FILE_BYTES = 256 * 1024;

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export interface WeekFileDay {
  /** "Monday" to "Sunday", not a date, so the week fits any other. */
  day: string;
  workout?: WorkoutTemplate;
  /** Added to the day's run. */
  strength?: WorkoutTemplate;
  /** A second run that day. */
  secondRun?: WorkoutTemplate;
}

export type SharedFile =
  | { kind: 'workout'; workout: WorkoutTemplate }
  | { kind: 'week'; days: WeekFileDay[] };

export class WorkoutFileError extends Error {}

const fail = (message: string): never => {
  throw new WorkoutFileError(message);
};
const NOT_A_WORKOUT = "This file isn't a SlopMiles workout or week.";

/**
 * A course's GPS positions can give a home away, and its ID means nothing to anyone else. A zone is the athlete's own
 * for whoever opens the file.
 */
function toShared(workout: WorkoutTemplate): WorkoutTemplate {
  const { courseId: _courseId, ...shared } = workout;
  return withoutZoneRanges(shared);
}

function parseShared(raw: unknown): WorkoutTemplate {
  const parsed = parseWorkoutTemplate(raw);
  return parsed.ok ? toShared(parsed.workout) : fail(parsed.error);
}

/** Reads a shared file. Throws a `WorkoutFileError` with a message for the athlete. */
export function readWorkoutFile(text: string): SharedFile {
  if (new Blob([text]).size > MAX_WORKOUT_FILE_BYTES) return fail('This file is too large to be a workout.');
  let file: Record<string, unknown>;
  try {
    file = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return fail(NOT_A_WORKOUT);
  }
  if (
    file?.format !== FORMAT ||
    typeof file.version !== 'number' ||
    !Number.isInteger(file.version) ||
    file.version < 1
  ) {
    return fail(NOT_A_WORKOUT);
  }
  if (file.version > VERSION) {
    return fail('This file was made with a newer version of SlopMiles. Update the app to open it.');
  }
  if (file.kind === 'workout') return { kind: 'workout', workout: parseShared(file.workout) };
  if (file.kind !== 'week' || !Array.isArray(file.days)) return fail(NOT_A_WORKOUT);
  const days = file.days.map((raw: unknown): WeekFileDay => {
    const entry = (raw ?? {}) as Record<string, unknown>;
    if (typeof entry.day !== 'string' || !DAY_NAMES.includes(entry.day)) return fail(NOT_A_WORKOUT);
    const workout = entry.workout !== undefined ? parseShared(entry.workout) : undefined;
    const strength = entry.strength !== undefined ? parseShared(entry.strength) : undefined;
    if (!workout && !strength) return fail(NOT_A_WORKOUT);
    if (strength && (strength.workoutType !== 'strength' || workout?.workoutType === 'strength')) {
      return fail(NOT_A_WORKOUT);
    }
    const secondRun = entry.secondRun !== undefined ? parseShared(entry.secondRun) : undefined;
    if (secondRun && (secondRun.workoutType === 'strength' || !workout || workout.workoutType === 'strength')) {
      return fail(NOT_A_WORKOUT);
    }
    return {
      day: entry.day,
      ...(workout ? { workout } : {}),
      ...(strength ? { strength } : {}),
      ...(secondRun ? { secondRun } : {}),
    };
  });
  if (days.length === 0 || new Set(days.map(({ day }) => day)).size !== days.length) return fail(NOT_A_WORKOUT);
  return { kind: 'week', days };
}

/** The file's text. It has only what the workouts are made of: no IDs, dates, results or notes. */
export function writeWorkoutFile(shared: SharedFile): string {
  const content =
    shared.kind === 'workout'
      ? { workout: toShared(shared.workout) }
      : {
          days: shared.days.map(({ day, workout, strength, secondRun }) => ({
            day,
            ...(workout ? { workout: toShared(workout) } : {}),
            ...(strength ? { strength: toShared(strength) } : {}),
            ...(secondRun ? { secondRun: toShared(secondRun) } : {}),
          })),
        };
  return `${JSON.stringify({ format: FORMAT, version: VERSION, kind: shared.kind, ...content }, null, 2)}\n`;
}

/** The title without what a file name can't have. */
export function workoutFileName(title: string): string {
  return `${title.replace(/[^\p{L}\p{N} \-×]/gu, '-').trim() || 'Workout'}.json`;
}

/** Null when there's nothing to share. */
export function weekToShare(week: Pick<TrainingWeek, 'days'>): SharedFile | null {
  const days = week.days.flatMap(({ dayOfWeek, workout }): WeekFileDay[] => {
    if (!workout) return [];
    const run = plannedWorkoutTemplate(workout);
    const strength = strengthAddonTemplate(workout);
    if (!run && !strength) return [];
    const secondRun = run && workout.secondRun ? plannedWorkoutTemplate(workout.secondRun) : null;
    return [
      {
        day: dayOfWeek,
        ...(run ? { workout: run } : {}),
        ...(strength ? { strength } : {}),
        ...(secondRun ? { secondRun } : {}),
      },
    ];
  });
  return days.length > 0 ? { kind: 'week', days } : null;
}

/** Its workout was done, so it can't be changed any more. */
export function isPlanDone({ workout }: Pick<TrainingDay, 'workout'>): boolean {
  if (!workout) return false;
  return Boolean(
    workout.strengthCompleted || (workout.workoutType !== 'rest' && workout.completed) || workout.secondRun?.completed
  );
}

/** What a shared week changes in one of the athlete's, from today on. Its other days stay as they are. */
export function weekFileChanges(days: readonly WeekFileDay[], week: Pick<TrainingWeek, 'days'>): PlanDayChange[] {
  return week.days.flatMap((target): PlanDayChange[] => {
    const shared = days.find(({ day }) => day === target.dayOfWeek);
    if (!shared || target.isPast || isPlanDone(target)) return [];
    return [
      {
        date: target.date,
        workout: shared.workout ?? null,
        strength: shared.strength ?? null,
        secondRun: shared.secondRun ?? null,
      },
    ];
  });
}
