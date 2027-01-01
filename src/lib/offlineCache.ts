import { sharesHistory } from '../../shared/dataSources';
import type {
  AdHocStrength,
  AppSettings,
  AssessmentRecord,
  LiveRunsSyncState,
  RaceEvent,
  ShoeWithStats,
  SyncedRun,
  WeeklyReportRecord,
} from '../../shared/types.js';
import {
  addDaysIso,
  buildTrainingWeeks,
  getDefaultTrainingWeekId,
  mergeRunsById,
} from '../../shared/trainingWeeks.js';
import { allWorkouts } from '../../shared/doubles.js';
import { getSessionRuns } from '../../shared/workoutSession.js';

export const OFFLINE_SNAPSHOT_STORAGE_KEY = 'slopmiles_offline_current_week_v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface OfflineCurrentWeekSnapshot {
  version: 1;
  savedAt: string;
  authRequired: boolean;
  weekStartDate: string | null;
  weekEndDate: string | null;
  settings: AppSettings;
  reports: WeeklyReportRecord[];
  assessments: AssessmentRecord[];
  runs: SyncedRun[];
  races: RaceEvent[];
  adHocStrength?: AdHocStrength[];
  shoes?: ShoeWithStats[];
  liveSync: LiveRunsSyncState | null;
}

function getRunIsoDate(run: SyncedRun): string {
  return (run.startDateLocal || run.startDate || '').slice(0, 10);
}

export function buildOfflineCurrentWeekSnapshot(params: {
  settings: AppSettings;
  reports: WeeklyReportRecord[];
  assessments: AssessmentRecord[];
  persistedRuns: SyncedRun[];
  races: RaceEvent[];
  adHocStrength?: AdHocStrength[];
  shoes?: ShoeWithStats[];
  liveSync: LiveRunsSyncState | null;
  todayIso: string;
  authRequired: boolean;
  savedAt?: string;
}): OfflineCurrentWeekSnapshot {
  const {
    settings,
    reports,
    assessments,
    persistedRuns,
    races,
    adHocStrength = [],
    shoes = [],
    liveSync,
    todayIso,
    authRequired,
    savedAt = new Date().toISOString(),
  } = params;

  const sourceReports = reports.filter((r) => sharesHistory(r.dataSource, settings.dataSource));
  const liveRuns = liveSync && liveSync.source === settings.dataSource ? liveSync.runs : [];
  const combinedRuns = mergeRunsById(liveRuns, persistedRuns).filter(
    (r) => !r.source || r.source === settings.dataSource
  );

  const weeks = buildTrainingWeeks({
    reports: sourceReports,
    runs: combinedRuns,
    races,
    adHocStrength,
    todayIso,
    reviewDayOfWeek: settings.schedule.dayOfWeek,
    timezone: settings.schedule.timezone,
    dataSource: settings.dataSource,
    runsAreAuthoritative: true,
  });

  const defaultWeekId = getDefaultTrainingWeekId(weeks, todayIso);
  const currentWeek =
    (defaultWeekId ? weeks.find((w) => w.id === defaultWeekId) : null) ?? weeks[0] ?? null;

  const retainedReports: WeeklyReportRecord[] = [];
  const seenReportIds = new Set<string>();
  const addReport = (report: WeeklyReportRecord | null | undefined) => {
    if (!report || seenReportIds.has(report.id)) return;
    seenReportIds.add(report.id);
    retainedReports.push(report);
  };

  if (currentWeek) {
    addReport(currentWeek.planReport);
    addReport(currentWeek.reviewReport);
    const byId = new Map(sourceReports.map((r) => [r.id, r]));
    for (const day of currentWeek.days) {
      if (day.workoutReportId) addReport(byId.get(day.workoutReportId));
    }
  }
  if (retainedReports.length === 0 && sourceReports[0]) {
    addReport(sourceReports[0]);
  }

  const referencedRunIds = new Set<string>();
  for (const report of retainedReports) {
    for (const workout of allWorkouts(report.analysis.plan)) {
      for (const run of getSessionRuns(workout)) referencedRunIds.add(run.runId);
    }
  }

  const windowStart = currentWeek
    ? addDaysIso(currentWeek.startDate, -7)
    : addDaysIso(todayIso, -14);
  const windowEnd = currentWeek ? addDaysIso(currentWeek.endDate, 1) : addDaysIso(todayIso, 7);

  const retainedRuns = combinedRuns.filter((run) => {
    if (referencedRunIds.has(run.id)) return true;
    const d = getRunIsoDate(run);
    return d >= windowStart && d <= windowEnd;
  });

  const referencedAssessmentIds = new Set(
    retainedReports.map((r) => r.assessmentId).filter((id): id is string => Boolean(id))
  );
  const retainedAssessments = assessments.filter((a) => referencedAssessmentIds.has(a.id));

  const retainedRaces = races.filter(
    (race) => race.date >= windowStart || race.date >= todayIso
  );

  const compactLiveSync: LiveRunsSyncState | null = liveSync
    ? {
        ...liveSync,
        runs: liveSync.source === settings.dataSource ? retainedRuns : [],
      }
    : null;

  return {
    version: 1,
    savedAt,
    authRequired,
    weekStartDate: currentWeek?.startDate ?? null,
    weekEndDate: currentWeek?.endDate ?? null,
    settings,
    reports: retainedReports,
    assessments: retainedAssessments,
    runs: retainedRuns,
    races: retainedRaces,
    adHocStrength: adHocStrength.filter(({ date }) => date >= windowStart && date <= windowEnd),
    shoes,
    liveSync: compactLiveSync,
  };
}

export function parseOfflineSnapshot(raw: string | null): OfflineCurrentWeekSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<OfflineCurrentWeekSnapshot> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.version !== 1 ||
      typeof parsed.savedAt !== 'string' ||
      !parsed.settings ||
      typeof parsed.settings !== 'object' ||
      !Array.isArray(parsed.reports) ||
      !Array.isArray(parsed.runs) ||
      !Array.isArray(parsed.races)
    ) {
      return null;
    }
    return {
      version: 1,
      savedAt: parsed.savedAt,
      authRequired: typeof parsed.authRequired === 'boolean' ? parsed.authRequired : true,
      weekStartDate: typeof parsed.weekStartDate === 'string' ? parsed.weekStartDate : null,
      weekEndDate: typeof parsed.weekEndDate === 'string' ? parsed.weekEndDate : null,
      settings: parsed.settings,
      reports: parsed.reports,
      assessments: Array.isArray(parsed.assessments) ? parsed.assessments : [],
      runs: parsed.runs,
      races: parsed.races,
      adHocStrength: Array.isArray(parsed.adHocStrength) ? parsed.adHocStrength : [],
      shoes: Array.isArray(parsed.shoes) ? parsed.shoes : [],
      liveSync: parsed.liveSync ?? null,
    };
  } catch {
    return null;
  }
}

function getBrowserLocalStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function createOfflineCacheStore(
  getStorage: () => StorageLike | null = getBrowserLocalStorage
) {
  return {
    loadSnapshot(): OfflineCurrentWeekSnapshot | null {
      const storage = getStorage();
      if (!storage) return null;
      try {
        return parseOfflineSnapshot(storage.getItem(OFFLINE_SNAPSHOT_STORAGE_KEY));
      } catch {
        return null;
      }
    },

    saveSnapshot(snapshot: OfflineCurrentWeekSnapshot): boolean {
      const storage = getStorage();
      if (!storage) return false;
      try {
        storage.setItem(OFFLINE_SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshot));
        return true;
      } catch {
        return false;
      }
    },

    clearAll(): void {
      const storage = getStorage();
      if (!storage) return;
      try {
        storage.removeItem(OFFLINE_SNAPSHOT_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }
    },
  };
}

const defaultStore = createOfflineCacheStore();

export const loadOfflineSnapshot = () => defaultStore.loadSnapshot();
export const saveOfflineSnapshot = (snapshot: OfflineCurrentWeekSnapshot) =>
  defaultStore.saveSnapshot(snapshot);
export const clearAllOfflineState = () => defaultStore.clearAll();
