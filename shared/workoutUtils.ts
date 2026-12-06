import type {
  DataSourceMode,
  MatchedSyncedRun,
  PlannedWorkout,
  StravaRun,
  WorkoutType,
} from './types.js';

const EMPTY_STRENGTH_ADDON_RE =
  /^(none|n\/?a|nil|null|[-–—]+|no\s+strength(\s+(add-?on|routine|training|session|work|today))?|none\s*([—–\-:(,].*|\b(today|scheduled|needed|required|planned)\b.*))\.?$/i;

const NON_RUN_WORKOUT_TYPES: ReadonlySet<WorkoutType> = new Set([
  'rest',
  'cross',
  'strength',
]);

const RUNNING_SPORT_TYPES: ReadonlySet<string> = new Set([
  'Run',
  'TrailRun',
  'VirtualRun',
  'TrackRun',
  'Treadmill',
]);

const MIN_MATCH_MOVING_SECONDS = 180; // 3 minutes
const MIN_MATCH_DISTANCE_METERS = 400; // ~0.25 mi

export function normalizeStrengthAddon(value?: string | null): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (EMPTY_STRENGTH_ADDON_RE.test(trimmed)) return '';
  return trimmed;
}

export function isRunWorkoutType(workoutType: WorkoutType): boolean {
  return !NON_RUN_WORKOUT_TYPES.has(workoutType);
}

export function hasSeparateStrengthAddon(
  workout: Pick<PlannedWorkout, 'workoutType' | 'strengthAddon'>
): boolean {
  return workout.workoutType !== 'strength' && Boolean(normalizeStrengthAddon(workout.strengthAddon));
}

export function isStrengthTrainingCompleted(
  workout: Pick<PlannedWorkout, 'workoutType' | 'completed' | 'strengthCompleted'>
): boolean {
  return workout.workoutType === 'strength'
    ? Boolean(workout.completed)
    : Boolean(workout.strengthCompleted);
}

export function isWorkoutFullyComplete(
  workout: Pick<PlannedWorkout, 'workoutType' | 'strengthAddon' | 'completed' | 'strengthCompleted'>
): boolean {
  if (hasSeparateStrengthAddon(workout)) {
    return Boolean(workout.completed) && Boolean(workout.strengthCompleted);
  }
  return Boolean(workout.completed);
}

export function isRunningSportType(sportType?: string | null): boolean {
  if (!sportType) return false;
  const trimmed = sportType.trim();
  if (!trimmed) return false;
  return RUNNING_SPORT_TYPES.has(trimmed) || trimmed.toLowerCase().includes('run');
}

export function isEligibleSyncedRun(run: StravaRun): boolean {
  if (!isRunningSportType(run.sportType)) return false;
  return (
    run.movingTimeSeconds >= MIN_MATCH_MOVING_SECONDS ||
    run.distanceMeters >= MIN_MATCH_DISTANCE_METERS
  );
}

export function getRunLocalDateIso(startDate: string, timezone?: string): string {
  const parsed = new Date(startDate);
  if (Number.isNaN(parsed.getTime())) {
    return /^\d{4}-\d{2}-\d{2}/.test(startDate) ? startDate.slice(0, 10) : '';
  }
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(parsed);
  } catch {
    return parsed.toISOString().slice(0, 10);
  }
}

export function toMatchedSyncedRun(run: StravaRun): MatchedSyncedRun {
  return {
    runId: run.id,
    name: run.name,
    sportType: run.sportType,
    startDate: run.startDate,
    distanceMeters: run.distanceMeters,
    movingTimeSeconds: run.movingTimeSeconds,
    averageSpeedMps: run.averageSpeedMps,
    ...(typeof run.averageHeartrate === 'number'
      ? { averageHeartrate: run.averageHeartrate }
      : {}),
  };
}

function matchedRunsEqual(a?: MatchedSyncedRun, b?: MatchedSyncedRun): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.runId === b.runId &&
    a.name === b.name &&
    a.sportType === b.sportType &&
    a.startDate === b.startDate &&
    Math.abs(a.distanceMeters - b.distanceMeters) < 0.5 &&
    Math.round(a.movingTimeSeconds) === Math.round(b.movingTimeSeconds) &&
    Math.abs(a.averageSpeedMps - b.averageSpeedMps) < 0.001 &&
    Math.round(a.averageHeartrate ?? -1) === Math.round(b.averageHeartrate ?? -1)
  );
}

function pickBestMatchingRun(candidates: StravaRun[], workout: PlannedWorkout): StravaRun {
  if (candidates.length === 1) return candidates[0];

  const targetSec = workout.targetDurationMinutes > 0 ? workout.targetDurationMinutes * 60 : 0;
  const targetMeters = workout.targetDistanceKm > 0 ? workout.targetDistanceKm * 1000 : 0;

  return [...candidates].sort((a, b) => {
    if (targetSec > 0) {
      const diffA = Math.abs(a.movingTimeSeconds - targetSec);
      const diffB = Math.abs(b.movingTimeSeconds - targetSec);
      if (diffA !== diffB) return diffA - diffB;
    } else if (targetMeters > 0) {
      const diffA = Math.abs(a.distanceMeters - targetMeters);
      const diffB = Math.abs(b.distanceMeters - targetMeters);
      if (diffA !== diffB) return diffA - diffB;
    }
    if (b.movingTimeSeconds !== a.movingTimeSeconds) {
      return b.movingTimeSeconds - a.movingTimeSeconds;
    }
    return a.id.localeCompare(b.id);
  })[0];
}

export function matchSyncedRunsToPlan(
  plan: PlannedWorkout[],
  runs: StravaRun[],
  options?: {
    timezone?: string;
    dataSource?: DataSourceMode;
  }
): {
  plan: PlannedWorkout[];
  changed: boolean;
  newlyCompletedCount: number;
} {
  const sourceRuns = options?.dataSource
    ? runs.filter((r) => r.source === options.dataSource)
    : runs;

  if (plan.length === 0 || sourceRuns.length === 0) {
    return { plan, changed: false, newlyCompletedCount: 0 };
  }

  const timezone = options?.timezone;
  const runsById = new Map<string, StravaRun>();
  const eligibleByDate = new Map<string, StravaRun[]>();

  for (const run of sourceRuns) {
    runsById.set(run.id, run);
    if (!isEligibleSyncedRun(run)) continue;
    const dateIso = getRunLocalDateIso(run.startDate, timezone);
    if (!dateIso) continue;
    const list = eligibleByDate.get(dateIso);
    if (list) {
      list.push(run);
    } else {
      eligibleByDate.set(dateIso, [run]);
    }
  }

  let changed = false;
  let newlyCompletedCount = 0;

  const nextPlan = plan.map((workout) => {
    // Only auto-match running workouts; strength, cross, and rest days are always marked manually.
    if (!isRunWorkoutType(workout.workoutType)) {
      return workout;
    }

    const dismissed = new Set(workout.dismissedMatchedRunIds ?? []);
    const dayRuns = eligibleByDate.get(workout.date) ?? [];
    const availableRuns = dayRuns.filter((r) => !dismissed.has(r.id));

    if (workout.matchedRun) {
      const existingInAvailable = availableRuns.find((r) => r.id === workout.matchedRun?.runId);
      if (existingInAvailable) {
        const refreshed = toMatchedSyncedRun(existingInAvailable);
        if (!workout.completed || !matchedRunsEqual(workout.matchedRun, refreshed)) {
          changed = true;
          if (!workout.completed) newlyCompletedCount++;
          return {
            ...workout,
            completed: true,
            completionSource: workout.completionSource ?? 'synced_run',
            matchedRun: refreshed,
          };
        }
        return workout;
      }

      // If the previously matched run is still in the sync payload, we know it was edited/invalidated.
      if (runsById.has(workout.matchedRun.runId)) {
        if (availableRuns.length > 0) {
          const replacement = toMatchedSyncedRun(pickBestMatchingRun(availableRuns, workout));
          changed = true;
          return {
            ...workout,
            completed: true,
            completionSource: workout.completionSource ?? 'synced_run',
            matchedRun: replacement,
          };
        }

        changed = true;
        const { matchedRun: _removedMatch, completionSource: _removedSource, ...rest } = workout;
        if (workout.completionSource === 'synced_run') {
          return {
            ...rest,
            completed: false,
          };
        }
        return {
          ...rest,
          ...(workout.completed ? { completionSource: 'manual' as const } : {}),
        };
      }

      // Previously matched run is simply outside the current sync window — preserve as-is.
      return workout;
    }

    if (availableRuns.length === 0) {
      return workout;
    }

    const best = pickBestMatchingRun(availableRuns, workout);
    const matched = toMatchedSyncedRun(best);
    changed = true;

    if (!workout.completed) {
      newlyCompletedCount++;
      return {
        ...workout,
        completed: true,
        completionSource: 'synced_run' as const,
        matchedRun: matched,
      };
    }

    return {
      ...workout,
      completionSource: workout.completionSource ?? ('manual' as const),
      matchedRun: matched,
    };
  });

  return {
    plan: changed ? nextPlan : plan,
    changed,
    newlyCompletedCount,
  };
}
