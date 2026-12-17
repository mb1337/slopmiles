import { formatDistanceFromMeters, formatDuration, formatPace, formatPaceClock } from './format.js';
import type { UnitPreference, WorkoutStep } from './types.js';
import { formatStepGoal, formatStepTarget, type WorkoutStepKind } from './workoutStructure.js';

export interface SessionPiece {
  durationSeconds: number;
  distanceMeters: number;
  averageSpeedMps: number;
  averageHeartrate?: number;
}

/** One planned step, with all its repeats, next to what was run for it. */
export interface StepComparison {
  kind: WorkoutStepKind;
  planned: WorkoutStep & { repeat: number };
  /** One per repeat that was run, in order. Shorter than `planned.repeat` when some were skipped. */
  pieces: SessionPiece[];
  /** Repeats that covered at least 80% of the planned time or distance. */
  completed: number;
  /** All pieces together. Missing when none were run. */
  average?: SessionPiece;
}

export interface WorkoutComparison {
  /** In the order they were planned. */
  steps: StepComparison[];
  /** True when at least one hard part was found from changes in pace, not from a recording, watch step or lap. */
  estimated: boolean;
  /** Run on a treadmill: the pieces' distances and paces can't be trusted, so don't show them. Planned speeds are belt speeds. */
  treadmill?: true;
}

export interface WorkoutComparisonResponse {
  /** Null when the plan has no steps, no runs are in, or the steps can't be told apart in them. */
  comparison: WorkoutComparison | null;
}

/** The slowest repeat, when there are several to choose from. */
export function slowestPiece(step: StepComparison): SessionPiece | undefined {
  return step.pieces.length > 1
    ? step.pieces.reduce((slow, piece) => (piece.averageSpeedMps < slow.averageSpeedMps ? piece : slow))
    : undefined;
}

export interface ComparisonRow {
  label: string;
  planned: string | null;
  actual: string | null;
  /** Smaller text under the actual value. */
  note?: string;
}

/**
 * The comparison as table rows. Warmup and cooldown only say how long they were, and recoveries
 * are left out. `paceCue` is the plan's own wording, for a hard part with no range of its own.
 */
export function comparisonRows(
  comparison: WorkoutComparison,
  units: UnitPreference,
  paceCue: string | null
): ComparisonRow[] {
  const shown = comparison.steps.filter((step) => step.kind !== 'recovery');
  const onlyOneHardPart = shown.filter((step) => step.kind === 'work').length === 1;
  return shown.map((step) => {
    const { planned, average } = step;
    const goal = formatStepGoal(planned, units);
    const howFar = average && formatDistanceFromMeters(average.distanceMeters, units);
    const howLong = average && formatDuration(average.durationSeconds);
    if (step.kind !== 'work') {
      return {
        label: step.kind === 'warmup' ? 'Warmup' : 'Cooldown',
        // In the same units as what was run, unlike a rep's familiar track distance.
        planned: planned.distanceMeters ? formatDistanceFromMeters(planned.distanceMeters, units) : goal || null,
        actual: (planned.distanceMeters ? howFar : howLong) ?? null,
      };
    }
    const byHeartRate = Boolean(comparison.treadmill || (planned.minHeartrate && average?.averageHeartrate));
    const slowest = byHeartRate ? undefined : slowestPiece(step);
    const note =
      planned.repeat > 1
        ? [
            `${step.completed} of ${planned.repeat}`,
            slowest && `slowest ${formatPaceClock(slowest.averageSpeedMps, units)}`,
          ]
        : [planned.distanceMeters || comparison.treadmill ? howLong : howFar];
    return {
      label: `${planned.repeat > 1 ? `${planned.repeat} × ` : ''}${goal || 'Hard part'}`,
      planned: formatStepTarget(planned, units, comparison) || (onlyOneHardPart ? paceCue : null),
      actual: average
        ? byHeartRate
          ? average.averageHeartrate
            ? `${average.averageHeartrate} bpm`
            : null
          : formatPace(average.averageSpeedMps, units)
        : null,
      note: average && note.filter(Boolean).join(' · '),
    };
  });
}
