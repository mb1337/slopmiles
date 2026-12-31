import { useEffect, useState } from 'react';
import type { MatchedSyncedRun, PlannedWorkout, SyncedRun } from '../../shared/types';
import type { WorkoutComparison } from '../../shared/workoutComparison';
import { api } from './api';

/**
 * A structured workout's steps next to what was run for each. Undefined while loading, offline or
 * when the workout has no steps; null when the steps can't be told apart in its runs.
 */
export function useWorkoutComparison(
  /** Null for a workout started by itself, which is compared by its run. */
  reportId: string | null,
  workout: PlannedWorkout | null,
  /** Keep the same array between renders: a new one asks the server again. */
  runs: (SyncedRun | MatchedSyncedRun)[],
  isOffline: boolean
): WorkoutComparison | null | undefined {
  const [comparison, setComparison] = useState<WorkoutComparison | null>();
  const adHocRunId = runs.length === 1 && 'adHocWorkout' in runs[0] && runs[0].adHocWorkout ? runs[0].id : null;
  const workoutId = workout?.structure && runs.length > 0 && !isOffline ? workout.id : null;

  useEffect(() => {
    let cancelled = false;
    const runId = reportId ? null : adHocRunId;
    if (!workoutId || (!reportId && !runId)) {
      setComparison(undefined);
      return;
    }
    (reportId ? api.getWorkoutComparison(reportId, workoutId) : api.getAdHocComparison(runId!))
      .then((res) => {
        if (!cancelled) setComparison(res.comparison);
      })
      .catch(() => {
        if (!cancelled) setComparison(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [reportId, workoutId, adHocRunId, workout, runs]);

  return comparison;
}
