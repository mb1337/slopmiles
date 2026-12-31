/**
 * Synced runs: reading them from the current source, keeping the cache fresh, and matching them to
 * plans. Nothing here needs the coach, so the iPhone app runs it too (see `server/phone`).
 */
import type {
  DataSourceMode,
  HealthWorkoutUpload,
  LiveRunsSyncState,
  PlannedWorkout,
  SyncedRun,
  WeeklyReportRecord,
} from '../../shared/types.js';
import { applyRunCorrections, stripRunCorrection } from '../../shared/runCorrections.js';
import { applyRunNotes, stripRunNotes } from '../../shared/runNotes.js';
import { applyRunShoes, stripRunShoe } from '../../shared/runShoes.js';
import { isHealthDataSource, runSourceForRecord } from '../../shared/dataSources.js';
import { addDaysIso } from '../../shared/trainingWeeks.js';
import {
  getRunLocalDateIso,
  matchHealthStrengthWorkoutsToPlan,
  matchSyncedRunsToPlan,
} from '../../shared/workoutUtils.js';
import {
  getDataSource,
  getGarminStatus,
  getLiveRunsCache,
  getScheduleConfig,
  listHealthWorkouts,
  listRunCorrections,
  listRunNotes,
  listRunShoeAssignments,
  listSyncedRuns,
  listWeeklyReports,
  reconcileSyncedRunsInWindow,
  saveLiveRunsCache,
  saveWeeklyReport,
} from '../db.js';
import {
  DEMO_UNAVAILABLE_IN_PRODUCTION_MESSAGE,
  getDemoRuns,
  isDemoDataAvailable,
} from './demoData.js';
import { syncGarminInbound } from './garminSync.js';

export async function fetchRunsForSource(
  source: DataSourceMode,
  lookbackDays: number,
  options?: { syncGarmin?: boolean | 'best_effort' }
): Promise<SyncedRun[]> {
  if (source === 'apple_health') {
    return listHealthSourceRuns('apple_health', lookbackDays);
  }
  if (source === 'garmin') {
    if (options?.syncGarmin && getGarminStatus().connected) {
      if (options.syncGarmin === 'best_effort') {
        try {
          await syncGarminInbound();
        } catch (err) {
          console.warn(
            '[garmin] Best-effort sync before review failed, using persisted runs:',
            err instanceof Error ? err.message : err
          );
        }
      } else {
        await syncGarminInbound();
      }
    }
    return listHealthSourceRuns('garmin', lookbackDays);
  }
  if (!isDemoDataAvailable()) {
    throw new Error(DEMO_UNAVAILABLE_IN_PRODUCTION_MESSAGE);
  }
  return getDemoRuns(lookbackDays);
}

/**
 * Reads persisted watch runs (Apple Health or Garmin). The window starts two days early so
 * time-zone differences never leave a run out of a reconcile window.
 */
function listHealthSourceRuns(source: 'apple_health' | 'garmin', lookbackDays: number): SyncedRun[] {
  const timezone = getScheduleConfig().timezone;
  const cutoff = getRunLocalDateIso(
    new Date(Date.now() - (lookbackDays + 2) * 86400_000).toISOString(),
    timezone
  );
  return listSyncedRuns({ source, startDate: cutoff, applyCorrections: false });
}

export function getLiveRunsWithCorrections(): LiveRunsSyncState | null {
  const cached = getLiveRunsCache();
  if (!cached) return null;
  if (cached.source === 'demo' && !isDemoDataAvailable()) return null;
  const corrections = listRunCorrections();
  const runNotes = listRunNotes();
  const runShoes = listRunShoeAssignments();
  return {
    ...cached,
    runs: applyRunShoes(applyRunNotes(applyRunCorrections(cached.runs, corrections), runNotes), runShoes),
    fromCache: true,
  };
}

export interface LiveRunsSyncResult extends LiveRunsSyncState {
  updatedReports?: WeeklyReportRecord[];
  deletedRunIds?: string[];
}

export function listHealthWorkoutsForPlans(
  plans: ReadonlyArray<PlannedWorkout[]>,
  source: 'apple_health' | 'garmin' = 'apple_health'
): HealthWorkoutUpload[] {
  let minDate: string | undefined;
  let maxDate: string | undefined;
  for (const plan of plans) {
    for (const workout of plan) {
      if (!workout.date) continue;
      if (!minDate || workout.date < minDate) minDate = workout.date;
      if (!maxDate || workout.date > maxDate) maxDate = workout.date;
    }
  }
  if (!minDate || !maxDate) return [];
  return listHealthWorkouts({
    source,
    nonRunsOnly: true,
    startDate: addDaysIso(minDate, -2),
    endDate: addDaysIso(maxDate, 2),
  });
}

export function matchPlanWorkouts(
  plan: PlannedWorkout[],
  runs: SyncedRun[],
  options: {
    timezone?: string;
    dataSource: DataSourceMode;
    deletedRunIds?: ReadonlySet<string>;
    healthWorkouts?: HealthWorkoutUpload[];
    reconcileHealthStrength?: boolean;
  }
): {
  plan: PlannedWorkout[];
  changed: boolean;
  newlyCompletedCount: number;
} {
  const runMatch = matchSyncedRunsToPlan(plan, runs, {
    timezone: options.timezone,
    dataSource: options.dataSource,
    deletedRunIds: options.deletedRunIds,
  });
  if (!isHealthDataSource(options.dataSource)) {
    return runMatch;
  }
  const healthWorkouts =
    options.healthWorkouts ?? listHealthWorkoutsForPlans([runMatch.plan], options.dataSource);
  const strengthMatch = matchHealthStrengthWorkoutsToPlan(runMatch.plan, healthWorkouts, {
    timezone: options.timezone,
    reconcileMissing: options.reconcileHealthStrength ?? true,
  });
  return {
    plan: strengthMatch.plan,
    changed: runMatch.changed || strengthMatch.changed,
    newlyCompletedCount: runMatch.newlyCompletedCount + strengthMatch.newlyCompletedCount,
  };
}

export function syncMatchedRunsToReports(options?: {
  dataSource?: DataSourceMode;
  runs?: SyncedRun[];
  healthWorkouts?: HealthWorkoutUpload[];
  reconcileHealthStrength?: boolean;
  timezone?: string;
  reportLimit?: number;
  deletedRunIds?: ReadonlySet<string>;
}): WeeklyReportRecord[] {
  const dataSource = options?.dataSource ?? getDataSource();
  let runs = options?.runs;
  if (!runs) {
    const persisted = listSyncedRuns({ source: dataSource, applyCorrections: true });
    if (persisted.length > 0) {
      runs = persisted;
    } else {
      const live = getLiveRunsWithCorrections();
      if (live && live.source === dataSource) {
        runs = live.runs;
      } else if (isHealthDataSource(dataSource) || options?.healthWorkouts !== undefined) {
        runs = [];
      } else {
        return [];
      }
    }
  }
  const deletedRunIds = options?.deletedRunIds;
  // Intentional: when no runs are in the sync window (and none were explicitly deleted),
  // skip matching so older matched runs outside the lookback window are preserved.
  // For Apple Health and Garmin we still match/reconcile persisted strength workouts.
  if (
    runs.length === 0 &&
    !deletedRunIds?.size &&
    !isHealthDataSource(dataSource) &&
    options?.healthWorkouts === undefined
  ) {
    return [];
  }

  const timezone = options?.timezone ?? getScheduleConfig().timezone;
  const reports = listWeeklyReports(options?.reportLimit ?? -1, dataSource);
  if (reports.length === 0) return [];

  const healthWorkouts =
    isHealthDataSource(dataSource) || options?.healthWorkouts !== undefined
      ? (options?.healthWorkouts ??
        listHealthWorkoutsForPlans(
          reports.map((r) => r.analysis.plan),
          isHealthDataSource(dataSource) ? dataSource : 'apple_health'
        ))
      : undefined;

  const updatedReports: WeeklyReportRecord[] = [];

  for (const report of reports) {
    const effectiveSource = runSourceForRecord(report.dataSource, dataSource);
    const { plan, changed } = matchPlanWorkouts(report.analysis.plan, runs, {
      timezone,
      dataSource: effectiveSource,
      deletedRunIds,
      ...(isHealthDataSource(effectiveSource)
        ? {
            healthWorkouts,
            ...(options?.reconcileHealthStrength !== undefined
              ? { reconcileHealthStrength: options.reconcileHealthStrength }
              : {}),
          }
        : {}),
    });
    if (!changed) continue;
    const updated: WeeklyReportRecord = {
      ...report,
      analysis: {
        ...report.analysis,
        plan,
      },
    };
    saveWeeklyReport(updated);
    updatedReports.push(updated);
  }

  return updatedReports;
}

/**
 * Returns the synced runs. Without `force`, this reuses the cache for the current source and
 * lookback: new data arrives through Apple Health uploads (which force a sync), the manual Sync
 * button (force), and the fetch each review does on its own.
 */
export async function syncLiveRuns(options?: {
  force?: boolean;
  lookbackDaysOverride?: number;
}): Promise<LiveRunsSyncResult> {
  const source = getDataSource();
  const schedule = getScheduleConfig();
  const lookbackDays = options?.lookbackDaysOverride ?? schedule.lookbackDays ?? 7;
  const corrections = listRunCorrections();
  const runNotes = listRunNotes();
  const runShoes = listRunShoeAssignments();

  if (!options?.force) {
    const cached = getLiveRunsCache();
    if (
      cached &&
      cached.source === source &&
      cached.lookbackDays === lookbackDays
    ) {
      const correctedRuns = applyRunShoes(
        applyRunNotes(applyRunCorrections(cached.runs, corrections), runNotes),
        runShoes
      );
      const updatedReports = syncMatchedRunsToReports({
        dataSource: source,
        runs: correctedRuns,
        timezone: schedule.timezone,
      });
      return {
        ...cached,
        runs: correctedRuns,
        fromCache: true,
        ...(updatedReports.length > 0 ? { updatedReports } : {}),
      };
    }
  }

  const fetchStartedMs = Date.now();
  const rawRuns = (
    await fetchRunsForSource(source, lookbackDays, { syncGarmin: Boolean(options?.force) })
  ).map((r) => stripRunShoe(stripRunNotes(stripRunCorrection(r))));
  // 60s safety margin inside the fetched lookback boundary so boundary runs aren't pruned
  const windowStartIso = new Date(
    fetchStartedMs - lookbackDays * 86400_000 + 60_000
  ).toISOString();
  const { deletedIds } = reconcileSyncedRunsInWindow(rawRuns, {
    source,
    windowStartIso,
    timezone: schedule.timezone,
  });
  const freshRaw: LiveRunsSyncState = {
    source,
    lookbackDays,
    fetchedAt: new Date().toISOString(),
    runs: rawRuns,
    fromCache: false,
  };
  saveLiveRunsCache(freshRaw);
  const correctedRuns = applyRunShoes(
    applyRunNotes(applyRunCorrections(rawRuns, corrections), runNotes),
    runShoes
  );
  const updatedReports = syncMatchedRunsToReports({
    dataSource: source,
    runs: correctedRuns,
    timezone: schedule.timezone,
    deletedRunIds: deletedIds.length > 0 ? new Set(deletedIds) : undefined,
  });
  return {
    ...freshRaw,
    runs: correctedRuns,
    ...(updatedReports.length > 0 ? { updatedReports } : {}),
    ...(deletedIds.length > 0 ? { deletedRunIds: deletedIds } : {}),
  };
}
