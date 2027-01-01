import type {
  DataSourceMode,
  DefaultWorkoutTimes,
  HealthWorkoutUpload,
  MatchedHealthStrength,
  MatchedSyncedRun,
  PlannedWorkout,
  SyncedRun,
  WeekdayKey,
  WorkoutType,
  WorkoutPart,
} from './types.js';
import { allWorkouts, mapWorkouts } from './doubles.js';
import {
  compareRunStarts,
  getSessionRuns,
  pickMainRun,
  runsOverlap,
  splitRunsBetweenWorkouts,
} from './workoutSession.js';
import { formatDuration } from './format.js';

export const WEEKDAY_KEYS: readonly WeekdayKey[] = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

export const DEFAULT_WORKOUT_TIMES: DefaultWorkoutTimes = {
  sunday: '08:00',
  monday: '07:00',
  tuesday: '07:00',
  wednesday: '07:00',
  thursday: '07:00',
  friday: '07:00',
  saturday: '08:00',
};

export function normalizeScheduledTime(value?: string | null): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return undefined;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return undefined;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function parseScheduledTimeMinutes(value?: string | null): number | null {
  const normalized = normalizeScheduledTime(value);
  if (!normalized) return null;
  const [h, m] = normalized.split(':').map(Number);
  return h * 60 + m;
}

export function formatScheduledTime12h(value?: string | null): string {
  const normalized = normalizeScheduledTime(value);
  if (!normalized) return '';
  const [hour, minute] = normalized.split(':').map(Number);
  const period = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 || 12;
  return `${h12}:${String(minute).padStart(2, '0')} ${period}`;
}

export function getWeekdayKeyFromDateIso(dateIso: string): WeekdayKey {
  const parsed = new Date(`${dateIso.slice(0, 10)}T12:00:00Z`);
  const idx = Number.isNaN(parsed.getTime()) ? 1 : parsed.getUTCDay();
  return WEEKDAY_KEYS[idx] ?? 'monday';
}

export function normalizeDefaultWorkoutTimes(
  input?: Partial<Record<WeekdayKey, unknown>> | null
): DefaultWorkoutTimes {
  const result: DefaultWorkoutTimes = { ...DEFAULT_WORKOUT_TIMES };
  if (!input || typeof input !== 'object') return result;
  for (const key of WEEKDAY_KEYS) {
    const raw = input[key];
    if (typeof raw === 'string') {
      const normalized = normalizeScheduledTime(raw);
      if (normalized) result[key] = normalized;
    }
  }
  return result;
}

const EMPTY_STRENGTH_ADDON_RE =
  /^(none|n\/?a|nil|null|[-–—]+|no\s+strength(\s+(add-?on|routine|training|session|work|today))?|none\s*([—–\-:(,].*|\b(today|scheduled|needed|required|planned)\b.*))\.?$/i;

const NON_RUN_WORKOUT_TYPES: ReadonlySet<WorkoutType> = new Set([
  'rest',
  'cross',
  'strength',
]);

const RUNNING_SPORT_TYPES: ReadonlySet<string> = new Set([
  'Run',
  'TrailRun',
  'VirtualRun',
  'TrackRun',
  'Treadmill',
]);

const STRENGTH_HEALTH_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
  'traditionalstrengthtraining',
  'functionalstrengthtraining',
  'coretraining',
  'strengthtraining',
  'strength',
]);

const MIN_MATCH_MOVING_SECONDS = 180; // 3 minutes
const MIN_MATCH_DISTANCE_METERS = 400; // ~0.25 mi

export function normalizeStrengthAddon(value?: string | null): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (EMPTY_STRENGTH_ADDON_RE.test(trimmed)) return '';
  return trimmed;
}

export function isRunWorkoutType(workoutType: WorkoutType): boolean {
  return !NON_RUN_WORKOUT_TYPES.has(workoutType);
}

export function isCompletableWorkout(workout: Pick<PlannedWorkout, 'workoutType'>): boolean {
  return workout.workoutType !== 'rest';
}

/**
 * Runs complete when a synced run matches them. The athlete checks them off by hand only where no
 * runs arrive (`receivesRuns` in dataSources.ts).
 */
export function canManuallyCompleteWorkout(
  workout: Pick<PlannedWorkout, 'workoutType' | 'completed' | 'completionSource'>,
  options: { receivesRuns: boolean }
): boolean {
  if (isRunWorkoutType(workout.workoutType)) {
    // One checked off before runs arrived can still be unchecked.
    return !options.receivesRuns || (Boolean(workout.completed) && workout.completionSource === 'manual');
  }
  return workout.workoutType === 'cross' || workout.workoutType === 'strength';
}

export function withRestDayCompletion(workout: PlannedWorkout, todayIso: string): PlannedWorkout {
  if (workout.workoutType !== 'rest') return workout;
  const { completionSource, matchedRun, matchedRuns, ...rest } = workout;
  return { ...rest, completed: workout.date < todayIso };
}

export function hasScheduledWorkoutActivity(
  workout: Pick<PlannedWorkout, 'workoutType' | 'strengthAddon'>
): boolean {
  return isCompletableWorkout(workout) || Boolean(normalizeStrengthAddon(workout.strengthAddon));
}

export function resolveWorkoutScheduledTime(
  workout: Pick<PlannedWorkout, 'date' | 'workoutType' | 'strengthAddon' | 'scheduledTime'>,
  defaultTimes?: DefaultWorkoutTimes | null
): string | undefined {
  if (!hasScheduledWorkoutActivity(workout)) return undefined;
  const explicit = normalizeScheduledTime(workout.scheduledTime);
  if (explicit) return explicit;
  const defaults = defaultTimes ? normalizeDefaultWorkoutTimes(defaultTimes) : DEFAULT_WORKOUT_TIMES;
  return defaults[getWeekdayKeyFromDateIso(workout.date)];
}

export function isWorkoutCompleted(
  workout: Pick<PlannedWorkout, 'workoutType' | 'completed'>
): boolean {
  return Boolean(workout.completed);
}

export function hasSeparateStrengthAddon(
  workout: Pick<PlannedWorkout, 'workoutType' | 'strengthAddon'>
): boolean {
  return workout.workoutType !== 'strength' && Boolean(normalizeStrengthAddon(workout.strengthAddon));
}

export function isStrengthTrainingCompleted(
  workout: Pick<PlannedWorkout, 'workoutType' | 'completed' | 'strengthCompleted'>
): boolean {
  return workout.workoutType === 'strength'
    ? Boolean(workout.completed)
    : Boolean(workout.strengthCompleted);
}

export function isWorkoutFullyComplete(
  workout: Pick<PlannedWorkout, 'workoutType' | 'strengthAddon' | 'completed' | 'strengthCompleted'>
): boolean {
  if (hasSeparateStrengthAddon(workout)) {
    return Boolean(workout.completed) && Boolean(workout.strengthCompleted);
  }
  return Boolean(workout.completed);
}

const WORKOUT_PARTS: readonly WorkoutPart[] = ['main', 'strength', 'warmup', 'cooldown'];

/** What of a planned day can be skipped. Only a race has its warmup and cooldown recorded apart from it. */
export function skippableParts(
  workout: Pick<PlannedWorkout, 'workoutType' | 'strengthAddon' | 'structure' | 'treadmill'>
): WorkoutPart[] {
  const isRaceDay = workout.workoutType === 'race' && !workout.treadmill;
  return WORKOUT_PARTS.filter((part) => {
    if (part === 'main') return isCompletableWorkout(workout);
    if (part === 'strength') return hasSeparateStrengthAddon(workout);
    return isRaceDay && Boolean(workout.structure?.[part]);
  });
}

/** The athlete called this part off. What is done anyway isn't skipped. */
export function isPartSkipped(
  workout: Pick<PlannedWorkout, 'skipped' | 'completed' | 'strengthCompleted'>,
  part: WorkoutPart
): boolean {
  if (!workout.skipped?.includes(part)) return false;
  return part === 'main' ? !workout.completed : part === 'strength' ? !workout.strengthCompleted : true;
}

/** A race day whose warmup was recorded by itself and already counts as the day's run, with the race still to come. */
function hasRaceLeft(workout: PlannedWorkout): boolean {
  const runs = getSessionRuns(workout);
  return (
    skippableParts(workout).includes('warmup') &&
    !isPartSkipped(workout, 'warmup') &&
    workout.completionSource === 'synced_run' &&
    runs.length === 1 &&
    runs[0].movingTimeSeconds < workout.targetDurationMinutes * 60 * 0.9
  );
}

/** Whether the athlete can skip this part now: it's planned, and neither done nor skipped already. */
export function canSkipPart(workout: PlannedWorkout, part: WorkoutPart): boolean {
  if (!skippableParts(workout).includes(part) || isPartSkipped(workout, part)) return false;
  if (part === 'strength') return !workout.strengthCompleted;
  // Without the race there's nothing to warm up for.
  return part === 'main' ? !workout.completed || hasRaceLeft(workout) : !isPartSkipped(workout, 'main');
}

/** Skips parts of a day or takes that back. Throws for a part that's done or that the day doesn't have. */
export function withSkippedParts(
  workout: PlannedWorkout,
  changes: Partial<Record<WorkoutPart, boolean>>
): PlannedWorkout {
  const possible = skippableParts(workout);
  const skipped = new Set((workout.skipped ?? []).filter((part) => possible.includes(part)));
  for (const part of WORKOUT_PARTS) {
    if (changes[part] === false) skipped.delete(part);
    if (!changes[part] || isPartSkipped(workout, part)) continue;
    if (!possible.includes(part)) throw new Error("This day doesn't have that workout.");
    if (!canSkipPart(workout, part)) throw new Error("A workout that's already done can't be skipped.");
    skipped.add(part);
  }
  const { skipped: _skipped, ...kept } = workout;
  const rest = { ...kept };
  if (changes.main && rest.completed) {
    // Only the warmup was run, which no longer stands for the race.
    rest.completed = false;
    delete rest.completionSource;
    delete rest.matchedRun;
    delete rest.matchedRuns;
  }
  return skipped.size > 0 ? { ...rest, skipped: WORKOUT_PARTS.filter((part) => skipped.has(part)) } : rest;
}

/** Nothing is left to do that day: every part is done or skipped. */
export function isWorkoutSettled(workout: PlannedWorkout): boolean {
  const mainSettled = workout.workoutType === 'rest' || Boolean(workout.completed) || isPartSkipped(workout, 'main');
  const strengthSettled =
    !hasSeparateStrengthAddon(workout) || Boolean(workout.strengthCompleted) || isPartSkipped(workout, 'strength');
  return mainSettled && strengthSettled;
}

// Strength on a rest day has its own status, independent of the rest-day title.
export function isWorkoutTitleCrossedOff(workout: PlannedWorkout): boolean {
  return workout.workoutType === 'rest' ? isWorkoutCompleted(workout) : isWorkoutFullyComplete(workout);
}

export function isRunningSportType(sportType?: string | null): boolean {
  if (!sportType) return false;
  const trimmed = sportType.trim();
  if (!trimmed) return false;
  return RUNNING_SPORT_TYPES.has(trimmed) || trimmed.toLowerCase().includes('run');
}

export function isEligibleSyncedRun(run: SyncedRun): boolean {
  if (!isRunningSportType(run.sportType)) return false;
  return (
    run.movingTimeSeconds >= MIN_MATCH_MOVING_SECONDS ||
    run.distanceMeters >= MIN_MATCH_DISTANCE_METERS
  );
}

export function isHealthStrengthActivity(activityType?: string | null): boolean {
  if (!activityType) return false;
  const normalized = activityType.trim().toLowerCase();
  if (!normalized) return false;
  return STRENGTH_HEALTH_ACTIVITY_TYPES.has(normalized) || normalized.includes('strength');
}

export function isEligibleHealthStrengthWorkout(
  workout: Pick<HealthWorkoutUpload, 'activityType' | 'startDate' | 'endDate' | 'durationSeconds'>
): boolean {
  if (!isHealthStrengthActivity(workout.activityType)) return false;
  const startMs = Date.parse(workout.startDate);
  const endMs = Date.parse(workout.endDate);
  const elapsedSeconds =
    Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
      ? (endMs - startMs) / 1000
      : 0;
  const activeSeconds =
    typeof workout.durationSeconds === 'number' && Number.isFinite(workout.durationSeconds)
      ? workout.durationSeconds
      : elapsedSeconds;
  return activeSeconds >= MIN_MATCH_MOVING_SECONDS;
}

export function getHealthWorkoutLocalDateIso(
  workout: Pick<HealthWorkoutUpload, 'startDate' | 'timeZone'>,
  fallbackTimezone?: string
): string {
  return getRunLocalDateIso(workout.startDate, workout.timeZone || fallbackTimezone);
}

export interface RunLocalTimestamp {
  date: string; // Local YYYY-MM-DD (or '' if unparseable)
  time: string; // Local 24h HH:MM (e.g. '20:30', or '' if unavailable)
  dateTime: string; // Clean wall-clock local ISO without trailing 'Z' (e.g. '2026-12-03T20:30:00')
}

function formatDateInTimezone(date: Date, timezone?: string): RunLocalTimestamp {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((p) => p.type === type)?.value ?? '';
    const year = get('year');
    const month = get('month');
    const day = get('day');
    const rawHour = get('hour');
    const hour = rawHour === '24' ? '00' : rawHour;
    const minute = get('minute');
    const second = get('second') || '00';
    if (year && month && day) {
      const dateStr = `${year}-${month}-${day}`;
      if (hour && minute) {
        const timeStr = `${hour}:${minute}`;
        return {
          date: dateStr,
          time: timeStr,
          dateTime: `${dateStr}T${timeStr}:${second}`,
        };
      }
      return { date: dateStr, time: '', dateTime: dateStr };
    }
  } catch {
    // Fall through to UTC ISO fallback when timezone is invalid
  }
  const iso = date.toISOString();
  const dateStr = iso.slice(0, 10);
  const timeStr = iso.slice(11, 16);
  return {
    date: dateStr,
    time: timeStr,
    dateTime: iso.slice(0, 19),
  };
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function getLocalDateIso(now = new Date(), timezone?: string): string {
  return formatDateInTimezone(now, timezone).date;
}

export function getLocalDateAndMinuteOfDay(
  now = new Date(),
  timezone?: string
): { dateIso: string; minuteOfDay: number } {
  const local = formatDateInTimezone(now, timezone);
  const [h, m] = local.time.split(':').map(Number);
  return {
    dateIso: local.date,
    minuteOfDay: (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0),
  };
}

export interface RunAggregateStats {
  runsCount: number;
  totalDistanceKm: number;
  totalMovingSeconds: number;
  totalElevationMeters: number;
  avgHeartrate: number | null;
  avgSpeedMps: number;
}

/** Pace and elevation use unrounded totals, so a one-run week agrees with that run's own numbers. */
export function computeRunStats(runs: SyncedRun[]): RunAggregateStats {
  const totalDistanceMeters = runs.reduce((acc, r) => acc + r.distanceMeters, 0);
  const totalDistanceKm = Math.round(totalDistanceMeters / 10) / 100;
  const totalMovingSeconds = runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0);
  const totalElevationMeters = runs.reduce((acc, r) => acc + r.totalElevationGainMeters, 0);
  const hrRuns = runs.filter((r) => typeof r.averageHeartrate === 'number');
  const avgHeartrate = hrRuns.length
    ? Math.round(
        (hrRuns.reduce((acc, r) => acc + (r.averageHeartrate ?? 0), 0) / hrRuns.length) * 10
      ) / 10
    : null;
  const avgSpeedMps = totalMovingSeconds > 0 ? totalDistanceMeters / totalMovingSeconds : 0;
  return {
    runsCount: runs.length,
    totalDistanceKm,
    totalMovingSeconds,
    totalElevationMeters,
    avgHeartrate,
    avgSpeedMps,
  };
}

export function getRunLocalTimestamp(
  startDate: string,
  timezone?: string,
  startDateLocal?: string
): RunLocalTimestamp {
  // Prefer the run's local wall-clock timestamp when available so travel runs keep the
  // date & time where they occurred. Its trailing 'Z' is misleading: it isn't UTC.
  if (startDateLocal) {
    const match = startDateLocal
      .trim()
      .match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (match) {
      const dateStr = match[1];
      if (match[2] !== undefined && match[3] !== undefined) {
        const hour = match[2] === '24' ? '00' : match[2];
        const minute = match[3];
        const second = match[4] ?? '00';
        const timeStr = `${hour}:${minute}`;
        return {
          date: dateStr,
          time: timeStr,
          dateTime: `${dateStr}T${timeStr}:${second}`,
        };
      }
      return { date: dateStr, time: '', dateTime: dateStr };
    }
  }

  const parsed = new Date(startDate);
  if (Number.isNaN(parsed.getTime())) {
    const dateOnly = /^\d{4}-\d{2}-\d{2}/.test(startDate) ? startDate.slice(0, 10) : '';
    return { date: dateOnly, time: '', dateTime: dateOnly };
  }
  return formatDateInTimezone(parsed, timezone);
}

export function getRunLocalDateIso(
  startDate: string,
  timezone?: string,
  startDateLocal?: string
): string {
  return getRunLocalTimestamp(startDate, timezone, startDateLocal).date;
}

export function formatTimestampLocalDate(iso: string, timezone?: string): string {
  const trimmed = (iso ?? '').trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : '';
  }
  return formatDateInTimezone(parsed, timezone).date;
}

export function formatTimestampLocalDateTime(iso: string, timezone?: string): string {
  const trimmed = (iso ?? '').trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : trimmed;
  }
  const local = formatDateInTimezone(parsed, timezone);
  return local.time ? `${local.date} ${local.time}` : local.date;
}

export function toMatchedSyncedRun(run: SyncedRun): MatchedSyncedRun {
  return {
    runId: run.id,
    name: run.name,
    sportType: run.sportType,
    startDate: run.startDate,
    distanceMeters: run.distanceMeters,
    movingTimeSeconds: run.movingTimeSeconds,
    averageSpeedMps: run.averageSpeedMps,
    ...(typeof run.averageHeartrate === 'number'
      ? { averageHeartrate: run.averageHeartrate }
      : {}),
  };
}

function matchedRunsEqual(a?: MatchedSyncedRun, b?: MatchedSyncedRun): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.runId === b.runId &&
    a.name === b.name &&
    a.sportType === b.sportType &&
    a.startDate === b.startDate &&
    Math.abs(a.distanceMeters - b.distanceMeters) < 0.5 &&
    Math.round(a.movingTimeSeconds) === Math.round(b.movingTimeSeconds) &&
    Math.abs(a.averageSpeedMps - b.averageSpeedMps) < 0.001 &&
    Math.round(a.averageHeartrate ?? -1) === Math.round(b.averageHeartrate ?? -1)
  );
}

/**
 * Completes each planned run workout with that day's eligible runs, combined as one session. The
 * result depends only on which runs exist, not on the order they synced in.
 */
export function matchSyncedRunsToPlan(
  plan: PlannedWorkout[],
  runs: SyncedRun[],
  options?: {
    timezone?: string;
    dataSource?: DataSourceMode;
    deletedRunIds?: ReadonlySet<string>;
  }
): {
  plan: PlannedWorkout[];
  changed: boolean;
  newlyCompletedCount: number;
} {
  // A second run gets its share of the day's runs like any other workout.
  const matched = matchRunsToWorkouts(allWorkouts(plan), runs, options);
  if (!matched.changed) return { ...matched, plan };
  const byId = new Map(matched.plan.map((workout) => [workout.id, workout]));
  return { ...matched, plan: mapWorkouts(plan, (workout) => byId.get(workout.id) ?? workout) };
}

function matchRunsToWorkouts(
  plan: PlannedWorkout[],
  runs: SyncedRun[],
  options: Parameters<typeof matchSyncedRunsToPlan>[2]
): ReturnType<typeof matchSyncedRunsToPlan> {
  const sourceRuns = options?.dataSource
    ? runs.filter((r) => r.source === options.dataSource)
    : runs;
  const deletedRunIds = options?.deletedRunIds;

  // Note: when sourceRuns is empty (and no explicit deletedRunIds were detected in a reconciled window),
  // existing matches are intentionally preserved because we cannot distinguish a run that left
  // the lookback window from one deleted upstream.
  if (plan.length === 0 || (sourceRuns.length === 0 && !deletedRunIds?.size)) {
    return { plan, changed: false, newlyCompletedCount: 0 };
  }

  const timezone = options?.timezone;
  const runsById = new Map<string, SyncedRun>();
  const eligibleByDate = new Map<string, SyncedRun[]>();

  for (const run of sourceRuns) {
    runsById.set(run.id, run);
    // Started as a workout of its own, so it isn't the day's planned one.
    if (run.adHocWorkout || !isEligibleSyncedRun(run)) continue;
    const dateIso = getRunLocalDateIso(run.startDate, timezone, run.startDateLocal);
    if (!dateIso) continue;
    const list = eligibleByDate.get(dateIso);
    if (list) {
      list.push(run);
    } else {
      eligibleByDate.set(dateIso, [run]);
    }
  }

  let changed = false;
  let newlyCompletedCount = 0;

  const workoutIdxsByDate = new Map<string, number[]>();
  plan.forEach((workout, idx) => {
    if (!isRunWorkoutType(workout.workoutType) || isPartSkipped(workout, 'main')) return;
    const idxs = workoutIdxsByDate.get(workout.date);
    if (idxs) idxs.push(idx);
    else workoutIdxsByDate.set(workout.date, [idx]);
  });

  const nextPlan = [...plan];
  for (const [date, idxs] of workoutIdxsByDate) {
    const workouts = idxs.map((idx) => plan[idx]);
    const synced = (eligibleByDate.get(date) ?? []).map(toMatchedSyncedRun);
    const held = new Map(
      workouts.flatMap((workout) => getSessionRuns(workout).map((run) => [run.runId, run] as const))
    );
    // Keep runs that are only outside the current sync window. Those still in the payload are in
    // `synced` if they're eligible, and an overlapping one is the same run from another source.
    const outsideWindow = [...held.values()].filter(
      (run) =>
        !runsById.has(run.runId) &&
        !deletedRunIds?.has(run.runId) &&
        !synced.some((other) => runsOverlap(run, other))
    );
    if (synced.length === 0 && outsideWindow.length === held.size) continue;

    const dayRuns = [...synced, ...outsideWindow].sort(compareRunStarts);
    splitRunsBetweenWorkouts(workouts, dayRuns).forEach((sessionRuns, position) => {
      const workout = workouts[position];
      if (sessionRuns.length === 0) {
        if (!workout.matchedRun) return;
        changed = true;
        const {
          matchedRun: _removedMatch,
          matchedRuns: _removedRuns,
          completionSource: _removedSource,
          ...rest
        } = workout;
        nextPlan[idxs[position]] = { ...rest, completed: false };
        return;
      }

      const mainRun = pickMainRun(sessionRuns);
      if (
        workout.completed &&
        workout.completionSource === 'synced_run' &&
        matchedRunsEqual(workout.matchedRun, mainRun) &&
        workout.matchedRuns?.length === sessionRuns.length &&
        sessionRuns.every((run, i) => matchedRunsEqual(workout.matchedRuns?.[i], run))
      ) {
        return;
      }
      changed = true;
      if (!workout.completed) newlyCompletedCount++;
      nextPlan[idxs[position]] = {
        ...workout,
        completed: true,
        completionSource: 'synced_run',
        matchedRun: mainRun,
        matchedRuns: sessionRuns,
      };
    });
  }

  return {
    plan: changed ? nextPlan : plan,
    changed,
    newlyCompletedCount,
  };
}

/**
 * True for an old uncheck of strength that Apple Health had completed: an incomplete status with a
 * `manual` source. Unchecks are no longer kept, so these are only cleared.
 */
export function isHealthStrengthDismissed(
  workout: Pick<
    PlannedWorkout,
    'workoutType' | 'completed' | 'completionSource' | 'strengthCompleted' | 'strengthCompletionSource'
  >
): boolean {
  return workout.workoutType === 'strength'
    ? !workout.completed && workout.completionSource === 'manual'
    : !workout.strengthCompleted && workout.strengthCompletionSource === 'manual';
}

/**
 * The Apple Health workout that completed this workout's strength (the strength day itself or its
 * add-on). Strength completed this way is locked: the athlete can't uncheck it.
 */
export function getSyncedStrength(
  workout: Pick<
    PlannedWorkout,
    'workoutType' | 'strengthAddon' | 'completionSource' | 'strengthCompletionSource' | 'matchedStrength'
  >
): MatchedHealthStrength | undefined {
  if (!workout.matchedStrength) return undefined;
  if (workout.workoutType === 'strength') {
    return workout.completionSource === 'synced_health' ? workout.matchedStrength : undefined;
  }
  return hasSeparateStrengthAddon(workout) && workout.strengthCompletionSource === 'synced_health'
    ? workout.matchedStrength
    : undefined;
}

/** True when Apple Health completed this workout's strength, so it can't be unchecked. */
export function isStrengthCompletionLocked(
  workout: Pick<
    PlannedWorkout,
    'workoutType' | 'strengthAddon' | 'completionSource' | 'strengthCompletionSource'
  >
): boolean {
  return workout.workoutType === 'strength'
    ? workout.completionSource === 'synced_health'
    : hasSeparateStrengthAddon(workout) && workout.strengthCompletionSource === 'synced_health';
}

/**
 * True once what was planned for the day has been recorded, so its scheduled time no longer
 * matters: a matched run, or Health strength on a strength or rest day.
 */
export function isWorkoutScheduleSettled(
  workout: Pick<
    PlannedWorkout,
    | 'workoutType'
    | 'strengthAddon'
    | 'completionSource'
    | 'strengthCompletionSource'
    | 'matchedStrength'
    | 'matchedRun'
  >
): boolean {
  if (workout.matchedRun) return true;
  return (
    (workout.workoutType === 'strength' || workout.workoutType === 'rest') &&
    Boolean(getSyncedStrength(workout))
  );
}

/** A display name for a Health strength workout's activity type, e.g. "Functional Strength". */
export function healthStrengthActivityLabel(activityType?: string | null): string {
  const normalized = (activityType ?? '').trim().toLowerCase();
  if (normalized.includes('functional')) return 'Functional Strength';
  if (normalized.includes('core')) return 'Core Training';
  return 'Strength Training';
}

/**
 * How a Health strength workout reads on Training. `summary` is the short line on the day's row,
 * like a run's distance, time and pace: start time, duration and energy. `telemetry` is the line
 * on its Logged Activity card, like a run's "7:58 PM · Max … bpm".
 */
export function describeSyncedStrength(
  strength: MatchedHealthStrength,
  fallbackTimezone?: string
): { startTime: string; summary: string[]; telemetry: string[] } {
  const startTime = formatScheduledTime12h(
    getRunLocalTimestamp(strength.startDate, strength.timeZone || fallbackTimezone).time
  );
  const duration = strength.durationSeconds > 0 ? formatDuration(strength.durationSeconds) : null;
  const energy = strength.activeEnergyKcal ? `${strength.activeEnergyKcal} kcal` : null;
  const present = (parts: Array<string | null>) =>
    parts.filter((part): part is string => Boolean(part));
  return {
    startTime,
    summary: present([startTime || null, duration, energy]),
    telemetry: present([
      startTime || null,
      duration,
      energy,
      strength.averageHeartrate ? `Avg ${strength.averageHeartrate} bpm` : null,
      strength.maxHeartrate ? `Max ${strength.maxHeartrate} bpm` : null,
      strength.effortScore ? `Effort ${strength.effortScore}/10` : null,
    ]),
  };
}

type HealthStrengthInput = Pick<
  HealthWorkoutUpload,
  | 'id'
  | 'activityType'
  | 'startDate'
  | 'endDate'
  | 'durationSeconds'
  | 'timeZone'
  | 'activeEnergyKcal'
  | 'effortScore'
  | 'estimatedEffortScore'
  | 'stats'
  | 'adHocWorkout'
>;

function positive(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function toMatchedHealthStrength(workout: HealthStrengthInput): MatchedHealthStrength {
  const averageHeartrate = positive(workout.stats?.heartRate?.avg);
  const maxHeartrate = positive(workout.stats?.heartRate?.max);
  const activeEnergyKcal = positive(workout.activeEnergyKcal);
  const effortScore = positive(workout.effortScore) ?? positive(workout.estimatedEffortScore);
  return {
    workoutId: workout.id,
    activityType: workout.activityType,
    startDate: workout.startDate,
    endDate: workout.endDate,
    ...(workout.timeZone ? { timeZone: workout.timeZone } : {}),
    durationSeconds: Math.round(workout.durationSeconds),
    ...(activeEnergyKcal !== undefined ? { activeEnergyKcal: Math.round(activeEnergyKcal) } : {}),
    ...(averageHeartrate !== undefined ? { averageHeartrate: Math.round(averageHeartrate) } : {}),
    ...(maxHeartrate !== undefined ? { maxHeartrate: Math.round(maxHeartrate) } : {}),
    ...(effortScore !== undefined ? { effortScore: Math.round(effortScore) } : {}),
  };
}

function matchedStrengthEqual(a?: MatchedHealthStrength, b?: MatchedHealthStrength): boolean {
  if (!a || !b) return a === b;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof MatchedHealthStrength>;
  return [...keys].every((key) => a[key] === b[key]);
}

/**
 * Matches uploaded Apple Health strength workouts to planned `strength` days and `strengthAddon`
 * routines by local date. A Health workout completes the day's strength and locks it, even over a
 * manual check-off or uncheck; the longest one that day is the one shown. Completions are only
 * cleared on dates being reconciled, since a workout missing from the payload may just be outside
 * the sync window.
 */
export function matchHealthStrengthWorkoutsToPlan(
  plan: PlannedWorkout[],
  workouts: HealthStrengthInput[],
  options?: {
    timezone?: string;
    reconcileMissing?: boolean;
    reconcileDates?: ReadonlySet<string>;
  }
): {
  plan: PlannedWorkout[];
  changed: boolean;
  newlyCompletedCount: number;
} {
  if (
    plan.length === 0 ||
    (workouts.length === 0 && !options?.reconcileMissing && !options?.reconcileDates?.size)
  ) {
    return { plan, changed: false, newlyCompletedCount: 0 };
  }

  const strengthByDate = new Map<string, MatchedHealthStrength>();
  const knownIds = new Set(workouts.map(({ id }) => id));
  for (const workout of workouts) {
    if (workout.adHocWorkout || !isEligibleHealthStrengthWorkout(workout)) continue;
    const localDate = getHealthWorkoutLocalDateIso(workout, options?.timezone);
    if (!localDate) continue;
    const summary = toMatchedHealthStrength(workout);
    const held = strengthByDate.get(localDate);
    // The longest workout represents the day; ties go to the earlier start, then the id, so the
    // result doesn't depend on upload order.
    if (
      !held ||
      summary.durationSeconds > held.durationSeconds ||
      (summary.durationSeconds === held.durationSeconds &&
        (summary.startDate < held.startDate ||
          (summary.startDate === held.startDate && summary.workoutId < held.workoutId)))
    ) {
      strengthByDate.set(localDate, summary);
    }
  }

  let changed = false;
  let newlyCompletedCount = 0;

  const nextPlan = plan.map((workout) => {
    const isSkipped = isPartSkipped(workout, workout.workoutType === 'strength' ? 'main' : 'strength');
    const match = isSkipped ? undefined : strengthByDate.get(workout.date);
    const shouldReconcileDate = Boolean(
      options?.reconcileMissing ||
        options?.reconcileDates?.has(workout.date) ||
        // Still there, but no longer strength on this day.
        (workout.matchedStrength && knownIds.has(workout.matchedStrength.workoutId))
    );

    if (workout.workoutType === 'strength') {
      if (match) {
        if (
          workout.completed &&
          workout.completionSource === 'synced_health' &&
          workout.strengthCompleted === undefined &&
          workout.strengthCompletionSource === undefined &&
          matchedStrengthEqual(workout.matchedStrength, match)
        ) {
          return workout;
        }
        changed = true;
        if (!workout.completed) newlyCompletedCount++;
        const {
          strengthCompleted: _sc,
          strengthCompletionSource: _scs,
          ...rest
        } = workout;
        return {
          ...rest,
          completed: true,
          completionSource: 'synced_health' as const,
          matchedStrength: match,
        };
      }

      if (
        shouldReconcileDate &&
        (workout.completionSource === 'synced_health' || isHealthStrengthDismissed(workout))
      ) {
        changed = true;
        const {
          completionSource: _removedSource,
          strengthCompleted: _sc,
          strengthCompletionSource: _scs,
          matchedStrength: _ms,
          ...rest
        } = workout;
        return {
          ...rest,
          completed: false,
        };
      }

      return workout;
    }

    if (!hasSeparateStrengthAddon(workout)) {
      if (!workout.matchedStrength) return workout;
      changed = true;
      const { matchedStrength: _ms, ...rest } = workout;
      return rest;
    }

    if (match) {
      if (
        workout.strengthCompleted &&
        workout.strengthCompletionSource === 'synced_health' &&
        matchedStrengthEqual(workout.matchedStrength, match)
      ) {
        return workout;
      }
      changed = true;
      if (!workout.strengthCompleted) newlyCompletedCount++;
      return {
        ...workout,
        strengthCompleted: true,
        strengthCompletionSource: 'synced_health' as const,
        matchedStrength: match,
      };
    }

    if (
      shouldReconcileDate &&
      (workout.strengthCompletionSource === 'synced_health' || isHealthStrengthDismissed(workout))
    ) {
      changed = true;
      const { strengthCompletionSource: _removedSource, matchedStrength: _ms, ...rest } = workout;
      return {
        ...rest,
        strengthCompleted: false,
      };
    }

    return workout;
  });

  return {
    plan: changed ? nextPlan : plan,
    changed,
    newlyCompletedCount,
  };
}
