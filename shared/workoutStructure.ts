import { formatClock, formatDistanceFromMeters, formatPaceClock } from './format.js';
import { targetZoneName } from './targetZones.js';
import type {
  StrengthActivityType,
  StrengthBlock,
  StrengthIntervalStep,
  StrengthStep,
  StrengthStructure,
  UnitPreference,
  WorkoutBlock,
  WorkoutIntervalStep,
  WorkoutStep,
  WorkoutStructure,
} from './types.js';

const METERS_PER_MILE = 1609.344;
const MAX_STEPS = 120;
const MAX_CUE_LENGTH = 40;
const MAX_CONDITION_LENGTH = 80;
const MAX_OPTIONAL_REPEATS = 5;
/** Of a set or a step. */
const MAX_DESCRIPTION_LENGTH = 200;
/** From here on a distance step is checked every mile or km, by pace, instead of by its total time. */
const LONG_STEP_METERS = 3000;

export type WorkoutStepKind = 'warmup' | 'work' | 'recovery' | 'cooldown';

/** A step as the coach writes it: seconds or meters, and ranges as text in the athlete's units. */
interface CoachStep {
  purpose?: 'work' | 'recovery';
  seconds?: number;
  meters?: number;
  /** "6:25-6:35", per mile or kilometer. Only a guide, on steps by time. */
  pace?: string;
  /** "3:12-3:17", for the whole step. Only on steps by distance. */
  time?: string;
  /** 200 or 400: how far apart the watch gives splits. Only on steps by distance on a track. */
  split?: number;
  /** "Hard but controlled". */
  cue?: string;
  /** What to set a treadmill to: "9.2" or "9.0-9.4", in mph or km/h. Only on treadmill runs. */
  speed?: string | number;
  /** Treadmill incline in percent. Only on treadmill runs. */
  incline?: number;
  /** "150-160", in bpm. */
  hr?: string;
  description?: string;
}

export interface CoachStructure {
  warmup?: CoachStep;
  blocks: Array<{
    repeat: number;
    description?: string;
    steps: CoachStep[];
    optional?: { repeat: number; if: string };
  }>;
  cooldown?: CoachStep;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const inRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

/** One mph or km/h in meters per second. */
const speedUnitMps = (units: UnitPreference) => unitMeters(units) / 3600;

const unitMeters = (units: UnitPreference) => (units === 'mi' ? METERS_PER_MILE : 1000);

function parseRange(text: unknown, pattern: RegExp): [string, string] | null {
  const match = typeof text === 'string' ? pattern.exec(text.trim()) : null;
  return match && [match[1], match[2]];
}

const clockSeconds = (clock: string) =>
  clock.split(':').reduce((total, part) => total * 60 + Number(part), 0);

const cleanShortText = (value: unknown, maxLength: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed.length > maxLength) return undefined;
  return trimmed;
};

interface StructureOptions {
  treadmill?: boolean;
  /** Whether a step can go by this distance where the run is. By default any can. */
  allowsMeters?: (meters: number, kind: WorkoutStepKind) => boolean;
  /** Whether a step can ask for 200 m or 400 m track splits. By default true. */
  allowsSplit?: boolean;
}

function parseStep(
  raw: unknown,
  units: UnitPreference,
  kind: WorkoutStepKind,
  { treadmill = false, allowsMeters, allowsSplit = true }: StructureOptions
): WorkoutStep | null {
  if (!isRecord(raw)) return null;
  if (treadmill && (raw.seconds === undefined || raw.meters !== undefined || raw.pace)) return null;
  const step: WorkoutStep = {};
  if (raw.seconds !== undefined) {
    if (raw.meters !== undefined || !inRange(raw.seconds, 5, 6 * 3600)) return null;
    step.durationSeconds = Math.round(raw.seconds);
  } else if (raw.meters !== undefined) {
    if (!inRange(raw.meters, 20, 200_000) || allowsMeters?.(raw.meters, kind) === false) return null;
    step.distanceMeters = Math.round(raw.meters);
  }
  if (raw.speed !== undefined && raw.speed !== '') {
    const [, slow, fast = slow] = /^(\d{1,2}(?:\.\d+)?)(?:\s*[-–]\s*(\d{1,2}(?:\.\d+)?))?(?:\s*(?:mph|km\/h))?$/.exec(String(raw.speed).trim()) ?? [];
    const speeds = [slow, fast].map((speed) => Number(speed) * speedUnitMps(units));
    if (!treadmill || !speeds.every((speed) => inRange(speed, 0.8, 9))) return null;
    step.minSpeedMps = Math.min(...speeds);
    step.maxSpeedMps = Math.max(...speeds);
  }
  if (raw.incline !== undefined) {
    if (!treadmill || !inRange(raw.incline, 0, 40)) return null;
    step.inclinePercent = Math.round(raw.incline * 10) / 10;
  }
  if (raw.pace) {
    const range = parseRange(
      raw.pace,
      new RegExp(`^(\\d{1,2}:[0-5]\\d)\\s*[-–]\\s*(\\d{1,2}:[0-5]\\d)(?:\\s*/\\s*${units})?$`)
    );
    if (!range || raw.hr) return null;
    const speeds = range.map((clock) => unitMeters(units) / clockSeconds(clock));
    if (!speeds.every((speed) => inRange(speed, 0.8, 9))) return null;
    step.minSpeedMps = Math.min(...speeds);
    step.maxSpeedMps = Math.max(...speeds);
  } else if (raw.time) {
    const clock = '\\d{1,2}(?::[0-5]\\d){1,2}';
    const [, fast, slow = fast] = new RegExp(`^(${clock})(?:\\s*[-–]\\s*(${clock}))?$`).exec(String(raw.time).trim()) ?? [];
    if (!fast || !step.distanceMeters || raw.hr) return null;
    // Kept as a speed like a pace is, so the total is the distance over it.
    const speeds = [fast, slow].map((time) => step.distanceMeters! / clockSeconds(time));
    if (!speeds.every((speed) => inRange(speed, 0.8, 9))) return null;
    step.minSpeedMps = Math.min(...speeds);
    step.maxSpeedMps = Math.max(...speeds);
  } else if (raw.hr) {
    const range = parseRange(raw.hr, /^(\d{2,3})\s*[-–]\s*(\d{2,3})(?:\s*bpm)?$/)?.map(Number);
    if (!range?.every((bpm) => inRange(bpm, 60, 230))) return null;
    step.minHeartrate = Math.min(...range);
    step.maxHeartrate = Math.max(...range);
  }
  if (raw.split !== undefined) {
    if (!allowsSplit || !step.distanceMeters || (raw.split !== 200 && raw.split !== 400)) return null;
    // One split as long as the step would only repeat its total.
    if (raw.split < step.distanceMeters) step.splitMeters = raw.split;
  }
  const cue = cleanShortText(raw.cue, MAX_CUE_LENGTH);
  if (cue) step.cue = cue;
  const description = cleanShortText(raw.description, MAX_DESCRIPTION_LENGTH);
  if (description) step.description = description;
  return step;
}

/**
 * Reads the coach's version. Null when there is none, or any part of it doesn't make sense. On a
 * treadmill every step needs a time, none can have a distance, and belt speed takes the place of pace.
 * Elsewhere `allowsMeters` says which distances make sense.
 */
export function parseCoachStructure(
  raw: unknown,
  units: UnitPreference,
  options: StructureOptions = {}
): WorkoutStructure | null {
  if (!isRecord(raw) || !Array.isArray(raw.blocks) || raw.blocks.length === 0) return null;
  const blocks: WorkoutBlock[] = [];
  for (const block of raw.blocks as unknown[]) {
    if (!isRecord(block) || !Array.isArray(block.steps) || block.steps.length === 0) return null;
    const repeat = block.repeat ?? 1;
    if (!inRange(repeat, 1, MAX_STEPS) || !Number.isInteger(repeat)) return null;
    const steps: WorkoutIntervalStep[] = [];
    for (const rawStep of block.steps as unknown[]) {
      const purpose = isRecord(rawStep) ? rawStep.purpose : undefined;
      if (purpose !== 'work' && purpose !== 'recovery') return null;
      const step = parseStep(rawStep, units, purpose, options);
      if (!step) return null;
      steps.push({ purpose, ...step });
    }
    let optional: WorkoutBlock['optional'];
    if (block.optional !== undefined && block.optional !== null) {
      const extra = isRecord(block.optional) ? block.optional : {};
      const condition = cleanShortText(extra.if, MAX_CONDITION_LENGTH);
      // The athlete decides during the rest before it, so there has to be one.
      if (
        !inRange(extra.repeat, 1, MAX_OPTIONAL_REPEATS) ||
        !Number.isInteger(extra.repeat) ||
        !condition ||
        steps.at(-1)?.purpose !== 'recovery'
      ) {
        return null;
      }
      optional = { repeat: extra.repeat, condition };
    }
    const description = cleanShortText(block.description, MAX_DESCRIPTION_LENGTH);
    blocks.push({ repeat, steps, ...(description && { description }), ...(optional && { optional }) });
  }
  const warmup = raw.warmup ? parseStep(raw.warmup, units, 'warmup', options) : undefined;
  const cooldown = raw.cooldown ? parseStep(raw.cooldown, units, 'cooldown', options) : undefined;
  if (warmup === null || cooldown === null) return null;
  const structure = { ...(warmup && { warmup }), blocks, ...(cooldown && { cooldown }) };
  const steps = flattenStructure(structure, { withOptional: true });
  return steps.length <= MAX_STEPS && steps.some((step) => step.kind === 'work') ? structure : null;
}

function formatSpeedRange(step: WorkoutStep, units: UnitPreference, dash: string): string {
  const [slow, fast] = [step.minSpeedMps, step.maxSpeedMps].map((mps) => ((mps ?? 0) / speedUnitMps(units)).toFixed(1));
  return slow === fast ? slow : `${slow}${dash}${fast}`;
}

/** What a distance step should take in all: "3:12–3:17". */
function formatTotalTime(step: WorkoutStep, dash: string): string {
  const [fast, slow] = [step.maxSpeedMps, step.minSpeedMps].map((mps) => formatClock((step.distanceMeters ?? 0) / (mps ?? 1)));
  return fast === slow ? fast : `${fast}${dash}${slow}`;
}

/** A rep with a target, short enough to go by its total time instead of its pace. */
export const isTimedRep = (step: WorkoutStep): boolean =>
  Boolean(
    step.distanceMeters &&
      step.minSpeedMps &&
      step.maxSpeedMps &&
      (step.splitMeters || step.distanceMeters <= LONG_STEP_METERS)
  );

function toCoachStep(
  step: WorkoutStep & { purpose?: 'work' | 'recovery' },
  units: UnitPreference,
  treadmill: boolean
): CoachStep {
  return {
    ...(step.purpose && { purpose: step.purpose }),
    ...(step.durationSeconds && { seconds: step.durationSeconds }),
    ...(step.distanceMeters && { meters: step.distanceMeters }),
    ...(step.minSpeedMps && step.maxSpeedMps
      ? treadmill
        ? { speed: formatSpeedRange(step, units, '-') }
        : step.distanceMeters
          ? { time: formatTotalTime(step, '-') }
          : { pace: `${formatPaceClock(step.maxSpeedMps, units)}-${formatPaceClock(step.minSpeedMps, units)}` }
      : {}),
    ...(step.inclinePercent !== undefined && { incline: step.inclinePercent }),
    ...(step.minHeartrate && step.maxHeartrate ? { hr: `${step.minHeartrate}-${step.maxHeartrate}` } : {}),
    ...(step.splitMeters && { split: step.splitMeters }),
    ...(step.cue && { cue: step.cue }),
    ...(step.description && { description: step.description }),
  };
}

export function toCoachStructure(
  structure: WorkoutStructure,
  units: UnitPreference,
  { treadmill = false }: { treadmill?: boolean } = {}
): CoachStructure {
  return {
    ...(structure.warmup && { warmup: toCoachStep(structure.warmup, units, treadmill) }),
    blocks: structure.blocks.map(({ repeat, description, steps, optional }) => ({
      repeat,
      ...(description && { description }),
      steps: steps.map((step) => toCoachStep(step, units, treadmill)),
      ...(optional && { optional: { repeat: optional.repeat, if: optional.condition } }),
    })),
    ...(structure.cooldown && { cooldown: toCoachStep(structure.cooldown, units, treadmill) }),
  };
}

export const structuresEqual = (a?: WorkoutStructure, b?: WorkoutStructure) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export interface PlannedStep extends WorkoutStep {
  kind: WorkoutStepKind;
  /** Steps that share a row are repeats of one step: `warmup`, `0.1` (block 0, step 1), `cooldown`. */
  row: string;
  /** Which time through which block this is: `0.2` is the third time through block 0. */
  repeat?: string;
  /** Part of a repeat the athlete may add on the day. */
  optional?: true;
}

/** Every step in the order it is run, with repeats written out. Optional repeats are left out unless asked for. */
export function flattenStructure(
  structure: WorkoutStructure,
  { withOptional = false }: { withOptional?: boolean } = {}
): PlannedStep[] {
  return [
    ...(structure.warmup ? [{ ...structure.warmup, kind: 'warmup' as const, row: 'warmup' }] : []),
    ...structure.blocks.flatMap((block, blockIdx) =>
      Array.from({ length: block.repeat + (withOptional ? (block.optional?.repeat ?? 0) : 0) }, (_, repeatIdx) =>
        block.steps.map(({ purpose, ...step }, stepIdx) => ({
          ...step,
          kind: purpose,
          row: `${blockIdx}.${stepIdx}`,
          repeat: `${blockIdx}.${repeatIdx}`,
          ...(repeatIdx >= block.repeat && { optional: true as const }),
        }))
      ).flat()
    ),
    ...(structure.cooldown ? [{ ...structure.cooldown, kind: 'cooldown' as const, row: 'cooldown' }] : []),
  ];
}

/** What a step asks for: "800 m", "1 mi", "90 sec", "15 min", "1:30 min". Empty when open-ended. */
export function formatStepGoal(step: WorkoutStep, units: UnitPreference): string {
  const { durationSeconds, distanceMeters } = step;
  if (durationSeconds) {
    if (durationSeconds < 60 || (durationSeconds < 120 && durationSeconds % 60 !== 0)) {
      return `${durationSeconds} sec`;
    }
    const seconds = durationSeconds % 60;
    const minutes = Math.floor(durationSeconds / 60);
    return seconds ? `${minutes}:${String(seconds).padStart(2, '0')} min` : `${minutes} min`;
  }
  if (!distanceMeters) return '';
  // Track distances and round miles or kilometers read as written, whatever the athlete's units.
  const miles = distanceMeters / METERS_PER_MILE;
  if (miles > 0.95 && Math.abs(miles - Math.round(miles)) * METERS_PER_MILE < 10) return `${Math.round(miles)} mi`;
  if (distanceMeters % 1000 === 0) return `${distanceMeters / 1000} km`;
  if (distanceMeters < 2000) return `${distanceMeters} m`;
  return formatDistanceFromMeters(distanceMeters, units);
}

/**
 * What to aim for in a step: a rep's total time ("3:12–3:17"), a pace range ("6:25–6:35 /mi") for
 * longer or timed steps, or a heart rate range ("150–160 bpm"). On a treadmill, its belt speed,
 * incline and heart rate: "9.2 mph at 1% · 150–160 bpm". A zone without its range goes by its name:
 * "Easy pace". Empty when it has no target.
 */
export function formatStepTarget(
  step: WorkoutStep,
  units: UnitPreference,
  { treadmill = false }: { treadmill?: boolean } = {}
): string {
  const zone = step.targetZone ? targetZoneName(step.targetZone) : '';
  const heartRate = step.minHeartrate && step.maxHeartrate ? `${step.minHeartrate}–${step.maxHeartrate} bpm` : zone;
  if (treadmill) {
    const speed = step.minSpeedMps && step.maxSpeedMps
      ? `${formatSpeedRange(step, units, '–')} ${units === 'mi' ? 'mph' : 'km/h'}`
      : '';
    const { inclinePercent: incline } = step;
    const belt = incline === undefined ? speed : speed ? `${speed} at ${incline}%` : `${incline}% incline`;
    return [belt, heartRate].filter(Boolean).join(' · ');
  }
  if (isTimedRep(step)) return formatTotalTime(step, '–');
  if (step.minSpeedMps && step.maxSpeedMps) {
    const fast = formatPaceClock(step.maxSpeedMps, units);
    const slow = formatPaceClock(step.minSpeedMps, units);
    return `${fast === slow ? fast : `${fast}–${slow}`} /${units}`;
  }
  return heartRate;
}

// ---------------------------------------------------------------------------
// Structured strength workouts (for Apple Watch WorkoutKit)
// ---------------------------------------------------------------------------

export const VALID_STRENGTH_ACTIVITIES: readonly StrengthActivityType[] = [
  'traditional',
  'functional',
  'core',
];

const MAX_STRENGTH_NAME_LENGTH = 60;
const MAX_STRENGTH_TITLE_LENGTH = 60;
const MAX_STRENGTH_REPS_LENGTH = 20;

interface CoachStrengthStep {
  purpose?: 'work' | 'recovery';
  name?: string;
  seconds?: number;
  reps?: string | number;
  description?: string;
}

export interface CoachStrengthStructure {
  title?: string;
  activity?: StrengthActivityType;
  warmup?: CoachStrengthStep;
  blocks: Array<{ repeat: number; description?: string; steps: CoachStrengthStep[] }>;
  cooldown?: CoachStrengthStep;
}

function parseStrengthReps(value: unknown): string | null | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 1 && value <= 999 ? String(value) : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.replace(/\s+/g, ' ').trim();
    return trimmed && trimmed.length <= MAX_STRENGTH_REPS_LENGTH ? trimmed : null;
  }
  return null;
}

function parseStrengthStep(
  raw: unknown,
  { requireName, allowReps }: { requireName: boolean; allowReps: boolean }
): StrengthStep | null {
  if (!isRecord(raw)) return null;
  const step: StrengthStep = {};
  if (raw.name !== undefined && raw.name !== '') {
    const name = cleanShortText(raw.name, MAX_STRENGTH_NAME_LENGTH);
    if (!name) return null;
    step.name = name;
  } else if (requireName) {
    return null;
  }

  const reps = parseStrengthReps(raw.reps);
  if (reps === null) return null;
  if (reps !== undefined) {
    if (!allowReps || raw.seconds !== undefined) return null;
    step.reps = reps;
  }

  if (raw.seconds !== undefined) {
    if (!inRange(raw.seconds, 5, 6 * 3600)) return null;
    step.durationSeconds = Math.round(raw.seconds);
  }

  if (raw.description !== undefined && raw.description !== '') {
    const description = cleanShortText(raw.description, MAX_DESCRIPTION_LENGTH);
    if (!description) return null;
    step.description = description;
  }
  return step;
}

export interface PlannedStrengthStep extends StrengthStep {
  kind: WorkoutStepKind;
  row: string;
  repeat?: string;
}

export function flattenStrengthStructure(structure: StrengthStructure): PlannedStrengthStep[] {
  return [
    ...(structure.warmup ? [{ ...structure.warmup, kind: 'warmup' as const, row: 'warmup' }] : []),
    ...structure.blocks.flatMap((block, blockIdx) =>
      Array.from({ length: block.repeat }, (_, repeatIdx) =>
        block.steps.map(({ purpose, ...step }, stepIdx) => ({
          ...step,
          kind: purpose,
          row: `${blockIdx}.${stepIdx}`,
          repeat: `${blockIdx}.${repeatIdx}`,
        }))
      ).flat()
    ),
    ...(structure.cooldown ? [{ ...structure.cooldown, kind: 'cooldown' as const, row: 'cooldown' }] : []),
  ];
}

/** Reads the coach's strength routine. Null when there is none, or any part doesn't make sense. */
export function parseCoachStrengthStructure(raw: unknown): StrengthStructure | null {
  if (!isRecord(raw) || !Array.isArray(raw.blocks) || raw.blocks.length === 0) return null;

  let title: string | undefined;
  if (raw.title !== undefined && raw.title !== '') {
    title = cleanShortText(raw.title, MAX_STRENGTH_TITLE_LENGTH);
    if (!title) return null;
  }

  let activity: StrengthActivityType | undefined;
  if (raw.activity !== undefined && raw.activity !== '') {
    if (
      typeof raw.activity !== 'string' ||
      !VALID_STRENGTH_ACTIVITIES.includes(raw.activity as StrengthActivityType)
    ) {
      return null;
    }
    activity = raw.activity as StrengthActivityType;
  }

  const blocks: StrengthBlock[] = [];
  for (const block of raw.blocks as unknown[]) {
    if (!isRecord(block) || !Array.isArray(block.steps) || block.steps.length === 0) return null;
    const repeat = block.repeat ?? 1;
    if (!inRange(repeat, 1, MAX_STEPS) || !Number.isInteger(repeat)) return null;
    const steps: StrengthIntervalStep[] = [];
    for (const rawStep of block.steps as unknown[]) {
      const purpose = isRecord(rawStep) ? rawStep.purpose : undefined;
      if (purpose !== 'work' && purpose !== 'recovery') return null;
      const step = parseStrengthStep(rawStep, {
        requireName: purpose === 'work',
        allowReps: purpose === 'work',
      });
      if (!step) return null;
      steps.push({ purpose, ...step });
    }
    const description = cleanShortText(block.description, MAX_DESCRIPTION_LENGTH);
    blocks.push({ repeat, steps, ...(description && { description }) });
  }

  const warmup = raw.warmup
    ? parseStrengthStep(raw.warmup, { requireName: false, allowReps: false })
    : undefined;
  const cooldown = raw.cooldown
    ? parseStrengthStep(raw.cooldown, { requireName: false, allowReps: false })
    : undefined;
  if (warmup === null || cooldown === null) return null;

  const structure: StrengthStructure = {
    ...(title && { title }),
    ...(activity && { activity }),
    ...(warmup && { warmup }),
    blocks,
    ...(cooldown && { cooldown }),
  };
  const steps = flattenStrengthStructure(structure);
  return steps.length <= MAX_STEPS && steps.some((step) => step.kind === 'work') ? structure : null;
}

function toCoachStrengthStep(
  step: StrengthStep & { purpose?: 'work' | 'recovery' }
): CoachStrengthStep {
  return {
    ...(step.purpose && { purpose: step.purpose }),
    ...(step.name && { name: step.name }),
    ...(step.durationSeconds && { seconds: step.durationSeconds }),
    ...(step.reps && { reps: step.reps }),
    ...(step.description && { description: step.description }),
  };
}

export function toCoachStrengthStructure(structure: StrengthStructure): CoachStrengthStructure {
  return {
    ...(structure.title && { title: structure.title }),
    ...(structure.activity && { activity: structure.activity }),
    ...(structure.warmup && { warmup: toCoachStrengthStep(structure.warmup) }),
    blocks: structure.blocks.map(({ repeat, description, steps }) => ({
      repeat,
      ...(description && { description }),
      steps: steps.map((step) => toCoachStrengthStep(step)),
    })),
    ...(structure.cooldown && { cooldown: toCoachStrengthStep(structure.cooldown) }),
  };
}

export const strengthStructuresEqual = (a?: StrengthStructure, b?: StrengthStructure) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
