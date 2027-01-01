/**
 * Compares a structured workout with its session piece by piece: finds which stretch of the
 * day's recordings was the warmup, each rep, each recovery and the cooldown.
 *
 * The planned steps are laid over the session in order, choosing the cut points that fit best.
 * A cut costs nothing where a recording ended, the watch changed step or the athlete pressed the
 * lap button, so those win whenever they make sense. Without them, the cuts fall where pace changes.
 */
import { allWorkouts } from '../../shared/doubles.js';
import type { DataSourceMode, HealthSeries, HealthWorkoutUpload, PlannedWorkout, SyncedRun, UnitPreference, WorkoutStructure } from '../../shared/types.js';
import { formatDuration, formatPace } from '../../shared/format.js';
import {
  slowestPiece,
  type SessionPiece,
  type StepComparison,
  type WorkoutComparison,
} from '../../shared/workoutComparison.js';
import { isTreadmillRun } from '../../shared/runCorrections.js';
import { getSessionRuns } from '../../shared/workoutSession.js';
import { isPartSkipped } from '../../shared/workoutUtils.js';
import {
  flattenStructure,
  formatStepGoal,
  formatStepTarget,
  isTimedRep,
  type PlannedStep,
} from '../../shared/workoutStructure.js';
import { adHocPlannedWorkout } from '../../shared/workoutTemplates.js';
import { isHealthDataSource } from '../../shared/dataSources.js';
import { getSyncedRunById, listHealthWorkouts } from '../db.js';
import {
  distanceSeries,
  interpolateAt,
  lapWindows,
  meanOver,
  pausedIntervals,
  pausedSecondsBetween,
  sortedSeries,
} from './healthAnalytics.js';

const GRID_SECONDS = 5;
const COMPLETE_SHARE = 0.8;

/** A place the session could be cut, with running totals up to it. */
interface CutPoint {
  seconds: number;
  meters: number;
  heartbeats: number;
  heartSeconds: number;
  /** Squared speed times seconds, for how uneven the pace between two points was. */
  energy: number;
  /** Why a cut here is likely: a recording's edge, or the athlete's or watch's own mark. */
  mark?: 'recording' | 'lap';
  /** Marks before this point, so a stretch can tell how many it runs through. */
  recordingsBefore: number;
  lapsBefore: number;
  /** The recording has its own laps or steps, so other cuts in it are unlikely. */
  hasLaps: boolean;
}

const isAutoDistance = (meters: number) =>
  Math.abs(meters - 1000) < 50 || Math.abs(meters - 1609.344) < 80;

/** Offsets where the athlete or the watch's workout moved on, leaving out automatic mile and km laps. */
function deliberateMarks(workout: HealthWorkoutUpload, elapsedSeconds: number): number[] {
  const windows = lapWindows(workout, elapsedSeconds);
  if (windows.length < 2) return [];
  if (windows[0].kind !== 'activity') {
    if (windows.some((window) => window.unit)) return [];
    const dist = distanceSeries(workout);
    const full = windows.slice(0, -1);
    const auto = full.filter(({ from, to }) =>
      isAutoDistance((interpolateAt(dist, to) ?? 0) - (interpolateAt(dist, from) ?? 0))
    );
    if (auto.length * 2 > full.length) return [];
  }
  return windows.flatMap(({ from, to }) => [from, to]);
}

/** Distance over time. Some apps, such as Runna, only give the distance of each step. */
function distanceOf(workout: HealthWorkoutUpload): HealthSeries {
  const recorded = distanceSeries(workout);
  const steps = (workout.activities ?? []).toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start));
  if (recorded.length >= 2 || steps.length < 2 || !steps.every((step) => step.distanceMeters !== undefined)) {
    return recorded;
  }
  const startMs = Date.parse(workout.startDate);
  let meters = 0;
  return [
    [0, 0],
    ...steps.map((step, i): [number, number] => {
      meters += step.distanceMeters ?? 0;
      return [(Date.parse(steps[i + 1]?.start ?? workout.endDate) - startMs) / 1000, meters];
    }),
  ];
}

interface Sample {
  seconds: number;
  meters: number;
  heartrate?: number;
  lap: boolean;
}

/** A run cut into short samples: every few seconds from Apple Health, else its splits. */
function sampleRun(run: SyncedRun, workout: HealthWorkoutUpload | undefined): { samples: Sample[]; hasLaps: boolean } {
  const samples: Sample[] = [];
  let hasLaps = false;
  const dist = workout ? distanceOf(workout) : [];
  if (workout && dist.length >= 2) {
    const elapsed = (Date.parse(workout.endDate) - Date.parse(workout.startDate)) / 1000;
    const pauses = pausedIntervals(workout);
    const hr = sortedSeries(workout.series?.heartRate);
    const marks = new Set(deliberateMarks(workout, elapsed).filter((t) => t > 0 && t < elapsed));
    hasLaps = marks.size > 0;
    const times = [...marks, elapsed];
    for (let t = GRID_SECONDS; t < elapsed; t += GRID_SECONDS) times.push(t);
    times.sort((a, b) => a - b);
    let from = 0;
    for (const to of times) {
      if (to > from) {
        samples.push({
          seconds: to - from - pausedSecondsBetween(pauses, from, to),
          meters: Math.max(0, (interpolateAt(dist, to) ?? 0) - (interpolateAt(dist, from) ?? 0)),
          heartrate: hr.length ? meanOver(hr, from, to) : undefined,
          lap: false,
        });
        from = to;
      }
      if (marks.has(to) && samples.length > 0) samples[samples.length - 1].lap = true;
    }
  } else {
    for (const split of run.splits ?? []) {
      samples.push({
        seconds: split.distanceMeters / split.averageSpeedMps || split.elapsedSeconds,
        meters: split.distanceMeters,
        heartrate: split.averageHeartrate ?? run.averageHeartrate,
        lap: false,
      });
    }
  }
  const seconds = samples.reduce((sum, sample) => sum + sample.seconds, 0);
  const meters = samples.reduce((sum, sample) => sum + sample.meters, 0);
  if (!(seconds > 0) || !(meters > 0)) {
    return {
      samples: [
        { seconds: run.movingTimeSeconds, meters: run.distanceMeters, heartrate: run.averageHeartrate, lap: false },
      ],
      hasLaps: false,
    };
  }
  // The run's own totals win: they carry the athlete's corrections.
  for (const sample of samples) {
    sample.seconds *= run.movingTimeSeconds / seconds;
    sample.meters *= run.distanceMeters / meters;
  }
  return { samples, hasLaps };
}

function cutPoints(runs: SyncedRun[], workouts: ReadonlyMap<string, HealthWorkoutUpload>): CutPoint[] {
  const points: CutPoint[] = [];
  let total = { seconds: 0, meters: 0, heartbeats: 0, heartSeconds: 0, energy: 0, recordingsBefore: 0, lapsBefore: 0 };
  runs.forEach((run, runIdx) => {
    const { samples, hasLaps } = sampleRun(run, workouts.get(run.id));
    if (runIdx === 0) points.push({ ...total, mark: 'recording', hasLaps });
    samples.forEach((sample, idx) => {
      const last = points[points.length - 1];
      total = {
        seconds: total.seconds + sample.seconds,
        meters: total.meters + sample.meters,
        heartbeats: total.heartbeats + (sample.heartrate ?? 0) * sample.seconds,
        heartSeconds: total.heartSeconds + (sample.heartrate ? sample.seconds : 0),
        energy: total.energy + (sample.seconds > 0 ? sample.meters ** 2 / sample.seconds : 0),
        recordingsBefore: total.recordingsBefore + (last.mark === 'recording' ? 1 : 0),
        lapsBefore: total.lapsBefore + (last.mark === 'lap' ? 1 : 0),
      };
      const mark = idx === samples.length - 1 ? 'recording' : sample.lap ? 'lap' : undefined;
      points.push({ ...total, mark, hasLaps });
    });
  });
  return points;
}

/** How far a stretch may be from its goal, as a share of it, before it starts to count against the fit. */
const GOAL_TOLERANCE = { warmup: 0.35, work: 0.1, recovery: 0.3, cooldown: 0.5 };
const SKIP_COST = { warmup: 8, work: 10, recovery: 5, cooldown: 4 };

function stretchCost(a: CutPoint, b: CutPoint, step: PlannedStep, sessionSpeed: number): number {
  const seconds = b.seconds - a.seconds;
  const meters = b.meters - a.meters;
  if (seconds < 5) return Infinity;
  const actual = step.durationSeconds ? seconds : meters;
  const goal = step.durationSeconds ?? step.distanceMeters;
  let cost = 0;
  if (goal) {
    // Watch warm-ups wait for the athlete to start the first rep, so running over the planned time is normal.
    const maxMultiple = step.kind === 'warmup' && b.mark ? 6 : 3;
    if (actual < goal * 0.3 || actual > goal * maxMultiple) return Infinity;
    const tolerance = step.kind === 'warmup' && actual > goal && b.mark ? 0.9 : GOAL_TOLERANCE[step.kind];
    cost += Math.min(30, (Math.log(actual / goal) / tolerance) ** 2);
  }

  // One step is run at one pace, so a stretch that mixes paces probably covers two of them.
  const speed = meters / seconds;
  const unevenness = Math.max(0, b.energy - a.energy - meters * speed);
  const trusted = a.hasLaps && b.hasLaps ? 0.3 : 1;
  cost += (trusted * unevenness) / ((0.12 * sessionSpeed) ** 2 * 120);

  const faster = Math.log(Math.max(speed, 0.1) / sessionSpeed);
  if (step.kind === 'work') {
    const tooSlow = step.minSpeedMps ? Math.log(step.minSpeedMps / Math.max(speed, 0.1)) : -faster;
    cost += trusted * Math.min(8, (Math.max(0, tooSlow) / 0.1) ** 2);
  } else if (step.kind === 'recovery') {
    cost += trusted * Math.min(8, (Math.max(0, faster) / 0.1) ** 2);
  }

  const laps = b.lapsBefore - a.lapsBefore - (a.mark === 'lap' ? 1 : 0);
  const recordings = b.recordingsBefore - a.recordingsBefore - (a.mark === 'recording' ? 1 : 0);
  return cost + laps * 1.5 + recordings * 4;
}

// Two unmarked cuts have to stay cheaper than DROP_REPEAT_COST, or a rep with missed lap presses is
// left out instead of found by its pace.
const cutCost = (point: CutPoint) => (point.mark ? 0 : point.hasLaps ? 3 : 0.3);

interface Placed {
  step: PlannedStep;
  from: CutPoint;
  to: CutPoint;
}

/** Dropping one repeat with its recovery, or everything left of a set, is one decision, not several. */
const DROP_REPEAT_COST = 7;
const DROP_SET_COST = 9;
/** Leaving out a repeat that was optional is as likely as running it. */
const DROP_OPTIONAL_COST = 1;

/** Where a repeat or set that starts at each step ends, for dropping it whole. */
function droppable(steps: PlannedStep[]): Array<Array<{ to: number; cost: number }>> {
  return steps.map((step, from) => {
    if (step.repeat === undefined || steps[from - 1]?.repeat === step.repeat) return [];
    const after = (same: (other: PlannedStep) => boolean) => {
      const end = steps.findIndex((other, i) => i > from && !same(other));
      return end < 0 ? steps.length : end;
    };
    const set = (other: PlannedStep) => other.repeat?.split('.')[0];
    return [
      {
        to: after((other) => other.repeat === step.repeat),
        cost: step.optional ? DROP_OPTIONAL_COST : DROP_REPEAT_COST,
      },
      { to: after((other) => set(other) === set(step)), cost: step.optional ? DROP_OPTIONAL_COST : DROP_SET_COST },
    ];
  });
}

/** Lays the steps over the session in order. Steps can be skipped, and a little can be left over at the end. */
function placeSteps(points: CutPoint[], steps: PlannedStep[]): Placed[] {
  const end = points.length - 1;
  const sessionSpeed = points[end].meters / points[end].seconds;
  const cuts = points.map(cutCost);
  const drops = droppable(steps);
  // best[s][i]: the cheapest way to have dealt with the first s steps and be standing at point i.
  // cameFrom[s][i]: the step and point before that. The same point means the steps between were skipped.
  const best = Array.from({ length: steps.length + 1 }, () => new Float64Array(points.length).fill(Infinity));
  const cameFrom = best.map(() => new Int32Array(points.length).fill(-1));
  const reach = (stepIdx: number, i: number, cost: number, fromStep: number, fromPoint: number) => {
    if (cost < best[stepIdx][i]) {
      best[stepIdx][i] = cost;
      cameFrom[stepIdx][i] = fromStep * points.length + fromPoint;
    }
  };
  best[0][0] = 0;
  steps.forEach((step, s) => {
    // A last recovery is often left out or run into the cooldown (including before optional reps).
    const isLastRecovery =
      step.kind === 'recovery' && !steps.slice(s).some((other) => other.kind === 'work' && !other.optional);
    const skip = isLastRecovery ? 1 : SKIP_COST[step.kind];
    const goal = step.durationSeconds ?? step.distanceMeters;
    for (let i = 0; i <= end; i++) {
      const soFar = best[s][i];
      if (soFar === Infinity) continue;
      reach(s + 1, i, soFar + skip, s, i);
      for (const drop of drops[s]) reach(drop.to, i, soFar + drop.cost, s, i);
      for (let k = i + 1; k <= end; k++) {
        if (goal) {
          const covered = step.durationSeconds
            ? points[k].seconds - points[i].seconds
            : points[k].meters - points[i].meters;
          if (covered > goal * (step.kind === 'warmup' ? 6 : 3)) break;
        }
        reach(s + 1, k, soFar + cuts[k] + stretchCost(points[i], points[k], step, sessionSpeed), s, i);
      }
    }
  });

  let at = 0;
  let bestTotal = Infinity;
  best[steps.length].forEach((cost, i) => {
    const leftOver = points[end].seconds - points[i].seconds;
    const total = cost + (leftOver > 0 ? 3 + leftOver / 60 : 0);
    if (total < bestTotal) {
      bestTotal = total;
      at = i;
    }
  });
  const placed: Placed[] = [];
  for (let s = steps.length; s > 0; ) {
    const from = cameFrom[s][at];
    const fromPoint = from % points.length;
    const fromStep = Math.floor(from / points.length);
    if (fromPoint !== at) placed.unshift({ step: steps[fromStep], from: points[fromPoint], to: points[at] });
    s = fromStep;
    at = fromPoint;
  }
  return placed;
}

function toPiece(from: CutPoint, to: CutPoint): SessionPiece {
  const durationSeconds = to.seconds - from.seconds;
  const distanceMeters = to.meters - from.meters;
  const heartSeconds = to.heartSeconds - from.heartSeconds;
  return {
    durationSeconds: Math.round(durationSeconds),
    distanceMeters: Math.round(distanceMeters),
    averageSpeedMps: durationSeconds > 0 ? distanceMeters / durationSeconds : 0,
    ...(heartSeconds > 0
      ? { averageHeartrate: Math.round((to.heartbeats - from.heartbeats) / heartSeconds) }
      : {}),
  };
}

const speedOf = ({ from, to }: Placed) => (to.meters - from.meters) / (to.seconds - from.seconds);

/** Whether a rep really stands out, or a step was just laid over easy running. */
function isRealRep(rep: Placed, placed: Placed[]): boolean {
  const { durationSeconds, distanceMeters } = rep.step;
  const goal = durationSeconds ?? distanceMeters;
  const actual = durationSeconds ? rep.to.seconds - rep.from.seconds : rep.to.meters - rep.from.meters;
  const miss = goal ? Math.abs(Math.log(actual / goal)) : 0;
  // The athlete or watch marked both ends, so a short, slow or uphill rep still counts.
  if (rep.from.mark && rep.to.mark) return miss < 0.5;
  if (miss > 0.2) return false;
  const idx = placed.indexOf(rep);
  const neighbors = [placed[idx - 1], placed[idx + 1]].filter((p) => p && p.step.kind !== 'work');
  return neighbors.length > 0 && neighbors.every((p) => speedOf(rep) > speedOf(p) * 1.07);
}

/**
 * Places the steps, then drops the repeats that turn out not to be real and tries again, so a rep
 * that was never run isn't made up from easy running. Null when less than half the hard parts are left.
 */
function findSteps(points: CutPoint[], planned: PlannedStep[]): Placed[] | null {
  const hardParts = planned.filter((step) => step.kind === 'work' && !step.optional).length;
  let steps = planned;
  for (;;) {
    const placed = placeSteps(points, steps);
    const reps = placed.filter(({ step }) => step.kind === 'work');
    if (reps.length === 0 || reps.length * 2 < hardParts) return null;
    const unreal = reps.find((rep) => !isRealRep(rep, placed));
    if (!unreal) return placed;
    steps = steps.filter((step) => step.repeat !== unreal.step.repeat);
  }
}

/** Exported for tests. `runs` are in the order they were run; `workouts` are their Apple Health uploads by id. */
export function compareStructure(
  structure: NonNullable<PlannedWorkout['structure']>,
  runs: SyncedRun[],
  workouts: ReadonlyMap<string, HealthWorkoutUpload>,
  { treadmill = false }: { treadmill?: boolean } = {}
): WorkoutComparison | null {
  if (runs.length === 0) return null;
  const steps = flattenStructure(structure, { withOptional: true });
  const points = cutPoints(runs, workouts);
  if (!(points[points.length - 1].seconds > 0)) return null;
  // The belt speed can't be held against the pace a watch guesses on a treadmill.
  const toFind = treadmill
    ? steps.map((step) => ({ ...step, minSpeedMps: undefined, maxSpeedMps: undefined }))
    : steps;
  const placed = findSteps(points, toFind);
  if (!placed) return null;

  const rows = new Map<string, StepComparison>();
  for (const { kind, row, repeat: _repeat, optional, ...planned } of steps) {
    if (optional) continue;
    const known = rows.get(row);
    if (known) known.planned.repeat += 1;
    else rows.set(row, { kind, planned: { repeat: 1, ...planned }, pieces: [], completed: 0 });
  }
  for (const { step, from, to } of placed) {
    const row = rows.get(step.row)!;
    const piece = toPiece(from, to);
    const goal = step.durationSeconds ?? step.distanceMeters ?? 0;
    const actual = step.durationSeconds ? piece.durationSeconds : piece.distanceMeters;
    row.pieces.push(piece);
    if (actual < goal * COMPLETE_SHARE) continue;
    if (row.completed < row.planned.repeat) row.completed += 1;
    else row.optionalCompleted = (row.optionalCompleted ?? 0) + 1;
  }
  for (const row of rows.values()) {
    if (row.pieces.length === 0) continue;
    const sum = (value: (piece: SessionPiece) => number) => row.pieces.reduce((n, piece) => n + value(piece), 0);
    const durationSeconds = sum((piece) => piece.durationSeconds);
    const distanceMeters = sum((piece) => piece.distanceMeters);
    const heartSeconds = sum((piece) => (piece.averageHeartrate ? piece.durationSeconds : 0));
    row.average = {
      durationSeconds: Math.round(durationSeconds / row.pieces.length),
      distanceMeters: Math.round(distanceMeters / row.pieces.length),
      averageSpeedMps: distanceMeters / durationSeconds,
      ...(heartSeconds > 0
        ? {
            averageHeartrate: Math.round(
              sum((piece) => (piece.averageHeartrate ?? 0) * piece.durationSeconds) / heartSeconds
            ),
          }
        : {}),
    };
  }
  return {
    steps: [...rows.values()],
    estimated: placed.some(({ step, from, to }) => step.kind === 'work' && !(from.mark && to.mark)),
    ...(treadmill ? { treadmill } : {}),
  };
}

/**
 * The runs matched to a workout, in the order they were run. Empty when one of them is missing,
 * since part of a session says little about the whole.
 */
export function loadSessionRuns(workout: PlannedWorkout, dataSource: DataSourceMode): SyncedRun[] {
  const matched = getSessionRuns(workout);
  // After a switch of data source, an older plan can be matched to runs from the new one.
  const runs = matched
    .map(({ runId }) => getSyncedRunById(runId, dataSource) ?? getSyncedRunById(runId))
    .filter((run) => run !== null);
  return runs.length === matched.length ? runs : [];
}

/** Null when the workout has no steps, has no runs, or its steps can't be told apart in them. */
export function compareWorkout(
  workout: PlannedWorkout,
  dataSource: DataSourceMode,
  runs = workout.structure ? loadSessionRuns(workout, dataSource) : []
): WorkoutComparison | null {
  if (!workout.structure || runs.length === 0) return null;
  const healthSource = isHealthDataSource(runs[0]?.source)
    ? runs[0].source
    : isHealthDataSource(dataSource)
      ? dataSource
      : 'apple_health';
  const uploads = listHealthWorkouts({ source: healthSource, ids: runs.map((run) => run.id) });
  // Planned on a treadmill, or any of the runs recorded indoors, even on a day planned outside.
  const treadmill = runs.some((run) => isTreadmillRun(run, workout));
  const recordings = new Map(uploads.map((upload) => [upload.id, upload]));
  const { warmup, cooldown, blocks } = workout.structure;
  const skipsWarmup = isPartSkipped(workout, 'warmup');
  const structure: WorkoutStructure = {
    ...(warmup && !skipsWarmup ? { warmup } : {}),
    blocks,
    ...(cooldown && !isPartSkipped(workout, 'cooldown') ? { cooldown } : {}),
  };
  const comparison = compareStructure(structure, runs, recordings, { treadmill });
  if (comparison || workout.workoutType !== 'race' || !structure.warmup) return comparison;
  // A race is often recorded without its warmup, which would otherwise have to be somewhere in the race.
  const { warmup: missing, ...withoutWarmup } = structure;
  const found = compareStructure(withoutWarmup, runs, recordings, { treadmill });
  return (
    found && {
      ...found,
      steps: [{ kind: 'warmup', planned: { repeat: 1, ...missing }, pieces: [], completed: 0 }, ...found.steps],
    }
  );
}

const STEP_NAMES = { warmup: 'Warmup', work: 'Hard part', recovery: 'Recovery', cooldown: 'Cooldown' };

/** One line per step for the coach and the effort rating, e.g. "Hard part, 6 x 800 m at 6:25–6:35 /mi: 6 of 6 done, ...". */
export function describeComparison(comparison: WorkoutComparison, units: UnitPreference): string[] {
  const describePiece = (piece: SessionPiece) =>
    [
      `${formatDuration(piece.durationSeconds)}${
        comparison.treadmill ? '' : ` at ${formatPace(piece.averageSpeedMps, units)}`
      }`,
      ...(piece.averageHeartrate ? [`${piece.averageHeartrate} bpm`] : []),
    ].join(', ');
  return comparison.steps.map((step) => {
    const { planned, pieces, average } = step;
    const goal = [planned.repeat > 1 ? `${planned.repeat} x` : '', formatStepGoal(planned, units)]
      .filter(Boolean)
      .join(' ');
    const target = formatStepTarget(planned, units, comparison);
    const label = `${STEP_NAMES[step.kind]}${goal ? `, ${goal}` : ''}${target ? ` ${!comparison.treadmill && isTimedRep(planned) ? 'in' : 'at'} ${target}` : ''}`;
    if (!average) return `${label}: not found in the recording`;
    if (planned.repeat === 1 && pieces.length === 1) return `${label}: ${describePiece(average)}`;
    const slowest = step.kind === 'work' ? slowestPiece(step) : undefined;
    return `${label}: ${step.completed} of ${planned.repeat} done${
      step.optionalCompleted ? ` plus ${step.optionalCompleted} optional` : ''
    }, average ${describePiece(average)}${
      slowest ? `. Each: ${pieces.map(describePiece).join('; ')}` : ''
    }`;
  });
}

/**
 * `describeComparison` for each workout that has one, by workout id. For a run started as a single
 * workout, that is the id from `adHocPlannedWorkout`.
 */
export function describeStepResults(
  workouts: PlannedWorkout[],
  dataSource: DataSourceMode,
  units: UnitPreference,
  runs: SyncedRun[] = []
): Map<string, string[]> {
  const describe = (workout: PlannedWorkout, session?: SyncedRun[]) => {
    const comparison = compareWorkout(workout, dataSource, session);
    return comparison ? [[workout.id, describeComparison(comparison, units)] as const] : [];
  };
  return new Map([
    ...allWorkouts(workouts).flatMap((workout) => describe(workout)),
    ...runs.flatMap((run) => {
      const workout = adHocPlannedWorkout(run, run.startDate.slice(0, 10));
      return workout ? describe(workout, [run]) : [];
    }),
  ]);
}
