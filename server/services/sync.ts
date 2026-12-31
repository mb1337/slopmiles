/**
 * Unified delta sync and content-addressed blob service (`POST /api/sync`, `GET/PUT /api/blobs/:hash`).
 *
 * Keeps the normalized `planned_workouts` table and legacy `weekly_reports` projections strictly in sync
 * so native local-first clients (iOS/iPadOS) and the Web UI share one coherent server state.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import type {
  SyncConflict,
  SyncedSettingsPayload,
  SyncEntityBatch,
  SyncEntityType,
  SyncMutationBatch,
  SyncPlannedWorkout,
  SyncRequest,
  SyncResponse,
} from '../../shared/sync.js';
import type {
  DataSourceMode,
  DefaultWorkoutTimes,
  PlannedWorkout,
  WeeklyReportRecord,
} from '../../shared/types.js';
import { addDaysIso, getWeekStartDow, getWeekStartForDate } from '../../shared/trainingWeeks.js';
import { isThemeColorId } from '../../shared/pwaIcons.js';
import { isValidIsoDate } from '../../shared/workoutUtils.js';
import {
  deleteCourse,
  deletePlannedWorkoutDirect,
  deleteRace,
  deleteRunCorrection,
  deleteRunNote,
  deleteSavedWorkout,
  deleteShoe,
  deleteWeeklyReport,
  getAppleHealthStatus,
  getAthleteProfile,
  getBlobRecord,
  getCourseById,
  getCurrentSyncRev,
  getCurrentVdot,
  getDataSource,
  getDefaultWorkoutTimes,
  getGarminStatus,
  getKvUpdatedAt,
  getPlannedWorkoutById,
  getPushNotificationConfig,
  getRaceById,
  getRunCorrectionByRunId,
  getRunNoteById,
  getScheduleConfig,
  getSettingsSyncRev,
  getShoeImageMeta,
  getSyncResetRev,
  getThemeColor,
  getThemeMode,
  getWeeklyReportById,
  isCoachEnabled,
  isOnboardingCompleted,
  linkShoeToBlobHash,
  listAssessmentsSince,
  listCoachChatMessagesSince,
  listCoachChatSessionsSince,
  listCoachMemoriesSince,
  listCoursesSince,
  listDailyMetricsSince,
  listOtherHealthWorkoutsSince,
  listPlannedWorkouts,
  listRacesSince,
  listRoadmapsSince,
  listRunCorrectionsSince,
  listRunNotesSince,
  listRunShoeAssignmentsSince,
  listSavedWorkouts,
  listSavedWorkoutsSince,
  listShoesByImageHash,
  listShoesSince,
  listSyncedRunsSince,
  listSyncTombstonesSince,
  listSyncWeeklyReviewsSince,
  listVdotHistorySince,
  listWeeklyReports,
  saveAthleteProfile,
  saveCourse,
  saveDataSource,
  saveDefaultWorkoutTimes,
  savePushNotificationConfig,
  saveRace,
  saveRunCorrection,
  saveRunNote,
  saveSavedWorkout,
  saveScheduleConfig,
  saveThemeColor,
  saveThemeMode,
  saveWeeklyReport,
  setRunShoe,
  upsertBlobRecord,
  upsertPlannedWorkoutDirect,
  upsertRunShoeFromSync,
  upsertShoeFromSync,
  upsertVdotEntryFromSync,
  withTransaction,
} from '../db.js';
import { syncMatchedRunsToReports } from './runSync.js';
import {
  isValidBlobHash,
  resolveContentBlobPath,
  resolveShoeImagePath,
  saveContentBlob,
  saveShoeImageBuffer,
} from './shoeImages.js';

export class SyncRequestError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function buildSyncedSettingsPayload(): SyncedSettingsPayload {
  const payload: SyncedSettingsPayload = {};
  const athleteAt = getKvUpdatedAt('athlete_profile');
  if (athleteAt) payload.athlete = { value: getAthleteProfile(), updatedAt: athleteAt };
  const scheduleAt = getKvUpdatedAt('schedule_config');
  if (scheduleAt) payload.schedule = { value: getScheduleConfig(), updatedAt: scheduleAt };
  const timesAt = getKvUpdatedAt('default_workout_times');
  if (timesAt) payload.defaultWorkoutTimes = { value: getDefaultWorkoutTimes(), updatedAt: timesAt };
  const notifAt = getKvUpdatedAt('push_notification_config');
  if (notifAt) payload.notifications = { value: getPushNotificationConfig(), updatedAt: notifAt };
  const colorAt = getKvUpdatedAt('theme_color');
  if (colorAt) payload.themeColor = { value: getThemeColor(), updatedAt: colorAt };
  const modeAt = getKvUpdatedAt('theme_mode');
  if (modeAt) payload.themeMode = { value: getThemeMode(), updatedAt: modeAt };
  return payload;
}

/** Projects a standalone synced planned workout into the matching weekly_reports row so Web UI stays in sync. */
function projectPlannedWorkoutIntoReport(
  item: SyncPlannedWorkout,
  weekStartDow: number,
  dataSource: DataSourceMode
): void {
  const workout = item.workout;
  if (item.reportId) {
    const existingReport = getWeeklyReportById(item.reportId);
    if (existingReport) {
      const plan = existingReport.analysis.plan.filter(
        (w) => w.id !== workout.id && w.date !== workout.date
      );
      plan.push(workout);
      plan.sort((a, b) => a.date.localeCompare(b.date));
      saveWeeklyReport({
        ...existingReport,
        analysis: { ...existingReport.analysis, plan },
      });
      return;
    }
  }

  const weekStart = getWeekStartForDate(workout.date, weekStartDow);
  const weekEnd = addDaysIso(weekStart, 6);
  const reports = listWeeklyReports(-1, dataSource);
  // Prefer an existing manual report covering this week; otherwise an existing coach report if workout belongs to it.
  let target =
    reports.find(
      (r) =>
        r.generatorMode === 'manual' &&
        r.planStartDate <= workout.date &&
        r.planEndDate >= workout.date
    ) ??
    reports.find((r) => r.analysis.plan.some((w) => w.id === workout.id));

  if (!target) {
    target = {
      id: `manual-${weekStart}-${crypto.randomUUID().slice(0, 8)}`,
      createdAt: item.createdAt || new Date().toISOString(),
      weekStartDate: addDaysIso(weekStart, -7),
      weekEndDate: addDaysIso(weekStart, -1),
      planStartDate: weekStart,
      planEndDate: weekEnd,
      dataSource,
      generatorMode: 'manual',
      modelUsed: '',
      triggerType: 'manual',
      runsCount: 0,
      totalDistanceKm: 0,
      totalMovingSeconds: 0,
      totalElevationMeters: 0,
      avgHeartrate: null,
      runsSnapshot: [],
      analysis: { reviewMarkdown: '', plan: [] },
      planVdot: getCurrentVdot(),
    };
  }

  const nextPlan = target.analysis.plan.filter((w) => w.id !== workout.id && w.date !== workout.date);
  nextPlan.push(workout);
  nextPlan.sort((a, b) => a.date.localeCompare(b.date));
  const { nextWeekTargetMinutes: _m, nextWeekTargetDistanceKm: _km, ...restAnalysis } = target.analysis;
  saveWeeklyReport({
    ...target,
    planStartDate: workout.date < target.planStartDate ? workout.date : target.planStartDate,
    planEndDate: workout.date > target.planEndDate ? workout.date : target.planEndDate,
    analysis: { ...restAnalysis, plan: nextPlan },
  });
}

function removePlannedWorkoutFromReports(workoutId: string, dataSource: DataSourceMode): void {
  const reports = listWeeklyReports(-1, dataSource);
  for (const report of reports) {
    if (!report.analysis.plan.some((w) => w.id === workoutId)) continue;
    const remaining = report.analysis.plan.filter((w) => w.id !== workoutId);
    if (report.generatorMode === 'manual' && remaining.length === 0) {
      deleteWeeklyReport(report.id);
    } else {
      const { nextWeekTargetMinutes: _m, nextWeekTargetDistanceKm: _km, ...rest } = report.analysis;
      saveWeeklyReport({
        ...report,
        analysis: { ...rest, plan: remaining },
      });
    }
  }
}

function applyIncomingSettings(incoming: SyncedSettingsPayload): boolean {
  let changed = false;
  if (incoming.athlete?.value && incoming.athlete.updatedAt) {
    const curAt = getKvUpdatedAt('athlete_profile');
    if (!curAt || incoming.athlete.updatedAt > curAt) {
      saveAthleteProfile(incoming.athlete.value);
      changed = true;
    }
  }
  if (incoming.schedule?.value && incoming.schedule.updatedAt) {
    const curAt = getKvUpdatedAt('schedule_config');
    if (!curAt || incoming.schedule.updatedAt > curAt) {
      saveScheduleConfig(incoming.schedule.value);
      changed = true;
    }
  }
  if (incoming.defaultWorkoutTimes?.value && incoming.defaultWorkoutTimes.updatedAt) {
    const curAt = getKvUpdatedAt('default_workout_times');
    if (!curAt || incoming.defaultWorkoutTimes.updatedAt > curAt) {
      saveDefaultWorkoutTimes(incoming.defaultWorkoutTimes.value as Partial<DefaultWorkoutTimes>, {
        syncUpcomingPlans: false,
      });
      changed = true;
    }
  }
  if (incoming.notifications?.value && incoming.notifications.updatedAt) {
    const curAt = getKvUpdatedAt('push_notification_config');
    if (!curAt || incoming.notifications.updatedAt > curAt) {
      savePushNotificationConfig(incoming.notifications.value);
      changed = true;
    }
  }
  if (incoming.themeColor?.value && incoming.themeColor.updatedAt && isThemeColorId(incoming.themeColor.value)) {
    const curAt = getKvUpdatedAt('theme_color');
    if (!curAt || incoming.themeColor.updatedAt > curAt) {
      saveThemeColor(incoming.themeColor.value);
      changed = true;
    }
  }
  if (
    incoming.themeMode?.value &&
    incoming.themeMode.updatedAt &&
    ['light', 'dark', 'system'].includes(incoming.themeMode.value)
  ) {
    const curAt = getKvUpdatedAt('theme_mode');
    if (!curAt || incoming.themeMode.updatedAt > curAt) {
      saveThemeMode(incoming.themeMode.value);
      changed = true;
    }
  }
  return changed;
}

function applyIncomingChanges(
  changes: SyncMutationBatch,
  dataSource: DataSourceMode
): { conflicts: SyncConflict[]; plansChanged: boolean; anyChanged: boolean } {
  const conflicts: SyncConflict[] = [];
  let plansChanged = false;
  let anyChanged = false;
  const schedule = getScheduleConfig();
  const weekStartDow = getWeekStartDow(schedule.dayOfWeek);

  // 1. Settings
  if (changes.settings) {
    if (applyIncomingSettings(changes.settings)) anyChanged = true;
  }

  // 2. Shoes (before runShoes so FK/lookup succeeds)
  for (const shoe of changes.shoes ?? []) {
    if (!shoe?.id || !shoe.updatedAt) continue;
    if (upsertShoeFromSync(shoe)) {
      anyChanged = true;
      // If the server already holds this blob hash, link it immediately.
      if (shoe.imageHash && isValidBlobHash(shoe.imageHash)) {
        const blob = getBlobRecord(shoe.imageHash);
        const blobPath = blob ? resolveContentBlobPath(blob.filename) : null;
        if (blob && blobPath) {
          const buf = fs.readFileSync(blobPath);
          const saved = saveShoeImageBuffer(shoe.id, buf, getShoeImageMeta(shoe.id)?.filename);
          linkShoeToBlobHash(shoe.id, {
            hash: saved.hash,
            filename: saved.filename,
            mime: saved.mime,
            updatedAt: shoe.imageUpdatedAt ?? saved.updatedAt,
          });
        }
      }
    }
  }

  // 3. Run-shoe assignments
  for (const rs of changes.runShoes ?? []) {
    if (!rs?.runId || !rs.shoeId || !rs.assignedAt) continue;
    if (upsertRunShoeFromSync(rs)) anyChanged = true;
  }

  // 4. Courses
  for (const course of changes.courses ?? []) {
    if (!course?.id || !course.updatedAt) continue;
    const existing = getCourseById(course.id);
    if (existing && existing.updatedAt >= course.updatedAt) continue;
    saveCourse(course);
    anyChanged = true;
  }

  // 5. Races
  for (const race of changes.races ?? []) {
    if (!race?.id || !race.date || !isValidIsoDate(race.date)) continue;
    const existing = getRaceById(race.id);
    const incomingAt = race.updatedAt ?? race.createdAt;
    const existingAt = existing?.updatedAt ?? existing?.createdAt;
    if (existing && existingAt && existingAt >= incomingAt) {
      if (race.finishTime && !existing.finishTime) {
        saveRace({ ...existing, finishTime: race.finishTime, finishRunId: race.finishRunId, updatedAt: incomingAt });
        anyChanged = true;
      }
      continue;
    }
    saveRace({ ...race, updatedAt: incomingAt });
    anyChanged = true;
  }

  // 6. Saved workouts
  const existingSaved = new Map(listSavedWorkouts().map((w) => [w.id, w]));
  for (const saved of changes.savedWorkouts ?? []) {
    if (!saved?.id || !saved.updatedAt || !saved.workout) continue;
    const current = existingSaved.get(saved.id);
    if (current && current.updatedAt >= saved.updatedAt) continue;
    saveSavedWorkout(saved);
    anyChanged = true;
  }

  // 7. Run notes
  for (const note of changes.runNotes ?? []) {
    if (!note?.id || !note.runId || !note.updatedAt) continue;
    const existing = getRunNoteById(note.id);
    if (existing && existing.updatedAt >= note.updatedAt) continue;
    saveRunNote(note);
    anyChanged = true;
  }

  // 8. Run corrections
  for (const correction of changes.runCorrections ?? []) {
    if (!correction?.runId || !correction.updatedAt) continue;
    const existing = getRunCorrectionByRunId(correction.runId);
    if (existing && existing.updatedAt >= correction.updatedAt) continue;
    saveRunCorrection(correction);
    anyChanged = true;
    plansChanged = true;
  }

  // 9. VDOT history
  for (const entry of changes.vdotEntries ?? []) {
    if (!entry?.id || !entry.recordedAt) continue;
    if (upsertVdotEntryFromSync(entry)) anyChanged = true;
  }

  // 10. Planned workouts
  const existingPlannedByDate = new Map<string, SyncPlannedWorkout[]>();
  for (const existing of listPlannedWorkouts({ dataSource })) {
    const list = existingPlannedByDate.get(existing.date) ?? [];
    list.push(existing);
    existingPlannedByDate.set(existing.date, list);
  }

  for (const item of changes.plannedWorkouts ?? []) {
    if (!item?.id || !item.date || !isValidIsoDate(item.date) || !item.workout) continue;
    const existing = getPlannedWorkoutById(item.id);
    if (existing) {
      if (existing.updatedAt >= item.updatedAt) continue;
      // Preserve coach report association if server workout belongs to a coach report.
      const normalized: SyncPlannedWorkout = {
        ...item,
        reportId: existing.reportId ?? item.reportId,
        dataSource: existing.dataSource,
        origin: existing.origin,
      };
      upsertPlannedWorkoutDirect(normalized);
      projectPlannedWorkoutIntoReport(normalized, weekStartDow, normalized.dataSource);
      plansChanged = true;
      anyChanged = true;
      continue;
    }

    // Check date collision with an existing coach-planned workout on the server.
    const sameDay = existingPlannedByDate.get(item.date) ?? [];
    const coachConflict = sameDay.find((w) => w.origin === 'coach' && w.id !== item.id);
    if (coachConflict && item.origin === 'manual') {
      conflicts.push({
        entityType: 'planned_workout',
        entityId: item.id,
        date: item.date,
        reason: 'The server already has a coach-planned workout on this date.',
        resolution: 'server_kept',
      });
      continue;
    }

    const effectiveSource: DataSourceMode =
      item.dataSource && item.dataSource !== 'demo' ? item.dataSource : dataSource;
    const normalized: SyncPlannedWorkout = {
      ...item,
      dataSource: effectiveSource,
    };
    upsertPlannedWorkoutDirect(normalized);
    projectPlannedWorkoutIntoReport(normalized, weekStartDow, effectiveSource);
    plansChanged = true;
    anyChanged = true;
  }

  // 11. Tombstones (deletions from client)
  for (const tomb of changes.tombstones ?? []) {
    if (!tomb?.entityType || !tomb.entityId || !tomb.deletedAt) continue;
    switch (tomb.entityType) {
      case 'planned_workout': {
        const existing = getPlannedWorkoutById(tomb.entityId);
        if (existing && existing.updatedAt <= tomb.deletedAt) {
          removePlannedWorkoutFromReports(tomb.entityId, existing.dataSource);
          deletePlannedWorkoutDirect(tomb.entityId, tomb.deletedAt);
          plansChanged = true;
          anyChanged = true;
        }
        break;
      }
      case 'saved_workout': {
        const existing = existingSaved.get(tomb.entityId);
        if (existing && existing.updatedAt <= tomb.deletedAt) {
          if (deleteSavedWorkout(tomb.entityId)) anyChanged = true;
        }
        break;
      }
      case 'shoe': {
        if (deleteShoe(tomb.entityId)) anyChanged = true;
        break;
      }
      case 'course': {
        const existing = getCourseById(tomb.entityId);
        if (existing && existing.updatedAt <= tomb.deletedAt) {
          if (deleteCourse(tomb.entityId)) anyChanged = true;
        }
        break;
      }
      case 'race': {
        const existing = getRaceById(tomb.entityId);
        const existingAt = existing?.updatedAt ?? existing?.createdAt;
        if (existing && (!existingAt || existingAt <= tomb.deletedAt)) {
          if (deleteRace(tomb.entityId)) anyChanged = true;
        }
        break;
      }
      case 'run_shoe': {
        setRunShoe(tomb.entityId, null);
        anyChanged = true;
        break;
      }
      case 'run_note': {
        const existing = getRunNoteById(tomb.entityId);
        if (existing && existing.updatedAt <= tomb.deletedAt) {
          if (deleteRunNote(tomb.entityId)) anyChanged = true;
        }
        break;
      }
      case 'run_correction': {
        const existing = getRunCorrectionByRunId(tomb.entityId);
        if (existing && existing.updatedAt <= tomb.deletedAt) {
          if (deleteRunCorrection(tomb.entityId)) {
            anyChanged = true;
            plansChanged = true;
          }
        }
        break;
      }
      default:
        // Tier 2/3 deletions are server-authoritative.
        break;
    }
  }

  return { conflicts, plansChanged, anyChanged };
}

export function processDeltaSync(raw: unknown): SyncResponse {
  if (!isObject(raw)) {
    throw new SyncRequestError(400, 'Sync payload must be a JSON object.');
  }
  const cursorRaw = raw.cursor ?? 0;
  const cursor =
    typeof cursorRaw === 'number' && Number.isFinite(cursorRaw) && cursorRaw >= 0
      ? Math.floor(cursorRaw)
      : -1;
  if (cursor < 0) {
    throw new SyncRequestError(400, 'Valid non-negative integer cursor is required.');
  }
  const check = Boolean(raw.check);
  const includeHealth = raw.includeHealth !== false;
  const changes = (isObject(raw.changes) ? raw.changes : {}) as SyncMutationBatch;
  const req: SyncRequest = {
    cursor,
    deviceId: typeof raw.deviceId === 'string' ? raw.deviceId : undefined,
    check,
    includeHealth,
    changes,
  };

  const resetRev = getSyncResetRev();
  const resetRequired = req.cursor > 0 && resetRev > req.cursor;
  const effectiveCursor = resetRequired ? 0 : req.cursor;

  const runInsideTx = (): SyncResponse => {
    const dataSource = getDataSource();
    const { conflicts, plansChanged, anyChanged } = applyIncomingChanges(
      req.changes ?? {},
      dataSource
    );

    if (anyChanged && !check) {
      if (getKvUpdatedAt('data_source') === null) saveDataSource('apple_health');
    }
    if (plansChanged && !check) {
      syncMatchedRunsToReports({ dataSource });
    }

    const upserts: SyncEntityBatch = {
      plannedWorkouts: listPlannedWorkouts({ sinceRev: effectiveCursor }),
      savedWorkouts: listSavedWorkoutsSince(effectiveCursor),
      shoes: listShoesSince(effectiveCursor),
      courses: listCoursesSince(effectiveCursor),
      races: listRacesSince(effectiveCursor),
      vdotEntries: listVdotHistorySince(effectiveCursor),
      runShoes: listRunShoeAssignmentsSince(effectiveCursor),
      runNotes: listRunNotesSince(effectiveCursor),
      runCorrections: listRunCorrectionsSince(effectiveCursor),
      ...(effectiveCursor === 0 || getSettingsSyncRev() > effectiveCursor
        ? { settings: buildSyncedSettingsPayload() }
        : {}),
      activityRuns: includeHealth ? listSyncedRunsSince(effectiveCursor) : [],
      activityOthers: includeHealth ? listOtherHealthWorkoutsSince(effectiveCursor) : [],
      dailyMetrics: includeHealth ? listDailyMetricsSince(effectiveCursor) : [],
      weeklyReviews: listSyncWeeklyReviewsSince(effectiveCursor),
      assessments: listAssessmentsSince(effectiveCursor),
      roadmaps: listRoadmapsSince(effectiveCursor),
      coachMemories: listCoachMemoriesSince(effectiveCursor),
      coachChatSessions: listCoachChatSessionsSince(effectiveCursor),
      coachChatMessages: listCoachChatMessagesSince(effectiveCursor),
    };

    const tombstones = effectiveCursor > 0 ? listSyncTombstonesSince(effectiveCursor) : [];
    const appleHealth = getAppleHealthStatus();
    const garmin = getGarminStatus();

    return {
      cursor: getCurrentSyncRev(),
      serverTime: new Date().toISOString(),
      ...(resetRequired ? { resetRequired: true } : {}),
      upserts,
      tombstones,
      conflicts,
      serverState: {
        coachEnabled: isCoachEnabled(),
        dataSource: getDataSource(),
        garminConnected: garmin.connected,
        onboardingCompleted: isOnboardingCompleted(),
        ...(appleHealth.uploader ? { appleHealthUploader: appleHealth.uploader } : {}),
      },
    };
  };

  if (check) {
    let preview: SyncResponse | undefined;
    const undo = new Error('sync_dry_run');
    try {
      withTransaction(() => {
        preview = runInsideTx();
        throw undo;
      });
    } catch (err) {
      if (err !== undo) throw err;
    }
    return preview!;
  }

  return withTransaction(runInsideTx);
}

/** Stores a content-addressed shoe image blob and links any shoes referencing its SHA-256 hash. */
export function storeSyncBlob(
  hash: string,
  buffer: Buffer,
  hooks?: { onShoeImageLinked?: (shoeId: string) => void }
): { hash: string; mime: string; sizeBytes: number; linkedShoeIds: string[] } {
  const cleanHash = hash.trim().toLowerCase();
  if (!isValidBlobHash(cleanHash)) {
    throw new SyncRequestError(400, 'Invalid SHA-256 blob hash.');
  }
  let stored;
  try {
    stored = saveContentBlob(cleanHash, buffer);
  } catch (err) {
    throw new SyncRequestError(400, err instanceof Error ? err.message : String(err));
  }
  const nowIso = new Date().toISOString();
  upsertBlobRecord({
    hash: stored.hash,
    mime: stored.mime,
    sizeBytes: stored.sizeBytes,
    filename: stored.filename,
    createdAt: nowIso,
  });

  // Link any shoes that referenced this hash during delta sync.
  const linkedShoeIds: string[] = [];
  for (const shoe of listShoesByImageHash(stored.hash)) {
    const existingPath = resolveShoeImagePath(shoe.imageFilename);
    if (!existingPath) {
      const saved = saveShoeImageBuffer(shoe.id, buffer, shoe.imageFilename);
      linkShoeToBlobHash(shoe.id, {
        hash: stored.hash,
        filename: saved.filename,
        mime: saved.mime,
        updatedAt: saved.updatedAt,
      });
      linkedShoeIds.push(shoe.id);
      hooks?.onShoeImageLinked?.(shoe.id);
    }
  }

  return {
    hash: stored.hash,
    mime: stored.mime,
    sizeBytes: stored.sizeBytes,
    linkedShoeIds,
  };
}

/** Reads a content-addressed blob by SHA-256 hash (backfilling from shoe-images if needed). */
export function readSyncBlob(hash: string): { buffer: Buffer; mime: string } | null {
  const cleanHash = hash.trim().toLowerCase();
  if (!isValidBlobHash(cleanHash)) return null;

  const existing = getBlobRecord(cleanHash);
  if (existing) {
    const filePath = resolveContentBlobPath(existing.filename);
    if (filePath) {
      return { buffer: fs.readFileSync(filePath), mime: existing.mime };
    }
  }

  // Fallback for legacy shoe images that haven't been mirrored into blobs/ yet.
  for (const shoe of listShoesByImageHash(cleanHash)) {
    const shoePath = resolveShoeImagePath(shoe.imageFilename);
    if (!shoePath) continue;
    const buf = fs.readFileSync(shoePath);
    try {
      const saved = saveContentBlob(cleanHash, buf);
      upsertBlobRecord({
        hash: saved.hash,
        mime: saved.mime,
        sizeBytes: saved.sizeBytes,
        filename: saved.filename,
        createdAt: new Date().toISOString(),
      });
      return { buffer: buf, mime: saved.mime };
    } catch {
      return null;
    }
  }

  return null;
}
