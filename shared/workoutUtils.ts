import type {
  DataSourceMode,
  DefaultWorkoutTimes,
  HealthWorkoutUpload,
  MatchedSyncedRun,
  PlannedWorkout,
  StravaRun,
  WeekdayKey,
  WorkoutType,
} from './types.js';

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

export function canManuallyCompleteWorkout(workout: Pick<PlannedWorkout, 'workoutType'>): boolean {
  return workout.workoutType === 'cross' || workout.workoutType === 'strength';
}

export function withRestDayCompletion(workout: PlannedWorkout, todayIso: string): PlannedWorkout {
  if (workout.workoutType !== 'rest') return workout;
  const { completionSource, matchedRun, ...rest } = workout;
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

export function isEligibleSyncedRun(run: StravaRun): boolean {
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

export function computeRunStats(runs: StravaRun[]): RunAggregateStats {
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
  const avgSpeedMps = totalMovingSeconds > 0 ? (totalDistanceKm * 1000) / totalMovingSeconds : 0;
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
  // Prefer Strava's local wall-clock timestamp when available so travel runs keep the
  // date & time where they occurred. Strip Strava's misleading trailing 'Z'.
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

export function toMatchedSyncedRun(run: StravaRun): MatchedSyncedRun {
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

function pickBestMatchingRun(candidates: StravaRun[], workout: PlannedWorkout): StravaRun {
  if (candidates.length === 1) return candidates[0];

  const targetSec = workout.targetDurationMinutes > 0 ? workout.targetDurationMinutes * 60 : 0;
  const targetMeters = workout.targetDistanceKm > 0 ? workout.targetDistanceKm * 1000 : 0;

  return candidates.toSorted((a, b) => {
    if (targetSec > 0) {
      const diffA = Math.abs(a.movingTimeSeconds - targetSec);
      const diffB = Math.abs(b.movingTimeSeconds - targetSec);
      if (diffA !== diffB) return diffA - diffB;
    } else if (targetMeters > 0) {
      const diffA = Math.abs(a.distanceMeters - targetMeters);
      const diffB = Math.abs(b.distanceMeters - targetMeters);
      if (diffA !== diffB) return diffA - diffB;
    }
    if (b.movingTimeSeconds !== a.movingTimeSeconds) {
      return b.movingTimeSeconds - a.movingTimeSeconds;
    }
    return a.id.localeCompare(b.id);
  })[0];
}

export function matchSyncedRunsToPlan(
  plan: PlannedWorkout[],
  runs: StravaRun[],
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
  const sourceRuns = options?.dataSource
    ? runs.filter((r) => r.source === options.dataSource)
    : runs;
  const deletedRunIds = options?.deletedRunIds;

  // Note: when sourceRuns is empty (and no explicit deletedRunIds were detected in a reconciled window),
  // existing matches are intentionally preserved because we cannot distinguish a run that left
  // the lookback window from one deleted upstream on Strava.
  if (plan.length === 0 || (sourceRuns.length === 0 && !deletedRunIds?.size)) {
    return { plan, changed: false, newlyCompletedCount: 0 };
  }

  const timezone = options?.timezone;
  const runsById = new Map<string, StravaRun>();
  const eligibleByDate = new Map<string, StravaRun[]>();

  for (const run of sourceRuns) {
    runsById.set(run.id, run);
    if (!isEligibleSyncedRun(run)) continue;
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

  // Track claimed run IDs across the plan so a single synced run cannot complete two workouts on the same day.
  const claimedRunIds = new Set<string>();
  const needsPass2 = new Set<number>();

  // Pass 1: preserve or refresh workouts that already hold a valid matchedRun, claiming their run IDs first.
  const pass1Plan = plan.map((workout, idx) => {
    if (!isRunWorkoutType(workout.workoutType)) {
      return workout;
    }

    if (!workout.matchedRun) {
      needsPass2.add(idx);
      return workout;
    }

    const existingId = workout.matchedRun.runId;
    const dayRuns = eligibleByDate.get(workout.date) ?? [];
    const existingInEligible = !claimedRunIds.has(existingId)
      ? dayRuns.find((r) => r.id === existingId)
      : undefined;

    if (existingInEligible) {
      claimedRunIds.add(existingId);
      const refreshed = toMatchedSyncedRun(existingInEligible);
      if (
        !workout.completed ||
        workout.completionSource !== 'synced_run' ||
        !matchedRunsEqual(workout.matchedRun, refreshed)
      ) {
        changed = true;
        if (!workout.completed) newlyCompletedCount++;
        return {
          ...workout,
          completed: true,
          completionSource: 'synced_run' as const,
          matchedRun: refreshed,
        };
      }
      return workout;
    }

    // If the previously matched run is still in the sync payload (edited/invalidated),
    // already claimed by another workout, or confirmed deleted in the synced window,
    // handle replacement or clearing in Pass 2.
    if (runsById.has(existingId) || claimedRunIds.has(existingId) || deletedRunIds?.has(existingId)) {
      needsPass2.add(idx);
      return workout;
    }

    // Previously matched run is outside the current sync window — preserve as-is.
    claimedRunIds.add(existingId);
    return workout;
  });

  // Pass 2: match remaining run workouts (and replace/clear invalidated ones) from unclaimed runs.
  const nextPlan = pass1Plan.map((workout, idx) => {
    if (!needsPass2.has(idx)) {
      return workout;
    }

    const dayRuns = eligibleByDate.get(workout.date) ?? [];
    const availableRuns = dayRuns.filter((r) => !claimedRunIds.has(r.id));

    if (availableRuns.length > 0) {
      const best = pickBestMatchingRun(availableRuns, workout);
      claimedRunIds.add(best.id);
      const matched = toMatchedSyncedRun(best);
      changed = true;

      if (!workout.completed) {
        newlyCompletedCount++;
      }

      return {
        ...workout,
        completed: true,
        completionSource: 'synced_run' as const,
        matchedRun: matched,
      };
    }

    // No unclaimed replacement available; if this workout had an invalidated matchedRun, clear it.
    if (workout.matchedRun) {
      changed = true;
      const { matchedRun: _removedMatch, completionSource: _removedSource, ...rest } = workout;
      return {
        ...rest,
        completed: false,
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

/**
 * True when the athlete unchecked strength that Apple Health would otherwise complete. Stored as
 * an incomplete status with a `manual` source, so later syncs leave it unchecked.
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
 * Matches uploaded Apple Health strength workouts to planned `strength` days and
 * `strengthAddon` routines by local date, without overriding manual check-offs or unchecks.
 */
export function matchHealthStrengthWorkoutsToPlan(
  plan: PlannedWorkout[],
  workouts: Array<
    Pick<HealthWorkoutUpload, 'id' | 'activityType' | 'startDate' | 'endDate' | 'durationSeconds' | 'timeZone'>
  >,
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

  const strengthDates = new Set<string>();
  for (const workout of workouts) {
    if (!isEligibleHealthStrengthWorkout(workout)) continue;
    const localDate = getHealthWorkoutLocalDateIso(workout, options?.timezone);
    if (localDate) strengthDates.add(localDate);
  }

  let changed = false;
  let newlyCompletedCount = 0;

  const nextPlan = plan.map((workout) => {
    const hasHealthStrength = strengthDates.has(workout.date);
    const shouldReconcileDate = Boolean(
      options?.reconcileMissing || options?.reconcileDates?.has(workout.date)
    );

    if (workout.workoutType === 'strength') {
      if (hasHealthStrength) {
        if (!workout.completed && !isHealthStrengthDismissed(workout)) {
          changed = true;
          newlyCompletedCount++;
          const {
            strengthCompleted: _sc,
            strengthCompletionSource: _scs,
            ...rest
          } = workout;
          return {
            ...rest,
            completed: true,
            completionSource: 'synced_health' as const,
          };
        }
        return workout;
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
      return workout;
    }

    if (hasHealthStrength) {
      if (!workout.strengthCompleted && !isHealthStrengthDismissed(workout)) {
        changed = true;
        newlyCompletedCount++;
        return {
          ...workout,
          strengthCompleted: true,
          strengthCompletionSource: 'synced_health' as const,
        };
      }
      return workout;
    }

    if (
      shouldReconcileDate &&
      (workout.strengthCompletionSource === 'synced_health' || isHealthStrengthDismissed(workout))
    ) {
      changed = true;
      const { strengthCompletionSource: _removedSource, ...rest } = workout;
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
