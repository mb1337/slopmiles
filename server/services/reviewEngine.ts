import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type {
  ActiveGenerationJobKind,
  AssessmentRecord,
  AssessmentTriggerType,
  AthleteProfile,
  CoachMemory,
  DataSourceMode,
  GeneratorMode,
  HealthWorkoutUpload,
  LiveRunsSyncState,
  MacrocycleRoadmap,
  PlannedWorkout,
  ProposedRoadmapDraft,
  RaceEvent,
  RunCorrection,
  RunNote,
  ScheduleConfig,
  SyncedRun,
  WeeklyReportRecord,
} from '../../shared/types.js';
import {
  applyRunCorrections,
  hasRunCorrectionOverrides,
  runCorrectionOverridesEqual,
  stripRunCorrection,
} from '../../shared/runCorrections.js';
import { applyRunNotes, stripRunNotes } from '../../shared/runNotes.js';
import { applyRunShoes, stripRunShoe } from '../../shared/runShoes.js';
import { dataSourceLabel, isHealthDataSource, runSourceForRecord } from '../../shared/dataSources.js';
import {
  addDaysIso,
  diffDaysIso,
  getFirstPlanDates,
  mergeRunsById,
} from '../../shared/trainingWeeks.js';
import {
  computeRunStats,
  getRunLocalDateIso,
  getWeekdayKeyFromDateIso,
  hasScheduledWorkoutActivity,
  matchHealthStrengthWorkoutsToPlan,
  matchSyncedRunsToPlan,
  normalizeScheduledTime,
} from '../../shared/workoutUtils.js';
import {
  appendSchedulerLog,
  getActiveRoadmap,
  getAthleteProfile,
  getDataSource,
  getDefaultWorkoutTimes,
  getGarminStatus,
  getKvUpdatedAt,
  getLiveRunsCache,
  getScheduleConfig,
  getWeeklyReportById,
  listAssessments,
  getCoachMemoryById,
  listCoachMemories,
  retireCoachMemory,
  listHealthWorkouts,
  listRaces,
  listRoadmaps,
  listRunCorrections,
  listRunNotes,
  listRunShoeAssignments,
  listSyncedRuns,
  listWeeklyReports,
  reconcileSyncedRunsInWindow,
  saveAssessment,
  saveLiveRunsCache,
  saveRoadmap,
  saveWeeklyReport,
  withTransaction,
  getCurrentVdot,
} from '../db.js';
import { checkWorkspaceCoachAvailability } from './aiProvider.js';
import type { RetiredNoteDraft, ReviewAmendmentContext } from './coachWorkspace.js';
import {
  DEMO_UNAVAILABLE_IN_PRODUCTION_MESSAGE,
  getDemoRuns,
  isDemoDataAvailable,
} from './demoData.js';
import {
  syncGarminInbound,
  triggerGarminWorkoutPushInBackground,
} from './garminSync.js';
import { buildFallbackRoadmapDraft } from './testFallback.js';
import {
  alignDateToReviewDay,
  computeDefaultRoadmapEndDate,
  generateMultiWeekAssessment,
  generateWeeklyCoachingReview,
  getAlignedPlanWeekDates,
  getLocalDateIso,
  isMajorRace,
} from './weeklyCoach.js';
import { describeStepResults } from './workoutComparison.js';

export { alignDateToReviewDay, computeDefaultRoadmapEndDate, isMajorRace };

// ---- Human-readable scheduler log text (shown in Settings → Coach → Recent Runs) ----

const LOG_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatLogDate(iso: string): string {
  const [, m, d] = iso.split('-').map(Number);
  return m && d ? `${LOG_MONTHS[m - 1]} ${d}` : iso;
}

function formatLogDateRange(startIso: string, endIso: string): string {
  return `${formatLogDate(startIso)}–${formatLogDate(endIso)}`;
}

/** Distance in the athlete's preferred units. */
function formatLogDistance(km: number): string {
  const units = getAthleteProfile().units;
  return units === 'mi' ? `${(km * 0.621371).toFixed(1)} mi` : `${km.toFixed(1)} km`;
}

/** "from Apple Health runs with gemini-…", or a plain note that the AI CLI was unavailable. */
function describeLogGenerator(dataSource: DataSourceMode, modelUsed: string): string {
  const source = dataSource === 'demo' ? 'demo runs' : `${dataSourceLabel(dataSource)} runs`;
  if (modelUsed.startsWith('local-preview')) {
    return `from ${source} · preview only (AI CLI unavailable)`;
  }
  return `from ${source} with ${modelUsed}`;
}

/**
 * Retires the Field Notes a review found outdated and returns a note for the log. Called when the
 * review is saved, without marking coaching context as changed, so a review's own cleanup never
 * looks like new data to amend with. Notes changed while the review ran are left alone.
 */
function retireOutdatedNotes(
  drafts: RetiredNoteDraft[] | undefined,
  reviewedMemories: CoachMemory[]
): string {
  const reviewedAt = new Map(reviewedMemories.map((m) => [m.id, m.updatedAt]));
  const retired = (drafts ?? []).filter(
    (draft) =>
      getCoachMemoryById(draft.id)?.updatedAt === reviewedAt.get(draft.id) &&
      retireCoachMemory(draft.id, draft.reason, { touchContext: false })
  ).length;
  return retired > 0 ? ` · cleaned up ${retired} ${retired === 1 ? 'memory' : 'memories'}` : '';
}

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

function listHealthWorkoutsForPlans(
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

function matchPlanWorkouts(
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
  const reports = listWeeklyReports(options?.reportLimit ?? 20, dataSource);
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
      ...(isHealthDataSource(effectiveSource) ? { healthWorkouts } : {}),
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

  if (updatedReports.length > 0 && dataSource === 'garmin') {
    triggerGarminWorkoutPushInBackground();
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

/**
 * The review a scheduled or webhook run should amend instead of writing a new one: the newest
 * report, when it already plans the week this run would plan. That is the Initial Assessment's
 * first plan, or a review the athlete ran early (e.g. from Training once the week's workouts were
 * done). Amending takes in the rest of that week without a second review of it.
 */
export function findReviewToAmend(params: {
  triggerType: 'manual' | 'scheduled' | 'webhook';
  previousReports: WeeklyReportRecord[];
  schedule: ScheduleConfig;
  now?: Date;
  lookbackDaysOverride?: number;
}): WeeklyReportRecord | null {
  const { triggerType, previousReports, schedule, lookbackDaysOverride } = params;
  if (triggerType !== 'scheduled' && triggerType !== 'webhook') return null;
  if (lookbackDaysOverride !== undefined) return null;

  const latestReport = previousReports[0];
  if (!latestReport) return null;
  const now = params.now ?? new Date();
  const targetPlanDates = getAlignedPlanWeekDates(schedule.dayOfWeek, schedule.timezone, now);
  const targetPlanStartDate = targetPlanDates[0]?.date;
  const targetPlanEndDate = targetPlanDates[targetPlanDates.length - 1]?.date;

  if (
    targetPlanStartDate &&
    targetPlanEndDate &&
    latestReport.planStartDate === targetPlanStartDate &&
    latestReport.planEndDate === targetPlanEndDate
  ) {
    return latestReport;
  }

  return null;
}

export function hasRunMateriallyChanged(prev: SyncedRun, next: SyncedRun): boolean {
  if (prev.name !== next.name) return true;
  if (prev.sportType !== next.sportType) return true;
  if (Math.abs(prev.distanceMeters - next.distanceMeters) >= 1) return true;
  if (Math.round(prev.movingTimeSeconds) !== Math.round(next.movingTimeSeconds)) return true;
  if (Math.abs(prev.totalElevationGainMeters - next.totalElevationGainMeters) >= 0.5) return true;
  if (Math.round(prev.averageHeartrate ?? -1) !== Math.round(next.averageHeartrate ?? -1)) {
    return true;
  }
  if (Math.round(prev.maxHeartrate ?? -1) !== Math.round(next.maxHeartrate ?? -1)) return true;
  if ((prev.perceivedExertion ?? null) !== (next.perceivedExertion ?? null)) return true;
  if ((prev.description ?? '').trim() !== (next.description ?? '').trim()) return true;
  if (Boolean(prev.correction) !== Boolean(next.correction)) return true;
  if ((prev.correction?.reason ?? '').trim() !== (next.correction?.reason ?? '').trim()) {
    return true;
  }
  if (!runCorrectionOverridesEqual(prev.correction?.overrides, next.correction?.overrides)) {
    return true;
  }
  return false;
}

/** Drops the name, including one set by a correction, so a rename alone doesn't count as a change. */
function withoutRunName(run: SyncedRun): SyncedRun {
  const unnamed = { ...run, name: '' };
  if (run.correction?.overrides.name === undefined) return unnamed;
  const { name: _name, ...overrides } = run.correction.overrides;
  return {
    ...unnamed,
    correction: hasRunCorrectionOverrides(overrides) ? { ...run.correction, overrides } : undefined,
  };
}

export function mergeInitialRunsWithRecent(params: {
  initialSnapshot: SyncedRun[];
  rawRecentRuns: SyncedRun[];
  dataSource?: DataSourceMode;
  runCorrections: RunCorrection[];
  weekStartDate: string;
  weekEndDate?: string;
  timezone?: string;
}): {
  mergedRuns: SyncedRun[];
  addedRuns: SyncedRun[];
  updatedRuns: SyncedRun[];
} {
  const { initialSnapshot, rawRecentRuns, runCorrections, weekStartDate, weekEndDate, timezone } =
    params;
  // Provider IDs cannot be joined across sources. A switch fetches the whole review
  // window, so only carry over snapshot rows belonging to the selected provider.
  const source = params.dataSource ?? rawRecentRuns[0]?.source;
  const initialById = new Map(
    initialSnapshot.filter((r) => !source || r.source === source).map((r) => [r.id, r])
  );
  const mergedRawById = new Map<string, SyncedRun>();

  for (const run of initialById.values()) {
    mergedRawById.set(run.id, stripRunCorrection(run));
  }

  for (const rawRecent of rawRecentRuns) {
    if (source && rawRecent.source !== source) continue;
    const recent = stripRunCorrection(rawRecent);
    const existing = mergedRawById.get(recent.id);
    if (existing) {
      mergedRawById.set(recent.id, {
        ...recent,
        splits: recent.splits?.length ? recent.splits : existing.splits,
        mileSplits: recent.mileSplits?.length ? recent.mileSplits : existing.mileSplits,
        description: recent.description ?? existing.description,
      });
    } else {
      mergedRawById.set(recent.id, recent);
    }
  }

  const mergedRawRuns = Array.from(mergedRawById.values()).sort(
    (a, b) => new Date(b.startDate).getTime() - new Date(a.startDate).getTime()
  );
  const mergedRuns = applyRunCorrections(
    filterRunsToWindow(mergedRawRuns, weekStartDate, weekEndDate, timezone),
    runCorrections
  );

  const addedRuns: SyncedRun[] = [];
  const updatedRuns: SyncedRun[] = [];
  for (const run of mergedRuns) {
    const prev = initialById.get(run.id);
    if (!prev) {
      addedRuns.push(run);
    } else if (hasRunMateriallyChanged(prev, run)) {
      updatedRuns.push(run);
    }
  }

  return { mergedRuns, addedRuns, updatedRuns };
}

export interface PreviousWeekDataChangeDetection {
  hasChanges: boolean;
  addedRuns: SyncedRun[];
  updatedRuns: SyncedRun[];
  fingerprint: string;
  reason: string;
}

export function detectPreviousWeekDataChanges(params: {
  report: WeeklyReportRecord;
  rawRecentRuns: SyncedRun[];
  runCorrections: RunCorrection[];
  timezone?: string;
}): PreviousWeekDataChangeDetection {
  const { report, rawRecentRuns, runCorrections, timezone } = params;
  // A review written from another source's runs shares no runs with this one, and a review
  // whose runs were deleted (Strava runs, when Strava import was removed) has an empty snapshot
  // though it counted runs. Neither is new training, so don't amend it.
  const recentSources = new Set(rawRecentRuns.map((r) => r.source));
  const snapshot = report.runsSnapshot ?? [];
  if (
    (snapshot.length > 0 &&
      recentSources.size > 0 &&
      !snapshot.some((r) => recentSources.has(r.source))) ||
    (snapshot.length === 0 && report.runsCount > 0)
  ) {
    return { hasChanges: false, addedRuns: [], updatedRuns: [], fingerprint: '', reason: '' };
  }
  const { addedRuns, updatedRuns: allUpdatedRuns } = mergeInitialRunsWithRecent({
    initialSnapshot: report.runsSnapshot,
    rawRecentRuns,
    runCorrections,
    weekStartDate: report.weekStartDate,
    weekEndDate: report.weekEndDate,
    timezone,
  });
  // Manual amendments still pick up renames.
  const snapshotById = new Map(snapshot.map((r) => [r.id, r]));
  const updatedRuns = allUpdatedRuns.filter((run) => {
    const prev = snapshotById.get(run.id);
    return !prev || hasRunMateriallyChanged(withoutRunName(prev), withoutRunName(run));
  });

  if (addedRuns.length === 0 && updatedRuns.length === 0) {
    return {
      hasChanges: false,
      addedRuns: [],
      updatedRuns: [],
      fingerprint: '',
      reason: '',
    };
  }

  const fingerprintPayload = {
    added: addedRuns
      .map((r) => ({
        id: r.id,
        d: Math.round(r.distanceMeters),
        t: Math.round(r.movingTimeSeconds),
        e: Math.round(r.totalElevationGainMeters),
        hr: r.averageHeartrate ?? null,
        c: r.correction?.reason ?? null,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    updated: updatedRuns
      .map((r) => ({
        id: r.id,
        sp: r.sportType,
        d: Math.round(r.distanceMeters),
        t: Math.round(r.movingTimeSeconds),
        e: Math.round(r.totalElevationGainMeters),
        hr: r.averageHeartrate ?? null,
        mhr: r.maxHeartrate ?? null,
        rpe: r.perceivedExertion ?? null,
        desc: (r.description ?? '').trim(),
        c: r.correction?.reason ?? null,
        ov: r.correction?.overrides ?? null,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };

  const fingerprint = crypto
    .createHash('sha1')
    .update(JSON.stringify(fingerprintPayload))
    .digest('hex');

  const parts: string[] = [];
  if (addedRuns.length > 0) {
    parts.push(`${addedRuns.length} new ${addedRuns.length === 1 ? 'run' : 'runs'}`);
  }
  if (updatedRuns.length > 0) {
    parts.push(`${updatedRuns.length} updated ${updatedRuns.length === 1 ? 'run' : 'runs'}`);
  }

  return {
    hasChanges: true,
    addedRuns,
    updatedRuns,
    fingerprint,
    reason: `Previous week (${report.weekStartDate}–${report.weekEndDate}) data changed: ${parts.join(', ')}`,
  };
}

function applyDefaultScheduledTimesToPlan(
  plan: PlannedWorkout[],
  previousPlan?: PlannedWorkout[]
): PlannedWorkout[] {
  const defaultTimes = getDefaultWorkoutTimes();
  const prevByDate = new Map<string, PlannedWorkout>();
  for (const prev of previousPlan ?? []) {
    if (prev.date) prevByDate.set(prev.date, prev);
  }
  return plan.map((workout) => {
    if (!hasScheduledWorkoutActivity(workout)) {
      const { scheduledTime: _t, scheduledTimeCustomized: _c, ...rest } = workout;
      return rest;
    }
    const prev = prevByDate.get(workout.date);
    if (prev?.scheduledTimeCustomized && normalizeScheduledTime(prev.scheduledTime)) {
      return {
        ...workout,
        scheduledTime: normalizeScheduledTime(prev.scheduledTime),
        scheduledTimeCustomized: true,
      };
    }
    const explicit = normalizeScheduledTime(workout.scheduledTime);
    const defaultForDay = defaultTimes[getWeekdayKeyFromDateIso(workout.date)];
    return {
      ...workout,
      scheduledTime: explicit ?? defaultForDay,
    };
  });
}

function filterRunsToWindow(
  runs: SyncedRun[],
  startDate: string,
  endDate: string | undefined,
  timezone?: string
): SyncedRun[] {
  return runs.filter((run) => {
    const date = getRunLocalDateIso(run.startDate, timezone, run.startDateLocal);
    return date >= startDate && (!endDate || date <= endDate);
  });
}

function getInclusiveSpanDays(startIso: string, endIso: string): number {
  const diff = diffDaysIso(endIso, startIso);
  if (!Number.isFinite(diff) || diff < 0) return 7;
  return Math.max(1, diff + 1);
}

/** Saves freshly fetched runs. Returns the IDs of runs that turned out to be deleted. */
function updateLiveRunsCacheFromFetch(
  dataSource: DataSourceMode,
  rawRuns: SyncedRun[],
  fetchLookbackDays: number,
  standardLookbackDays: number,
  now: Date,
  timezone?: string
): string[] {
  const windowStartIso = new Date(
    now.getTime() - fetchLookbackDays * 86400_000 + 60_000
  ).toISOString();
  // Apple Health and Garmin manage their own full workout stores; avoid pruning from a short window.
  if (isHealthDataSource(dataSource)) return [];
  const { deletedIds } = reconcileSyncedRunsInWindow(rawRuns, {
    source: dataSource,
    windowStartIso,
    timezone,
  });
  // Later syncs won't report these deletions again, so take the runs out of saved plans now.
  if (deletedIds.length > 0) {
    syncMatchedRunsToReports({
      dataSource,
      runs: [],
      timezone,
      deletedRunIds: new Set(deletedIds),
    });
  }
  if (fetchLookbackDays >= standardLookbackDays) {
    const cutoffMs = now.getTime() - standardLookbackDays * 86400_000;
    const liveCacheRuns =
      fetchLookbackDays === standardLookbackDays
        ? rawRuns
        : rawRuns.filter((r) => new Date(r.startDate).getTime() >= cutoffMs);
    saveLiveRunsCache({
      source: dataSource,
      lookbackDays: standardLookbackDays,
      fetchedAt: now.toISOString(),
      runs: liveCacheRuns,
    });
  } else {
    saveLiveRunsCache({
      source: dataSource,
      lookbackDays: fetchLookbackDays,
      fetchedAt: now.toISOString(),
      runs: rawRuns,
    });
  }
  return deletedIds;
}

export interface AmendReviewResult {
  report: WeeklyReportRecord;
  amended: boolean;
  summary: string;
}

interface ReviewAmendmentInputs {
  report?: WeeklyReportRecord;
  races: RaceEvent[];
  memories: CoachMemory[];
  runCorrections: RunCorrection[];
  runNotes: RunNote[];
}

/** The workouts planned for a date range, from the newest report that covers each day. */
function collectPlannedWorkouts(
  reports: WeeklyReportRecord[],
  startDate: string,
  endDate: string
): PlannedWorkout[] {
  const byDate = new Map<string, PlannedWorkout>();
  for (const report of reports) {
    for (const workout of report.analysis.plan ?? []) {
      if (workout.date >= startDate && workout.date <= endDate && !byDate.has(workout.date)) {
        byDate.set(workout.date, workout);
      }
    }
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

export async function amendWeeklyReviewReport(options: {
  reportId: string;
  triggerType: 'manual' | 'scheduled' | 'webhook';
  reason?: string;
  requestSource?: 'coach_chat' | 'follow_up_answers';
  force?: boolean;
  extendWindowToToday?: boolean;
  autoTriggered?: boolean;
  allowDemoFallback?: boolean;
  now?: Date;
  fetchRunsOverride?: (source: DataSourceMode, lookbackDays: number) => Promise<SyncedRun[]>;
  inputs?: ReviewAmendmentInputs;
  commitProposal?: (result: AmendReviewResult) => void;
}): Promise<AmendReviewResult> {
  const {
    reportId,
    triggerType,
    reason,
    force = false,
    extendWindowToToday = true,
    autoTriggered = false,
  } = options;
  const now = options.now ?? new Date();
  const schedule = getScheduleConfig();
  const athlete = getAthleteProfile();
  const fetchRuns =
    options.fetchRunsOverride ??
    ((source: DataSourceMode, days: number) =>
      fetchRunsForSource(source, days, { syncGarmin: 'best_effort' }));
  const todayIso = getLocalDateIso(now, schedule.timezone);

  const originalReport = getWeeklyReportById(reportId);
  if (!originalReport) {
    throw new Error('Target weekly review report not found.');
  }
  const amendTarget = options.inputs?.report ?? originalReport;

  const dataSource = runSourceForRecord(amendTarget.dataSource, getDataSource());
  const previousReports = listWeeklyReports(5, dataSource);
  const isInitialReview =
    previousReports.length === 1 && previousReports[0].id === amendTarget.id;
  const standardLookbackDays = schedule.lookbackDays ?? 7;

  try {
    const daysSinceInitialEnd = Math.max(
      0,
      Math.round(
        (new Date(`${todayIso}T12:00:00Z`).getTime() -
          new Date(`${amendTarget.weekEndDate}T12:00:00Z`).getTime()) /
          86400_000
      )
    );
    const daysSinceWeekStart = Math.max(
      0,
      Math.round(
        (new Date(`${todayIso}T12:00:00Z`).getTime() -
          new Date(`${amendTarget.weekStartDate}T12:00:00Z`).getTime()) /
          86400_000
      )
    );
    const sourceChanged =
      amendTarget.dataSource !== dataSource ||
      amendTarget.runsSnapshot.some((run) => run.source !== dataSource);
    // A review written before its week ended can still take in the rest of that week, but never
    // runs from the week it planned: those belong to the next review.
    const planStartDate = amendTarget.planStartDate || amendTarget.analysis.plan[0]?.date;
    const lastReviewableDate = planStartDate ? addDaysIso(planStartDate, -1) : todayIso;
    const extendedWeekEndDate = todayIso < lastReviewableDate ? todayIso : lastReviewableDate;
    const shouldExtendWindow =
      extendWindowToToday && extendedWeekEndDate > amendTarget.weekEndDate;
    const fetchLookbackDays = sourceChanged
      ? Math.max(standardLookbackDays, daysSinceWeekStart + 2)
      : shouldExtendWindow
        ? Math.max(standardLookbackDays, daysSinceInitialEnd + 2)
        : Math.min(35, Math.max(standardLookbackDays, daysSinceWeekStart + 1));
    const rawRecentRuns = (await fetchRuns(dataSource, fetchLookbackDays)).map((r) =>
      stripRunNotes(stripRunCorrection(r))
    );
    const runCorrections = options.inputs?.runCorrections ?? listRunCorrections();
    const runNotes = options.inputs?.runNotes ?? listRunNotes();
    const races = options.inputs?.races ?? listRaces();
    const memories = options.inputs?.memories ?? listCoachMemories();
    const weekStartDate = amendTarget.weekStartDate;
    const weekEndDate = shouldExtendWindow ? extendedWeekEndDate : amendTarget.weekEndDate;
    const { mergedRuns, addedRuns: unmatchedRuns, updatedRuns } = mergeInitialRunsWithRecent({
      dataSource,
      initialSnapshot: amendTarget.runsSnapshot,
      rawRecentRuns,
      runCorrections,
      weekStartDate,
      weekEndDate,
      timezone: schedule.timezone,
    });
    // Within the original window different provider IDs are not evidence of new training.
    const addedRuns = sourceChanged
      ? unmatchedRuns.filter((run) =>
          getRunLocalDateIso(run.startDate, schedule.timezone, run.startDateLocal) > amendTarget.weekEndDate
        )
      : unmatchedRuns;

    const sinceIso = amendTarget.amendedAt ?? amendTarget.createdAt;
    const addedOrUpdatedMemories = memories.filter((m) => m.updatedAt > sinceIso);
    const addedRaces = races.filter((r) => r.createdAt > sinceIso);
    const addedOrUpdatedCorrections = runCorrections.filter((c) => c.updatedAt > sinceIso);
    const athleteProfileUpdatedAt = getKvUpdatedAt('athlete_profile');
    const athleteProfileUpdated = Boolean(
      athleteProfileUpdatedAt && athleteProfileUpdatedAt > sinceIso
    );
    const coachContextUpdatedAt = getKvUpdatedAt('coach_context_updated_at');
    const otherContextUpdated = Boolean(
      coachContextUpdatedAt && coachContextUpdatedAt > sinceIso
    );
    const canUpgradePreview =
      amendTarget.generatorMode === 'demo_fallback' &&
      checkWorkspaceCoachAvailability('weekly_review').available;

    const runsChanged =
      sourceChanged ||
      addedRuns.length > 0 ||
      updatedRuns.length > 0 ||
      mergedRuns.length !== amendTarget.runsSnapshot.length;
    const contextChanged =
      addedOrUpdatedMemories.length > 0 ||
      addedRaces.length > 0 ||
      addedOrUpdatedCorrections.length > 0 ||
      athleteProfileUpdated ||
      otherContextUpdated ||
      canUpgradePreview;
    const hasExtraData = runsChanged || (!autoTriggered && contextChanged);

    const updateRunCache = () =>
      updateLiveRunsCacheFromFetch(
        dataSource,
        rawRecentRuns,
        fetchLookbackDays,
        standardLookbackDays,
        now,
        schedule.timezone
      );

    if (!hasExtraData && !force) {
      if (!getWeeklyReportById(reportId)) throw new Error('Target weekly review report was deleted.');
      updateRunCache();
      const currentReport = getWeeklyReportById(reportId)!;
      const summary = `No new runs or coaching data added since ${isInitialReview ? 'initial' : 'prior'} review (${formatLogDateRange(amendTarget.weekStartDate, amendTarget.weekEndDate)}); kept review unchanged.`;
      appendSchedulerLog({
        id: crypto.randomUUID(),
        timestamp: now.toISOString(),
        triggerType,
        status: 'success',
        message: isInitialReview
          ? `No new runs or coaching data added since initial review (${amendTarget.weekStartDate}–${amendTarget.weekEndDate}); kept initial review unchanged.`
          : summary,
        reportId: amendTarget.id,
      });
      return { report: currentReport, amended: false, summary };
    }

    const spanDays = getInclusiveSpanDays(weekStartDate, weekEndDate);
    const trimmedReason = reason?.trim() || undefined;

    const amendment: ReviewAmendmentContext = {
      baseReport: amendTarget,
      sourceChanged,
      sinceIso,
      extendedWeekEndDate: weekEndDate,
      addedRuns,
      updatedRuns,
      addedOrUpdatedMemories,
      addedRaces,
      addedOrUpdatedCorrections,
      athleteProfileUpdated,
      otherContextUpdated,
      chatReason: trimmedReason,
      ...(options.requestSource ? { requestSource: options.requestSource } : {}),
      autoTriggered,
    };

    const previousPlanWorkouts = collectPlannedWorkouts(
      previousReports.filter((report) => report.id !== amendTarget.id),
      weekStartDate,
      weekEndDate
    );
    const { analysis, retiredNotes, generatorMode, modelUsed } = await generateWeeklyCoachingReview(
      mergedRuns,
      athlete,
      previousReports,
      races,
      {
        allowDemoFallback: options.allowDemoFallback ?? false,
        schedule,
        lookbackDays: spanDays,
        isInitialReview,
        assessments: listAssessments(8, dataSource),
        activeRoadmap: getActiveRoadmap(dataSource),
        roadmaps: listRoadmaps(8, dataSource),
        previousPlanWorkouts,
        stepResults: describeStepResults(previousPlanWorkouts, dataSource, athlete.units),
        memories,
        runCorrections,
        runNotes,
        now,
        amendment,
      }
    );

    const recentCorrected = applyRunCorrections(rawRecentRuns, runCorrections);
    const matchingRunsById = new Map<string, SyncedRun>();
    for (const r of mergedRuns) matchingRunsById.set(r.id, r);
    for (const r of recentCorrected) matchingRunsById.set(r.id, r);
    const matchedPlan = matchPlanWorkouts(
      applyDefaultScheduledTimesToPlan(analysis.plan, amendTarget.analysis.plan),
      Array.from(matchingRunsById.values()),
      {
        timezone: schedule.timezone,
        dataSource,
      }
    );

    const stats = computeRunStats(mergedRuns);
    const amendedReport: WeeklyReportRecord = {
      ...amendTarget,
      amendedAt: now.toISOString(),
      planVdot: getCurrentVdot(),
      weekStartDate,
      weekEndDate,
      planStartDate: matchedPlan.plan[0]?.date ?? amendTarget.planStartDate,
      planEndDate: matchedPlan.plan[matchedPlan.plan.length - 1]?.date ?? amendTarget.planEndDate,
      dataSource,
      generatorMode,
      modelUsed,
      runsCount: mergedRuns.length,
      totalDistanceKm: stats.totalDistanceKm,
      totalMovingSeconds: stats.totalMovingSeconds,
      totalElevationMeters: Math.round(stats.totalElevationMeters),
      avgHeartrate: stats.avgHeartrate,
      runsSnapshot: mergedRuns,
      analysis: {
        ...analysis,
        plan: matchedPlan.plan,
        // Preview (no-AI) amendments write no questions; keep the ones already asked.
        followUpQuestions:
          analysis.followUpQuestions ?? amendTarget.analysis.followUpQuestions,
      },
    };

    const deltaParts: string[] = [];
    if (sourceChanged) deltaParts.push(`runs refreshed from ${dataSourceLabel(dataSource)}`);
    if (addedRuns.length > 0) {
      const addedKm =
        Math.round(addedRuns.reduce((acc, r) => acc + r.distanceMeters / 1000, 0) * 10) / 10;
      deltaParts.push(
        `${addedRuns.length} new ${addedRuns.length === 1 ? 'run' : 'runs'} (+${formatLogDistance(addedKm)})`
      );
    }
    if (updatedRuns.length > 0) {
      deltaParts.push(
        `${updatedRuns.length} updated ${updatedRuns.length === 1 ? 'run' : 'runs'}`
      );
    }
    if (addedOrUpdatedMemories.length > 0) {
      deltaParts.push(
        `${addedOrUpdatedMemories.length} ${addedOrUpdatedMemories.length === 1 ? 'note' : 'notes'}`
      );
    }
    if (addedRaces.length > 0) {
      deltaParts.push(`${addedRaces.length} ${addedRaces.length === 1 ? 'race' : 'races'}`);
    }
    if (athleteProfileUpdated) {
      deltaParts.push('profile update');
    }
    if (deltaParts.length === 0) {
      deltaParts.push(
        options.requestSource === 'follow_up_answers'
          ? 'follow-up answers'
          : trimmedReason
            ? 'coach chat request'
          : canUpgradePreview
            ? 'live AI upgrade'
            : 'updated coaching context'
      );
    }

    const deltaLabel = deltaParts.join(', ');
    const reviewLabel = isInitialReview ? 'initial baseline review' : 'weekly review';
    const verb = autoTriggered ? 'Auto-amended' : 'Amended';
    const summary = `${verb} ${reviewLabel} (${formatLogDateRange(weekStartDate, weekEndDate)}) with ${deltaLabel}`;

    const result = { report: amendedReport, amended: true, summary };
    withTransaction(() => {
      if (!isDeepStrictEqual(getWeeklyReportById(reportId), originalReport)) {
        throw new Error('The report changed during the amendment. Retry to include your latest edits.');
      }
      const deletedRunIds = new Set(updateRunCache());
      amendedReport.analysis.plan = matchSyncedRunsToPlan(amendedReport.analysis.plan, [], {
        deletedRunIds,
      }).plan;
      options.commitProposal?.(result);
      saveWeeklyReport(amendedReport);
      const cleanupLabel = retireOutdatedNotes(retiredNotes, memories);
      appendSchedulerLog({
        id: crypto.randomUUID(),
        timestamp: now.toISOString(),
        triggerType,
        status: 'success',
        message: `${verb} ${reviewLabel} (${spanDays} days) with ${deltaLabel} · ${mergedRuns.length} runs, ${formatLogDistance(stats.totalDistanceKm)} ${describeLogGenerator(dataSource, modelUsed)}${cleanupLabel}`,
        reportId: amendedReport.id,
      });
    });

    triggerGarminWorkoutPushInBackground();
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    appendSchedulerLog({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      triggerType,
      status: 'error',
      message,
    });
    throw err;
  }
}

function saveAssessmentRoadmap(params: {
  roadmapDraft?: ProposedRoadmapDraft;
  fallbackStartDate: string;
  todayIso: string;
  now: Date;
  dataSource: DataSourceMode;
  generatorMode: GeneratorMode;
  modelUsed: string;
  assessmentId: string;
  runs: SyncedRun[];
  races: RaceEvent[];
  athlete: AthleteProfile;
  schedule: ScheduleConfig;
  lookbackDays: number;
}): MacrocycleRoadmap {
  const effectiveRoadmapDraft =
    params.roadmapDraft && params.roadmapDraft.endDate > params.todayIso
      ? params.roadmapDraft
      : buildFallbackRoadmapDraft({
          runs: params.runs,
          races: params.races,
          startDate: params.fallbackStartDate,
          endDate: computeDefaultRoadmapEndDate({
            todayIso: params.todayIso,
            startDate: params.fallbackStartDate,
            races: params.races,
            athlete: params.athlete,
            schedule: params.schedule,
          }),
          lookbackDays: params.lookbackDays,
        });

  return saveRoadmap({
    id: crypto.randomUUID(),
    createdAt: params.now.toISOString(),
    dataSource: params.dataSource,
    generatorMode: params.generatorMode,
    modelUsed: params.modelUsed,
    title: effectiveRoadmapDraft.title,
    summary: effectiveRoadmapDraft.summary,
    startDate: effectiveRoadmapDraft.startDate,
    endDate: effectiveRoadmapDraft.endDate,
    goalRaceId: effectiveRoadmapDraft.goalRaceId,
    goalRaceName: effectiveRoadmapDraft.goalRaceName,
    goalRaceDate: effectiveRoadmapDraft.goalRaceDate,
    sourceAssessmentId: params.assessmentId,
    phases: effectiveRoadmapDraft.phases,
  });
}

export interface AssessmentJobResult {
  assessment: AssessmentRecord;
  roadmap: MacrocycleRoadmap;
}

export async function runAssessmentJob(options?: {
  triggerType?: AssessmentTriggerType;
  reason?: string;
  race?: RaceEvent;
  lookbackDaysOverride?: number;
  dataSourceOverride?: DataSourceMode;
  allowDemoFallback?: boolean;
  now?: Date;
  fetchRunsOverride?: (source: DataSourceMode, lookbackDays: number) => Promise<SyncedRun[]>;
}): Promise<AssessmentJobResult> {
  const triggerType: AssessmentTriggerType = options?.triggerType ?? 'end_of_cycle';
  const now = options?.now ?? new Date();
  const schedule = getScheduleConfig();
  const dataSource = options?.dataSourceOverride ?? getDataSource();
  const standardLookbackDays = schedule.lookbackDays ?? 7;
  const athlete = getAthleteProfile();
  const fetchRuns = options?.fetchRunsOverride ?? fetchRunsForSource;
  const todayIso = getLocalDateIso(now, schedule.timezone);
  const windowEndDate = todayIso;
  const previousRoadmap = getActiveRoadmap(dataSource);

  let windowStartDate: string;
  let lookbackDays: number;
  if (
    previousRoadmap &&
    triggerType !== 'initial' &&
    previousRoadmap.startDate <= windowEndDate &&
    diffDaysIso(windowEndDate, previousRoadmap.startDate) < 365
  ) {
    windowStartDate = previousRoadmap.startDate;
    lookbackDays = Math.max(1, diffDaysIso(windowEndDate, windowStartDate) + 1);
  } else {
    lookbackDays = Math.max(
      14,
      Math.min(365, Math.round(options?.lookbackDaysOverride ?? schedule.assessmentLookbackDays ?? 84))
    );
    windowStartDate = addDaysIso(windowEndDate, -(lookbackDays - 1));
  }
  const fetchLookbackDays = Math.max(14, lookbackDays + 1);

  try {
    const rawRuns = (await fetchRuns(dataSource, fetchLookbackDays)).map((r) =>
      stripRunNotes(stripRunCorrection(r))
    );
    updateLiveRunsCacheFromFetch(
      dataSource,
      rawRuns,
      fetchLookbackDays,
      standardLookbackDays,
      now,
      schedule.timezone
    );

    const runCorrections = listRunCorrections();
    const runNotes = listRunNotes();
    const persistedInWindow = listSyncedRuns({
      source: dataSource,
      startDate: windowStartDate,
      endDate: windowEndDate,
      applyCorrections: true,
    });
    const fetchedCorrected = applyRunNotes(applyRunCorrections(rawRuns, runCorrections), runNotes);
    const runs = filterRunsToWindow(
      mergeRunsById(persistedInWindow, fetchedCorrected),
      windowStartDate,
      windowEndDate,
      schedule.timezone
    );

    const races = listRaces();
    const memories = listCoachMemories();
    const previousReports = listWeeklyReports(16, dataSource);
    const previousAssessments = listAssessments(8, dataSource);
    const previousRoadmaps = listRoadmaps(8, dataSource);

    const { markdown, roadmapDraft, generatorMode, modelUsed } =
      await generateMultiWeekAssessment({
        runs,
        athlete,
        previousReports,
        previousAssessments,
        previousRoadmap,
        previousRoadmaps,
        races,
        memories,
        runCorrections,
        runNotes,
        lookbackDays,
        windowStartDate,
        windowEndDate,
        triggerType,
        triggerReason: options?.reason?.trim() || undefined,
        race: options?.race,
        schedule,
        todayIso,
        allowDemoFallback: options?.allowDemoFallback ?? false,
      });

    const stats = computeRunStats(runs);
    const assessment: AssessmentRecord = {
      id: crypto.randomUUID(),
      createdAt: now.toISOString(),
      windowStartDate,
      windowEndDate,
      lookbackDays,
      dataSource,
      generatorMode,
      modelUsed,
      triggerType,
      triggerReason: options?.reason?.trim() || undefined,
      raceId: options?.race?.id,
      raceName: options?.race?.name,
      ...(previousRoadmap && triggerType !== 'initial' ? { roadmapId: previousRoadmap.id } : {}),
      runsCount: runs.length,
      totalDistanceKm: stats.totalDistanceKm,
      totalMovingSeconds: stats.totalMovingSeconds,
      totalElevationMeters: Math.round(stats.totalElevationMeters),
      avgHeartrate: stats.avgHeartrate,
      markdown,
    };

    saveAssessment(assessment);

    const savedRoadmap = saveAssessmentRoadmap({
      roadmapDraft,
      fallbackStartDate: addDaysIso(todayIso, 1),
      todayIso,
      now,
      dataSource,
      generatorMode,
      modelUsed,
      assessmentId: assessment.id,
      runs,
      races,
      athlete,
      schedule,
      lookbackDays,
    });

    const weeksLabel = `${Math.max(1, Math.round(lookbackDays / 7))} weeks`;
    appendSchedulerLog({
      id: crypto.randomUUID(),
      timestamp: now.toISOString(),
      triggerType: 'scheduled',
      status: 'success',
      message: `End-of-cycle assessment (${weeksLabel}) and next roadmap "${savedRoadmap.title}" (${formatLogDateRange(savedRoadmap.startDate, savedRoadmap.endDate)}) · ${runs.length} runs, ${formatLogDistance(stats.totalDistanceKm)} ${describeLogGenerator(dataSource, modelUsed)}`,
    });

    return {
      assessment,
      roadmap: savedRoadmap,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    appendSchedulerLog({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      triggerType: 'scheduled',
      status: 'error',
      message: `Assessment failed: ${message}`,
    });
    throw err;
  }
}

export function buildEndOfCycleTriggerReason(roadmapTitle: string, raceName?: string): string {
  const title = roadmapTitle.trim();
  const race = raceName?.trim() || '';
  if (!title) {
    return race ? `End of macrocycle after ${race}` : 'End of macrocycle';
  }
  if (!race || title.toLowerCase().includes(race.toLowerCase())) {
    return `End of macrocycle (${title})`;
  }
  return `End of macrocycle (${title}) after ${race}`;
}

/**
 * The end-of-cycle assessment behind the active roadmap, when the weekly review that should have
 * followed it failed. The retry attaches it, since the new roadmap means it won't run again.
 */
function findUnreportedCycleAssessment(
  activeRoadmap: MacrocycleRoadmap | null,
  assessments: AssessmentRecord[],
  previousReports: WeeklyReportRecord[]
): AssessmentRecord | undefined {
  if (!activeRoadmap?.sourceAssessmentId) return undefined;
  const assessment = assessments.find((a) => a.id === activeRoadmap.sourceAssessmentId);
  if (assessment?.triggerType !== 'end_of_cycle') return undefined;
  const alreadyReported = previousReports.some(
    (r) => r.assessmentId === assessment.id || r.createdAt >= assessment.createdAt
  );
  return alreadyReported ? undefined : assessment;
}

export interface WeeklyReviewJobResult {
  report: WeeklyReportRecord;
  assessment?: AssessmentRecord;
  roadmap?: MacrocycleRoadmap;
  /** Set when the run amended the review that already planned its week instead of writing one. */
  amendment?: { amended: boolean; summary: string };
}

export async function runWeeklyReviewJob(options?: {
  triggerType?: 'manual' | 'scheduled' | 'webhook';
  dataSourceOverride?: DataSourceMode;
  lookbackDaysOverride?: number;
  allowDemoFallback?: boolean;
  now?: Date;
  fetchRunsOverride?: (source: DataSourceMode, lookbackDays: number) => Promise<SyncedRun[]>;
  onPhaseChange?: (kind: ActiveGenerationJobKind) => void;
}): Promise<WeeklyReviewJobResult> {
  const triggerType = options?.triggerType ?? 'manual';
  const now = options?.now ?? new Date();
  const schedule = getScheduleConfig();
  const dataSource = options?.dataSourceOverride ?? getDataSource();
  const previousReports = listWeeklyReports(12, dataSource);
  const previousAssessments = listAssessments(8, dataSource);
  const standardLookbackDays = schedule.lookbackDays ?? 7;
  const assessmentLookbackDays = schedule.assessmentLookbackDays ?? 84;
  const athlete = getAthleteProfile();
  const fetchRuns = options?.fetchRunsOverride ?? fetchRunsForSource;
  const todayIso = getLocalDateIso(now, schedule.timezone);

  const amendTarget = findReviewToAmend({
    triggerType,
    previousReports,
    schedule,
    now,
    lookbackDaysOverride: options?.lookbackDaysOverride,
  });

  if (amendTarget) {
    const { report, amended, summary } = await amendWeeklyReviewReport({
      reportId: amendTarget.id,
      triggerType,
      force: false,
      allowDemoFallback: options?.allowDemoFallback ?? false,
      now,
      fetchRunsOverride: options?.fetchRunsOverride,
    });
    return { report, amendment: { amended, summary } };
  }

  try {
    const isInitialReview = previousReports.length === 0;
    const lookbackDays =
      options?.lookbackDaysOverride ?? (isInitialReview ? assessmentLookbackDays : standardLookbackDays);

    const nextPlanDates = getAlignedPlanWeekDates(schedule.dayOfWeek, schedule.timezone, now);
    const reviewedWeekStart = addDaysIso(nextPlanDates[0].date, -7);
    const reviewedWeekEnd = addDaysIso(nextPlanDates[0].date, -1);
    // Fetch through the start of the oldest local date, including a buffer for
    // the difference between calendar-day and elapsed-time boundaries.
    const fetchLookbackDays = isInitialReview
      ? lookbackDays + 1
      : Math.max(lookbackDays, diffDaysIso(todayIso, reviewedWeekStart) + 2);
    const rawRuns = (await fetchRuns(dataSource, fetchLookbackDays)).map((r) =>
      stripRunNotes(stripRunCorrection(r))
    );
    updateLiveRunsCacheFromFetch(
      dataSource,
      rawRuns,
      fetchLookbackDays,
      standardLookbackDays,
      now,
      schedule.timezone
    );

    const runCorrections = listRunCorrections();
    const runNotes = listRunNotes();
    const fetchedCorrected = applyRunNotes(applyRunCorrections(rawRuns, runCorrections), runNotes);
    const races = listRaces();
    const memories = listCoachMemories();

    if (isInitialReview) {
      const windowEndDate = todayIso;
      const windowStartDate = addDaysIso(windowEndDate, -(lookbackDays - 1));
      const persistedInWindow = listSyncedRuns({
        source: dataSource,
        startDate: windowStartDate,
        endDate: windowEndDate,
        applyCorrections: true,
      });
      const runs = filterRunsToWindow(
        mergeRunsById(persistedInWindow, fetchedCorrected),
        windowStartDate,
        windowEndDate,
        schedule.timezone
      );
      const firstPlan = getFirstPlanDates(schedule.dayOfWeek, todayIso);

      const { analysis, assessmentMarkdown, roadmapDraft, generatorMode, modelUsed } =
        await generateWeeklyCoachingReview(runs, athlete, previousReports, races, {
          allowDemoFallback: options?.allowDemoFallback ?? false,
          schedule,
          lookbackDays,
          isInitialReview: true,
          assessments: previousAssessments,
          planDates: firstPlan.dates,
          isPartialFirstWeek: firstPlan.isPartialWeek,
          windowStartDate,
          windowEndDate,
          memories,
          runCorrections,
          runNotes,
          now,
        });

      const stats = computeRunStats(runs);
      const assessment: AssessmentRecord = {
        id: crypto.randomUUID(),
        createdAt: now.toISOString(),
        windowStartDate,
        windowEndDate,
        lookbackDays,
        dataSource,
        generatorMode,
        modelUsed,
        triggerType: 'initial',
        triggerReason: 'Initial multi-week baseline assessment',
        runsCount: runs.length,
        totalDistanceKm: stats.totalDistanceKm,
        totalMovingSeconds: stats.totalMovingSeconds,
        totalElevationMeters: Math.round(stats.totalElevationMeters),
        avgHeartrate: stats.avgHeartrate,
        markdown: assessmentMarkdown?.trim() || analysis.reviewMarkdown || '# Initial Assessment',
      };
      saveAssessment(assessment);

      const savedRoadmap = saveAssessmentRoadmap({
        roadmapDraft,
        fallbackStartDate: firstPlan.dates[0]?.date ?? addDaysIso(todayIso, 1),
        todayIso,
        now,
        dataSource,
        generatorMode,
        modelUsed,
        assessmentId: assessment.id,
        runs,
        races,
        athlete,
        schedule,
        lookbackDays,
      });

      const matchedPlan = matchPlanWorkouts(
        applyDefaultScheduledTimesToPlan(analysis.plan),
        runs,
        {
          timezone: schedule.timezone,
          dataSource,
        }
      );

      const report: WeeklyReportRecord = {
        id: crypto.randomUUID(),
        createdAt: now.toISOString(),
        assessmentId: assessment.id,
        planVdot: getCurrentVdot(),
        weekStartDate: windowStartDate,
        weekEndDate: windowEndDate,
        planStartDate: matchedPlan.plan[0]?.date ?? firstPlan.dates[0].date,
        planEndDate:
          matchedPlan.plan[matchedPlan.plan.length - 1]?.date ??
          firstPlan.dates[firstPlan.dates.length - 1].date,
        dataSource,
        generatorMode,
        modelUsed,
        triggerType,
        runsCount: runs.length,
        totalDistanceKm: stats.totalDistanceKm,
        totalMovingSeconds: stats.totalMovingSeconds,
        totalElevationMeters: Math.round(stats.totalElevationMeters),
        avgHeartrate: stats.avgHeartrate,
        runsSnapshot: runs,
        analysis: {
          ...analysis,
          reviewMarkdown: '', // Initial review is saved as an Assessment, not a weekly review
          plan: matchedPlan.plan,
        },
      };
      saveWeeklyReport(report);
      triggerGarminWorkoutPushInBackground();

      const weeksLabel = `${Math.max(1, Math.round(lookbackDays / 7))} weeks`;
      const planLabel = firstPlan.isPartialWeek
        ? `${matchedPlan.plan.length}-day partial first plan`
        : `${matchedPlan.plan.length}-day first plan`;
      appendSchedulerLog({
        id: crypto.randomUUID(),
        timestamp: now.toISOString(),
        triggerType,
        status: 'success',
        message: `Initial assessment (${weeksLabel}), roadmap "${savedRoadmap.title}" (${formatLogDateRange(savedRoadmap.startDate, savedRoadmap.endDate)}) and ${planLabel} · ${runs.length} runs, ${formatLogDistance(stats.totalDistanceKm)} ${describeLogGenerator(dataSource, modelUsed)}`,
        reportId: report.id,
      });

      return {
        report,
        assessment,
        roadmap: savedRoadmap,
      };
    }

    // Subsequent weekly review: review ONLY if the immediately preceding week had a plan
    // Collect planned workouts from the most recent report(s) covering the reviewed week
    const previousPlanWorkouts = collectPlannedWorkouts(
      previousReports,
      reviewedWeekStart,
      reviewedWeekEnd
    );
    const hasPlannedPreviousWeek = previousPlanWorkouts.length > 0;

    // Keep both the review inputs and its stored totals inside the attached week.
    const weekStartDate = hasPlannedPreviousWeek
      ? previousPlanWorkouts[0].date
      : reviewedWeekStart;
    const weekEndDate =
      todayIso >= reviewedWeekStart && todayIso <= reviewedWeekEnd ? todayIso : reviewedWeekEnd;
    const runs = filterRunsToWindow(fetchedCorrected, weekStartDate, weekEndDate, schedule.timezone);
    const priorActiveRoadmap = getActiveRoadmap(dataSource);

    // Assessments always happen automatically at the end of a macrocycle, never in the middle.
    // Run the end-of-cycle assessment and build the next roadmap *first* so the upcoming week's
    // plan is anchored to the new cycle and sees the fresh assessment.
    let triggeredAssessment: AssessmentRecord | undefined;
    let triggeredRoadmap: MacrocycleRoadmap | undefined;
    if (priorActiveRoadmap && priorActiveRoadmap.endDate <= todayIso) {
      options?.onPhaseChange?.('assessment');
      try {
        const matchedRace = priorActiveRoadmap.goalRaceId
          ? races.find((r) => r.id === priorActiveRoadmap.goalRaceId)
          : undefined;
        const jobRes = await runAssessmentJob({
          triggerType: 'end_of_cycle',
          reason: buildEndOfCycleTriggerReason(priorActiveRoadmap.title, matchedRace?.name),
          race: matchedRace,
          dataSourceOverride: dataSource,
          allowDemoFallback: options?.allowDemoFallback ?? false,
          now,
          fetchRunsOverride: options?.fetchRunsOverride,
        });
        triggeredAssessment = jobRes.assessment;
        triggeredRoadmap = jobRes.roadmap;
      } catch (assessErr) {
        console.error('[reviewEngine] End-of-macrocycle assessment execution failed:', assessErr);
      } finally {
        options?.onPhaseChange?.('weekly_review');
      }
    } else if (priorActiveRoadmap) {
      triggeredAssessment = findUnreportedCycleAssessment(
        priorActiveRoadmap,
        previousAssessments,
        previousReports
      );
      if (triggeredAssessment) triggeredRoadmap = priorActiveRoadmap;
    }

    const activeRoadmap = getActiveRoadmap(dataSource);
    const assessmentsForReview = listAssessments(8, dataSource);
    const previousRoadmaps = listRoadmaps(8, dataSource);

    const { analysis, retiredNotes, generatorMode, modelUsed } =
      await generateWeeklyCoachingReview(runs, athlete, previousReports, races, {
        allowDemoFallback: options?.allowDemoFallback ?? false,
        schedule,
        lookbackDays: getInclusiveSpanDays(weekStartDate, weekEndDate),
        recentRuns: fetchedCorrected,
        isInitialReview: false,
        assessments: assessmentsForReview,
        activeRoadmap,
        roadmaps: previousRoadmaps,
        previousPlanWorkouts,
        stepResults: describeStepResults(previousPlanWorkouts, dataSource, athlete.units),
        hasPlannedPreviousWeek,
        planDates: nextPlanDates,
        isPartialFirstWeek: false,
        memories,
        runCorrections,
        runNotes,
        now,
      });

    const matchedPlan = matchPlanWorkouts(
      applyDefaultScheduledTimesToPlan(analysis.plan),
      fetchedCorrected,
      {
        timezone: schedule.timezone,
        dataSource,
      }
    );
    const stats = computeRunStats(runs);

    const report: WeeklyReportRecord = {
      id: crypto.randomUUID(),
      createdAt: now.toISOString(),
      ...(triggeredAssessment ? { assessmentId: triggeredAssessment.id } : {}),
      planVdot: getCurrentVdot(),
      weekStartDate,
      weekEndDate,
      planStartDate: matchedPlan.plan[0]?.date ?? nextPlanDates[0].date,
      planEndDate:
        matchedPlan.plan[matchedPlan.plan.length - 1]?.date ??
        nextPlanDates[nextPlanDates.length - 1].date,
      dataSource,
      generatorMode,
      modelUsed,
      triggerType,
      runsCount: runs.length,
      totalDistanceKm: stats.totalDistanceKm,
      totalMovingSeconds: stats.totalMovingSeconds,
      totalElevationMeters: Math.round(stats.totalElevationMeters),
      avgHeartrate: stats.avgHeartrate,
      runsSnapshot: runs,
      analysis: {
        ...analysis,
        reviewMarkdown: hasPlannedPreviousWeek ? analysis.reviewMarkdown : '',
        plan: matchedPlan.plan,
      },
    };

    saveWeeklyReport(report);
    triggerGarminWorkoutPushInBackground();
    const cleanupLabel = retireOutdatedNotes(retiredNotes, memories);

    appendSchedulerLog({
      id: crypto.randomUUID(),
      timestamp: now.toISOString(),
      triggerType,
      status: 'success',
      message: hasPlannedPreviousWeek
        ? `Weekly review and next plan · ${runs.length} runs, ${formatLogDistance(stats.totalDistanceKm)} ${describeLogGenerator(dataSource, modelUsed)}${cleanupLabel}`
        : `Next weekly plan (no prior plan to review) · ${runs.length} runs ${describeLogGenerator(dataSource, modelUsed)}${cleanupLabel}`,
      reportId: report.id,
    });

    return {
      report,
      ...(triggeredAssessment ? { assessment: triggeredAssessment } : {}),
      ...(triggeredRoadmap ? { roadmap: triggeredRoadmap } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    appendSchedulerLog({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      triggerType,
      status: 'error',
      message,
    });
    throw err;
  }
}
