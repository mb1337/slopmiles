/**
 * Converts SlopMiles planned runs and structured strength workouts into Garmin Connect
 * `workout-service/workout` JSON payloads with deterministic content hashes so repeated syncs
 * only touch workouts that actually changed.
 */
import crypto from 'node:crypto';
import type {
  PlannedWorkout,
  StrengthStep,
  StrengthStructure,
  UnitPreference,
  WorkoutStep,
  WorkoutStructure,
} from '../../shared/types.js';
import { formatDistanceFromMeters, formatPaceClock } from '../../shared/format.js';
import { isRunWorkoutType } from '../../shared/workoutUtils.js';

const METERS_PER_MILE = 1609.344;

const SPORT_RUNNING = { sportTypeId: 1, sportTypeKey: 'running' } as const;
const SPORT_STRENGTH = { sportTypeId: 5, sportTypeKey: 'strength_training' } as const;

const STEP_TYPE = {
  warmup: { stepTypeId: 1, stepTypeKey: 'warmup' },
  cooldown: { stepTypeId: 2, stepTypeKey: 'cooldown' },
  interval: { stepTypeId: 3, stepTypeKey: 'interval' },
  recovery: { stepTypeId: 4, stepTypeKey: 'recovery' },
  rest: { stepTypeId: 5, stepTypeKey: 'rest' },
  repeat: { stepTypeId: 6, stepTypeKey: 'repeat' },
} as const;

const END_CONDITION = {
  lapButton: { conditionTypeId: 1, conditionTypeKey: 'lap.button' },
  time: { conditionTypeId: 2, conditionTypeKey: 'time' },
  distance: { conditionTypeId: 3, conditionTypeKey: 'distance' },
  iterations: { conditionTypeId: 7, conditionTypeKey: 'iterations' },
  reps: { conditionTypeId: 10, conditionTypeKey: 'reps' },
} as const;

const TARGET_TYPE = {
  none: { workoutTargetTypeId: 1, workoutTargetTypeKey: 'no.target' },
  heartRate: { workoutTargetTypeId: 4, workoutTargetTypeKey: 'heart.rate.zone' },
  pace: { workoutTargetTypeId: 6, workoutTargetTypeKey: 'pace.zone' },
} as const;

export interface GarminExecutableStepDTO {
  type: 'ExecutableStepDTO';
  stepOrder: number;
  stepType: { stepTypeId: number; stepTypeKey: string };
  endCondition: { conditionTypeId: number; conditionTypeKey: string };
  endConditionValue?: number;
  targetType: { workoutTargetTypeId: number; workoutTargetTypeKey: string };
  targetValueOne?: number;
  targetValueTwo?: number;
  zoneNumber?: number | null;
  description?: string;
}

export interface GarminRepeatGroupDTO {
  type: 'RepeatGroupDTO';
  stepOrder: number;
  stepType: { stepTypeId: number; stepTypeKey: string };
  numberOfIterations: number;
  endCondition: { conditionTypeId: number; conditionTypeKey: string };
  endConditionValue: number;
  workoutSteps: GarminWorkoutStepDTO[];
  smartRepeat?: boolean;
}

export type GarminWorkoutStepDTO = GarminExecutableStepDTO | GarminRepeatGroupDTO;

export interface GarminWorkoutPayload {
  workoutName: string;
  description?: string;
  sportType: { sportTypeId: number; sportTypeKey: string };
  workoutSegments: Array<{
    segmentOrder: number;
    sportType: { sportTypeId: number; sportTypeKey: string };
    workoutSteps: GarminWorkoutStepDTO[];
  }>;
}

export interface BuiltGarminWorkout {
  key: string;
  reportId: string;
  workoutId: string;
  kind: 'primary' | 'strength_addon';
  plannedDate: string;
  contentHash: string;
  payload: GarminWorkoutPayload;
}

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

function formatBeltSpeed(minMps: number, maxMps: number, units: UnitPreference): string {
  const factor = (units === 'mi' ? METERS_PER_MILE : 1000) / 3600;
  const unitLabel = units === 'mi' ? 'mph' : 'km/h';
  const lo = (minMps / factor).toFixed(1);
  const hi = (maxMps / factor).toFixed(1);
  return lo === hi ? `${lo} ${unitLabel}` : `${lo}–${hi} ${unitLabel}`;
}

function buildRunStep(
  step: WorkoutStep,
  kind: 'warmup' | 'interval' | 'recovery' | 'cooldown',
  orderCounter: { next: number },
  options: { treadmill: boolean; units: UnitPreference }
): GarminExecutableStepDTO {
  const stepOrder = orderCounter.next++;
  const dto: GarminExecutableStepDTO = {
    type: 'ExecutableStepDTO',
    stepOrder,
    stepType: STEP_TYPE[kind],
    endCondition: END_CONDITION.lapButton,
    targetType: TARGET_TYPE.none,
  };

  if (typeof step.durationSeconds === 'number' && step.durationSeconds > 0) {
    dto.endCondition = END_CONDITION.time;
    dto.endConditionValue = Math.round(step.durationSeconds);
  } else if (typeof step.distanceMeters === 'number' && step.distanceMeters > 0) {
    dto.endCondition = END_CONDITION.distance;
    dto.endConditionValue = Math.round(step.distanceMeters);
  }

  const noteParts: string[] = [];
  if (options.treadmill) {
    if (
      typeof step.minSpeedMps === 'number' &&
      typeof step.maxSpeedMps === 'number' &&
      step.minSpeedMps > 0
    ) {
      noteParts.push(`Belt ${formatBeltSpeed(step.minSpeedMps, step.maxSpeedMps, options.units)}`);
    }
    if (typeof step.inclinePercent === 'number') {
      noteParts.push(`${step.inclinePercent}% incline`);
    }
    if (typeof step.minHeartrate === 'number' && typeof step.maxHeartrate === 'number') {
      dto.targetType = TARGET_TYPE.heartRate;
      dto.targetValueOne = Math.round(step.minHeartrate);
      dto.targetValueTwo = Math.round(step.maxHeartrate);
      dto.zoneNumber = null;
    }
  } else if (
    typeof step.minSpeedMps === 'number' &&
    typeof step.maxSpeedMps === 'number' &&
    step.minSpeedMps > 0 &&
    step.maxSpeedMps > 0
  ) {
    dto.targetType = TARGET_TYPE.pace;
    // Garmin pace.zone uses m/s: targetValueOne = slower speed, targetValueTwo = faster speed.
    dto.targetValueOne = Math.round(Math.min(step.minSpeedMps, step.maxSpeedMps) * 1000) / 1000;
    dto.targetValueTwo = Math.round(Math.max(step.minSpeedMps, step.maxSpeedMps) * 1000) / 1000;
    noteParts.push(
      `${formatPaceClock(dto.targetValueTwo, options.units)}–${formatPaceClock(dto.targetValueOne, options.units)}/${options.units}`
    );
  } else if (typeof step.minHeartrate === 'number' && typeof step.maxHeartrate === 'number') {
    dto.targetType = TARGET_TYPE.heartRate;
    dto.targetValueOne = Math.round(step.minHeartrate);
    dto.targetValueTwo = Math.round(step.maxHeartrate);
    dto.zoneNumber = null;
  }

  if (noteParts.length > 0) {
    dto.description = truncate(noteParts.join(' · '), 120);
  }
  return dto;
}

export function buildGarminRunPayload(
  workout: PlannedWorkout,
  units: UnitPreference
): GarminWorkoutPayload {
  const treadmill = workout.treadmill === true;
  const order = { next: 1 };
  const steps: GarminWorkoutStepDTO[] = [];

  if (workout.structure) {
    const s: WorkoutStructure = workout.structure;
    if (s.warmup) {
      steps.push(buildRunStep(s.warmup, 'warmup', order, { treadmill, units }));
    }
    for (const block of s.blocks) {
      const repeat = Math.max(1, Math.round(block.repeat || 1));
      if (repeat > 1) {
        const groupOrder = order.next++;
        const nested = block.steps.map((step) =>
          buildRunStep(step, step.purpose === 'recovery' ? 'recovery' : 'interval', order, {
            treadmill,
            units,
          })
        );
        steps.push({
          type: 'RepeatGroupDTO',
          stepOrder: groupOrder,
          stepType: STEP_TYPE.repeat,
          numberOfIterations: repeat,
          endCondition: END_CONDITION.iterations,
          endConditionValue: repeat,
          workoutSteps: nested,
          smartRepeat: false,
        });
      } else {
        for (const step of block.steps) {
          steps.push(
            buildRunStep(step, step.purpose === 'recovery' ? 'recovery' : 'interval', order, {
              treadmill,
              units,
            })
          );
        }
      }
    }
    if (s.cooldown) {
      steps.push(buildRunStep(s.cooldown, 'cooldown', order, { treadmill, units }));
    }
  } else {
    // Steady run: single step by distance (or duration for treadmill / time-based runs).
    const step: GarminExecutableStepDTO = {
      type: 'ExecutableStepDTO',
      stepOrder: order.next++,
      stepType: STEP_TYPE.interval,
      endCondition: END_CONDITION.lapButton,
      targetType: TARGET_TYPE.none,
    };
    if (!treadmill && workout.targetDistanceKm > 0) {
      step.endCondition = END_CONDITION.distance;
      step.endConditionValue = Math.round(workout.targetDistanceKm * 1000);
    } else if (workout.targetDurationMinutes > 0) {
      step.endCondition = END_CONDITION.time;
      step.endConditionValue = Math.round(workout.targetDurationMinutes * 60);
    }
    const cue = [workout.targetPaceDescription, workout.targetHrZone]
      .filter((v) => v && v.trim() && v.trim() !== '-')
      .join(' · ');
    if (cue) step.description = truncate(cue, 120);
    steps.push(step);
  }

  const descParts = [
    treadmill ? 'Treadmill run' : workout.targetDistanceKm > 0 ? formatDistanceFromMeters(workout.targetDistanceKm * 1000, units) : '',
    workout.targetPaceDescription && workout.targetPaceDescription !== '-' ? workout.targetPaceDescription : '',
    workout.targetHrZone && workout.targetHrZone !== '-' ? workout.targetHrZone : '',
    workout.details,
  ].filter(Boolean);

  return {
    workoutName: truncate(treadmill && !/treadmill/i.test(workout.title) ? `${workout.title} (Treadmill)` : workout.title, 80),
    ...(descParts.length ? { description: truncate(descParts.join(' · '), 500) } : {}),
    sportType: SPORT_RUNNING,
    workoutSegments: [
      {
        segmentOrder: 1,
        sportType: SPORT_RUNNING,
        workoutSteps: steps,
      },
    ],
  };
}

function parseExactReps(reps: string | undefined): number | null {
  if (!reps) return null;
  const match = /^(\d{1,3})$/.exec(reps.trim());
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function buildStrengthStep(
  step: StrengthStep,
  kind: 'warmup' | 'interval' | 'rest' | 'cooldown',
  orderCounter: { next: number }
): GarminExecutableStepDTO {
  const stepOrder = orderCounter.next++;
  const dto: GarminExecutableStepDTO = {
    type: 'ExecutableStepDTO',
    stepOrder,
    stepType: STEP_TYPE[kind],
    endCondition: END_CONDITION.lapButton,
    targetType: TARGET_TYPE.none,
  };

  if (typeof step.durationSeconds === 'number' && step.durationSeconds > 0) {
    dto.endCondition = END_CONDITION.time;
    dto.endConditionValue = Math.round(step.durationSeconds);
  } else {
    const exactReps = parseExactReps(step.reps);
    if (exactReps !== null) {
      dto.endCondition = END_CONDITION.reps;
      dto.endConditionValue = exactReps;
    }
  }

  const label = [step.name?.trim(), step.reps?.trim() ? `${step.reps.trim()} reps` : '']
    .filter(Boolean)
    .join(' · ');
  if (label) {
    dto.description = truncate(label, 120);
  }
  return dto;
}

export function buildGarminStrengthPayload(
  structure: StrengthStructure,
  fallbackTitle: string,
  description?: string
): GarminWorkoutPayload {
  const order = { next: 1 };
  const steps: GarminWorkoutStepDTO[] = [];

  if (structure.warmup) {
    steps.push(buildStrengthStep(structure.warmup, 'warmup', order));
  }
  for (const block of structure.blocks) {
    const repeat = Math.max(1, Math.round(block.repeat || 1));
    if (repeat > 1) {
      const groupOrder = order.next++;
      const nested = block.steps.map((step) =>
        buildStrengthStep(step, step.purpose === 'recovery' ? 'rest' : 'interval', order)
      );
      steps.push({
        type: 'RepeatGroupDTO',
        stepOrder: groupOrder,
        stepType: STEP_TYPE.repeat,
        numberOfIterations: repeat,
        endCondition: END_CONDITION.iterations,
        endConditionValue: repeat,
        workoutSteps: nested,
        smartRepeat: false,
      });
    } else {
      for (const step of block.steps) {
        steps.push(
          buildStrengthStep(step, step.purpose === 'recovery' ? 'rest' : 'interval', order)
        );
      }
    }
  }
  if (structure.cooldown) {
    steps.push(buildStrengthStep(structure.cooldown, 'cooldown', order));
  }

  const title = structure.title?.trim() || fallbackTitle;
  return {
    workoutName: truncate(title, 80),
    ...(description?.trim() ? { description: truncate(description, 500) } : {}),
    sportType: SPORT_STRENGTH,
    workoutSegments: [
      {
        segmentOrder: 1,
        sportType: SPORT_STRENGTH,
        workoutSteps: steps,
      },
    ],
  };
}

function hashWorkout(plannedDate: string, payload: GarminWorkoutPayload): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ plannedDate, payload }))
    .digest('hex')
    .slice(0, 32);
}

/**
 * Builds the 0, 1, or 2 Garmin workouts belonging to a single planned day (primary run/strength,
 * plus any structured strength add-on), skipping workouts already marked completed.
 */
export function buildGarminWorkoutsForDay(options: {
  reportId: string;
  workout: PlannedWorkout;
  units: UnitPreference;
  todayIso: string;
}): BuiltGarminWorkout[] {
  const { reportId, workout, units, todayIso } = options;
  if (!workout.date || workout.date < todayIso) return [];
  const out: BuiltGarminWorkout[] = [];

  // Primary workout
  if (!workout.completed) {
    if (isRunWorkoutType(workout.workoutType)) {
      const payload = buildGarminRunPayload(workout, units);
      out.push({
        key: `${reportId}:${workout.id}:primary`,
        reportId,
        workoutId: workout.id,
        kind: 'primary',
        plannedDate: workout.date,
        contentHash: hashWorkout(workout.date, payload),
        payload,
      });
    } else if (workout.workoutType === 'strength' && workout.strengthStructure) {
      const payload = buildGarminStrengthPayload(
        workout.strengthStructure,
        workout.title,
        workout.details
      );
      out.push({
        key: `${reportId}:${workout.id}:primary`,
        reportId,
        workoutId: workout.id,
        kind: 'primary',
        plannedDate: workout.date,
        contentHash: hashWorkout(workout.date, payload),
        payload,
      });
    }
  }

  // Strength add-on (on a run, cross, or rest day)
  const hasSeparateStrength =
    Boolean(workout.strengthAddon?.trim()) && workout.workoutType !== 'strength';
  if (hasSeparateStrength && workout.strengthStructure && !workout.strengthCompleted) {
    const payload = buildGarminStrengthPayload(
      workout.strengthStructure,
      'Strength',
      workout.strengthAddon
    );
    out.push({
      key: `${reportId}:${workout.id}:strength_addon`,
      reportId,
      workoutId: workout.id,
      kind: 'strength_addon',
      plannedDate: workout.date,
      contentHash: hashWorkout(workout.date, payload),
      payload,
    });
  }

  return out;
}
