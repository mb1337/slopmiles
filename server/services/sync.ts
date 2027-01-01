/**
 * Unified delta sync and content-addressed blob service (`POST /api/sync`, `GET/PUT /api/blobs/:hash`).
 *
 * Keeps the normalized `planned_workouts` table and legacy `weekly_reports` projections strictly in sync
 * so native local-first clients (iOS/iPadOS) and the Web UI share one coherent server state.
 */
import { allWorkouts } from '../../shared/doubles.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type {
  SyncConflict,
  SyncedSettingsPayload,
  SyncEntityBatch,
  SyncEntityType,
  SyncMutationBatch,
  SyncPlannedWorkout,
  SyncRequest,
  SyncResponse,
  SyncTombstone,
} from '../../shared/sync.js';
import type {
  AthleteProfile,
  DataSourceMode,
  DefaultWorkoutTimes,
  PlannedWorkout,
  WeeklyReportRecord,
} from '../../shared/types.js';
import { parseCourseFields } from '../../shared/courses.js';
import { parseFinishTime } from '../../shared/races.js';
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
  getRunShoeAssignment,
  getScheduleConfig,
  getSettingsSyncRev,
  getShoeById,
  getShoeImageMeta,
  getShoeLastTouchedAt,
  getSyncResetRev,
  getSyncTombstoneDeletedAt,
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
  outdateKvVersion,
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
  setKvUpdatedAt,
  setRunShoe,
  upsertBlobRecord,
  upsertPlannedWorkoutDirect,
  upsertRunShoeFromSync,
  upsertShoeFromSync,
  upsertVdotEntryFromSync,
  withTransaction,
} from '../db.js';
import { refreshHealthRuns } from './appleHealth.js';
import { syncMatchedRunsToReports } from './runSync.js';
import {
  deleteShoeImageFile,
  hashShoeImageFile,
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

/** Whether both ask for the same training on the same day, however it's named, noted or checked off. */
function isSameTraining(a: PlannedWorkout, b: PlannedWorkout): boolean {
  // Swift leaves out what is nil.
  const training = (w: PlannedWorkout): unknown =>
    JSON.parse(
      JSON.stringify(
        allWorkouts([w]).map((run) => [
          run.date,
          run.workoutType,
          run.targetDurationMinutes,
          run.targetDistanceKm,
          run.structure,
          run.strengthStructure,
        ]),
        (_key, value: unknown) => (value === null ? undefined : value)
      )
    );
  return isDeepStrictEqual(training(a), training(b));
}

/**
 * Stores a synced workout, in the weekly report the web shows it in. Whatever else was on its day is
 * already gone, see `placePlannedWorkouts`.
 */
function storePlannedWorkout(item: SyncPlannedWorkout, weekStartDow: number, dataSource: DataSourceMode): void {
  const workout = item.workout;
  const covers = (report: WeeklyReportRecord) =>
    report.planStartDate <= workout.date && report.planEndDate >= workout.date;
  const put = (report: WeeklyReportRecord) => {
    const { nextWeekTargetMinutes, nextWeekTargetDistanceKm, ...analysis } = report.analysis;
    const before = analysis.plan.find((w) => w.id === workout.id);
    saveWeeklyReport({
      ...report,
      analysis: {
        ...analysis,
        // The coach's totals no longer hold after a change; without them the clients add up the days.
        ...(before && isSameTraining(before, workout) ? { nextWeekTargetMinutes, nextWeekTargetDistanceKm } : {}),
        plan: [...analysis.plan.filter((w) => w.id !== workout.id), workout].sort((a, b) =>
          a.date.localeCompare(b.date)
        ),
      },
    });
  };

  const weekStart = getWeekStartForDate(workout.date, weekStartDow);
  const own = item.reportId ? getWeeklyReportById(item.reportId) : null;
  const isCoachs = own !== null && own.generatorMode !== 'manual';
  if (own && covers(own)) {
    upsertPlannedWorkoutDirect(item);
    return put(own);
  }
  if (isCoachs && [own.planStartDate, own.planEndDate].some((d) => getWeekStartForDate(d, weekStartDow) === weekStart)) {
    // Another day of the week that the coach planned a part of.
    upsertPlannedWorkoutDirect(item);
    return put({
      ...own,
      planStartDate: workout.date < own.planStartDate ? workout.date : own.planStartDate,
      planEndDate: workout.date > own.planEndDate ? workout.date : own.planEndDate,
    });
  }

  // Out of the week it was in.
  removePlannedWorkoutFromReports(item.id, dataSource);
  upsertPlannedWorkoutDirect({ ...item, reportId: null });
  const target = listWeeklyReports(-1, dataSource).find((r) => (isCoachs || r.generatorMode === 'manual') && covers(r)) ?? {
    id: `manual-${weekStart}-${crypto.randomUUID().slice(0, 8)}`,
    createdAt: item.createdAt || new Date().toISOString(),
    weekStartDate: addDaysIso(weekStart, -7),
    weekEndDate: addDaysIso(weekStart, -1),
    planStartDate: weekStart,
    planEndDate: addDaysIso(weekStart, 6),
    dataSource,
    generatorMode: 'manual' as const,
    modelUsed: '',
    triggerType: 'manual' as const,
    runsCount: 0,
    totalDistanceKm: 0,
    totalMovingSeconds: 0,
    totalElevationMeters: 0,
    avgHeartrate: null,
    runsSnapshot: [],
    analysis: { reviewMarkdown: '', plan: [] },
    planVdot: getCurrentVdot(),
  };
  put(target);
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

/** The newer profile, with what it leaves blank from the older one. */
function mergeProfiles(newer: Partial<AthleteProfile>, older: Partial<AthleteProfile>): Partial<AthleteProfile> {
  const isBlank = (value: unknown) =>
    value === undefined || value === null || value === 0 || (typeof value === 'string' && !value.trim());
  const filled = Object.entries(newer).filter(([, value]) => !isBlank(value));
  return { ...newer, ...older, ...Object.fromEntries(filled) };
}

/**
 * With `isFirstMerge` the phone and the server filled in their profiles apart from each other. A field
 * that's blank on one side was then never entered there, rather than cleared, so it erases nothing.
 */
function applyIncomingSettings(incoming: SyncedSettingsPayload, isFirstMerge: boolean): boolean {
  let changed = false;
  const profileAt = getKvUpdatedAt('athlete_profile');
  if (isFirstMerge && profileAt && isObject(incoming.athlete?.value) && incoming.athlete.updatedAt) {
    const { value: phones, updatedAt: phonesAt } = incoming.athlete;
    const ours = getAthleteProfile();
    const merged = phonesAt > profileAt ? mergeProfiles(phones, ours) : mergeProfiles(ours, phones);
    if (!isDeepStrictEqual(saveAthleteProfile(merged), ours)) changed = true;
    // The phone takes it too.
    outdateKvVersion('athlete_profile', phonesAt);
  } else if (incoming.athlete?.value && incoming.athlete.updatedAt) {
    const curAt = profileAt;
    if (!curAt || incoming.athlete.updatedAt > curAt) {
      saveAthleteProfile(incoming.athlete.value);
      setKvUpdatedAt('athlete_profile', incoming.athlete.updatedAt);
      changed = true;
    }
  }
  if (incoming.schedule?.value && incoming.schedule.updatedAt) {
    const curAt = getKvUpdatedAt('schedule_config');
    if (!curAt || incoming.schedule.updatedAt > curAt) {
      saveScheduleConfig(incoming.schedule.value);
      setKvUpdatedAt('schedule_config', incoming.schedule.updatedAt);
      changed = true;
    }
  }
  if (incoming.defaultWorkoutTimes?.value && incoming.defaultWorkoutTimes.updatedAt) {
    const curAt = getKvUpdatedAt('default_workout_times');
    if (!curAt || incoming.defaultWorkoutTimes.updatedAt > curAt) {
      saveDefaultWorkoutTimes(incoming.defaultWorkoutTimes.value as Partial<DefaultWorkoutTimes>, {
        syncUpcomingPlans: false,
      });
      setKvUpdatedAt('default_workout_times', incoming.defaultWorkoutTimes.updatedAt);
      changed = true;
    }
  }
  if (incoming.notifications?.value && incoming.notifications.updatedAt) {
    const curAt = getKvUpdatedAt('push_notification_config');
    if (!curAt || incoming.notifications.updatedAt > curAt) {
      savePushNotificationConfig(incoming.notifications.value);
      setKvUpdatedAt('push_notification_config', incoming.notifications.updatedAt);
      changed = true;
    }
  }
  if (incoming.themeColor?.value && incoming.themeColor.updatedAt && isThemeColorId(incoming.themeColor.value)) {
    const curAt = getKvUpdatedAt('theme_color');
    if (!curAt || incoming.themeColor.updatedAt > curAt) {
      saveThemeColor(incoming.themeColor.value);
      setKvUpdatedAt('theme_color', incoming.themeColor.updatedAt);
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
      setKvUpdatedAt('theme_mode', incoming.themeMode.updatedAt);
      changed = true;
    }
  }
  return changed;
}

/** What the web expects of every planned workout. Swift leaves out what is nil. */
function completeWorkout(item: SyncPlannedWorkout): PlannedWorkout {
  return {
    ...item.workout,
    id: item.id,
    date: item.date,
    targetPaceDescription: item.workout.targetPaceDescription ?? '',
    targetHrZone: item.workout.targetHrZone ?? '',
    details: item.workout.details ?? '',
    rationale: item.workout.rationale ?? '',
    ...(item.workout.secondRun
      ? {
          secondRun: completeWorkout({
            ...item,
            id: item.workout.secondRun.id,
            workout: { ...item.workout.secondRun, secondRun: undefined },
          }),
        }
      : {}),
  };
}

/** What the phone sent, on the day that the workout has here. The phone takes it, since it's no older than its own. */
function onOldDay(item: SyncPlannedWorkout, here: SyncPlannedWorkout): SyncPlannedWorkout {
  return {
    ...item,
    date: here.date,
    workout: {
      ...item.workout,
      date: here.date,
      dayOfWeek: here.workout.dayOfWeek,
      // Its default time goes by the day of the week.
      ...(item.workout.scheduledTimeCustomized ? {} : { scheduledTime: here.workout.scheduledTime }),
    },
  };
}

/**
 * Stores the planned workouts a phone sent, with one workout a day. Moves and swaps in one request
 * vacate their old days together; whenever a pushed workout lands on an occupied day, the coach's
 * stays and otherwise the newer one does. One that was moved there and lost goes back to its old day,
 * and a new one is dropped. The phone hears about every day where something had to give.
 */
function placePlannedWorkouts(
  sent: SyncPlannedWorkout[],
  dataSource: DataSourceMode,
  weekStartDow: number,
  wasDeleted: (entityType: SyncEntityType, entityId: string, changedAt: string) => boolean,
  dropRow: (item: SyncPlannedWorkout) => void,
  conflicts: SyncConflict[]
): boolean {
  const planned = new Map(listPlannedWorkouts({ dataSource }).map((item) => [item.id, item]));
  /** The sent ones that are here already, as they are here. They can be of another data source. */
  const stored = new Map(planned);
  const deduped = new Map<string, SyncPlannedWorkout>();
  for (const item of sent) {
    if (!item?.id || !item.date || !isValidIsoDate(item.date) || !item.workout || !item.updatedAt) continue;
    const prev = deduped.get(item.id);
    if (!prev || item.updatedAt > prev.updatedAt) deduped.set(item.id, item);
  }

  const staying: SyncPlannedWorkout[] = [];
  const moving: SyncPlannedWorkout[] = [];
  const added: SyncPlannedWorkout[] = [];
  for (const item of deduped.values()) {
    const workout = completeWorkout(item);
    const existing = getPlannedWorkoutById(item.id);
    if (existing) {
      if (existing.updatedAt >= item.updatedAt) continue;
      stored.set(item.id, existing);
      const next: SyncPlannedWorkout = {
        ...item,
        workout,
        // It stays part of the coach's report.
        reportId: existing.reportId ?? item.reportId ?? null,
        dataSource: existing.dataSource,
        origin: existing.origin,
      };
      if (existing.date === next.date) staying.push(next);
      else moving.push(next);
    } else if (!wasDeleted('planned_workout', item.id, item.updatedAt)) {
      added.push({
        ...item,
        workout,
        reportId: item.reportId ?? null,
        dataSource: item.dataSource && item.dataSource !== 'demo' ? item.dataSource : dataSource,
      });
    }
  }
  if (staying.length === 0 && moving.length === 0 && added.length === 0) return false;

  const rejectionReason = (incoming: SyncPlannedWorkout, others: SyncPlannedWorkout[]): string | null => {
    if (incoming.origin === 'manual' && others.some((other) => other.origin === 'coach')) {
      return 'The server already has a coach-planned workout on this date.';
    }
    if (
      !(incoming.origin === 'coach' && others.every((other) => other.origin === 'manual')) &&
      others.some((other) => other.updatedAt >= incoming.updatedAt)
    ) {
      return 'The server already has a newer workout on this date.';
    }
    return null;
  };

  /** Moves that lost their new day, with why. They go back to the day they have here instead of being deleted. */
  const movedBack = new Map<string, string>();
  const place = () => {
    const accepted = new Map<string, SyncPlannedWorkout>();
    const replaced = new Map<string, string | undefined>();
    const rejected: Array<[item: SyncPlannedWorkout, reason: string]> = [];
    const replacedHere: SyncConflict[] = [];

    // Only workouts actually moving off their old day vacate it; stale/ignored rows stay where they are.
    const occupied = new Map(planned);
    for (const item of moving) occupied.delete(item.id);

    // Older plans can overlap newer ones, so one that stays on its day leaves the others alone.
    const back = moving.filter((item) => movedBack.has(item.id)).map((item) => onOldDay(item, stored.get(item.id)!));
    for (const item of [...staying, ...back]) {
      accepted.set(item.id, item);
      occupied.set(item.id, item);
    }

    for (const item of [...moving, ...added]) {
      if (movedBack.has(item.id)) continue;
      const canGoBack = stored.has(item.id);
      const others = [...occupied.values()].filter((other) => other.date === item.date && other.id !== item.id);
      const reason =
        canGoBack && others.some((other) => movedBack.has(other.id))
          ? 'Another workout has to stay on this date.'
          : rejectionReason(item, others);
      if (reason) {
        if (canGoBack) {
          movedBack.set(item.id, reason);
          return null;
        }
        rejected.push([item, reason]);
        continue;
      }
      for (const other of others) {
        occupied.delete(other.id);
        if (accepted.has(other.id)) {
          const lost = 'Another workout from the phone replaces this one on this date.';
          const here = stored.get(other.id);
          if (here && here.date !== other.date) {
            movedBack.set(other.id, lost);
            return null;
          }
          accepted.delete(other.id);
          rejected.push([other, lost]);
          if (here) replaced.set(other.id, item.updatedAt);
        } else {
          replaced.set(other.id, undefined);
          replacedHere.push({
            entityType: 'planned_workout',
            entityId: other.id,
            date: item.date,
            reason: 'The workout from the phone replaces the one planned on this date.',
            resolution: 'client_applied',
          });
        }
      }
      accepted.set(item.id, item);
      occupied.set(item.id, item);
    }
    return { accepted, replaced, rejected, replacedHere };
  };

  // A move that goes back takes up its old day again, which can be in the way of another one, so start over
  // after each. That ends, since none goes back twice.
  let placed = place();
  while (!placed) placed = place();
  const { accepted, replaced, rejected, replacedHere } = placed;

  for (const [item, reason] of rejected) {
    if (movedBack.has(item.id)) continue;
    conflicts.push({ entityType: 'planned_workout', entityId: item.id, date: item.date, reason, resolution: 'server_kept' });
    dropRow(item);
  }
  conflicts.push(...replacedHere);
  for (const item of moving) {
    const reason = movedBack.get(item.id);
    if (!reason) continue;
    conflicts.push({
      entityType: 'planned_workout',
      entityId: item.id,
      date: item.date,
      reason: accepted.has(item.id) ? `${reason} The one moved here is back on ${stored.get(item.id)!.date}.` : reason,
      resolution: 'server_kept',
    });
    // Something newer from the phone took its old day meanwhile.
    if (!accepted.has(item.id)) dropRow(item);
  }

  for (const [id, deletedAt] of replaced) {
    const other = getPlannedWorkoutById(id);
    if (!other) continue;
    removePlannedWorkoutFromReports(id, other.dataSource);
    deletePlannedWorkoutDirect(id, deletedAt);
  }
  for (const item of accepted.values()) storePlannedWorkout(item, weekStartDow, item.dataSource);
  return accepted.size > 0 || replaced.size > 0;
}

function applyIncomingChanges(
  changes: SyncMutationBatch,
  dataSource: DataSourceMode,
  { check, isFirstMerge }: { check: boolean; isFirstMerge: boolean }
): {
  conflicts: SyncConflict[];
  /** Rows the phone still has and shouldn't. */
  rejected: SyncTombstone[];
  plansChanged: boolean;
  anyChanged: boolean;
  /** Photos that no shoe has anymore, to remove once all of it is stored. */
  unusedPhotos: string[];
} {
  const conflicts: SyncConflict[] = [];
  const rejected: SyncTombstone[] = [];
  const unusedPhotos: string[] = [];
  const rejectRow = (entityType: SyncEntityType, entityId: string, deletedAt: string) =>
    rejected.push({ entityType, entityId, deletedAt, syncRev: getCurrentSyncRev() });
  /** Deleted here after the phone last changed it, so it doesn't come back, and goes there too. */
  const wasDeleted = (entityType: SyncEntityType, entityId: string, changedAt: string): boolean => {
    const deletedAt = getSyncTombstoneDeletedAt(entityType, entityId);
    if (deletedAt === null || deletedAt < changedAt) return false;
    rejectRow(entityType, entityId, deletedAt);
    return true;
  };
  let plansChanged = false;
  let anyChanged = false;
  const schedule = getScheduleConfig();
  const weekStartDow = getWeekStartDow(schedule.dayOfWeek);

  // 1. Settings
  if (changes.settings) {
    const { maxHeartRate } = getAthleteProfile();
    if (applyIncomingSettings(changes.settings, isFirstMerge)) anyChanged = true;
    if (!check && getAthleteProfile().maxHeartRate !== maxHeartRate) refreshHealthRuns();
  }

  // 2. Shoes (before runShoes so FK/lookup succeeds)
  for (const shoe of changes.shoes ?? []) {
    if (!shoe?.id || !shoe.updatedAt) continue;
    if (!getShoeById(shoe.id) && wasDeleted('shoe', shoe.id, shoe.updatedAt)) continue;
    const photoBefore = getShoeImageMeta(shoe.id)?.filename;
    if (upsertShoeFromSync(shoe)) {
      anyChanged = true;
      if (photoBefore && !getShoeImageMeta(shoe.id)?.filename) unusedPhotos.push(photoBefore);
      // If the server already holds this blob hash, link it immediately. A preview writes no files.
      if (!check && shoe.imageHash && isValidBlobHash(shoe.imageHash)) {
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
    if (!rs?.runId || !rs.shoeId || !rs.assignedAt || !getShoeById(rs.shoeId)) continue;
    if (!getRunShoeAssignment(rs.runId) && wasDeleted('run_shoe', rs.runId, rs.assignedAt)) continue;
    if (upsertRunShoeFromSync(rs)) anyChanged = true;
  }

  // 4. Courses
  for (const course of changes.courses ?? []) {
    if (!course?.id || !course.updatedAt) continue;
    const existing = getCourseById(course.id);
    if (existing && existing.updatedAt >= course.updatedAt) continue;
    if (!existing && wasDeleted('course', course.id, course.updatedAt)) continue;
    // The same checks as `POST /api/courses`. A workout can't be run by a course that doesn't add up.
    const parsed = parseCourseFields({ ...course });
    if (!parsed.ok) {
      console.warn(`Skipped the synced course ${course.id}: ${parsed.error}`);
      continue;
    }
    saveCourse({ id: course.id, ...parsed.course, createdAt: course.createdAt || course.updatedAt, updatedAt: course.updatedAt });
    anyChanged = true;
  }

  // 5. Races
  for (const sent of changes.races ?? []) {
    if (!sent?.id || !sent.date || !isValidIsoDate(sent.date)) continue;
    // Everything that reads a finish time expects it as `POST /api/races` stores it.
    const { finishTime: sentTime, finishRunId, ...unfinished } = sent;
    const finish = sentTime ? parseFinishTime(sentTime, sent.distance ?? '') : null;
    const race: typeof sent = finish?.ok
      ? { ...unfinished, finishTime: finish.finishTime, ...(finishRunId ? { finishRunId } : {}) }
      : unfinished;
    const existing = getRaceById(race.id);
    const incomingAt = race.updatedAt ?? race.createdAt;
    const existingAt = existing?.updatedAt ?? existing?.createdAt;
    if (existing && existingAt && existingAt >= incomingAt) {
      if (race.finishTime && !existing.finishTime) {
        saveRace({ ...existing, finishTime: race.finishTime, finishRunId: race.finishRunId, updatedAt: existingAt });
        anyChanged = true;
      }
      continue;
    }
    if (!existing && wasDeleted('race', race.id, incomingAt)) continue;
    saveRace({ ...race, updatedAt: incomingAt });
    anyChanged = true;
  }

  // 6. Saved workouts
  const existingSaved = new Map(listSavedWorkouts().map((w) => [w.id, w]));
  for (const saved of changes.savedWorkouts ?? []) {
    if (!saved?.id || !saved.updatedAt || !saved.workout) continue;
    const current = existingSaved.get(saved.id);
    if (current && current.updatedAt >= saved.updatedAt) {
      // Starting a workout doesn't change it, so when it was last started counts by itself.
      if (saved.lastUsedAt && saved.lastUsedAt > (current.lastUsedAt ?? '')) {
        saveSavedWorkout({ ...current, lastUsedAt: saved.lastUsedAt });
        anyChanged = true;
      }
      continue;
    }
    if (!current && wasDeleted('saved_workout', saved.id, saved.updatedAt)) continue;
    saveSavedWorkout(saved);
    anyChanged = true;
  }

  // 7. Run notes
  for (const note of changes.runNotes ?? []) {
    if (!note?.id || !note.runId || !note.updatedAt) continue;
    const existing = getRunNoteById(note.id);
    if (existing && existing.updatedAt >= note.updatedAt) continue;
    if (!existing && wasDeleted('run_note', note.id, note.updatedAt)) continue;
    saveRunNote(note);
    anyChanged = true;
  }

  // 8. Run corrections
  for (const correction of changes.runCorrections ?? []) {
    if (!correction?.runId || !correction.updatedAt) continue;
    const existing = getRunCorrectionByRunId(correction.runId);
    if (existing && existing.updatedAt >= correction.updatedAt) continue;
    if (!existing && wasDeleted('run_correction', correction.runId, correction.updatedAt)) continue;
    saveRunCorrection(correction);
    anyChanged = true;
    plansChanged = true;
  }

  // 9. VDOT history
  for (const entry of changes.vdotEntries ?? []) {
    if (!entry?.id || !entry.recordedAt) continue;
    if (upsertVdotEntryFromSync(entry)) anyChanged = true;
  }

  // 10. Planned workouts, after those the phone deleted, so they don't count as being in the way
  for (const tomb of changes.tombstones ?? []) {
    if (tomb?.entityType !== 'planned_workout' || !tomb.entityId || !tomb.deletedAt) continue;
    const existing = getPlannedWorkoutById(tomb.entityId);
    if (!existing || existing.updatedAt > tomb.deletedAt) continue;
    removePlannedWorkoutFromReports(tomb.entityId, existing.dataSource);
    deletePlannedWorkoutDirect(tomb.entityId, tomb.deletedAt);
    plansChanged = true;
    anyChanged = true;
  }
  const placed = placePlannedWorkouts(
    changes.plannedWorkouts ?? [],
    dataSource,
    weekStartDow,
    wasDeleted,
    (item) => rejectRow('planned_workout', item.id, item.updatedAt),
    conflicts
  );
  if (placed) {
    plansChanged = true;
    anyChanged = true;
  }

  // 11. Tombstones (deletions from client)
  // A shoe that was changed or worn since stays, along with the runs it was on.
  const keptShoes = new Set(
    (changes.tombstones ?? [])
      .filter((tomb) => tomb?.entityType === 'shoe' && tomb.deletedAt < (getShoeLastTouchedAt(tomb.entityId) ?? ''))
      .map((tomb) => tomb.entityId)
  );
  for (const tomb of changes.tombstones ?? []) {
    if (!tomb?.entityType || !tomb.entityId || !tomb.deletedAt) continue;
    switch (tomb.entityType) {
      case 'saved_workout': {
        const existing = existingSaved.get(tomb.entityId);
        if (existing && existing.updatedAt <= tomb.deletedAt) {
          if (deleteSavedWorkout(tomb.entityId, tomb.deletedAt)) anyChanged = true;
        }
        break;
      }
      case 'shoe': {
        if (keptShoes.has(tomb.entityId)) break;
        const photo = getShoeImageMeta(tomb.entityId)?.filename;
        if (deleteShoe(tomb.entityId, { keepsPhotoFile: true, deletedAt: tomb.deletedAt })) {
          if (photo) unusedPhotos.push(photo);
          anyChanged = true;
        }
        break;
      }
      case 'course': {
        const existing = getCourseById(tomb.entityId);
        if (existing && existing.updatedAt <= tomb.deletedAt) {
          if (deleteCourse(tomb.entityId, tomb.deletedAt)) anyChanged = true;
        }
        break;
      }
      case 'race': {
        const existing = getRaceById(tomb.entityId);
        const existingAt = existing?.updatedAt ?? existing?.createdAt;
        if (existing && (!existingAt || existingAt <= tomb.deletedAt)) {
          if (deleteRace(tomb.entityId, tomb.deletedAt)) anyChanged = true;
        }
        break;
      }
      case 'run_shoe': {
        const assigned = getRunShoeAssignment(tomb.entityId);
        if (assigned && assigned.assignedAt <= tomb.deletedAt && !keptShoes.has(assigned.shoeId)) {
          setRunShoe(tomb.entityId, null, tomb.deletedAt);
          anyChanged = true;
        }
        break;
      }
      case 'run_note': {
        const existing = getRunNoteById(tomb.entityId);
        if (existing && existing.updatedAt <= tomb.deletedAt) {
          if (deleteRunNote(tomb.entityId, tomb.deletedAt)) anyChanged = true;
        }
        break;
      }
      case 'run_correction': {
        const existing = getRunCorrectionByRunId(tomb.entityId);
        if (existing && existing.updatedAt <= tomb.deletedAt) {
          if (deleteRunCorrection(tomb.entityId, tomb.deletedAt)) {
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

  return { conflicts, rejected, plansChanged, anyChanged, unusedPhotos };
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

  let unusedPhotos: string[] = [];
  const runInsideTx = (): SyncResponse => {
    const dataSource = getDataSource();
    const applied = applyIncomingChanges(req.changes ?? {}, dataSource, {
      check,
      isFirstMerge: req.cursor === 0,
    });
    const { conflicts, plansChanged, anyChanged } = applied;
    unusedPhotos = applied.unusedPhotos;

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

    const deleted = effectiveCursor > 0 ? listSyncTombstonesSince(effectiveCursor) : [];
    const listed = new Set(deleted.map((tomb) => `${tomb.entityType}:${tomb.entityId}`));
    const tombstones = [
      ...deleted,
      ...applied.rejected.filter((tomb) => !listed.has(`${tomb.entityType}:${tomb.entityId}`)),
    ];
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

  const response = withTransaction(runInsideTx);
  for (const photo of unusedPhotos) deleteShoeImageFile(photo);
  return response;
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
    // The file can still be the photo that this one replaces.
    if (hashShoeImageFile(shoe.imageFilename) !== stored.hash) {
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
