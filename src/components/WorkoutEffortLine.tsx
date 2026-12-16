import { useEffect, useState } from 'react';
import type { MatchedSyncedRun, PlannedWorkout, StravaRun } from '../../shared/types';
import {
  MIN_WORKOUT_EFFORT_CONFIDENCE,
  WORKOUT_EFFORT_AS_PLANNED,
  type WorkoutEffort,
  workoutEffortLabel,
} from '../../shared/workoutEffort';
import { ApiError, api } from '../lib/api';

function verdictColor(effort: WorkoutEffort): string {
  if (effort.confidence < MIN_WORKOUT_EFFORT_CONFIDENCE) return 'text-stone-500 dark:text-stone-400';
  return Math.round(effort.score) === WORKOUT_EFFORT_AS_PLANNED
    ? 'text-emerald-700 dark:text-emerald-400'
    : 'text-amber-700 dark:text-amber-400';
}

/** How hard the matched run was compared with its plan. Shows nothing when the server has scoring off. */
export function WorkoutEffortLine({
  reportId,
  workout,
  run,
}: {
  reportId: string;
  workout: PlannedWorkout;
  run: StravaRun | MatchedSyncedRun;
}) {
  const [effort, setEffort] = useState<WorkoutEffort | null>(null);
  const [failed, setFailed] = useState(false);

  // The server remembers answers, so asking again when the workout or run reloads is cheap.
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    api
      .getWorkoutEffort(reportId, workout.id)
      .then((res) => {
        if (!cancelled) setEffort(res.effort);
      })
      .catch((err) => {
        if (cancelled) return;
        setEffort(null);
        setFailed(err instanceof ApiError && err.status === 502);
      });
    return () => {
      cancelled = true;
    };
  }, [reportId, workout, run]);

  if (!effort && !failed) return null;
  return (
    <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
      <span className="font-medium">Effort:</span>{' '}
      {effort ? (
        <>
          <span className={`font-bold ${verdictColor(effort)}`}>{workoutEffortLabel(effort)}</span>
          {effort.confidence >= MIN_WORKOUT_EFFORT_CONFIDENCE && (
            <span> · {Math.round(effort.confidence * 100)}% confident</span>
          )}
        </>
      ) : (
        "couldn't be checked"
      )}
    </p>
  );
}
