import crypto from 'node:crypto';
import type {
  AssessmentRecord,
  AssessmentTriggerType,
  AthleteProfile,
  DataSourceMode,
  LiveRunsSyncState,
  MacrocycleRoadmap,
  PlannedWorkout,
  RaceEvent,
  RunCorrection,
  ScheduleConfig,
  ScheduledAssessment,
  ScheduledAssessmentSource,
  StravaRun,
  WeeklyReportRecord,
} from '../../shared/types.js';
import {
  applyRunCorrections,
  runCorrectionOverridesEqual,
  stripRunCorrection,
} from '../../shared/runCorrections.js';
import { applyRunNotes, stripRunNotes } from '../../shared/runNotes.js';
import {
  addDaysIso,
  diffDaysIso,
  getFirstPlanDates,
  mergeRunsById,
} from '../../shared/trainingWeeks.js';
import { getRunLocalDateIso, matchSyncedRunsToPlan } from '../../shared/workoutUtils.js';
import {
  appendSchedulerLog,
  getActiveRoadmap,
  getAthleteProfile,
  getDataSource,
  getKvUpdatedAt,
  getLiveRunsCache,
  getScheduleConfig,
  getScheduledAssessment,
  getWeeklyReportById,
  listAssessments,
  listCoachMemories,
  listRaces,
  listRoadmaps,
  listRunCorrections,
  listRunNotes,
  listSyncedRuns,
  listWeeklyReports,
  reconcileSyncedRunsInWindow,
  saveAssessment,
  saveLiveRunsCache,
  saveRoadmap,
  saveScheduledAssessment,
  saveWeeklyReport,
} from '../db.js';
import { checkWorkspaceCoachAvailability } from './aiProvider.js';
import type { CoachScheduledAssessmentInput, ReviewAmendmentContext } from './coachWorkspace.js';
import { getDemoRuns } from './demoData.js';
import { fetchStravaRunsViaApi } from './strava.js';
import {
  generateMultiWeekAssessment,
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
    const detailsCount = lookbackDays > 14 ? 10 : 5;
    return fetchStravaRunsViaApi(lookbackDays, detailsCount);
  }
  return getDemoRuns(lookbackDays);
}

const NON_MAJOR_RACE_RE = /\b(tune[- ]?up|b[- ]?race|c[- ]?race|training\s+run|workout\s+race)\b/i;
const EXPLICIT_MAJOR_RACE_RE = /\b(a[- ]?race|goal\s+race|target\s+race|key\s+race|peak\s+race)\b/i;
const MAJOR_DISTANCE_RE =
  /\b(half\s*marathon|marathon|ultra|100\s*mi|50\s*mi|100k|50k|30k|25k|20k|15k|10\s*mi(?:le)?s?|13\.1|26\.2)\b/i;

export function isMajorRace(race: RaceEvent, athlete?: AthleteProfile): boolean {
  const notes = (race.notes ?? '').trim();
  if (notes && NON_MAJOR_RACE_RE.test(notes)) return false;
  if (notes && EXPLICIT_MAJOR_RACE_RE.test(notes)) return true;

  const distText = `${race.distance ?? ''} ${race.name ?? ''}`;
  if (MAJOR_DISTANCE_RE.test(distText)) return true;
  if (race.goalTime?.trim()) return true;

  const goalEvent = athlete?.goalEvent?.trim().toLowerCase();
  if (goalEvent && goalEvent.length >= 3) {
    const raceName = race.name.trim().toLowerCase();
    const raceDist = race.distance.trim().toLowerCase();
    if (
      (raceName.length >= 3 && goalEvent.includes(raceName)) ||
      (raceDist.length >= 2 && goalEvent.includes(raceDist))
    ) {
      return true;
    }
  }
  return false;
}

export function alignDateToReviewDay(targetIso: string, reviewDayOfWeek: number): string {
  const anchor = new Date(`${targetIso}T12:00:00Z`);
  if (Number.isNaN(anchor.getTime())) return targetIso;
  const normalizedReviewDow = ((Math.floor(reviewDayOfWeek) % 7) + 7) % 7;
  const offset = (normalizedReviewDow - anchor.getUTCDay() + 7) % 7;
  return addDaysIso(targetIso, offset);
}

export function computeDefaultNextAssessment(params: {
  todayIso: string;
  races: RaceEvent[];
  athlete: AthleteProfile;
  schedule: ScheduleConfig;
  source: ScheduledAssessmentSource;
  nowIso?: string;
}): ScheduledAssessment {
  const { todayIso, races, athlete, schedule, source } = params;
  const defaultLookbackDays = schedule.assessmentLookbackDays ?? 84;
  const nowIso = params.nowIso ?? new Date().toISOString();

  const upcomingMajorRace = races
    .filter((r) => r.date > todayIso && isMajorRace(r, athlete))
    .sort((a, b) => a.date.localeCompare(b.date))
    .find((r) => {
      const daysAway = diffDaysIso(r.date, todayIso);
      return daysAway >= 14 && daysAway <= defaultLookbackDays + 42;
    });

  if (upcomingMajorRace) {
    const scheduledDate = alignDateToReviewDay(upcomingMajorRace.date, schedule.dayOfWeek);
    return {
      scheduledDate,
      lookbackDays: defaultLookbackDays,
      reason: `Review build and race execution after ${upcomingMajorRace.name} (${upcomingMajorRace.distance})`,
      raceId: upcomingMajorRace.id,
      raceName: upcomingMajorRace.name,
      source,
      updatedAt: nowIso,
    };
  }

  const targetIso = addDaysIso(todayIso, defaultLookbackDays);
  const scheduledDate = alignDateToReviewDay(targetIso, schedule.dayOfWeek);
  const weeksCount = Math.max(1, Math.round(defaultLookbackDays / 7));
  return {
    scheduledDate,
    lookbackDays: defaultLookbackDays,
    reason: `${weeksCount}-week training block check-in`,
    source,
    updatedAt: nowIso,
  };
}

export function resolveScheduledAssessmentInput(params: {
  coachInput?: CoachScheduledAssessmentInput;
  todayIso: string;
  requireStrictlyFuture: boolean;
  races: RaceEvent[];
  athlete: AthleteProfile;
  schedule: ScheduleConfig;
  source: ScheduledAssessmentSource;
  nowIso?: string;
}): ScheduledAssessment {
  const { coachInput, todayIso, requireStrictlyFuture, races, athlete, schedule, source } = params;
  const nowIso = params.nowIso ?? new Date().toISOString();

  if (coachInput) {
    const dateValid = requireStrictlyFuture
      ? coachInput.scheduledDate > todayIso
      : Boolean(coachInput.scheduledDate);
    if (dateValid) {
      const matchedRace = coachInput.raceId
        ? races.find((r) => r.id === coachInput.raceId)
        : undefined;
      return {
        scheduledDate: coachInput.scheduledDate,
        lookbackDays: coachInput.lookbackDays,
        reason: coachInput.reason,
        ...(matchedRace
          ? { raceId: matchedRace.id, raceName: matchedRace.name }
          : coachInput.raceId
            ? { raceId: coachInput.raceId }
            : {}),
        source,
        updatedAt: nowIso,
      };
    }
  }

  return computeDefaultNextAssessment({
    todayIso,
    races,
    athlete,
    schedule,
    source,
    nowIso,
  });
}

export function getLiveRunsWithCorrections(): LiveRunsSyncState | null {
  const cached = getLiveRunsCache();
  if (!cached) return null;
  const corrections = listRunCorrections();
  const runNotes = listRunNotes();
  return {
    ...cached,
    runs: applyRunNotes(applyRunCorrections(cached.runs, corrections), runNotes),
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
  const runNotes = listRunNotes();

  if (!options?.force) {
    const cached = getLiveRunsCache();
    if (
      cached &&
      cached.source === source &&
      cached.lookbackDays === lookbackDays &&
      Date.now() - new Date(cached.fetchedAt).getTime() < maxAgeMs
    ) {
      const correctedRuns = applyRunNotes(applyRunCorrections(cached.runs, corrections), runNotes);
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
  const rawRuns = (await fetchRunsForSource(source, lookbackDays)).map((r) =>
    stripRunNotes(stripRunCorrection(r))
  );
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
  const correctedRuns = applyRunNotes(applyRunCorrections(rawRuns, corrections), runNotes);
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
  const rawRuns = (
    source === 'strava_api'
      ? await fetchStravaRunsViaApi(days, 10)
      : getDemoRuns(days)
  ).map((r) => stripRunNotes(stripRunCorrection(r)));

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
      const runLocalDate =
        getRunLocalDateIso(recent.startDate, timezone, recent.startDateLocal) ||
        recent.startDate.slice(0, 10);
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
    const rawRecentRuns = (await fetchRuns(dataSource, fetchLookbackDays)).map((r) =>
      stripRunNotes(stripRunCorrection(r))
    );
    updateLiveRunsCacheFromFetch(
      dataSource,
      rawRecentRuns,
      fetchLookbackDays,
      standardLookbackDays,
      now,
      schedule.timezone
    );

    const runCorrections = listRunCorrections();
    const runNotes = listRunNotes();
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
        assessments: listAssessments(8, dataSource),
        activeRoadmap: getActiveRoadmap(dataSource),
        roadmaps: listRoadmaps(8, dataSource),
        memories,
        runCorrections,
        runNotes,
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

export interface AssessmentJobResult {
  assessment: AssessmentRecord;
  roadmap?: MacrocycleRoadmap;
  scheduledAssessment: ScheduledAssessment;
}

export async function runAssessmentJob(options?: {
  triggerType?: AssessmentTriggerType;
  reason?: string;
  race?: RaceEvent;
  lookbackDaysOverride?: number;
  dataSourceOverride?: DataSourceMode;
  allowDemoFallback?: boolean;
  now?: Date;
  fetchRunsOverride?: (source: DataSourceMode, lookbackDays: number) => Promise<StravaRun[]>;
}): Promise<AssessmentJobResult> {
  const triggerType: AssessmentTriggerType = options?.triggerType ?? 'scheduled';
  const now = options?.now ?? new Date();
  const schedule = getScheduleConfig();
  const dataSource = options?.dataSourceOverride ?? getDataSource();
  const standardLookbackDays = schedule.lookbackDays ?? 7;
  const lookbackDays = Math.max(
    14,
    Math.min(365, Math.round(options?.lookbackDaysOverride ?? schedule.assessmentLookbackDays ?? 84))
  );
  const athlete = getAthleteProfile();
  const fetchRuns = options?.fetchRunsOverride ?? fetchRunsForSource;
  const todayIso = getLocalDateIso(now, schedule.timezone);
  const windowEndDate = todayIso;
  const windowStartDate = addDaysIso(windowEndDate, -(lookbackDays - 1));

  try {
    const rawRuns = (await fetchRuns(dataSource, lookbackDays)).map((r) =>
      stripRunNotes(stripRunCorrection(r))
    );
    updateLiveRunsCacheFromFetch(
      dataSource,
      rawRuns,
      lookbackDays,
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
    const runs = mergeRunsById(persistedInWindow, fetchedCorrected);

    const races = listRaces();
    const memories = listCoachMemories();
    const previousReports = listWeeklyReports(16, dataSource);
    const previousAssessments = listAssessments(8, dataSource);
    const previousRoadmaps = listRoadmaps(8, dataSource);
    const previousRoadmap = getActiveRoadmap(dataSource);

    const { markdown, roadmapDraft, nextAssessment, generatorMode, modelUsed } =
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
        allowDemoFallback: options?.allowDemoFallback ?? true,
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
      totalElevationMeters: stats.totalElevationMeters,
      avgHeartrate: stats.avgHeartrate,
      markdown,
    };

    saveAssessment(assessment);

    const nextScheduled = resolveScheduledAssessmentInput({
      coachInput: nextAssessment,
      todayIso,
      requireStrictlyFuture: true,
      races,
      athlete,
      schedule,
      source: 'assessment',
      nowIso: now.toISOString(),
    });
    const savedNextScheduled = saveScheduledAssessment(nextScheduled, dataSource) ?? nextScheduled;

    let savedRoadmap: MacrocycleRoadmap | undefined;
    if (roadmapDraft) {
      savedRoadmap = saveRoadmap({
        id: crypto.randomUUID(),
        createdAt: now.toISOString(),
        dataSource,
        generatorMode,
        modelUsed,
        title: roadmapDraft.title,
        summary: roadmapDraft.summary,
        startDate: roadmapDraft.startDate,
        endDate: roadmapDraft.endDate,
        goalRaceId: roadmapDraft.goalRaceId,
        goalRaceName: roadmapDraft.goalRaceName,
        goalRaceDate: roadmapDraft.goalRaceDate,
        sourceAssessmentId: assessment.id,
        phases: roadmapDraft.phases,
        milestones: roadmapDraft.milestones,
        guardrails: roadmapDraft.guardrails,
      });
    }

    const weeksLabel = `${Math.max(1, Math.round(lookbackDays / 7))}w`;
    appendSchedulerLog({
      id: crypto.randomUUID(),
      timestamp: now.toISOString(),
      triggerType: 'scheduled',
      status: 'success',
      message: `Generated scheduled assessment (${weeksLabel}, ${runs.length} runs, ${stats.totalDistanceKm.toFixed(1)} km)${savedRoadmap ? ` + roadmap "${savedRoadmap.title}"` : ''} via ${dataSource} + ${modelUsed} · Next scheduled ${savedNextScheduled.scheduledDate}`,
    });

    return {
      assessment,
      ...(savedRoadmap ? { roadmap: savedRoadmap } : {}),
      scheduledAssessment: savedNextScheduled,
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

export interface WeeklyReviewJobResult {
  report: WeeklyReportRecord;
  assessment?: AssessmentRecord;
  roadmap?: MacrocycleRoadmap;
  scheduledAssessment?: ScheduledAssessment | null;
}

export async function runWeeklyReviewJob(options?: {
  triggerType?: 'manual' | 'scheduled' | 'webhook';
  dataSourceOverride?: DataSourceMode;
  lookbackDaysOverride?: number;
  allowDemoFallback?: boolean;
  now?: Date;
  fetchRunsOverride?: (source: DataSourceMode, lookbackDays: number) => Promise<StravaRun[]>;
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
    return { report, scheduledAssessment: getScheduledAssessment(dataSource) };
  }

  try {
    const isInitialReview = previousReports.length === 0;
    const lookbackDays =
      options?.lookbackDaysOverride ?? (isInitialReview ? assessmentLookbackDays : standardLookbackDays);

    const rawRuns = (await fetchRuns(dataSource, lookbackDays)).map((r) =>
      stripRunNotes(stripRunCorrection(r))
    );
    updateLiveRunsCacheFromFetch(
      dataSource,
      rawRuns,
      lookbackDays,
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
      const runs = mergeRunsById(persistedInWindow, fetchedCorrected);
      const firstPlan = getFirstPlanDates(schedule.dayOfWeek, todayIso);

      const { analysis, assessmentMarkdown, roadmapDraft, nextAssessment, generatorMode, modelUsed } =
        await generateWeeklyCoachingReview(runs, athlete, previousReports, races, {
          allowDemoFallback: options?.allowDemoFallback ?? true,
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
        totalElevationMeters: stats.totalElevationMeters,
        avgHeartrate: stats.avgHeartrate,
        markdown: assessmentMarkdown?.trim() || analysis.reviewMarkdown || '# Initial Assessment',
      };
      saveAssessment(assessment);

      const nextScheduled = resolveScheduledAssessmentInput({
        coachInput: nextAssessment,
        todayIso,
        requireStrictlyFuture: true,
        races,
        athlete,
        schedule,
        source: 'initial_assessment',
        nowIso: now.toISOString(),
      });
      const savedNextScheduled = saveScheduledAssessment(nextScheduled, dataSource) ?? nextScheduled;

      let savedRoadmap: MacrocycleRoadmap | undefined;
      if (roadmapDraft) {
        savedRoadmap = saveRoadmap({
          id: crypto.randomUUID(),
          createdAt: now.toISOString(),
          dataSource,
          generatorMode,
          modelUsed,
          title: roadmapDraft.title,
          summary: roadmapDraft.summary,
          startDate: roadmapDraft.startDate,
          endDate: roadmapDraft.endDate,
          goalRaceId: roadmapDraft.goalRaceId,
          goalRaceName: roadmapDraft.goalRaceName,
          goalRaceDate: roadmapDraft.goalRaceDate,
          sourceAssessmentId: assessment.id,
          phases: roadmapDraft.phases,
          milestones: roadmapDraft.milestones,
          guardrails: roadmapDraft.guardrails,
        });
      }

      const matchedPlan = matchSyncedRunsToPlan(analysis.plan, runs, {
        timezone: schedule.timezone,
        dataSource,
      });

      const report: WeeklyReportRecord = {
        id: crypto.randomUUID(),
        createdAt: now.toISOString(),
        assessmentId: assessment.id,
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
        totalElevationMeters: stats.totalElevationMeters,
        avgHeartrate: stats.avgHeartrate,
        runsSnapshot: runs,
        analysis: {
          ...analysis,
          reviewMarkdown: '', // Initial review is saved as an Assessment, not a weekly review
          plan: matchedPlan.plan,
        },
      };
      saveWeeklyReport(report);

      const weeksLabel = `${Math.max(1, Math.round(lookbackDays / 7))}w`;
      const planLabel = firstPlan.isPartialWeek
        ? `${matchedPlan.plan.length}-day partial first plan`
        : `${matchedPlan.plan.length}-day first plan`;
      appendSchedulerLog({
        id: crypto.randomUUID(),
        timestamp: now.toISOString(),
        triggerType,
        status: 'success',
        message: `Generated Initial Assessment (${weeksLabel})${savedRoadmap ? ` + roadmap "${savedRoadmap.title}"` : ''} + ${planLabel} (${runs.length} runs, ${stats.totalDistanceKm.toFixed(1)} km) via ${dataSource} + ${modelUsed} · Next assessment scheduled ${savedNextScheduled.scheduledDate}`,
        reportId: report.id,
      });

      return {
        report,
        assessment,
        ...(savedRoadmap ? { roadmap: savedRoadmap } : {}),
        scheduledAssessment: savedNextScheduled,
      };
    }

    // Subsequent weekly review: review ONLY if the immediately preceding week had a plan
    const nextPlanDates = getAlignedPlanWeekDates(schedule.dayOfWeek, schedule.timezone, now);
    const reviewedWeekStart = addDaysIso(nextPlanDates[0].date, -7);
    const reviewedWeekEnd = addDaysIso(nextPlanDates[0].date, -1);

    // Collect planned workouts from the most recent report(s) covering the reviewed week
    const previousPlanByDate = new Map<string, PlannedWorkout>();
    for (const rep of previousReports) {
      for (const workout of rep.analysis.plan ?? []) {
        if (
          workout.date >= reviewedWeekStart &&
          workout.date <= reviewedWeekEnd &&
          !previousPlanByDate.has(workout.date)
        ) {
          previousPlanByDate.set(workout.date, workout);
        }
      }
    }
    const previousPlanWorkouts = Array.from(previousPlanByDate.values()).sort((a, b) =>
      a.date.localeCompare(b.date)
    );
    const hasPlannedPreviousWeek = previousPlanWorkouts.length > 0;

    const runs = fetchedCorrected;
    const currentScheduled = getScheduledAssessment(dataSource);
    const activeRoadmap = getActiveRoadmap(dataSource);
    const previousRoadmaps = listRoadmaps(8, dataSource);

    const { analysis, scheduledAssessmentUpdate, generatorMode, modelUsed } =
      await generateWeeklyCoachingReview(runs, athlete, previousReports, races, {
        allowDemoFallback: options?.allowDemoFallback ?? true,
        schedule,
        lookbackDays,
        isInitialReview: false,
        assessments: previousAssessments,
        activeRoadmap,
        roadmaps: previousRoadmaps,
        scheduledAssessment: currentScheduled,
        previousPlanWorkouts,
        hasPlannedPreviousWeek,
        planDates: nextPlanDates,
        isPartialFirstWeek: false,
        memories,
        runCorrections,
        runNotes,
        now,
      });

    // Anchor reviewed window strictly inside the reviewed week so TrainingView attaches it accurately
    const weekStartDate = hasPlannedPreviousWeek
      ? previousPlanWorkouts[0].date
      : reviewedWeekStart;
    const weekEndDate =
      todayIso >= reviewedWeekStart && todayIso <= reviewedWeekEnd ? todayIso : reviewedWeekEnd;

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
      totalElevationMeters: stats.totalElevationMeters,
      avgHeartrate: stats.avgHeartrate,
      runsSnapshot: runs,
      analysis: {
        ...analysis,
        reviewMarkdown: hasPlannedPreviousWeek ? analysis.reviewMarkdown : '',
        plan: matchedPlan.plan,
      },
    };

    saveWeeklyReport(report);

    appendSchedulerLog({
      id: crypto.randomUUID(),
      timestamp: now.toISOString(),
      triggerType,
      status: 'success',
      message: hasPlannedPreviousWeek
        ? `Generated brief weekly review + next plan (${runs.length} runs, ${stats.totalDistanceKm.toFixed(1)} km) via ${dataSource} + ${modelUsed}`
        : `Generated next weekly plan (no prior plan to review; ${runs.length} runs) via ${dataSource} + ${modelUsed}`,
      reportId: report.id,
    });

    // Apply any schedule change decided by the coach during this weekly review
    let effectiveScheduled: ScheduledAssessment | null = currentScheduled;
    if (scheduledAssessmentUpdate) {
      const updated = resolveScheduledAssessmentInput({
        coachInput: scheduledAssessmentUpdate,
        todayIso,
        requireStrictlyFuture: false,
        races,
        athlete,
        schedule,
        source: 'weekly_review',
        nowIso: now.toISOString(),
      });
      effectiveScheduled = saveScheduledAssessment(updated, dataSource);
    } else if (!effectiveScheduled) {
      const bootstrapped = computeDefaultNextAssessment({
        todayIso,
        races,
        athlete,
        schedule,
        source: 'weekly_review',
        nowIso: now.toISOString(),
      });
      effectiveScheduled = saveScheduledAssessment(bootstrapped, dataSource);
    }

    // Run the scheduled assessment automatically when its scheduled date has arrived
    let triggeredAssessment: AssessmentRecord | undefined;
    let triggeredRoadmap: MacrocycleRoadmap | undefined;
    if (effectiveScheduled && effectiveScheduled.scheduledDate <= todayIso) {
      const dueScheduled = effectiveScheduled;
      try {
        const matchedRace = dueScheduled.raceId
          ? races.find((r) => r.id === dueScheduled.raceId)
          : undefined;
        const jobRes = await runAssessmentJob({
          triggerType: 'scheduled',
          reason: dueScheduled.reason,
          race: matchedRace,
          lookbackDaysOverride: dueScheduled.lookbackDays,
          dataSourceOverride: dataSource,
          allowDemoFallback: options?.allowDemoFallback ?? true,
          now,
          fetchRunsOverride: options?.fetchRunsOverride,
        });
        triggeredAssessment = jobRes.assessment;
        triggeredRoadmap = jobRes.roadmap;
        effectiveScheduled = jobRes.scheduledAssessment;
        report.assessmentId = triggeredAssessment.id;
        saveWeeklyReport(report);
      } catch (assessErr) {
        console.error('[reviewEngine] Scheduled assessment execution failed:', assessErr);
      }
    }

    return {
      report,
      ...(triggeredAssessment ? { assessment: triggeredAssessment } : {}),
      ...(triggeredRoadmap ? { roadmap: triggeredRoadmap } : {}),
      scheduledAssessment: effectiveScheduled,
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
