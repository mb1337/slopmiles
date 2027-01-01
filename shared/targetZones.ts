/**
 * Zones as targets of a step. A workout by itself (saved or shared) has only the zone, so it always means the
 * athlete's own paces and heart rates as they are now. Putting it on a day works those out, and the plan keeps both.
 * Mirrors ios/SlopMilesRun/TargetZone.swift.
 */
import type { FitnessHealth, TargetZone, WorkoutStep, WorkoutStructure } from './types.js';

/**
 * Daniels' training zones, by the share of VO2max and of the maximum heart rate they're run at (Daniels' Running
 * Formula).
 */
const TRAINING_ZONES = {
  E: { label: 'Easy', intensity: [0.59, 0.74], heartRate: [0.65, 0.79] },
  M: { label: 'Marathon', intensity: [0.75, 0.84], heartRate: [0.8, 0.9] },
  T: { label: 'Threshold', intensity: [0.83, 0.88], heartRate: [0.88, 0.92] },
  I: { label: 'Interval', intensity: [0.95, 1], heartRate: [0.98, 1] },
} as const;

type TrainingZone = keyof typeof TRAINING_ZONES;

export const PACE_ZONES = ['paceE', 'paceM', 'paceT', 'paceI'] as const satisfies readonly TargetZone[];
export const TRAINING_HEART_RATE_ZONES = ['hrE', 'hrM', 'hrT', 'hrI'] as const satisfies readonly TargetZone[];
export const NUMBERED_HEART_RATE_ZONES = ['hrZ1', 'hrZ2', 'hrZ3', 'hrZ4', 'hrZ5'] as const satisfies readonly TargetZone[];
const TARGET_ZONES: readonly TargetZone[] = [...PACE_ZONES, ...TRAINING_HEART_RATE_ZONES, ...NUMBERED_HEART_RATE_ZONES];

/** What a range of one's own is a share of, and the percentages that make sense. */
export const PERCENT_LIMITS = {
  vo2max: { min: 30, max: 120 },
  hrmax: { min: 30, max: 100 },
} as const;

export type PercentOf = keyof typeof PERCENT_LIMITS;

/** A range of one's own, to a tenth of a percent, whichever end comes first. Undefined when it's out of range. */
export function percentZone(of: PercentOf, a: number, b: number): TargetZone | undefined {
  const { min, max } = PERCENT_LIMITS[of];
  const [low, high] = [Math.min(a, b), Math.max(a, b)].map((percent) => Math.round(percent * 10) / 10);
  return low >= min && high <= max ? `${of}:${low}-${high}` : undefined;
}

/** The percentages of a range of one's own, or null for any other zone. */
export function percentsOf(zone: string): { of: PercentOf; low: number; high: number } | null {
  const match = /^(vo2max|hrmax):(\d{1,3}(?:\.\d)?)-(\d{1,3}(?:\.\d)?)$/.exec(zone);
  return match && { of: match[1] as PercentOf, low: Number(match[2]), high: Number(match[3]) };
}

/** Undefined for one that this version doesn't know. */
export function parseTargetZone(raw: unknown): TargetZone | undefined {
  const own = typeof raw === 'string' ? percentsOf(raw) : null;
  return own ? percentZone(own.of, own.low, own.high) : TARGET_ZONES.find((zone) => zone === raw);
}

export const isPaceZone = (zone: TargetZone): boolean => zone.startsWith('pace') || zone.startsWith('vo2max');

const trainingZoneOf = (zone: TargetZone) => TRAINING_ZONES[zone.at(-1) as TrainingZone] as
  | (typeof TRAINING_ZONES)[TrainingZone]
  | undefined;

/** The range of a zone as shares of VO2max or of the maximum heart rate. Undefined for zones 1 to 5. */
function sharesOf(zone: TargetZone): readonly [number, number] | undefined {
  const own = percentsOf(zone);
  if (own) return [own.low / 100, own.high / 100];
  return trainingZoneOf(zone)?.[isPaceZone(zone) ? 'intensity' : 'heartRate'];
}

/** "Easy" or "Z2", where it's clear what it's a zone of. */
export const targetZoneLabel = (zone: TargetZone): string => trainingZoneOf(zone)?.label ?? zone.slice(2);

/** "Easy pace", "Easy heart rate", "Z2" or "75–84% VO2max". */
export function targetZoneName(zone: TargetZone): string {
  const own = percentsOf(zone);
  if (own) {
    return `${own.low === own.high ? own.low : `${own.low}–${own.high}`}% ${own.of === 'vo2max' ? 'VO2max' : 'HRmax'}`;
  }
  return `${targetZoneLabel(zone)}${isPaceZone(zone) ? ' pace' : trainingZoneOf(zone) ? ' heart rate' : ''}`;
}

/** What an athlete's zones are worked out from. What is missing isn't known. */
export interface AthleteZones {
  vdot?: number;
  maxHeartRate?: number;
  /** Zones 1 to 5. */
  heartRateZones?: FitnessHealth['zones'];
}

export function athleteZones(
  vdot: number | null | undefined,
  /** From the athlete's profile, which goes before the one estimated from their runs. */
  ownMaxHeartRate: number | null | undefined,
  health: Pick<FitnessHealth, 'zones' | 'zonesSource' | 'maxHeartRate'> | null | undefined
): AthleteZones {
  const maxHeartRate = ownMaxHeartRate ?? health?.maxHeartRate;
  return {
    ...(vdot ? { vdot } : {}),
    ...(maxHeartRate ? { maxHeartRate } : {}),
    // Otherwise they'd go by a guess.
    ...(health && (health.maxHeartRate || health.zonesSource) ? { heartRateZones: health.zones } : {}),
  };
}

export type TargetRange = Pick<WorkoutStep, 'minSpeedMps' | 'maxSpeedMps' | 'minHeartrate' | 'maxHeartrate'>;

/** The speeds or heart rates of a zone, or null when what it goes by isn't known. */
export function targetZoneRange(zone: TargetZone, athlete: AthleteZones): TargetRange | null {
  const shares = sharesOf(zone);
  if (!shares) {
    const numbered = athlete.heartRateZones?.find((entry) => `hrZ${entry.zone}` === zone);
    return numbered && numbered.minBpm <= numbered.maxBpm
      ? { minHeartrate: numbered.minBpm, maxHeartrate: numbered.maxBpm }
      : null;
  }
  if (isPaceZone(zone)) {
    const { vdot } = athlete;
    if (!vdot) return null;
    const speedAt = (share: number) => {
      const vo2 = vdot * share;
      return (-0.007546 * vo2 * vo2 + 5.000663 * vo2 + 29.54) / 60;
    };
    return { minSpeedMps: speedAt(shares[0]), maxSpeedMps: speedAt(shares[1]) };
  }
  const { maxHeartRate } = athlete;
  if (!maxHeartRate) return null;
  const [min, max] = shares.map((share) => Math.round(share * maxHeartRate));
  return { minHeartrate: min, maxHeartrate: max };
}

/** The range that a step has for its zone, if it has one. */
export function zoneRangeOf(step: WorkoutStep): TargetRange | null {
  const { targetZone, minSpeedMps, maxSpeedMps, minHeartrate, maxHeartrate } = step;
  if (!targetZone) return null;
  if (isPaceZone(targetZone)) return minSpeedMps && maxSpeedMps ? { minSpeedMps, maxSpeedMps } : null;
  return minHeartrate && maxHeartrate ? { minHeartrate, maxHeartrate } : null;
}

/** The step with only its zone, which then goes by its name. */
export function withoutZoneRange<Step extends WorkoutStep>(step: Step): Step {
  if (!step.targetZone) return step;
  const next = { ...step };
  if (isPaceZone(step.targetZone)) {
    delete next.minSpeedMps;
    delete next.maxSpeedMps;
  } else {
    delete next.minHeartrate;
    delete next.maxHeartrate;
  }
  return next;
}

function changeSteps(
  structure: WorkoutStructure,
  change: <Step extends WorkoutStep>(step: Step) => Step
): WorkoutStructure {
  return {
    ...structure,
    ...(structure.warmup ? { warmup: change(structure.warmup) } : {}),
    blocks: structure.blocks.map((block) => ({ ...block, steps: block.steps.map(change) })),
    ...(structure.cooldown ? { cooldown: change(structure.cooldown) } : {}),
  };
}

/** The workout as it's saved and shared: a step with a zone goes without the range it was for one athlete at one time. */
export const withoutZoneRanges = <Workout extends { structure?: WorkoutStructure }>(workout: Workout): Workout =>
  workout.structure ? { ...workout, structure: changeSteps(workout.structure, withoutZoneRange) } : workout;

/**
 * The workout with the athlete's own range in each step that has a zone. Steps that have one already keep it unless
 * `renew` is set, and so does a step whose zone can't be worked out.
 */
export function resolveZones<Workout extends { structure?: WorkoutStructure }>(
  workout: Workout,
  /** Asked only when there's a zone. */
  athlete: AthleteZones | (() => AthleteZones),
  { renew = false }: { renew?: boolean } = {}
): Workout {
  if (!workout.structure) return workout;
  return {
    ...workout,
    structure: changeSteps(workout.structure, (step) => {
      if (!step.targetZone || (!renew && zoneRangeOf(step))) return step;
      const range = targetZoneRange(step.targetZone, typeof athlete === 'function' ? athlete() : athlete);
      return range ? { ...step, ...range } : step;
    }),
  };
}
