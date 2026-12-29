import { formatClock, formatDistanceFromMeters, formatDuration, formatPace, formatPaceClock } from './format.js';
import type { UnitPreference, WorkoutStep } from './types.js';
import { formatStepGoal, formatStepTarget, isTimedRep, type WorkoutStepKind } from './workoutStructure.js';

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
  /**
   * One per repeat that was run, in order. Shorter than `planned.repeat` when some were skipped, and
   * can be longer when optional ones were added.
   */
  pieces: SessionPiece[];
  /** Required repeats that covered at least 80% of the planned time or distance. */
  completed: number;
  /** Optional repeats that did, on top of `completed`. Missing when none were added. */
  optionalCompleted?: number;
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
export function slowestPiece(
  step: StepComparison,
  { byDuration = false }: { byDuration?: boolean } = {}
): SessionPiece | undefined {
  if (step.pieces.length <= 1) return undefined;
  return step.pieces.reduce((slow, piece) =>
    byDuration
      ? piece.durationSeconds > slow.durationSeconds
        ? piece
        : slow
      : piece.averageSpeedMps < slow.averageSpeedMps
        ? piece
        : slow
  );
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
    // A rep is judged by its total time, like its target, with the pace beside it.
    const byTotalTime = !byHeartRate && isTimedRep(planned);
    const slowest = byHeartRate ? undefined : slowestPiece(step, { byDuration: byTotalTime });
    const extra = step.optionalCompleted ? `+${step.optionalCompleted} optional` : undefined;
    const note =
      planned.repeat > 1 || extra
        ? [
            `${step.completed} of ${planned.repeat}`,
            extra,
            byTotalTime && average && formatPace(average.averageSpeedMps, units),
            slowest &&
              `slowest ${byTotalTime ? formatClock(slowest.durationSeconds) : formatPaceClock(slowest.averageSpeedMps, units)}`,
          ]
        : [
            byTotalTime && average
              ? formatPace(average.averageSpeedMps, units)
              : planned.distanceMeters || comparison.treadmill
                ? howLong
                : howFar,
          ];
    return {
      label: `${planned.repeat > 1 ? `${planned.repeat} × ` : ''}${goal || 'Hard part'}`,
      planned: formatStepTarget(planned, units, comparison) || (onlyOneHardPart ? paceCue : null),
      actual: average
        ? byHeartRate
          ? average.averageHeartrate
            ? `${average.averageHeartrate} bpm`
            : null
          : byTotalTime
            ? formatClock(average.durationSeconds)
            : formatPace(average.averageSpeedMps, units)
        : null,
      note: average && note.filter(Boolean).join(' · '),
    };
  });
}
