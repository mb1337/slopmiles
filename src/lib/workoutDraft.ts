/**
 * How the web edits a workout: as text fields, always with steps, even a steady run, which is one step
 * and nothing else. Mirrors ios/SlopMiles/Features/Workouts/WorkoutEditing.swift.
 */
import { formatClock, formatPaceClock } from '../../shared/format';
import type {
  StrengthActivityType,
  StrengthStep,
  TargetZone,
  UnitPreference,
  WorkoutBlock,
  WorkoutStep,
  WorkoutTemplate,
  WorkoutType,
} from '../../shared/types';
import { formatStepGoal, formatStepTarget } from '../../shared/workoutStructure';
import {
  isPaceZone,
  PERCENT_LIMITS,
  percentsOf,
  percentZone,
  targetZoneRange,
  withoutZoneRange,
  zoneRangeOf,
  type AthleteZones,
  type PercentOf,
  type TargetRange,
} from '../../shared/targetZones';
import { parseWorkoutTemplate, TEMPLATE_LIMITS } from '../../shared/workoutTemplates';
import { estimateTemplateMinutes } from '../../shared/planEditing';
import { formatDistance, formatMinutes, WORKOUT_STYLES } from './format';

const METERS_PER_MILE = 1609.344;
const metersPerUnit = (units: UnitPreference) => (units === 'mi' ? METERS_PER_MILE : 1000);
/** One mph or km/h, in meters per second. */
const beltSpeedUnit = (units: UnitPreference) => metersPerUnit(units) / 3600;

export type StepGoal = 'time' | 'distance' | 'open';
/** `pace` is how fast to run: the total duration of a step that goes by distance, else a pace per mile or km. */
export type StepTarget = 'none' | 'pace' | 'heartRate';

export interface RunStepDraft {
  key: string;
  /** What it was made from. Fields nobody touched keep its exact values, not the rounded ones shown. */
  source: WorkoutStep;
  isRecovery: boolean;
  goal: StepGoal;
  /** "10:00" */
  time: string;
  distance: string;
  distanceUnit: 'm' | UnitPreference;
  target: StepTarget;
  low: string;
  high: string;
  /**
   * Goes before `low` and `high`. `range` is what the plan has for it, which stays as it is; without one it's what the
   * athlete's zone is now.
   */
  zone: { id: TargetZone; range?: TargetRange } | null;
  /** The fields for a range of one's own in percent. `zone` is what they say, or null while they don't make sense. */
  percent: { low: string; high: string } | null;
  speed: string;
  incline: string;
  cue: string;
}

export interface StrengthStepDraft {
  key: string;
  isRest: boolean;
  name: string;
  goesByTime: boolean;
  reps: string;
  seconds: string;
  description: string;
}

export interface BlockDraft<Step> {
  key: string;
  repeat: number;
  steps: Step[];
  optional?: WorkoutBlock['optional'];
}

export interface StepsDraft<Step> {
  warmup: Step | null;
  blocks: BlockDraft<Step>[];
  cooldown: Step | null;
}

export interface WorkoutDraft {
  title: string;
  workoutType: WorkoutType;
  place: 'anywhere' | 'treadmill' | 'track' | (string & {});
  run: StepsDraft<RunStepDraft>;
  strength: StepsDraft<StrengthStepDraft>;
  activity: StrengthActivityType;
  targetHrZone?: string;
}

export class DraftError extends Error {}

let lastKey = 0;
const newKey = () => `step-${++lastKey}`;

const trimNumber = (value: number, digits: number) => String(Number(value.toFixed(digits)));
const clock = (seconds: number) =>
  `${Math.floor(Math.round(seconds) / 60)}:${String(Math.round(seconds) % 60).padStart(2, '0')}`;

export function runStepDraft(
  step: WorkoutStep & { purpose?: 'work' | 'recovery' },
  units: UnitPreference,
  treadmill: boolean
): RunStepDraft {
  const { durationSeconds, distanceMeters, minSpeedMps, maxSpeedMps, minHeartrate, maxHeartrate } = step;
  const inMeters =
    distanceMeters !== undefined && distanceMeters < 1609 && (distanceMeters < 1000 || units === 'mi');
  const speeds =
    treadmill && minSpeedMps && maxSpeedMps
      ? [...new Set([minSpeedMps, maxSpeedMps].map((mps) => (mps / beltSpeedUnit(units)).toFixed(1)))]
      : [];
  const { targetZone } = step;
  const range = zoneRangeOf(step);
  const percents = targetZone ? percentsOf(targetZone) : null;
  const hasPace = !treadmill && Boolean(minSpeedMps && maxSpeedMps) && !targetZone;
  const hasHeartRate = Boolean(minHeartrate && maxHeartrate) && !targetZone;
  const isPaceTarget = targetZone ? isPaceZone(targetZone) : hasPace;
  const isHeartRateTarget = targetZone ? !isPaceZone(targetZone) : hasHeartRate;
  const paceText = (mps: number) =>
    distanceMeters && !durationSeconds ? formatClock(distanceMeters / mps) : formatPaceClock(mps, units);
  return {
    key: newKey(),
    source: step,
    isRecovery: step.purpose === 'recovery',
    goal: durationSeconds ? 'time' : distanceMeters ? 'distance' : 'open',
    time: durationSeconds ? clock(durationSeconds) : '',
    distance: distanceMeters
      ? trimNumber(inMeters ? distanceMeters : distanceMeters / metersPerUnit(units), inMeters ? 0 : 2)
      : '',
    distanceUnit: inMeters ? 'm' : units,
    target: treadmill ? 'none' : isHeartRateTarget ? 'heartRate' : isPaceTarget ? 'pace' : 'none',
    low: hasHeartRate
      ? String(Math.round(minHeartrate!))
      : hasPace
        ? paceText(maxSpeedMps!)
        : '',
    high: hasHeartRate
      ? String(Math.round(maxHeartrate!))
      : hasPace
        ? paceText(minSpeedMps!)
        : '',
    zone: targetZone ? { id: targetZone, ...(range ? { range } : {}) } : null,
    percent: percents && { low: String(percents.low), high: String(percents.high) },
    speed: speeds.join('-'),
    incline: step.inclinePercent === undefined ? '' : trimNumber(step.inclinePercent, 1),
    cue: step.cue ?? '',
  };
}

/**
 * The two ends of a step's target as shown: what was typed, or its zone. Empty when the zone isn't known, or while the
 * distance is, as it is halfway through typing another.
 */
export function shownTarget(
  step: RunStepDraft,
  athlete: AthleteZones,
  units: UnitPreference
): Pick<RunStepDraft, 'low' | 'high'> {
  if (!step.zone) return { low: step.low, high: step.high };
  const range = step.zone.range ?? targetZoneRange(step.zone.id, athlete);
  const { minSpeedMps, maxSpeedMps, minHeartrate, maxHeartrate } = range ?? {};
  if (minHeartrate && maxHeartrate) {
    return { low: String(Math.round(minHeartrate)), high: String(Math.round(maxHeartrate)) };
  }
  if (!minSpeedMps || !maxSpeedMps) return { low: '', high: '' };
  const meters = stepMeters(step, units);
  const show = (mps: number) =>
    step.goal !== 'distance' ? formatPaceClock(mps, units) : meters ? formatClock(meters / mps) : '';
  return { low: show(maxSpeedMps), high: show(minSpeedMps) };
}

/** A step after typing in the percentages of its target. One alone stands for both ends. */
export function withPercent(of: PercentOf, percent: NonNullable<RunStepDraft['percent']>): Partial<RunStepDraft> {
  const filled = [percent.low, percent.high].filter((text) => text.trim()).map(parseNumber);
  const [low, high = low] = filled;
  const id = typeof low === 'number' && typeof high === 'number' ? percentZone(of, low, high) : undefined;
  return { low: '', high: '', percent, zone: id ? { id } : null };
}

export function strengthStepDraft(step: StrengthStep & { purpose?: 'work' | 'recovery' }): StrengthStepDraft {
  return {
    key: newKey(),
    isRest: step.purpose === 'recovery',
    name: step.name ?? '',
    goesByTime: Boolean(step.durationSeconds),
    reps: step.reps ?? '',
    seconds: step.durationSeconds ? String(Math.round(step.durationSeconds)) : '',
    description: step.description ?? '',
  };
}

type Purposed<Step> = Step & { purpose: 'work' | 'recovery' };
const work = <Step extends object>(step: Step) => ({ purpose: 'work' as const, ...step });
const recovery = <Step extends object>(step: Step) => ({ purpose: 'recovery' as const, ...step });

/** What a run of this kind usually looks like, to start from. */
function defaultRun(type: WorkoutType, treadmill: boolean) {
  const block = (repeat: number, ...steps: Purposed<WorkoutStep>[]) => ({ repeat, steps });
  const easy = { durationSeconds: 600 };
  switch (type) {
    case 'tempo':
      return { warmup: easy, blocks: [block(1, work({ durationSeconds: 1200 }))], cooldown: easy };
    case 'intervals':
      return {
        warmup: easy,
        blocks: [
          block(
            6,
            work(treadmill ? { durationSeconds: 180 } : { distanceMeters: 800, splitMeters: 400 as const }),
            recovery({ durationSeconds: 120 })
          ),
        ],
        cooldown: easy,
      };
    case 'hills':
      return {
        warmup: easy,
        blocks: [block(8, work({ durationSeconds: 45 }), recovery({ durationSeconds: 90 }))],
        cooldown: easy,
      };
    case 'long':
      return { blocks: [block(1, work({ durationSeconds: 75 * 60 }))] };
    case 'race':
      if (!treadmill) return { blocks: [block(1, work({ distanceMeters: 5000 }))] };
      break;
  }
  return { blocks: [block(1, work({ durationSeconds: 1800 }))] };
}

function toStepsDraft<Raw, Step>(
  raw: { warmup?: Raw; blocks: { repeat: number; steps: Raw[]; optional?: WorkoutBlock['optional'] }[]; cooldown?: Raw },
  toDraft: (step: Raw) => Step
): StepsDraft<Step> {
  return {
    warmup: raw.warmup ? toDraft(raw.warmup) : null,
    blocks: raw.blocks.map((block) => ({
      key: newKey(),
      repeat: block.repeat,
      steps: block.steps.map(toDraft),
      ...(block.optional ? { optional: block.optional } : {}),
    })),
    cooldown: raw.cooldown ? toDraft(raw.cooldown) : null,
  };
}

export const defaultRunSteps = (type: WorkoutType, treadmill: boolean, units: UnitPreference) =>
  toStepsDraft<WorkoutStep & { purpose?: 'work' | 'recovery' }, RunStepDraft>(defaultRun(type, treadmill), (step) =>
    runStepDraft(step, units, treadmill)
  );

const defaultStrengthSteps = () =>
  toStepsDraft<StrengthStep & { purpose?: 'work' | 'recovery' }, StrengthStepDraft>(
    { blocks: [{ repeat: 3, steps: [work({ name: 'Squat', reps: '10' }), recovery({ durationSeconds: 60 })] }] },
    strengthStepDraft
  );

export function newWorkout(workoutType: WorkoutType, units: UnitPreference): WorkoutDraft {
  return {
    title: '',
    workoutType,
    place: 'anywhere',
    run: defaultRunSteps(workoutType, false, units),
    strength: defaultStrengthSteps(),
    activity: 'functional',
  };
}

export function toDraft(workout: WorkoutTemplate, units: UnitPreference): WorkoutDraft {
  const draft: WorkoutDraft = {
    ...newWorkout(workout.workoutType, units),
    title: workout.title,
    place: workout.treadmill ? 'treadmill' : workout.track ? 'track' : (workout.courseId ?? 'anywhere'),
    ...(workout.targetHrZone ? { targetHrZone: workout.targetHrZone } : {}),
  };
  const treadmill = workout.treadmill === true;
  if (workout.strengthStructure) {
    draft.strength = toStepsDraft(workout.strengthStructure, strengthStepDraft);
    draft.activity = workout.strengthStructure.activity ?? 'traditional';
  }
  if (workout.workoutType === 'strength') return draft;
  const feel = workout.targetPaceDescription;
  const steady: WorkoutStep = {
    ...(workout.targetDurationMinutes
      ? { durationSeconds: workout.targetDurationMinutes * 60 }
      : workout.targetDistanceKm
        ? { distanceMeters: workout.targetDistanceKm * 1000 }
        : {}),
    ...(feel && feel.length <= TEMPLATE_LIMITS.cue ? { cue: feel } : {}),
  };
  draft.run = toStepsDraft<WorkoutStep & { purpose?: 'work' | 'recovery' }, RunStepDraft>(
    workout.structure ?? { blocks: [{ repeat: 1, steps: [work(steady)] }] },
    (step) => runStepDraft(step, units, treadmill)
  );
  return draft;
}

/** "8:15", or whole minutes, as seconds. */
function parseClock(text: string): number | null {
  const match = /^\s*(\d{1,3})(?::([0-5]\d))?\s*$/.exec(text);
  if (!match) return null;
  const total = Number(match[1]) * 60 + Number(match[2] ?? 0);
  return total > 0 ? total : null;
}

/** "3:15", "105:00" or "1:45:00" as seconds. Not bare numbers: "45" for 200 m would be meant as seconds. */
function parseDuration(text: string): number | null {
  const match = /^\s*(?:(\d{1,2}):([0-5]\d)|(\d{1,3})):([0-5]\d)\s*$/.exec(text);
  if (!match) return null;
  const total = Number(match[1] ?? 0) * 3600 + Number(match[2] ?? match[3]) * 60 + Number(match[4]);
  return total > 0 ? total : null;
}

function parseNumber(text: string): number | null {
  const value = Number(text.trim().replace(',', '.'));
  return text.trim() && Number.isFinite(value) && value >= 0 ? value : null;
}

const stepMeters = (step: RunStepDraft, units: UnitPreference) =>
  (parseNumber(step.distance) ?? 0) * (step.distanceUnit === 'm' ? 1 : metersPerUnit(units));

/** Both ends of a range, where one alone stands for both. */
function parseRange(texts: string[], parse: (text: string) => number | null, hint: string): [number, number] {
  const filled = texts.filter((text) => text.trim());
  const values = filled.map(parse);
  if (values.length === 0 || values.some((value) => value === null)) throw new DraftError(hint);
  return [Math.min(...(values as number[])), Math.max(...(values as number[]))];
}

function fromRunStep(step: RunStepDraft, units: UnitPreference, treadmill: boolean): WorkoutStep {
  const { source } = step;
  const shown = runStepDraft(source, units, treadmill);
  const isUntouched = (...fields: (keyof RunStepDraft)[]) => fields.every((field) => step[field] === shown[field]);
  const result: WorkoutStep = {};

  if (step.goal === 'time') {
    const seconds = isUntouched('goal', 'time') ? source.durationSeconds : parseClock(step.time);
    if (!seconds) throw new DraftError('Enter how long each step takes, such as 10:00.');
    result.durationSeconds = seconds;
  } else if (step.goal === 'distance') {
    const meters = isUntouched('goal', 'distance', 'distanceUnit') ? source.distanceMeters : stepMeters(step, units);
    if (!meters) throw new DraftError('Enter how far each step goes, such as 800.');
    result.distanceMeters = meters;
    // Splits only make sense on a rep that's longer than one.
    if (source.splitMeters && meters > source.splitMeters && meters <= 3000) result.splitMeters = source.splitMeters;
  }

  if (treadmill) {
    if (step.speed.trim()) {
      const [min, max] = isUntouched('speed')
        ? [source.minSpeedMps!, source.maxSpeedMps!]
        : parseRange(step.speed.split(/[-–]/), parseNumber, 'Enter the speed as on the belt, such as 6.5.').map(
            (value) => value * beltSpeedUnit(units)
          );
      Object.assign(result, { minSpeedMps: min, maxSpeedMps: max });
    }
    if (step.incline.trim()) {
      const incline = parseNumber(step.incline);
      if (incline === null) throw new DraftError('Enter the incline in percent, such as 1.5.');
      result.inclinePercent = incline;
    }
  }
  if (step.percent && !step.zone) {
    const isPace = !treadmill && step.target === 'pace';
    const { min, max } = PERCENT_LIMITS[isPace ? 'vo2max' : 'hrmax'];
    throw new DraftError(`Enter percentages of ${isPace ? 'VO2max' : 'your max heart rate'} from ${min} to ${max}, such as 75.`);
  }
  if (step.zone) {
    // Only the zone, unless the plan already has a range for it.
    Object.assign(result, step.zone.range, { targetZone: step.zone.id });
  } else if (!treadmill && step.target === 'pace') {
    const meters = result.distanceMeters;
    // A duration says something else once the distance has changed.
    if (!source.targetZone && isUntouched('goal', 'target', 'low', 'high') && (!meters || meters === source.distanceMeters)) {
      Object.assign(result, { minSpeedMps: source.minSpeedMps, maxSpeedMps: source.maxSpeedMps });
    } else if (meters) {
      const [fast, slow] = parseRange(
        [step.low, step.high],
        parseDuration,
        'Enter how long the distance should take, such as 3:15.'
      );
      const { min, max } = TEMPLATE_LIMITS.speedMps;
      if (meters / slow < min || meters / fast > max) {
        throw new DraftError('A target duration is too short or too long for its distance.');
      }
      Object.assign(result, { minSpeedMps: meters / slow, maxSpeedMps: meters / fast });
    } else {
      const [fast, slow] = parseRange(
        [step.low, step.high],
        parseClock,
        'Enter a pace as minutes and seconds, such as 8:15.'
      );
      Object.assign(result, { minSpeedMps: metersPerUnit(units) / slow, maxSpeedMps: metersPerUnit(units) / fast });
    }
  } else if ((!treadmill && step.target === 'heartRate') || (treadmill && (step.low.trim() || step.high.trim()))) {
    const [low, high] = parseRange(
      [step.low, step.high],
      parseNumber,
      'Enter heart rates in beats per minute, such as 150.'
    );
    Object.assign(result, { minHeartrate: low, maxHeartrate: high });
  }
  if (step.cue.trim()) result.cue = step.cue.trim();
  return result;
}

function fromStrengthStep(step: StrengthStepDraft): StrengthStep {
  const result: StrengthStep = {};
  if (!step.isRest && step.name.trim()) result.name = step.name.trim();
  if (step.isRest || step.goesByTime) {
    const seconds = parseNumber(step.seconds);
    if (step.seconds.trim() && !seconds) throw new DraftError('Enter the time in seconds, such as 60.');
    if (seconds) result.durationSeconds = seconds;
  } else if (step.reps.trim()) {
    result.reps = step.reps.trim();
  }
  if (!step.isRest && step.description.trim()) result.description = step.description.trim();
  return result;
}

function fromStepsDraft<Step, Raw>(steps: StepsDraft<Step>, isRecovery: (step: Step) => boolean, from: (step: Step) => Raw) {
  return {
    ...(steps.warmup ? { warmup: from(steps.warmup) } : {}),
    blocks: steps.blocks.map((block) => ({
      repeat: block.repeat,
      steps: block.steps.map((step) => ({ purpose: isRecovery(step) ? 'recovery' : 'work', ...from(step) })),
      ...(block.optional ? { optional: block.optional } : {}),
    })),
    ...(steps.cooldown ? { cooldown: from(steps.cooldown) } : {}),
  };
}

/** The workout the fields describe. Throws a `DraftError` with a message for the athlete. */
export function fromDraft(draft: WorkoutDraft, units: UnitPreference): WorkoutTemplate {
  const isStrength = draft.workoutType === 'strength';
  const treadmill = !isStrength && draft.place === 'treadmill';
  const raw: Record<string, unknown> = {
    title: draft.title.trim() || automaticTitle(draft, units),
    workoutType: draft.workoutType,
  };
  if (isStrength) {
    raw.strengthStructure = {
      activity: draft.activity,
      ...fromStepsDraft(draft.strength, (step) => step.isRest, fromStrengthStep),
    };
  } else {
    if (treadmill) raw.treadmill = true;
    else if (draft.place === 'track') raw.track = true;
    else if (draft.place !== 'anywhere') raw.courseId = draft.place;
    const structure = fromStepsDraft(draft.run, (step) => step.isRecovery, (step) => fromRunStep(step, units, treadmill));
    const only = onlyStep(draft);
    const step = structure.blocks[0]?.steps[0];
    // One step without a target is a steady run.
    if (only && step && !step.minSpeedMps && !step.minHeartrate && !step.targetZone && step.inclinePercent === undefined) {
      if (step.durationSeconds) raw.targetDurationMinutes = step.durationSeconds / 60;
      if (step.distanceMeters) raw.targetDistanceKm = step.distanceMeters / 1000;
      if (step.cue) raw.targetPaceDescription = step.cue;
      if (draft.targetHrZone) raw.targetHrZone = draft.targetHrZone;
    } else {
      raw.structure = structure;
    }
  }
  const parsed = parseWorkoutTemplate(raw);
  if (!parsed.ok) throw new DraftError(parsed.error);
  return parsed.workout;
}

/** The step of a run that has no other. */
export function onlyStep({ workoutType, run }: WorkoutDraft): RunStepDraft | null {
  const [block] = run.blocks;
  const isOnly =
    workoutType !== 'strength' &&
    !run.warmup &&
    !run.cooldown &&
    run.blocks.length === 1 &&
    block.repeat === 1 &&
    !block.optional &&
    block.steps.length === 1;
  return isOnly ? block.steps[0] : null;
}

const typeName = (type: WorkoutType) =>
  ({ easy: 'Easy Run', recovery: 'Recovery Run', race: 'Race' } as Partial<Record<WorkoutType, string>>)[type] ??
  WORKOUT_STYLES[type].label;

/** "6 × 800 m", "20 min Tempo", "Strength": what it's called until the athlete names it. */
export function automaticTitle(draft: WorkoutDraft, units: UnitPreference): string {
  const name = typeName(draft.workoutType);
  if (draft.workoutType === 'strength') return name;
  const block = draft.run.blocks.find(({ steps }) => steps.some((step) => !step.isRecovery));
  const step = block?.steps.find(({ isRecovery }) => !isRecovery);
  if (!block || !step) return name;
  let goal = '';
  try {
    goal = formatStepGoal(fromRunStep({ ...step, target: 'none', speed: '', low: '', high: '', zone: null, percent: null, incline: '' }, units, false), units);
  } catch {
    // Still being typed.
  }
  if (!goal) return name;
  return block.repeat > 1 ? `${block.repeat} × ${goal}` : `${goal} ${name}`;
}

/** Whether its name says how much there is to do, as it was made from its steps or came with a starter. */
export const isNamedAfterSteps = (draft: WorkoutDraft, units: UnitPreference): boolean =>
  draft.title === automaticTitle(draft, units) ||
  (/\d/.test(draft.title) && STARTER_WORKOUTS.some(({ title }) => title === draft.title));

/** Moves a run on or off the treadmill. The belt goes by time, and has its own targets. */
export function changePlace(draft: WorkoutDraft, place: WorkoutDraft['place'], units: UnitPreference): WorkoutDraft {
  const [was, is] = [draft.place === 'treadmill', place === 'treadmill'];
  if (was === is) return { ...draft, place };
  const change = (step: RunStepDraft): RunStepDraft => {
    const next = { ...step, target: 'none' as const, low: '', high: '', zone: null, percent: null, speed: '', incline: '' };
    if ((!was && step.target === 'heartRate') || (was && (step.zone || step.percent || step.low.trim() || step.high.trim()))) {
      Object.assign(next, { target: is ? 'none' : 'heartRate', low: step.low, high: step.high, zone: step.zone, percent: step.percent });
    }
    if (is && step.goal === 'distance') {
      // At a middling pace, to the half minute.
      Object.assign(next, { goal: 'time', time: clock(Math.max(30, Math.round(stepMeters(step, units) / 3 / 30) * 30)) });
    }
    return next;
  };
  return {
    ...draft,
    place,
    run: {
      warmup: draft.run.warmup && change(draft.run.warmup),
      blocks: draft.run.blocks.map((block) => ({ ...block, steps: block.steps.map(change) })),
      cooldown: draft.run.cooldown && change(draft.run.cooldown),
    },
  };
}

/** Everything about a draft but the keys, to tell whether anything changed. */
export const draftFingerprint = (draft: WorkoutDraft): string =>
  JSON.stringify(draft, (key, value: unknown) => (key === 'key' || key === 'source' ? undefined : value));

/** "About 45 min", "5 mi", "Treadmill", for under a workout's title. */
export function workoutFacts(workout: WorkoutTemplate, units: UnitPreference, courseName?: string): string[] {
  const hasSteps = Boolean(workout.structure || workout.strengthStructure);
  const minutes = estimateTemplateMinutes(workout);
  return [
    !hasSteps && workout.targetDurationMinutes
      ? formatMinutes(workout.targetDurationMinutes)
      : !hasSteps && workout.targetDistanceKm
        ? formatDistance(workout.targetDistanceKm, units)
        : minutes > 0
          ? `About ${formatMinutes(minutes)}`
          : '',
    workout.treadmill ? 'Treadmill' : '',
    workout.track ? 'Track' : '',
    courseName ?? '',
  ].filter(Boolean);
}

type Steps = Pick<WorkoutTemplate, 'structure' | 'strengthStructure' | 'treadmill' | 'targetPaceDescription'>;

/** Each step on a line, with repeats together. */
export function workoutLines(workout: Steps, units: UnitPreference): string[] {
  const { structure, strengthStructure } = workout;
  if (strengthStructure) {
    const describe = (step: StrengthStep) =>
      [step.reps, step.durationSeconds && `${Math.round(step.durationSeconds)} sec`, step.name].filter(Boolean).join(' ');
    const part = (step: StrengthStep | undefined, name: string) =>
      step ? [`${describe(step) || name}${step.name ? '' : ` ${name.toLowerCase()}`}`] : [];
    return [
      ...part(strengthStructure.warmup, 'Warmup'),
      ...strengthStructure.blocks.flatMap(({ repeat, steps }) => {
        const lines = steps.map((step) => describe(step) + (step.purpose === 'recovery' ? (step.durationSeconds ? ' rest' : 'Rest') : ''));
        return repeat > 1 ? [`${repeat} rounds: ${lines.join(', ')}`] : lines;
      }),
      ...part(strengthStructure.cooldown, 'Cooldown'),
    ];
  }
  if (!structure) return workout.targetPaceDescription ? [workout.targetPaceDescription] : [];
  const describe = (step: WorkoutStep, name = '') => {
    const goal = [formatStepGoal(step, units), name].filter(Boolean).join(' ') || 'Open';
    const { distanceMeters, splitMeters } = step;
    const range = zoneRangeOf(step);
    // "Easy pace 8:15–9:00 /mi"
    const target = range
      ? `${formatStepTarget(withoutZoneRange(step), units, workout)} ${formatStepTarget({ distanceMeters, splitMeters, ...range }, units)}`
      : formatStepTarget(step, units, workout);
    return `${goal}${target ? ` at ${target}` : ''}${step.cue ? ` (${step.cue})` : ''}`;
  };
  return [
    ...(structure.warmup ? [describe(structure.warmup, 'warmup')] : []),
    ...structure.blocks.map(
      ({ repeat, steps, optional }) =>
        `${repeat > 1 ? `${repeat} × ` : ''}${steps
          .map((step) => describe(step, step.purpose === 'recovery' ? 'rest' : ''))
          .join(', ')}${optional ? `, ${optional.repeat} more if ${optional.condition}` : ''}`
    ),
    ...(structure.cooldown ? [describe(structure.cooldown, 'cooldown')] : []),
  ];
}

const step = <Step extends object>(fields: Step) => ({ purpose: 'work' as const, ...fields });
const easyTen = { durationSeconds: 600 };

/** Ready to use, or to make one's own. The same ones as in the iPhone app (StarterWorkouts.swift). */
export const STARTER_WORKOUTS: readonly WorkoutTemplate[] = [
  { title: 'Easy Run', workoutType: 'easy', targetDurationMinutes: 30, targetPaceDescription: 'Conversational' },
  {
    title: '20 min Tempo',
    workoutType: 'tempo',
    structure: {
      warmup: easyTen,
      blocks: [{ repeat: 1, steps: [step({ durationSeconds: 1200, cue: 'Comfortably hard' })] }],
      cooldown: easyTen,
    },
  },
  {
    title: '6 × 800 m',
    workoutType: 'intervals',
    structure: {
      warmup: easyTen,
      blocks: [
        {
          repeat: 6,
          steps: [
            step({ distanceMeters: 800, splitMeters: 400 as const, cue: 'Hard but controlled' }),
            { purpose: 'recovery', durationSeconds: 120 },
          ],
        },
      ],
      cooldown: easyTen,
    },
  },
  {
    title: '8 Short Hills',
    workoutType: 'hills',
    structure: {
      warmup: easyTen,
      blocks: [
        {
          repeat: 8,
          steps: [
            step({ durationSeconds: 45, cue: 'Strong uphill' }),
            { purpose: 'recovery', durationSeconds: 90, cue: 'Easy back down' },
          ],
        },
      ],
      cooldown: easyTen,
    },
  },
  {
    title: 'Treadmill 5 × 3 min',
    workoutType: 'intervals',
    treadmill: true,
    structure: {
      warmup: { durationSeconds: 600, inclinePercent: 1 },
      blocks: [
        {
          repeat: 5,
          steps: [
            step({ durationSeconds: 180, inclinePercent: 1, cue: 'Hard but controlled' }),
            { purpose: 'recovery', durationSeconds: 120, inclinePercent: 0 },
          ],
        },
      ],
      cooldown: { durationSeconds: 300, inclinePercent: 0 },
    },
  },
  {
    title: "Runner's Strength",
    workoutType: 'strength',
    strengthStructure: {
      activity: 'functional',
      blocks: [
        {
          repeat: 3,
          steps: [
            step({ name: 'Squat', reps: '12', description: 'Feet shoulder width, chest up. Sit back until your thighs are level.' }),
            step({ name: 'Push-up', reps: '10', description: 'Hands under your shoulders, body in one line. Drop to your knees if you need to.' }),
            step({ name: 'Reverse lunge', reps: '10/leg', description: 'Step back and lower until both knees are bent at right angles, then push through the front heel.' }),
            step({ name: 'Plank', durationSeconds: 40, description: 'Elbows under your shoulders, hips level. Keep breathing.' }),
            { purpose: 'recovery', durationSeconds: 60 },
          ],
        },
      ],
    },
  },
];
