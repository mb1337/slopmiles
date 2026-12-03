import crypto from 'node:crypto';
import type {
  DataSourceMode,
  LiveRunsSyncState,
  StravaRun,
  WeeklyReportRecord,
} from '../../shared/types.js';
import {
  appendSchedulerLog,
  getAthleteProfile,
  getDataSource,
  getLiveRunsCache,
  getScheduleConfig,
  listRaces,
  listWeeklyReports,
  saveLiveRunsCache,
  saveWeeklyReport,
} from '../db.js';
import { getDemoRuns } from './demoData.js';
import { fetchStravaRunsViaApi } from './strava.js';
import { fetchStravaRunsViaMcp } from './stravaMcp.js';
import { generateWeeklyCoachingReview } from './gemini.js';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

export async function fetchRunsForSource(
  source: DataSourceMode,
  lookbackDays: number
): Promise<StravaRun[]> {
  if (source === 'demo') {
    return getDemoRuns(lookbackDays);
  }
  if (source === 'strava_api') {
    return fetchStravaRunsViaApi(lookbackDays);
  }
  if (source === 'strava_mcp') {
    return fetchStravaRunsViaMcp(lookbackDays);
  }
  return getDemoRuns(lookbackDays);
}

export async function syncLiveRuns(options?: {
  force?: boolean;
  maxAgeMs?: number;
  lookbackDaysOverride?: number;
}): Promise<LiveRunsSyncState> {
  const source = getDataSource();
  const lookbackDays = options?.lookbackDaysOverride ?? getScheduleConfig().lookbackDays ?? 7;
  const maxAgeMs = options?.maxAgeMs ?? FIFTEEN_MINUTES_MS;

  if (!options?.force) {
    const cached = getLiveRunsCache();
    if (
      cached &&
      cached.source === source &&
      cached.lookbackDays === lookbackDays &&
      Date.now() - new Date(cached.fetchedAt).getTime() < maxAgeMs
    ) {
      return { ...cached, fromCache: true };
    }
  }

  const runs = await fetchRunsForSource(source, lookbackDays);
  const fresh: LiveRunsSyncState = {
    source,
    lookbackDays,
    fetchedAt: new Date().toISOString(),
    runs,
    fromCache: false,
  };
  saveLiveRunsCache(fresh);
  return fresh;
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
  const lookbackDays = options?.lookbackDaysOverride ?? schedule.lookbackDays ?? 7;
  const athlete = getAthleteProfile();

  try {
    const runs = await fetchRunsForSource(dataSource, lookbackDays);
    saveLiveRunsCache({
      source: dataSource,
      lookbackDays,
      fetchedAt: new Date().toISOString(),
      runs,
    });
    const previousReports = listWeeklyReports(5);
    const races = listRaces();

    const { analysis, generatorMode, modelUsed } = await generateWeeklyCoachingReview(
      runs,
      athlete,
      previousReports,
      races,
      { allowDemoFallback: options?.allowDemoFallback ?? true }
    );

    const now = new Date();
    const weekStart = new Date(now.getTime() - (lookbackDays - 1) * 86400_000);
    const planStart = new Date(now.getTime() + 86400_000);
    const planEnd = new Date(now.getTime() + 7 * 86400_000);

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
      weekStartDate: weekStart.toISOString().slice(0, 10),
      weekEndDate: now.toISOString().slice(0, 10),
      planStartDate: analysis.plan[0]?.date ?? planStart.toISOString().slice(0, 10),
      planEndDate:
        analysis.plan[analysis.plan.length - 1]?.date ?? planEnd.toISOString().slice(0, 10),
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
      message: `Generated weekly review (${runs.length} runs, ${totalDistanceKm.toFixed(1)} km) via ${dataSource} + ${modelUsed}`,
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
