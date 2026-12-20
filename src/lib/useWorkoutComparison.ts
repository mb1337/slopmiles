import { useEffect, useState } from 'react';
import type { MatchedSyncedRun, PlannedWorkout, SyncedRun } from '../../shared/types';
import type { WorkoutComparison } from '../../shared/workoutComparison';
import { api } from './api';

/**
 * A structured workout's steps next to what was run for each. Undefined while loading, offline or
 * when the workout has no steps; null when the steps can't be told apart in its runs.
 */
export function useWorkoutComparison(
  reportId: string | null,
  workout: PlannedWorkout | null,
  /** Keep the same array between renders: a new one asks the server again. */
  runs: (SyncedRun | MatchedSyncedRun)[],
  isOffline: boolean
): WorkoutComparison | null | undefined {
  const [comparison, setComparison] = useState<WorkoutComparison | null>();
  const workoutId = workout?.structure && runs.length > 0 && !isOffline ? workout.id : null;

  useEffect(() => {
    let cancelled = false;
    if (!reportId || !workoutId) {
      setComparison(undefined);
      return;
    }
    api
      .getWorkoutComparison(reportId, workoutId)
      .then((res) => {
        if (!cancelled) setComparison(res.comparison);
      })
      .catch(() => {
        if (!cancelled) setComparison(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [reportId, workoutId, workout, runs]);

  return comparison;
}
