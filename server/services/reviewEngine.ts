import crypto from 'node:crypto';
import type {
  DataSourceMode,
  LiveRunsSyncState,
  StravaRun,
  WeeklyReportRecord,
} from '../../shared/types.js';
import { applyRunCorrections, stripRunCorrection } from '../../shared/runCorrections.js';
import {
  appendSchedulerLog,
  getAthleteProfile,
  getDataSource,
  getLiveRunsCache,
  getScheduleConfig,
  listCoachMemories,
  listRaces,
  listRunCorrections,
  listWeeklyReports,
  saveLiveRunsCache,
  saveWeeklyReport,
} from '../db.js';
import { getDemoRuns } from './demoData.js';
import { fetchStravaRunsViaApi } from './strava.js';
import { generateWeeklyCoachingReview, getLocalDateIso } from './weeklyCoach.js';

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

export async function syncLiveRuns(options?: {
  force?: boolean;
  maxAgeMs?: number;
  lookbackDaysOverride?: number;
}): Promise<LiveRunsSyncState> {
  const source = getDataSource();
  const lookbackDays = options?.lookbackDaysOverride ?? getScheduleConfig().lookbackDays ?? 7;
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
      return {
        ...cached,
        runs: applyRunCorrections(cached.runs, corrections),
        fromCache: true,
      };
    }
  }

  const rawRuns = (await fetchRunsForSource(source, lookbackDays)).map(stripRunCorrection);
  const freshRaw: LiveRunsSyncState = {
    source,
    lookbackDays,
    fetchedAt: new Date().toISOString(),
    runs: rawRuns,
    fromCache: false,
  };
  saveLiveRunsCache(freshRaw);
  return {
    ...freshRaw,
    runs: applyRunCorrections(rawRuns, corrections),
  };
}

export async function runWeeklyReviewJob(options?: {
  triggerType?: 'manual' | 'scheduled' | 'webhook';
  dataSourceOverride?: DataSourceMode;
  lookbackDaysOverride?: number;
  allowDemoFallback?: boolean;
}): Promise<WeeklyReportRecord> {
  const triggerType = options?.triggerType ?? 'manual';
  const schedule = getScheduleConfig();
  const dataSource = options?.dataSourceOverride ?? getDataSource();
  const previousReports = listWeeklyReports(5, dataSource);
  const isInitialReview = previousReports.length === 0;
  const standardLookbackDays = schedule.lookbackDays ?? 7;
  const initialLookbackDays = schedule.initialLookbackDays ?? 21;
  const lookbackDays =
    options?.lookbackDaysOverride ?? (isInitialReview ? initialLookbackDays : standardLookbackDays);
  const athlete = getAthleteProfile();

  try {
    const rawRuns = (await fetchRunsForSource(dataSource, lookbackDays)).map(stripRunCorrection);
    if (lookbackDays >= standardLookbackDays) {
      const cutoffMs = Date.now() - standardLookbackDays * 86400_000;
      const liveCacheRuns =
        lookbackDays === standardLookbackDays
          ? rawRuns
          : rawRuns.filter((r) => new Date(r.startDate).getTime() >= cutoffMs);
      saveLiveRunsCache({
        source: dataSource,
        lookbackDays: standardLookbackDays,
        fetchedAt: new Date().toISOString(),
        runs: liveCacheRuns,
      });
    } else {
      saveLiveRunsCache({
        source: dataSource,
        lookbackDays,
        fetchedAt: new Date().toISOString(),
        runs: rawRuns,
      });
    }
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
      }
    );

    const now = new Date();
    const weekEndDate = getLocalDateIso(now, schedule.timezone);
    const weekStartAnchor = new Date(`${weekEndDate}T12:00:00Z`);
    weekStartAnchor.setUTCDate(weekStartAnchor.getUTCDate() - (lookbackDays - 1));
    const weekStartDate = weekStartAnchor.toISOString().slice(0, 10);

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

    const report: WeeklyReportRecord = {
      id: crypto.randomUUID(),
      createdAt: now.toISOString(),
      weekStartDate,
      weekEndDate,
      planStartDate: analysis.plan[0]?.date ?? weekEndDate,
      planEndDate: analysis.plan[analysis.plan.length - 1]?.date ?? weekEndDate,
      dataSource,
      generatorMode,
      modelUsed,
      triggerType,
      runsCount: runs.length,
      totalDistanceKm,
      totalMovingSeconds,
      totalElevationMeters,
      avgHeartrate,
      runsSnapshot: runs,
      analysis,
    };

    saveWeeklyReport(report);

    appendSchedulerLog({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      triggerType,
      status: 'success',
      message: `Generated ${isInitialReview ? `initial ${lookbackDays}d baseline` : `weekly (${lookbackDays}d)`} review (${runs.length} runs, ${totalDistanceKm.toFixed(1)} km) via ${dataSource} + ${modelUsed}`,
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
