import { isPaceZone, parseTargetZone } from './targetZones.js';
import type {
  PlannedWorkout,
  StrengthIntervalStep,
  StrengthStep,
  StrengthStructure,
  SyncedRun,
  WorkoutBlock,
  WorkoutIntervalStep,
  WorkoutStep,
  WorkoutStructure,
  WorkoutTemplate,
  WorkoutType,
} from './types.js';
import { flattenStrengthStructure, flattenStructure, VALID_STRENGTH_ACTIVITIES } from './workoutStructure.js';

/** What the watch can record, so what a workout by itself can be. */
export const TEMPLATE_WORKOUT_TYPES: readonly WorkoutType[] = [
  'easy',
  'recovery',
  'long',
  'tempo',
  'intervals',
  'hills',
  'race',
  'strength',
];

/** Mirrored by `WorkoutTemplate.Limits` in ios/SlopMilesRun/WorkoutTemplate.swift. */
export const TEMPLATE_LIMITS = {
  title: 80,
  text: 120,
  cue: 40,
  condition: 80,
  exercise: 60,
  reps: 20,
  description: 200,
  steps: 120,
  optionalRepeats: 5,
  seconds: 6 * 3600,
  meters: 200_000,
  speedMps: { min: 0.4, max: 12 },
} as const;

/** How many workouts one athlete can save. */
export const MAX_SAVED_WORKOUTS = 500;

class InvalidTemplate extends Error {}

const fail = (message: string): never => {
  throw new InvalidTemplate(message);
};

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isMissing = (value: unknown) => value === undefined || value === null || value === '';

function text(raw: Raw, key: string, max: number): string | undefined {
  const value = raw[key];
  if (isMissing(value)) return undefined;
  if (typeof value !== 'string') return fail(`"${key}" must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) return fail(`"${key}" can have at most ${max} characters.`);
  return trimmed || undefined;
}

function number(raw: Raw, key: string, min: number, max: number): number | undefined {
  const value = raw[key];
  if (isMissing(value)) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    return fail(`"${key}" must be a number from ${min} to ${max}.`);
  }
  return value;
}

function range(raw: Raw, low: string, high: string, min: number, max: number): [number, number] | undefined {
  const [from, to] = [number(raw, low, min, max), number(raw, high, min, max)];
  if (from === undefined && to === undefined) return undefined;
  if (from === undefined || to === undefined || from > to) return fail(`"${low}" and "${high}" must be a range.`);
  return [from, to];
}

function parseStep(raw: unknown, treadmill: boolean): WorkoutStep {
  if (!isRecord(raw)) return fail('A step is not an object.');
  const durationSeconds = number(raw, 'durationSeconds', 1, TEMPLATE_LIMITS.seconds);
  const distanceMeters = number(raw, 'distanceMeters', 1, TEMPLATE_LIMITS.meters);
  if (durationSeconds !== undefined && distanceMeters !== undefined) {
    return fail('A step goes by time or by distance, not both.');
  }
  // The distance a watch measures on a treadmill is a guess.
  if (treadmill && distanceMeters !== undefined) return fail('Steps on a treadmill go by time.');
  const speed = range(raw, 'minSpeedMps', 'maxSpeedMps', TEMPLATE_LIMITS.speedMps.min, TEMPLATE_LIMITS.speedMps.max);
  const heartRate = range(raw, 'minHeartrate', 'maxHeartrate', 30, 250);
  const zone = parseTargetZone(raw.targetZone);
  // A belt is set to a speed of its own.
  const targetZone = zone && treadmill && isPaceZone(zone) ? undefined : zone;
  const [hasPace, hasHeartRate] = [speed, heartRate].map(
    (range, index) => range !== undefined || (targetZone !== undefined && isPaceZone(targetZone) === (index === 0))
  );
  if (!treadmill && hasPace && hasHeartRate) return fail('A step targets pace or heart rate, not both.');
  const inclinePercent = treadmill ? number(raw, 'inclinePercent', 0, 40) : undefined;
  const splitMeters = raw.splitMeters === 200 || raw.splitMeters === 400 ? raw.splitMeters : undefined;
  const cue = text(raw, 'cue', TEMPLATE_LIMITS.cue);
  const description = text(raw, 'description', TEMPLATE_LIMITS.description);
  return {
    ...(durationSeconds !== undefined && { durationSeconds }),
    ...(distanceMeters !== undefined && { distanceMeters }),
    ...(speed && { minSpeedMps: speed[0], maxSpeedMps: speed[1] }),
    ...(heartRate && { minHeartrate: heartRate[0], maxHeartrate: heartRate[1] }),
    ...(targetZone && { targetZone }),
    ...(inclinePercent !== undefined && { inclinePercent }),
    ...(splitMeters && distanceMeters !== undefined && { splitMeters }),
    ...(cue && { cue }),
    ...(description && { description }),
  };
}

function parsePurpose(raw: unknown): 'work' | 'recovery' {
  const purpose = isRecord(raw) ? raw.purpose : undefined;
  return purpose === 'work' || purpose === 'recovery' ? purpose : fail('A step must be "work" or "recovery".');
}

interface ParsedBlock<Step> {
  raw: Raw;
  block: { repeat: number; steps: Step[]; description?: string };
}

function parseBlocks<Step>(raw: Raw, parse: (step: unknown) => Step): Array<ParsedBlock<Step>> {
  if (!Array.isArray(raw.blocks) || raw.blocks.length === 0) return fail('A workout with steps needs at least one block.');
  return (raw.blocks as unknown[]).map((block) => {
    if (!isRecord(block) || !Array.isArray(block.steps) || block.steps.length === 0) return fail('A block has no steps.');
    const repeat = number(block, 'repeat', 1, TEMPLATE_LIMITS.steps) ?? 1;
    if (!Number.isInteger(repeat)) return fail('"repeat" must be a whole number.');
    // Checked before the repeats are written out.
    if (repeat * block.steps.length > TEMPLATE_LIMITS.steps) return fail(tooManySteps);
    const description = text(block, 'description', TEMPLATE_LIMITS.description);
    return {
      raw: block,
      block: { repeat, steps: (block.steps as unknown[]).map(parse), ...(description && { description }) },
    };
  });
}

const tooManySteps = `A workout can have at most ${TEMPLATE_LIMITS.steps} steps, counting repeats.`;

function checkSteps(kinds: Array<{ kind: string }>): void {
  if (kinds.length > TEMPLATE_LIMITS.steps) fail(tooManySteps);
  if (!kinds.some(({ kind }) => kind === 'work')) fail('A workout needs at least one step that is not a recovery.');
}

function parseStructure(raw: unknown, treadmill: boolean): WorkoutStructure {
  if (!isRecord(raw)) return fail('"structure" is not an object.');
  const blocks = parseBlocks<WorkoutIntervalStep>(raw, (step) => ({
    purpose: parsePurpose(step),
    ...parseStep(step, treadmill),
  })).map(({ raw: { optional }, block }): WorkoutBlock => {
    if (isMissing(optional)) return block;
    const extra = isRecord(optional) ? optional : fail('"optional" is not an object.');
    const more = number(extra, 'repeat', 1, TEMPLATE_LIMITS.optionalRepeats);
    const condition = text(extra, 'condition', TEMPLATE_LIMITS.condition);
    // The athlete decides during the rest before it, so there has to be one.
    if (more === undefined || !Number.isInteger(more) || !condition || block.steps.at(-1)?.purpose !== 'recovery') {
      return fail('Optional repeats need a number, a condition, and a recovery at the end of the block.');
    }
    return { ...block, optional: { repeat: more, condition } };
  });
  const structure: WorkoutStructure = {
    ...(!isMissing(raw.warmup) && { warmup: parseStep(raw.warmup, treadmill) }),
    blocks,
    ...(!isMissing(raw.cooldown) && { cooldown: parseStep(raw.cooldown, treadmill) }),
  };
  checkSteps(flattenStructure(structure, { withOptional: true }));
  return structure;
}

function parseStrengthStep(raw: unknown): StrengthStep {
  if (!isRecord(raw)) return fail('A step is not an object.');
  const name = text(raw, 'name', TEMPLATE_LIMITS.exercise);
  const durationSeconds = number(raw, 'durationSeconds', 1, TEMPLATE_LIMITS.seconds);
  const reps = text(raw, 'reps', TEMPLATE_LIMITS.reps);
  if (durationSeconds !== undefined && reps) return fail('A step goes by time or by reps, not both.');
  const description = text(raw, 'description', TEMPLATE_LIMITS.description);
  return {
    ...(name && { name }),
    ...(durationSeconds !== undefined && { durationSeconds }),
    ...(reps && { reps }),
    ...(description && { description }),
  };
}

function parseStrength(raw: unknown): StrengthStructure {
  if (!isRecord(raw)) return fail('"strengthStructure" is not an object.');
  const title = text(raw, 'title', TEMPLATE_LIMITS.title);
  const activity = VALID_STRENGTH_ACTIVITIES.find((known) => known === raw.activity);
  const blocks = parseBlocks<StrengthIntervalStep>(raw, (rawStep) => {
    const step = { purpose: parsePurpose(rawStep), ...parseStrengthStep(rawStep) };
    if (step.purpose === 'work' && !step.name) return fail('Every exercise needs a name.');
    return step;
  }).map(({ block }) => block);
  const structure: StrengthStructure = {
    ...(title && { title }),
    ...(activity && { activity }),
    ...(!isMissing(raw.warmup) && { warmup: parseStrengthStep(raw.warmup) }),
    blocks,
    ...(!isMissing(raw.cooldown) && { cooldown: parseStrengthStep(raw.cooldown) }),
  };
  checkSteps(flattenStrengthStructure(structure));
  return structure;
}

export type WorkoutTemplateResult = { ok: true; workout: WorkoutTemplate } | { ok: false; error: string };

/**
 * Checks a workout from a client or a recording, and keeps only the fields it knows. Of a course it
 * keeps only which one, never the GPS positions.
 */
export function parseWorkoutTemplate(raw: unknown): WorkoutTemplateResult {
  try {
    if (!isRecord(raw)) return fail('The workout is not an object.');
    const workoutType =
      TEMPLATE_WORKOUT_TYPES.find((type) => type === raw.workoutType) ?? fail('This kind of workout is not supported.');
    const title = text(raw, 'title', TEMPLATE_LIMITS.title) ?? fail('The workout needs a title.');
    const targetDurationMinutes = number(raw, 'targetDurationMinutes', 0, TEMPLATE_LIMITS.seconds / 60);
    const base = {
      title,
      workoutType,
      ...(targetDurationMinutes && { targetDurationMinutes }),
    };
    if (workoutType === 'strength') {
      return {
        ok: true,
        workout: {
          ...base,
          ...(!isMissing(raw.strengthStructure) && { strengthStructure: parseStrength(raw.strengthStructure) }),
        },
      };
    }
    const treadmill = raw.treadmill === true;
    const targetDistanceKm = treadmill ? undefined : number(raw, 'targetDistanceKm', 0, TEMPLATE_LIMITS.meters / 1000);
    const targetPaceDescription = text(raw, 'targetPaceDescription', TEMPLATE_LIMITS.text);
    const targetHrZone = text(raw, 'targetHrZone', TEMPLATE_LIMITS.text);
    const track = !treadmill && raw.track === true;
    const courseId = treadmill || track ? undefined : text(raw, 'courseId', 100);
    return {
      ok: true,
      workout: {
        ...base,
        ...(targetDistanceKm && { targetDistanceKm }),
        ...(targetPaceDescription && { targetPaceDescription }),
        ...(targetHrZone && { targetHrZone }),
        ...(treadmill && { treadmill: true as const }),
        ...(track && { track: true as const }),
        ...(courseId && { courseId }),
        ...(!isMissing(raw.structure) && { structure: parseStructure(raw.structure, treadmill) }),
      },
    };
  } catch (err) {
    if (err instanceof InvalidTemplate) return { ok: false, error: err.message };
    throw err;
  }
}

/** The workout a run was started as, in the shape the plan views compare a run with. */
export function adHocPlannedWorkout(run: Pick<SyncedRun, 'id' | 'adHocWorkout'>, date: string): PlannedWorkout | null {
  const workout = run.adHocWorkout;
  if (!workout) return null;
  return {
    id: `adhoc-${run.id}`,
    dayOfWeek: '',
    date,
    title: workout.title,
    workoutType: workout.workoutType,
    targetDistanceKm: workout.targetDistanceKm ?? 0,
    targetDurationMinutes: workout.targetDurationMinutes ?? 0,
    targetPaceDescription: workout.targetPaceDescription ?? '',
    targetHrZone: workout.targetHrZone ?? '',
    details: '',
    rationale: '',
    ...(workout.structure && { structure: workout.structure }),
    ...(workout.treadmill && { treadmill: workout.treadmill }),
    ...(workout.track && { track: workout.track }),
  };
}
