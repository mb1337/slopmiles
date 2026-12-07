import type {
  AssessmentRecord,
  DataSourceMode,
  ScheduledAssessment,
  StravaRun,
} from './types.js';
import { addDaysIso, diffDaysIso } from './trainingWeeks.js';
import { getRunLocalDateIso } from './workoutUtils.js';

export interface AssessmentPeriodStats {
  runsCount: number;
  totalDistanceKm: number;
  totalMovingSeconds: number;
  totalElevationMeters: number;
  avgHeartrate: number | null;
  avgSpeedMps: number;
}

export interface CurrentAssessmentPeriod {
  periodStartDate: string; // YYYY-MM-DD (inclusive)
  scheduledDate: string; // YYYY-MM-DD
  totalDays: number;
  daysUntil: number;
  elapsedDays: number;
  progressPct: number;
  stats: AssessmentPeriodStats;
}

export interface ComputeCurrentAssessmentPeriodOptions {
  scheduledAssessment: ScheduledAssessment;
  latestAssessment: AssessmentRecord | null;
  runs: StravaRun[];
  todayIso: string;
  timezone?: string;
  dataSource?: DataSourceMode;
}

export function computeCurrentAssessmentPeriod(
  options: ComputeCurrentAssessmentPeriodOptions
): CurrentAssessmentPeriod {
  const { scheduledAssessment, latestAssessment, runs, todayIso, timezone, dataSource } = options;
  const scheduledDate = scheduledAssessment.scheduledDate;

  let cycleAnchorDate: string;
  let periodStartDate: string;

  if (latestAssessment && latestAssessment.windowEndDate < scheduledDate) {
    cycleAnchorDate = latestAssessment.windowEndDate;
    periodStartDate = addDaysIso(latestAssessment.windowEndDate, 1);
  } else {
    const lookbackDays = Math.max(1, Math.round(scheduledAssessment.lookbackDays || 84));
    periodStartDate = addDaysIso(scheduledDate, -(lookbackDays - 1));
    cycleAnchorDate = addDaysIso(periodStartDate, -1);
  }

  const totalDays = Math.max(1, diffDaysIso(scheduledDate, cycleAnchorDate));
  const daysUntil = diffDaysIso(scheduledDate, todayIso);
  const elapsedDays = Math.max(0, Math.min(totalDays, diffDaysIso(todayIso, cycleAnchorDate)));
  const progressPct = Math.round((elapsedDays / totalDays) * 100);

  const periodRuns = runs.filter((run) => {
    if (dataSource && run.source !== dataSource) return false;
    const localDate =
      getRunLocalDateIso(run.startDate, timezone, run.startDateLocal) ||
      run.startDate.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate)) return false;
    return localDate >= periodStartDate && localDate <= todayIso;
  });

  const totalDistanceKm =
    Math.round(periodRuns.reduce((acc, r) => acc + r.distanceMeters / 1000, 0) * 100) / 100;
  const totalMovingSeconds = periodRuns.reduce((acc, r) => acc + r.movingTimeSeconds, 0);
  const totalElevationMeters = Math.round(
    periodRuns.reduce((acc, r) => acc + r.totalElevationGainMeters, 0)
  );
  const hrRuns = periodRuns.filter((r) => typeof r.averageHeartrate === 'number');
  const avgHeartrate = hrRuns.length
    ? Math.round(
        (hrRuns.reduce((acc, r) => acc + (r.averageHeartrate ?? 0), 0) / hrRuns.length) * 10
      ) / 10
    : null;
  const avgSpeedMps = totalMovingSeconds > 0 ? (totalDistanceKm * 1000) / totalMovingSeconds : 0;

  return {
    periodStartDate,
    scheduledDate,
    totalDays,
    daysUntil,
    elapsedDays,
    progressPct,
    stats: {
      runsCount: periodRuns.length,
      totalDistanceKm,
      totalMovingSeconds,
      totalElevationMeters,
      avgHeartrate,
      avgSpeedMps,
    },
  };
}
