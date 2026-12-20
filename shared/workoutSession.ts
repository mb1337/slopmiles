import type { MatchedSyncedRun, PlannedWorkout, SyncedRun } from './types.js';

/**
 * A workout is often recorded as several runs (warmup, race, cooldown). Its session is all of
 * them in the order they were run. The runs stay separate; only the totals are combined.
 */

type RunMetrics = Pick<
  SyncedRun,
  'distanceMeters' | 'movingTimeSeconds' | 'averageSpeedMps' | 'averageHeartrate'
>;

export interface SessionTotals {
  distanceMeters: number;
  movingTimeSeconds: number;
  averageSpeedMps: number;
  /** Weighted by moving time, over the runs that recorded heart rate. */
  averageHeartrate?: number;
}

/** Adds runs up as if they were one recording, ignoring the gaps between them. */
export function combineRuns(runs: readonly RunMetrics[]): SessionTotals {
  // A single run keeps its own recorded averages.
  if (runs.length === 1) {
    const { distanceMeters, movingTimeSeconds, averageSpeedMps, averageHeartrate } = runs[0];
    return {
      distanceMeters,
      movingTimeSeconds,
      averageSpeedMps,
      ...(averageHeartrate !== undefined ? { averageHeartrate } : {}),
    };
  }
  let distanceMeters = 0;
  let movingTimeSeconds = 0;
  let heartbeats = 0;
  let heartrateSeconds = 0;
  for (const run of runs) {
    distanceMeters += run.distanceMeters;
    movingTimeSeconds += run.movingTimeSeconds;
    if (run.averageHeartrate && run.averageHeartrate > 0) {
      heartbeats += run.averageHeartrate * run.movingTimeSeconds;
      heartrateSeconds += run.movingTimeSeconds;
    }
  }
  return {
    distanceMeters,
    movingTimeSeconds,
    averageSpeedMps: movingTimeSeconds > 0 ? distanceMeters / movingTimeSeconds : 0,
    ...(heartrateSeconds > 0 ? { averageHeartrate: heartbeats / heartrateSeconds } : {}),
  };
}

/** The workout's runs in order. Plans saved before `matchedRuns` existed only have `matchedRun`. */
export function getSessionRuns(
  workout: Pick<PlannedWorkout, 'matchedRun' | 'matchedRuns'>
): MatchedSyncedRun[] {
  if (workout.matchedRuns?.length) return workout.matchedRuns;
  return workout.matchedRun ? [workout.matchedRun] : [];
}

/** The one run that stands in for the session in `matchedRun`: the one that covered the most ground. */
export function pickMainRun(runs: readonly MatchedSyncedRun[]): MatchedSyncedRun {
  return runs.reduce((main, run) =>
    run.distanceMeters > main.distanceMeters ||
    (run.distanceMeters === main.distanceMeters && run.movingTimeSeconds > main.movingTimeSeconds)
      ? run
      : main
  );
}

export function compareRunStarts(
  a: Pick<MatchedSyncedRun, 'runId' | 'startDate'>,
  b: Pick<MatchedSyncedRun, 'runId' | 'startDate'>
): number {
  return Date.parse(a.startDate) - Date.parse(b.startDate) || a.runId.localeCompare(b.runId);
}

/** Two recordings that overlap in time are the same run, for example from two apps writing to Apple Health. */
export function runsOverlap(a: MatchedSyncedRun, b: MatchedSyncedRun): boolean {
  const aStart = Date.parse(a.startDate);
  const bStart = Date.parse(b.startDate);
  return (
    aStart < bStart + b.movingTimeSeconds * 1000 && bStart < aStart + a.movingTimeSeconds * 1000
  );
}

/** How far a group of runs is from the workout's target, relative to that target. */
function targetMiss(workout: PlannedWorkout, runs: readonly MatchedSyncedRun[]): number {
  if (runs.length === 0) return 0;
  const { movingTimeSeconds, distanceMeters } = combineRuns(runs);
  if (workout.targetDurationMinutes > 0) {
    return Math.abs(movingTimeSeconds / 60 / workout.targetDurationMinutes - 1);
  }
  if (workout.targetDistanceKm > 0) {
    return Math.abs(distanceMeters / 1000 / workout.targetDistanceKm - 1);
  }
  return 0;
}

/**
 * Shares one day's runs out between that day's workouts. Both keep their order, so the morning
 * workout gets the earlier runs, and the cuts fall where the totals come closest to the targets.
 * Every workout gets a run while there are enough. Returns one group of runs per workout.
 */
export function splitRunsBetweenWorkouts(
  workouts: readonly PlannedWorkout[],
  runs: readonly MatchedSyncedRun[]
): MatchedSyncedRun[][] {
  if (workouts.length === 1) return [[...runs]];

  // Plan order, unless every workout has a set time.
  const order = workouts.map((_, idx) => idx);
  if (workouts.every((workout) => workout.scheduledTime)) {
    order.sort((a, b) => workouts[a].scheduledTime!.localeCompare(workouts[b].scheduledTime!));
  }

  const split = (from: number, position: number): { miss: number; groups: MatchedSyncedRun[][] } => {
    const runsLeft = runs.length - from;
    const workoutsLeft = order.length - position;
    if (workoutsLeft === 0) return { miss: 0, groups: [] };
    const scarce = runsLeft < workoutsLeft;
    const most = scarce ? Math.min(1, runsLeft) : runsLeft - (workoutsLeft - 1);
    const least = scarce ? 0 : workoutsLeft === 1 ? runsLeft : 1;

    let best: { miss: number; groups: MatchedSyncedRun[][] } | undefined;
    for (let count = most; count >= least; count--) {
      const group = runs.slice(from, from + count);
      const rest = split(from + count, position + 1);
      const miss = targetMiss(workouts[order[position]], group) + rest.miss;
      if (!best || miss < best.miss) best = { miss, groups: [group, ...rest.groups] };
    }
    return best!;
  };

  const { groups } = split(0, 0);
  const byWorkout: MatchedSyncedRun[][] = workouts.map(() => []);
  order.forEach((workoutIdx, position) => {
    byWorkout[workoutIdx] = groups[position];
  });
  return byWorkout;
}
