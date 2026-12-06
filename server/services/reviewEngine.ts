import crypto from 'node:crypto';
import type {
  DataSourceMode,
  LiveRunsSyncState,
  RunCorrection,
  ScheduleConfig,
  StravaRun,
  WeeklyReportRecord,
} from '../../shared/types.js';
import {
  applyRunCorrections,
  runCorrectionOverridesEqual,
  stripRunCorrection,
} from '../../shared/runCorrections.js';
import { matchSyncedRunsToPlan } from '../../shared/workoutUtils.js';
import {
  appendSchedulerLog,
  getAthleteProfile,
  getDataSource,
  getKvUpdatedAt,
  getLiveRunsCache,
  getScheduleConfig,
  getWeeklyReportById,
  listCoachMemories,
  listRaces,
  listRunCorrections,
  listSyncedRuns,
  listWeeklyReports,
  reconcileSyncedRunsInWindow,
  saveLiveRunsCache,
  saveWeeklyReport,
} from '../db.js';
import { checkWorkspaceCoachAvailability } from './aiProvider.js';
import type { ReviewAmendmentContext } from './coachWorkspace.js';
import { getDemoRuns } from './demoData.js';
import { fetchStravaRunsViaApi } from './strava.js';
import {
  generateWeeklyCoachingReview,
  getAlignedPlanWeekDates,
  getLocalDateIso,
} from './weeklyCoach.js';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

export async function fetchRunsForSource(
  source: DataSourceMode,
  lookbackDays: number
): Promise<StravaRun[]> {
  if (source === 'strava_api') {
    return fetchStravaRunsViaApi(lookbackDays);
  }
  return getDemoRuns(lookbackDays);
}

export function getLiveRunsWithCorrections(): LiveRunsSyncState | null {
  const cached = getLiveRunsCache();
  if (!cached) return null;
  const corrections = listRunCorrections();
  return {
    ...cached,
    runs: applyRunCorrections(cached.runs, corrections),
    fromCache: true,
  };
}

export interface LiveRunsSyncResult extends LiveRunsSyncState {
  updatedReports?: WeeklyReportRecord[];
  deletedRunIds?: string[];
}

export function syncMatchedRunsToReports(options?: {
  dataSource?: DataSourceMode;
  runs?: StravaRun[];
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
      if (!live || live.source !== dataSource) return [];
      runs = live.runs;
    }
  }
  const deletedRunIds = options?.deletedRunIds;
  // Intentional: when no runs are in the sync window (and none were explicitly deleted),
  // skip matching so older matched runs outside the lookback window are preserved.
  if (runs.length === 0 && !deletedRunIds?.size) return [];

  const timezone = options?.timezone ?? getScheduleConfig().timezone;
  const reports = listWeeklyReports(options?.reportLimit ?? 20, dataSource);
  const updatedReports: WeeklyReportRecord[] = [];

  for (const report of reports) {
    const { plan, changed } = matchSyncedRunsToPlan(report.analysis.plan, runs, {
      timezone,
      dataSource: report.dataSource,
      deletedRunIds,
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

export async function syncLiveRuns(options?: {
  force?: boolean;
  maxAgeMs?: number;
  lookbackDaysOverride?: number;
}): Promise<LiveRunsSyncResult> {
  const source = getDataSource();
  const schedule = getScheduleConfig();
  const lookbackDays = options?.lookbackDaysOverride ?? schedule.lookbackDays ?? 7;
  const maxAgeMs = options?.maxAgeMs ?? FIFTEEN_MINUTES_MS;
  const corrections = listRunCorrections();

  if (!options?.force) {
    const cached = getLiveRunsCache();
    if (
      cached &&
      cached.source === source &&
      cached.lookbackDays === lookbackDays &&
      Date.now() - new Date(cached.fetchedAt).getTime() < maxAgeMs
    ) {
      const correctedRuns = applyRunCorrections(cached.runs, corrections);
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
  const rawRuns = (await fetchRunsForSource(source, lookbackDays)).map(stripRunCorrection);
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
  const correctedRuns = applyRunCorrections(rawRuns, corrections);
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

export async function backfillRunHistory(options?: {
  days?: number;
  source?: DataSourceMode;
}): Promise<{
  source: DataSourceMode;
  days: number;
  fetchedCount: number;
  runs: StravaRun[];
  updatedReports: WeeklyReportRecord[];
}> {
  const source = options?.source ?? getDataSource();
  const schedule = getScheduleConfig();
  const days = Math.max(7, Math.min(365, Math.round(options?.days ?? 90)));
  const fetchStartedMs = Date.now();
  const rawRuns =
    source === 'strava_api'
      ? (await fetchStravaRunsViaApi(days, 10)).map(stripRunCorrection)
      : getDemoRuns(days).map(stripRunCorrection);

  const windowStartIso = new Date(fetchStartedMs - days * 86400_000 + 60_000).toISOString();
  const { deletedIds } = reconcileSyncedRunsInWindow(rawRuns, {
    source,
    windowStartIso,
    timezone: schedule.timezone,
  });
  const allRuns = listSyncedRuns({ source, applyCorrections: true });
  const updatedReports = syncMatchedRunsToReports({
    dataSource: source,
    runs: allRuns,
    timezone: schedule.timezone,
    reportLimit: 100,
    deletedRunIds: deletedIds.length > 0 ? new Set(deletedIds) : undefined,
  });

  return {
    source,
    days,
    fetchedCount: rawRuns.length,
    runs: allRuns,
    updatedReports,
  };
}

export function findInitialReviewToAmend(params: {
  triggerType: 'manual' | 'scheduled' | 'webhook';
  previousReports: WeeklyReportRecord[];
  schedule: ScheduleConfig;
  now?: Date;
  lookbackDaysOverride?: number;
}): WeeklyReportRecord | null {
  const { triggerType, previousReports, schedule, lookbackDaysOverride } = params;
  if (triggerType !== 'scheduled' && triggerType !== 'webhook') return null;
  if (lookbackDaysOverride !== undefined) return null;
  if (previousReports.length !== 1) return null;

  const initialReport = previousReports[0];
  const now = params.now ?? new Date();
  const targetPlanDates = getAlignedPlanWeekDates(schedule.dayOfWeek, schedule.timezone, now);
  const targetPlanStartDate = targetPlanDates[0]?.date;
  const targetPlanEndDate = targetPlanDates[targetPlanDates.length - 1]?.date;

  if (
    targetPlanStartDate &&
    targetPlanEndDate &&
    initialReport.planStartDate === targetPlanStartDate &&
    initialReport.planEndDate === targetPlanEndDate
  ) {
    return initialReport;
  }

  return null;
}

export function hasRunMateriallyChanged(prev: StravaRun, next: StravaRun): boolean {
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

export function mergeInitialRunsWithRecent(params: {
  initialSnapshot: StravaRun[];
  rawRecentRuns: StravaRun[];
  runCorrections: RunCorrection[];
  weekStartDate: string;
  weekEndDate?: string;
  timezone?: string;
}): {
  mergedRuns: StravaRun[];
  addedRuns: StravaRun[];
  updatedRuns: StravaRun[];
} {
  const { initialSnapshot, rawRecentRuns, runCorrections, weekStartDate, weekEndDate, timezone } =
    params;
  const initialById = new Map(initialSnapshot.map((r) => [r.id, r]));
  const mergedRawById = new Map<string, StravaRun>();

  for (const run of initialSnapshot) {
    mergedRawById.set(run.id, stripRunCorrection(run));
  }

  for (const rawRecent of rawRecentRuns) {
    const recent = stripRunCorrection(rawRecent);
    const existing = mergedRawById.get(recent.id);
    if (existing) {
      mergedRawById.set(recent.id, {
        ...recent,
        splits: recent.splits?.length ? recent.splits : existing.splits,
        description: recent.description ?? existing.description,
      });
    } else {
      const runLocalDate = getLocalDateIso(new Date(recent.startDate), timezone);
      if (runLocalDate >= weekStartDate && (!weekEndDate || runLocalDate <= weekEndDate)) {
        mergedRawById.set(recent.id, recent);
      }
    }
  }

  const mergedRawRuns = Array.from(mergedRawById.values()).sort(
    (a, b) => new Date(b.startDate).getTime() - new Date(a.startDate).getTime()
  );
  const mergedRuns = applyRunCorrections(mergedRawRuns, runCorrections);

  const addedRuns: StravaRun[] = [];
  const updatedRuns: StravaRun[] = [];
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
  addedRuns: StravaRun[];
  updatedRuns: StravaRun[];
  fingerprint: string;
  reason: string;
}

export function detectPreviousWeekDataChanges(params: {
  report: WeeklyReportRecord;
  rawRecentRuns: StravaRun[];
  runCorrections: RunCorrection[];
  timezone?: string;
}): PreviousWeekDataChangeDetection {
  const { report, rawRecentRuns, runCorrections, timezone } = params;
  const { addedRuns, updatedRuns } = mergeInitialRunsWithRecent({
    initialSnapshot: report.runsSnapshot,
    rawRecentRuns,
    runCorrections,
    weekStartDate: report.weekStartDate,
    weekEndDate: report.weekEndDate,
    timezone,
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
        n: r.name,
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

function computeRunStats(runs: StravaRun[]) {
  const totalDistanceKm =
    Math.round(runs.reduce((acc, r) => acc + r.distanceMeters / 1000, 0) * 100) / 100;
  const totalMovingSeconds = runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0);
  const totalElevationMeters = Math.round(
    runs.reduce((acc, r) => acc + r.totalElevationGainMeters, 0)
  );
  const hrRuns = runs.filter((r) => typeof r.averageHeartrate === 'number');
  const avgHeartrate = hrRuns.length
    ? Math.round(
        (hrRuns.reduce((acc, r) => acc + (r.averageHeartrate ?? 0), 0) / hrRuns.length) * 10
      ) / 10
    : null;
  return { totalDistanceKm, totalMovingSeconds, totalElevationMeters, avgHeartrate };
}

function getInclusiveSpanDays(startIso: string, endIso: string): number {
  const startMs = new Date(`${startIso}T12:00:00Z`).getTime();
  const endMs = new Date(`${endIso}T12:00:00Z`).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return 7;
  return Math.max(1, Math.round((endMs - startMs) / 86400_000) + 1);
}

function updateLiveRunsCacheFromFetch(
  dataSource: DataSourceMode,
  rawRuns: StravaRun[],
  fetchLookbackDays: number,
  standardLookbackDays: number,
  now: Date,
  timezone?: string
): void {
  const windowStartIso = new Date(
    now.getTime() - fetchLookbackDays * 86400_000 + 60_000
  ).toISOString();
  reconcileSyncedRunsInWindow(rawRuns, {
    source: dataSource,
    windowStartIso,
    timezone,
  });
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
}

export interface AmendReviewResult {
  report: WeeklyReportRecord;
  amended: boolean;
  summary: string;
}

export async function amendWeeklyReviewReport(options: {
  reportId: string;
  triggerType: 'manual' | 'scheduled' | 'webhook';
  reason?: string;
  force?: boolean;
  extendWindowToToday?: boolean;
  autoTriggered?: boolean;
  allowDemoFallback?: boolean;
  now?: Date;
  fetchRunsOverride?: (source: DataSourceMode, lookbackDays: number) => Promise<StravaRun[]>;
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
  const fetchRuns = options.fetchRunsOverride ?? fetchRunsForSource;
  const todayIso = getLocalDateIso(now, schedule.timezone);

  const amendTarget = getWeeklyReportById(reportId);
  if (!amendTarget) {
    throw new Error('Target weekly review report not found.');
  }

  const dataSource = amendTarget.dataSource;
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
    const fetchLookbackDays = extendWindowToToday
      ? Math.max(standardLookbackDays, daysSinceInitialEnd + 2)
      : Math.min(35, Math.max(standardLookbackDays, daysSinceWeekStart + 1));
    const rawRecentRuns = (await fetchRuns(dataSource, fetchLookbackDays)).map(stripRunCorrection);
    updateLiveRunsCacheFromFetch(
      dataSource,
      rawRecentRuns,
      fetchLookbackDays,
      standardLookbackDays,
      now,
      schedule.timezone
    );

    const runCorrections = listRunCorrections();
    const races = listRaces();
    const memories = listCoachMemories();
    const { mergedRuns, addedRuns, updatedRuns } = mergeInitialRunsWithRecent({
      initialSnapshot: amendTarget.runsSnapshot,
      rawRecentRuns,
      runCorrections,
      weekStartDate: amendTarget.weekStartDate,
      weekEndDate: extendWindowToToday ? undefined : amendTarget.weekEndDate,
      timezone: schedule.timezone,
    });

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

    const hasExtraData = autoTriggered
      ? addedRuns.length > 0 || updatedRuns.length > 0
      : addedRuns.length > 0 ||
        updatedRuns.length > 0 ||
        addedOrUpdatedMemories.length > 0 ||
        addedRaces.length > 0 ||
        addedOrUpdatedCorrections.length > 0 ||
        athleteProfileUpdated ||
        otherContextUpdated ||
        canUpgradePreview;

    if (!hasExtraData && !force) {
      const summary = `No new runs or coaching data added since ${isInitialReview ? 'initial' : 'prior'} review (${amendTarget.weekStartDate}–${amendTarget.weekEndDate}); kept review unchanged.`;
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
      return { report: amendTarget, amended: false, summary };
    }

    const weekStartDate = amendTarget.weekStartDate;
    const weekEndDate =
      extendWindowToToday && todayIso > amendTarget.weekEndDate
        ? todayIso
        : amendTarget.weekEndDate;
    const spanDays = getInclusiveSpanDays(weekStartDate, weekEndDate);
    const trimmedReason = reason?.trim() || undefined;

    const amendment: ReviewAmendmentContext = {
      baseReport: amendTarget,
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
      autoTriggered,
    };

    const { analysis, generatorMode, modelUsed } = await generateWeeklyCoachingReview(
      mergedRuns,
      athlete,
      previousReports,
      races,
      {
        allowDemoFallback: options.allowDemoFallback ?? true,
        schedule,
        lookbackDays: spanDays,
        isInitialReview,
        memories,
        runCorrections,
        now,
        amendment,
      }
    );

    const recentCorrected = applyRunCorrections(rawRecentRuns, runCorrections);
    const matchingRunsById = new Map<string, StravaRun>();
    for (const r of mergedRuns) matchingRunsById.set(r.id, r);
    for (const r of recentCorrected) matchingRunsById.set(r.id, r);
    const matchedPlan = matchSyncedRunsToPlan(analysis.plan, Array.from(matchingRunsById.values()), {
      timezone: schedule.timezone,
      dataSource,
    });

    const stats = computeRunStats(mergedRuns);
    const amendedReport: WeeklyReportRecord = {
      ...amendTarget,
      amendedAt: now.toISOString(),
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
      totalElevationMeters: stats.totalElevationMeters,
      avgHeartrate: stats.avgHeartrate,
      runsSnapshot: mergedRuns,
      analysis: {
        ...analysis,
        plan: matchedPlan.plan,
      },
    };

    saveWeeklyReport(amendedReport);

    const deltaParts: string[] = [];
    if (addedRuns.length > 0) {
      const addedKm =
        Math.round(addedRuns.reduce((acc, r) => acc + r.distanceMeters / 1000, 0) * 10) / 10;
      deltaParts.push(
        `${addedRuns.length} new ${addedRuns.length === 1 ? 'run' : 'runs'} (+${addedKm.toFixed(1)} km)`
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
        trimmedReason
          ? 'coach chat request'
          : canUpgradePreview
            ? 'live AI upgrade'
            : 'updated coaching context'
      );
    }

    const deltaLabel = deltaParts.join(', ');
    const reviewLabel = isInitialReview ? 'initial baseline review' : 'weekly review';
    const verb = autoTriggered ? 'Auto-amended' : 'Amended';
    const summary = `${verb} ${reviewLabel} (${weekStartDate}–${weekEndDate}) with ${deltaLabel}`;

    appendSchedulerLog({
      id: crypto.randomUUID(),
      timestamp: now.toISOString(),
      triggerType,
      status: 'success',
      message: `${verb} ${reviewLabel} (${spanDays}d) with ${deltaLabel} (${mergedRuns.length} total runs, ${stats.totalDistanceKm.toFixed(1)} km) via ${dataSource} + ${modelUsed}`,
      reportId: amendedReport.id,
    });

    return { report: amendedReport, amended: true, summary };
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

export async function runWeeklyReviewJob(options?: {
  triggerType?: 'manual' | 'scheduled' | 'webhook';
  dataSourceOverride?: DataSourceMode;
  lookbackDaysOverride?: number;
  allowDemoFallback?: boolean;
  now?: Date;
  fetchRunsOverride?: (source: DataSourceMode, lookbackDays: number) => Promise<StravaRun[]>;
}): Promise<WeeklyReportRecord> {
  const triggerType = options?.triggerType ?? 'manual';
  const now = options?.now ?? new Date();
  const schedule = getScheduleConfig();
  const dataSource = options?.dataSourceOverride ?? getDataSource();
  const previousReports = listWeeklyReports(5, dataSource);
  const standardLookbackDays = schedule.lookbackDays ?? 7;
  const initialLookbackDays = schedule.initialLookbackDays ?? 21;
  const athlete = getAthleteProfile();
  const fetchRuns = options?.fetchRunsOverride ?? fetchRunsForSource;
  const todayIso = getLocalDateIso(now, schedule.timezone);

  const amendTarget = findInitialReviewToAmend({
    triggerType,
    previousReports,
    schedule,
    now,
    lookbackDaysOverride: options?.lookbackDaysOverride,
  });

  if (amendTarget) {
    const { report } = await amendWeeklyReviewReport({
      reportId: amendTarget.id,
      triggerType,
      force: false,
      allowDemoFallback: options?.allowDemoFallback ?? true,
      now,
      fetchRunsOverride: options?.fetchRunsOverride,
    });
    return report;
  }

  try {

    const isInitialReview = previousReports.length === 0;
    const lookbackDays =
      options?.lookbackDaysOverride ?? (isInitialReview ? initialLookbackDays : standardLookbackDays);

    const rawRuns = (await fetchRuns(dataSource, lookbackDays)).map(stripRunCorrection);
    updateLiveRunsCacheFromFetch(
      dataSource,
      rawRuns,
      lookbackDays,
      standardLookbackDays,
      now,
      schedule.timezone
    );

    const runCorrections = listRunCorrections();
    const runs = applyRunCorrections(rawRuns, runCorrections);
    const races = listRaces();
    const memories = listCoachMemories();

    const { analysis, generatorMode, modelUsed } = await generateWeeklyCoachingReview(
      runs,
      athlete,
      previousReports,
      races,
      {
        allowDemoFallback: options?.allowDemoFallback ?? true,
        schedule,
        lookbackDays,
        isInitialReview,
        memories,
        runCorrections,
        now,
      }
    );

    const weekEndDate = todayIso;
    const weekStartAnchor = new Date(`${weekEndDate}T12:00:00Z`);
    weekStartAnchor.setUTCDate(weekStartAnchor.getUTCDate() - (lookbackDays - 1));
    const weekStartDate = weekStartAnchor.toISOString().slice(0, 10);

    const matchedPlan = matchSyncedRunsToPlan(analysis.plan, runs, {
      timezone: schedule.timezone,
      dataSource,
    });
    const stats = computeRunStats(runs);

    const report: WeeklyReportRecord = {
      id: crypto.randomUUID(),
      createdAt: now.toISOString(),
      weekStartDate,
      weekEndDate,
      planStartDate: matchedPlan.plan[0]?.date ?? weekEndDate,
      planEndDate: matchedPlan.plan[matchedPlan.plan.length - 1]?.date ?? weekEndDate,
      dataSource,
      generatorMode,
      modelUsed,
      triggerType,
      runsCount: runs.length,
      totalDistanceKm: stats.totalDistanceKm,
      totalMovingSeconds: stats.totalMovingSeconds,
      totalElevationMeters: stats.totalElevationMeters,
      avgHeartrate: stats.avgHeartrate,
      runsSnapshot: runs,
      analysis: {
        ...analysis,
        plan: matchedPlan.plan,
      },
    };

    saveWeeklyReport(report);

    appendSchedulerLog({
      id: crypto.randomUUID(),
      timestamp: now.toISOString(),
      triggerType,
      status: 'success',
      message: `Generated ${isInitialReview ? `initial ${lookbackDays}d baseline` : `weekly (${lookbackDays}d)`} review (${runs.length} runs, ${stats.totalDistanceKm.toFixed(1)} km) via ${dataSource} + ${modelUsed}`,
      reportId: report.id,
    });

    return report;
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
