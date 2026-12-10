import type {
  AppSettings,
  AssessmentRecord,
  LiveRunsSyncState,
  RaceEvent,
  StravaRun,
  WeeklyReportRecord,
} from '../../shared/types.js';
import {
  addDaysIso,
  buildTrainingWeeks,
  getDefaultTrainingWeekId,
  mergeRunsById,
} from '../../shared/trainingWeeks.js';

import { canManuallyCompleteWorkout } from '../../shared/workoutUtils.js';

export const OFFLINE_SNAPSHOT_STORAGE_KEY = 'slopmiles_offline_current_week_v1';
export const OFFLINE_QUEUE_STORAGE_KEY = 'slopmiles_offline_workout_queue_v1';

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
  runs: StravaRun[];
  races: RaceEvent[];
  liveSync: LiveRunsSyncState | null;
}

export interface PendingWorkoutPatch {
  reportId: string;
  workoutId: string;
  completed?: boolean;
  strengthCompleted?: boolean;
  queuedAt: string;
}

function getRunIsoDate(run: StravaRun): string {
  return (run.startDateLocal || run.startDate || '').slice(0, 10);
}

export function buildOfflineCurrentWeekSnapshot(params: {
  settings: AppSettings;
  reports: WeeklyReportRecord[];
  assessments: AssessmentRecord[];
  persistedRuns: StravaRun[];
  races: RaceEvent[];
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
    liveSync,
    todayIso,
    authRequired,
    savedAt = new Date().toISOString(),
  } = params;

  const sourceReports = reports.filter((r) => r.dataSource === settings.dataSource);
  const liveRuns = liveSync && liveSync.source === settings.dataSource ? liveSync.runs : [];
  const combinedRuns = mergeRunsById(liveRuns, persistedRuns).filter(
    (r) => !r.source || r.source === settings.dataSource
  );

  const weeks = buildTrainingWeeks({
    reports: sourceReports,
    runs: combinedRuns,
    races,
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
  }
  if (retainedReports.length === 0 && sourceReports[0]) {
    addReport(sourceReports[0]);
  }

  const referencedRunIds = new Set<string>();
  for (const report of retainedReports) {
    for (const workout of report.analysis.plan) {
      if (workout.matchedRun?.runId) referencedRunIds.add(workout.matchedRun.runId);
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
      liveSync: parsed.liveSync ?? null,
    };
  } catch {
    return null;
  }
}

export function parsePendingWorkoutQueue(raw: string | null): PendingWorkoutPatch[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: PendingWorkoutPatch[] = [];
    for (const item of parsed) {
      if (
        !item ||
        typeof item !== 'object' ||
        typeof item.reportId !== 'string' ||
        typeof item.workoutId !== 'string' ||
        typeof item.queuedAt !== 'string'
      ) {
        continue;
      }
      const patch: PendingWorkoutPatch = {
        reportId: item.reportId,
        workoutId: item.workoutId,
        queuedAt: item.queuedAt,
      };
      if (typeof item.completed === 'boolean') patch.completed = item.completed;
      if (typeof item.strengthCompleted === 'boolean') {
        patch.strengthCompleted = item.strengthCompleted;
      }
      if (patch.completed !== undefined || patch.strengthCompleted !== undefined) {
        valid.push(patch);
      }
    }
    return valid;
  } catch {
    return [];
  }
}

export function coalesceWorkoutPatch(
  queue: PendingWorkoutPatch[],
  next: PendingWorkoutPatch
): PendingWorkoutPatch[] {
  const existingIdx = queue.findIndex(
    (item) => item.reportId === next.reportId && item.workoutId === next.workoutId
  );
  if (existingIdx < 0) {
    return [...queue, next];
  }
  const merged: PendingWorkoutPatch = {
    ...queue[existingIdx],
    ...(next.completed !== undefined ? { completed: next.completed } : {}),
    ...(next.strengthCompleted !== undefined
      ? { strengthCompleted: next.strengthCompleted }
      : {}),
    queuedAt: next.queuedAt,
  };
  return queue.map((item, idx) => (idx === existingIdx ? merged : item));
}

export function applyWorkoutPatchToReports(
  reports: WeeklyReportRecord[],
  patch: Pick<PendingWorkoutPatch, 'reportId' | 'workoutId' | 'completed' | 'strengthCompleted'>
): WeeklyReportRecord[] {
  return reports.map((report) => {
    if (report.id !== patch.reportId) return report;
    let changed = false;
    const plan = report.analysis.plan.map((workout) => {
      if (workout.id !== patch.workoutId) return workout;
      changed = true;
      return {
        ...workout,
        ...(patch.completed !== undefined && canManuallyCompleteWorkout(workout)
          ? { completed: patch.completed }
          : {}),
        ...(patch.strengthCompleted !== undefined
          ? { strengthCompleted: patch.strengthCompleted }
          : {}),
      };
    });
    if (!changed) return report;
    return {
      ...report,
      analysis: {
        ...report.analysis,
        plan,
      },
    };
  });
}

export function applyWorkoutPatchesToReports(
  reports: WeeklyReportRecord[],
  queue: PendingWorkoutPatch[]
): WeeklyReportRecord[] {
  return queue.reduce(
    (acc, patch) => applyWorkoutPatchToReports(acc, patch),
    reports
  );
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

    clearSnapshot(): void {
      const storage = getStorage();
      if (!storage) return;
      try {
        storage.removeItem(OFFLINE_SNAPSHOT_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }
    },

    loadQueue(): PendingWorkoutPatch[] {
      const storage = getStorage();
      if (!storage) return [];
      try {
        return parsePendingWorkoutQueue(storage.getItem(OFFLINE_QUEUE_STORAGE_KEY));
      } catch {
        return [];
      }
    },

    saveQueue(queue: PendingWorkoutPatch[]): boolean {
      const storage = getStorage();
      if (!storage) return false;
      try {
        if (queue.length === 0) {
          storage.removeItem(OFFLINE_QUEUE_STORAGE_KEY);
        } else {
          storage.setItem(OFFLINE_QUEUE_STORAGE_KEY, JSON.stringify(queue));
        }
        return true;
      } catch {
        return false;
      }
    },

    enqueuePatch(patch: PendingWorkoutPatch): PendingWorkoutPatch[] {
      const nextQueue = coalesceWorkoutPatch(this.loadQueue(), patch);
      this.saveQueue(nextQueue);
      return nextQueue;
    },

    clearQueue(): void {
      const storage = getStorage();
      if (!storage) return;
      try {
        storage.removeItem(OFFLINE_QUEUE_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }
    },

    clearAll(): void {
      this.clearSnapshot();
      this.clearQueue();
    },
  };
}

const defaultStore = createOfflineCacheStore();

export const loadOfflineSnapshot = () => defaultStore.loadSnapshot();
export const saveOfflineSnapshot = (snapshot: OfflineCurrentWeekSnapshot) =>
  defaultStore.saveSnapshot(snapshot);
export const clearOfflineSnapshot = () => defaultStore.clearSnapshot();
export const loadPendingWorkoutQueue = () => defaultStore.loadQueue();
export const savePendingWorkoutQueue = (queue: PendingWorkoutPatch[]) =>
  defaultStore.saveQueue(queue);
export const enqueuePendingWorkoutPatch = (patch: PendingWorkoutPatch) =>
  defaultStore.enqueuePatch(patch);
export const clearPendingWorkoutQueue = () => defaultStore.clearQueue();
export const clearAllOfflineState = () => defaultStore.clearAll();
