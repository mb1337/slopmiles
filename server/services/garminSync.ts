/**
 * Pulls runs, workouts and daily wellness metrics from the Garmin Connect Personal API into
 * `health_workouts`, `health_daily_metrics` and `synced_runs` (source `garmin`). Series and laps
 * come from the recording the watch made. The API is read-only: nothing is sent to Garmin.
 */
import type {
  GarminStatus,
  HealthCharacteristics,
  HealthDailyMetrics,
  HealthWorkoutUpload,
  WeeklyReportRecord,
} from '../../shared/types.js';
import { addDaysIso, diffDaysIso } from '../../shared/trainingWeeks.js';
import { getLocalDateIso, getRunLocalTimestamp } from '../../shared/workoutUtils.js';
import {
  deleteAllGarminData,
  deleteHealthWorkouts,
  getDataSource,
  getGarminCredentials,
  getGarminMeta,
  getGarminStatus,
  getScheduleConfig,
  listHealthDailyMetrics,
  listHealthWorkouts,
  listSyncedRuns,
  removeHealthRunReferences,
  saveDataSource,
  saveGarminCredentials,
  saveGarminMeta,
  saveLiveRunsCache,
  upsertHealthDailyMetrics,
  upsertHealthWorkouts,
  upsertSyncedRuns,
  type GarminMeta,
} from '../db.js';
import { getHeartRateProfile, profileKey } from './appleHealth.js';
import {
  GarminAuthError,
  GarminClient,
  GarminRateLimitError,
  type GarminActivitySummary,
  type GarminDailySleep,
  type GarminDailySummary,
  type GarminHrvRangeResponse,
  type GarminMaxMetEntry,
  type GarminWeightRangeResponse,
} from './garminClient.js';
import { readGarminActivityFile, type GarminActivityFile } from './garminFit.js';
import { healthWorkoutToRun, isHealthRunActivity } from './healthAnalytics.js';

const INITIAL_ACTIVITY_LOOKBACK_DAYS = 365 * 2;
const INCREMENTAL_ACTIVITY_LOOKBACK_DAYS = 21;
const DETAIL_FETCH_WINDOW_DAYS = 90;
const INITIAL_DAILY_LOOKBACK_DAYS = 90;
const INCREMENTAL_DAILY_LOOKBACK_DAYS = 10;
/** Garmin answers at most 31 days of sleep at a time. */
const SLEEP_RANGE_DAYS = 30;
const ACTIVITY_PAGE_SIZE = 50;
const MAX_ACTIVITY_PAGES = 12;

let syncInFlight: Promise<GarminInboundSyncResult> | null = null;
/** Activities without a readable watch recording (manual entries, imports), so syncs don't ask again. */
const withoutRecording = new Set<string>();
/** Goes up when synced data is deleted or the account signs out, so a running sync stops writing. */
let syncGeneration = 0;

// ---------------------------------------------------------------------------
// Normalization helpers (Garmin API -> HealthWorkoutUpload & HealthDailyMetrics)
// ---------------------------------------------------------------------------

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const round1 = (v: number) => Math.round(v * 10) / 10;

export function mapGarminActivityType(typeKey: string | undefined): {
  activityType: string;
  isIndoor: boolean;
} {
  const key = (typeKey || '').trim().toLowerCase();
  switch (key) {
    case 'running':
    case 'street_running':
    case 'trail_running':
    case 'track_running':
    case 'ultra_run':
    case 'obstacle_run':
      return { activityType: 'running', isIndoor: false };
    case 'treadmill_running':
    case 'indoor_running':
    case 'virtual_run':
      return { activityType: 'running', isIndoor: true };
    case 'strength_training':
      return { activityType: 'traditionalStrengthTraining', isIndoor: true };
    case 'hiit':
      return { activityType: 'highIntensityIntervalTraining', isIndoor: true };
    case 'indoor_cardio':
      return { activityType: 'mixedCardio', isIndoor: true };
    case 'functional_strength_training':
    case 'cross_fit':
      return { activityType: 'functionalStrengthTraining', isIndoor: true };
    case 'core_training':
      return { activityType: 'coreTraining', isIndoor: true };
    case 'cycling':
    case 'road_biking':
    case 'mountain_biking':
    case 'gravel_cycling':
    case 'cyclocross':
      return { activityType: 'cycling', isIndoor: false };
    case 'indoor_cycling':
    case 'virtual_ride':
    case 'spin':
      return { activityType: 'cycling', isIndoor: true };
    case 'lap_swimming':
      return { activityType: 'swimming', isIndoor: true };
    case 'open_water_swimming':
    case 'swimming':
      return { activityType: 'swimming', isIndoor: false };
    case 'hiking':
      return { activityType: 'hiking', isIndoor: false };
    case 'walking':
    case 'casual_walking':
    case 'speed_walking':
      return { activityType: 'walking', isIndoor: false };
    case 'yoga':
      return { activityType: 'yoga', isIndoor: true };
    case 'pilates':
      return { activityType: 'pilates', isIndoor: true };
    case 'elliptical':
      return { activityType: 'elliptical', isIndoor: true };
    case 'indoor_rowing':
      return { activityType: 'rowing', isIndoor: true };
    case 'rowing':
      return { activityType: 'rowing', isIndoor: false };
    default:
      return {
        activityType: key || 'other',
        isIndoor: key.includes('indoor') || key.includes('treadmill'),
      };
  }
}

export function parseGarminUtcTimestamp(raw: string | number | undefined): string | null {
  if (isNum(raw) && raw > 0) return new Date(raw).toISOString();
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.includes('T')
    ? /[Zz]|[+-]\d{2}:?\d{2}$/.test(trimmed)
      ? trimmed
      : `${trimmed}Z`
    : `${trimmed.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function extractGarminLocalDate(
  startTimeLocal: string | undefined,
  fallbackUtcIso: string,
  timezone?: string
): string {
  if (startTimeLocal && /^\d{4}-\d{2}-\d{2}/.test(startTimeLocal.trim())) {
    return startTimeLocal.trim().slice(0, 10);
  }
  return getLocalDateIso(new Date(fallbackUtcIso), timezone);
}

/**
 * The time zone an activity was recorded in: the athlete's own, or a UTC offset such as `+09:00`
 * when Garmin's local start time shows they were elsewhere. Keeps runs on the right day on trips.
 */
export function garminActivityTimeZone(
  startTimeLocal: string | undefined,
  startIso: string,
  timezone?: string
): string | undefined {
  const local = parseGarminUtcTimestamp(startTimeLocal);
  if (!local) return timezone;
  if (timezone && getRunLocalTimestamp(startIso, timezone).dateTime === local.slice(0, 19)) {
    return timezone;
  }
  const offset = Math.round((Date.parse(local) - Date.parse(startIso)) / 60_000);
  if (offset % 15 !== 0 || Math.abs(offset) > 14 * 60) return timezone;
  const minutes = Math.abs(offset);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${offset < 0 ? '-' : '+'}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export function garminActivityToHealthWorkout(options: {
  activity: GarminActivitySummary;
  file?: GarminActivityFile | null;
  timezone?: string;
}): { workout: HealthWorkoutUpload; localDate: string; customName?: string } | null {
  const { activity, file, timezone } = options;
  if (!activity.activityId) return null;
  const startDate =
    parseGarminUtcTimestamp(activity.startTimeGMT) ??
    parseGarminUtcTimestamp(activity.startTimeLocal);
  if (!startDate) return null;

  const startMs = Date.parse(startDate);
  const elapsedSeconds =
    isNum(activity.elapsedDuration) && activity.elapsedDuration > 0
      ? activity.elapsedDuration
      : isNum(activity.duration) && activity.duration > 0
        ? activity.duration
        : 0;
  // Moving time means nothing without distance: a strength session barely "moves".
  const durationSeconds =
    isNum(activity.movingDuration) && activity.movingDuration > 0 && (activity.distance ?? 0) > 0
      ? activity.movingDuration
      : isNum(activity.duration) && activity.duration > 0
        ? activity.duration
        : elapsedSeconds;
  const endDate = new Date(startMs + Math.max(elapsedSeconds, durationSeconds) * 1000).toISOString();
  const { activityType, isIndoor } = mapGarminActivityType(activity.activityType?.typeKey);
  const localDate = extractGarminLocalDate(activity.startTimeLocal, startDate, timezone);
  const timeZone = garminActivityTimeZone(activity.startTimeLocal, startDate, timezone);

  const stats: NonNullable<HealthWorkoutUpload['stats']> = {};
  if (isNum(activity.averageHR) || isNum(activity.maxHR)) {
    stats.heartRate = {
      ...(isNum(activity.averageHR) ? { avg: activity.averageHR } : {}),
      ...(isNum(activity.maxHR) ? { max: activity.maxHR } : {}),
    };
  }
  if (isNum(activity.averageSpeed) || isNum(activity.maxSpeed)) {
    stats.runningSpeed = {
      ...(isNum(activity.averageSpeed) ? { avg: activity.averageSpeed } : {}),
      ...(isNum(activity.maxSpeed) ? { max: activity.maxSpeed } : {}),
    };
  }
  if (isNum(activity.avgPower) || isNum(activity.maxPower)) {
    stats.runningPower = {
      ...(isNum(activity.avgPower) ? { avg: activity.avgPower } : {}),
      ...(isNum(activity.maxPower) ? { max: activity.maxPower } : {}),
    };
  }
  if (isNum(activity.avgStrideLength) && activity.avgStrideLength > 0) {
    const meters =
      activity.avgStrideLength > 5 ? activity.avgStrideLength / 100 : activity.avgStrideLength;
    stats.strideLength = { avg: Math.round(meters * 1000) / 1000 };
  }
  if (isNum(activity.avgVerticalOscillation) && activity.avgVerticalOscillation > 0) {
    const cm =
      activity.avgVerticalOscillation > 25
        ? activity.avgVerticalOscillation / 10
        : activity.avgVerticalOscillation;
    stats.verticalOscillation = { avg: Math.round(cm * 100) / 100 };
  }
  if (isNum(activity.avgGroundContactTime) && activity.avgGroundContactTime > 0) {
    stats.groundContactTime = { avg: Math.round(activity.avgGroundContactTime) };
  }
  if (isNum(activity.steps) && activity.steps > 0) {
    stats.stepCount = { sum: Math.round(activity.steps) };
  }
  if (isNum(activity.averageBikingCadenceInRevPerMinute) && activity.averageBikingCadenceInRevPerMinute > 0) {
    stats.cyclingCadence = { avg: activity.averageBikingCadenceInRevPerMinute };
  }

  // Garmin workoutRpe is stored 10-100 (representing 1-10 RPE) or 1-10
  const effortScore =
    isNum(activity.workoutRpe) && activity.workoutRpe > 0
      ? activity.workoutRpe > 10
        ? Math.min(10, Math.max(1, Math.round(activity.workoutRpe / 10)))
        : Math.min(10, Math.max(1, Math.round(activity.workoutRpe)))
      : undefined;

  const workout: HealthWorkoutUpload = {
    id: `garmin-${activity.activityId}`,
    activityType,
    isIndoor,
    startDate,
    endDate,
    ...(timeZone ? { timeZone } : {}),
    durationSeconds,
    ...(isNum(activity.distance) && activity.distance > 0 ? { distanceMeters: activity.distance } : {}),
    ...(isNum(activity.calories) && activity.calories > 0 ? { activeEnergyKcal: Math.round(activity.calories) } : {}),
    ...(isNum(activity.elevationGain) && activity.elevationGain >= 0
      ? { elevationAscendedMeters: Math.round(activity.elevationGain * 10) / 10 }
      : {}),
    ...(isNum(activity.elevationLoss) && activity.elevationLoss >= 0
      ? { elevationDescendedMeters: Math.round(activity.elevationLoss * 10) / 10 }
      : {}),
    sourceName: 'Garmin Connect',
    ...(effortScore !== undefined ? { effortScore } : {}),
    ...(Object.keys(stats).length ? { stats } : {}),
    ...(file?.events ? { events: file.events } : {}),
    ...(file?.series ? { series: file.series } : {}),
  };

  const customName =
    activity.activityName?.trim() && activity.activityName.trim().toLowerCase() !== 'untitled'
      ? activity.activityName.trim()
      : undefined;

  return { workout, localDate, customName };
}

export function mergeGarminDailyMetrics(options: {
  summaries: GarminDailySummary[];
  sleeps: GarminDailySleep[];
  hrvRange: GarminHrvRangeResponse | null;
  vo2Range: GarminMaxMetEntry[];
  weightRange: GarminWeightRangeResponse | null;
}): HealthDailyMetrics[] {
  const byDate = new Map<string, HealthDailyMetrics>();
  const ensure = (date: string): HealthDailyMetrics => {
    let entry = byDate.get(date);
    if (!entry) {
      entry = { date };
      byDate.set(date, entry);
    }
    return entry;
  };

  for (const s of options.summaries) {
    if (!s.calendarDate) continue;
    const m = ensure(s.calendarDate);
    const resting = s.heartRate?.restingValue;
    if (isNum(resting) && resting > 25 && resting < 150) m.restingHeartRate = resting;
    const steps = s.movement?.steps?.value;
    if (isNum(steps) && steps >= 0) m.steps = Math.round(steps);
    const active = s.calories?.burnedActive;
    if (isNum(active) && active >= 0) m.activeEnergyKcal = Math.round(active);
    const minutes = (s.intensityMinutes?.moderate ?? 0) + (s.intensityMinutes?.vigorous ?? 0);
    if (minutes > 0) m.exerciseMinutes = Math.round(minutes);
    const stress = s.stress?.avgLevel;
    if (isNum(stress) && stress > 0) m.stressAvg = Math.round(stress);
    const { minValue: low, maxValue: high } = s.bodyBattery ?? {};
    if (isNum(high) && high >= 0) m.bodyBatteryHigh = Math.round(high);
    if (isNum(low) && low >= 0) m.bodyBatteryLow = Math.round(low);
    const spo2 = s.pulseOx?.avgValue;
    if (isNum(spo2) && spo2 >= 50 && spo2 <= 100) m.oxygenSaturationPct = round1(spo2);
  }

  for (const sl of options.sleeps) {
    if (!sl.calendarDate || !isNum(sl.sleepTimeSeconds) || sl.sleepTimeSeconds <= 0) continue;
    const m = ensure(sl.calendarDate);
    const bedtime = parseGarminUtcTimestamp(sl.sleepStartTimestampGMT);
    const wakeTime = parseGarminUtcTimestamp(sl.sleepEndTimestampGMT);
    m.sleep = {
      asleepMinutes: Math.round(sl.sleepTimeSeconds / 60),
      ...(isNum(sl.lightSleepSeconds) ? { coreMinutes: Math.round(sl.lightSleepSeconds / 60) } : {}),
      ...(isNum(sl.deepSleepSeconds) ? { deepMinutes: Math.round(sl.deepSleepSeconds / 60) } : {}),
      ...(isNum(sl.remSleepSeconds) ? { remMinutes: Math.round(sl.remSleepSeconds / 60) } : {}),
      ...(isNum(sl.awakeSleepSeconds) ? { awakeMinutes: Math.round(sl.awakeSleepSeconds / 60) } : {}),
      ...(bedtime ? { bedtime } : {}),
      ...(wakeTime ? { wakeTime } : {}),
    };
    // Only the overnight rate: the waking one runs higher and would look like an illness signal.
    if (isNum(sl.averageRespirationValue) && sl.averageRespirationValue >= 4) {
      m.respiratoryRate = round1(sl.averageRespirationValue);
    }
    if (isNum(sl.averageSpO2Value) && sl.averageSpO2Value >= 50 && sl.averageSpO2Value <= 100) {
      m.oxygenSaturationPct = round1(sl.averageSpO2Value);
    }
  }

  for (const hrv of options.hrvRange?.hrvSummaries ?? []) {
    if (!hrv.calendarDate || !isNum(hrv.lastNightAvg) || hrv.lastNightAvg <= 0) continue;
    const m = ensure(hrv.calendarDate);
    m.hrvSdnnMs = Math.round(hrv.lastNightAvg);
    m.hrvMethod = 'rmssd';
  }

  for (const { generic } of options.vo2Range) {
    const val = generic?.vo2MaxPreciseValue ?? generic?.vo2MaxValue;
    if (generic?.calendarDate && isNum(val) && val > 10 && val < 100) {
      ensure(generic.calendarDate).vo2Max = round1(val);
    }
  }

  for (const entry of options.weightRange?.dailyWeightSummaries ?? []) {
    if (!entry.summaryDate) continue;
    const grams = entry.latestWeight?.weight;
    if (isNum(grams) && grams > 10_000) {
      const m = ensure(entry.summaryDate);
      m.bodyMassKg = Math.round((grams / 1000) * 10) / 10;
      if (isNum(entry.latestWeight?.bodyFat) && entry.latestWeight.bodyFat > 0) {
        m.bodyFatPct = Math.round(entry.latestWeight.bodyFat * 10) / 10;
      }
    }
  }

  return Array.from(byDate.values())
    .filter((d) => Object.keys(d).length > 1)
    .toSorted((a, b) => a.date.localeCompare(b.date));
}

// ---------------------------------------------------------------------------
// Connecting and disconnecting
// ---------------------------------------------------------------------------

/** Remembers which account the key belongs to, keeping another account's history out of this one's. */
function rememberGarminAccount(displayName: string | undefined): void {
  let meta = getGarminMeta();
  if (meta.displayName && displayName && meta.displayName !== displayName) {
    meta = { accountSince: getLocalDateIso(new Date(), getScheduleConfig().timezone) };
  }
  saveGarminMeta({ ...meta, ...(displayName ? { displayName } : {}) });
}

/** Checks an API key with Garmin, stores it, and makes Garmin the run source. */
export async function connectGarmin(options: {
  apiKey: string;
  enable?: boolean;
  client?: GarminClient;
}): Promise<GarminStatus> {
  const client = options.client ?? new GarminClient();
  await client.connect(options.apiKey);
  // A sync that started with the previous key could write another account's data.
  cancelGarminSync();
  try {
    rememberGarminAccount((await client.getProfileSettings())?.displayName);
  } catch (err) {
    // The key works, and the first sync asks again.
    console.warn('[garmin] Could not read the profile:', err);
  }
  saveGarminMeta({ ...getGarminMeta(), lastSyncError: undefined });

  if (options.enable !== false && getDataSource() !== 'garmin') {
    saveDataSource('garmin');
    saveLiveRunsCache(null);
  }
  return getGarminStatus();
}

/** Makes a running sync stop before it writes anything more. */
export function cancelGarminSync(): void {
  syncGeneration++;
  syncInFlight = null;
  withoutRecording.clear();
}

export function disconnectGarmin(): GarminStatus {
  cancelGarminSync();
  saveGarminCredentials(null);
  saveGarminMeta({ ...getGarminMeta(), lastSyncError: undefined });
  return getGarminStatus();
}

// ---------------------------------------------------------------------------
// Inbound sync (activities + daily wellness metrics -> SQLite)
// ---------------------------------------------------------------------------

export interface GarminInboundSyncResult {
  workoutsUpserted: number;
  runsUpserted: number;
  dailyMetricsUpserted: number;
  /** Reports that lost a run or strength session deleted on Garmin. */
  updatedReports: WeeklyReportRecord[];
  status: GarminStatus;
}

/**
 * Lists activities back to `cutoff`, newest first. `complete` is false when Garmin has more than
 * the page limit, so a missing activity doesn't mean it was deleted.
 */
async function listGarminActivitiesSince(
  client: GarminClient,
  cutoff: string,
  timezone?: string
): Promise<{ activities: GarminActivitySummary[]; complete: boolean }> {
  const activities: GarminActivitySummary[] = [];
  for (let page = 0; page < MAX_ACTIVITY_PAGES; page++) {
    const batch = await client.getActivities(page * ACTIVITY_PAGE_SIZE, ACTIVITY_PAGE_SIZE);
    let reachedCutoff = false;
    for (const activity of batch) {
      const utc =
        parseGarminUtcTimestamp(activity.startTimeGMT) ??
        parseGarminUtcTimestamp(activity.startTimeLocal);
      if (utc && extractGarminLocalDate(activity.startTimeLocal, utc, timezone) < cutoff) {
        reachedCutoff = true;
      } else {
        activities.push(activity);
      }
    }
    if (reachedCutoff || batch.length < ACTIVITY_PAGE_SIZE) return { activities, complete: true };
  }
  return { activities, complete: false };
}

/** Fills in what this sync didn't fetch, or couldn't, from what an earlier one stored. */
function keepStoredDetail(
  workout: HealthWorkoutUpload,
  stored: HealthWorkoutUpload | undefined
): HealthWorkoutUpload {
  if (!stored) return workout;
  const kept: Partial<HealthWorkoutUpload> = {};
  const sameWindow = stored.startDate === workout.startDate && stored.endDate === workout.endDate;
  if (sameWindow && !workout.series && stored.series) kept.series = stored.series;
  if (sameWindow && !workout.events && stored.events) kept.events = stored.events;
  if (workout.temperatureC === undefined && stored.temperatureC !== undefined) {
    kept.temperatureC = stored.temperatureC;
  }
  if (workout.humidityPercent === undefined && stored.humidityPercent !== undefined) {
    kept.humidityPercent = stored.humidityPercent;
  }
  return { ...workout, ...kept };
}

async function runInboundSync(options?: {
  client?: GarminClient;
  fullHistory?: boolean;
  now?: Date;
}): Promise<GarminInboundSyncResult> {
  if (!getGarminCredentials()) {
    throw new GarminAuthError(
      'Garmin Connect is not connected. Add an API key under Settings → Connection.'
    );
  }
  const generation = syncGeneration;
  const assertCurrent = () => {
    if (generation !== syncGeneration) {
      throw new Error('The Garmin sync stopped because Garmin was disconnected or its data deleted.');
    }
  };
  const client = options?.client ?? new GarminClient();
  const timezone = getScheduleConfig().timezone;
  const now = options?.now ?? new Date();
  const todayIso = getLocalDateIso(now, timezone);
  const meta = getGarminMeta();
  const isInitial = options?.fullHistory || !meta.lastSyncAt;
  // Look back past the last sync, so time with Garmin switched off leaves no gap.
  const daysSinceSync = meta.lastSyncAt
    ? Math.max(0, diffDaysIso(todayIso, getLocalDateIso(new Date(meta.lastSyncAt), timezone)))
    : 0;

  // Detail and wellness requests may fail without failing the sync. Once Garmin rate-limits us,
  // stop asking and keep what we have: a later sync picks up the rest.
  let rateLimit: GarminRateLimitError | null = null;
  const optional = async <T>(request: () => Promise<T | null>): Promise<T | null> => {
    if (rateLimit) return null;
    try {
      return await request();
    } catch (err) {
      if (err instanceof GarminRateLimitError) rateLimit = err;
      else if (err instanceof GarminAuthError && !getGarminCredentials()) throw err;
      else console.warn('[garmin] Skipped part of a sync:', err);
      return null;
    }
  };

  try {
    if (!meta.displayName) {
      const profile = await optional(() => client.getProfileSettings());
      assertCurrent();
      if (profile?.displayName) rememberGarminAccount(profile.displayName);
    }

    // 1. Activities, with series and laps for recent runs that don't have them yet
    const activityCutoff = addDaysIso(
      todayIso,
      -(isInitial
        ? INITIAL_ACTIVITY_LOOKBACK_DAYS
        : Math.min(
            INITIAL_ACTIVITY_LOOKBACK_DAYS,
            Math.max(INCREMENTAL_ACTIVITY_LOOKBACK_DAYS, daysSinceSync + 7)
          ))
    );
    const detailCutoff = addDaysIso(todayIso, -DETAIL_FETCH_WINDOW_DAYS);
    const { activities, complete } = await listGarminActivitiesSince(client, activityCutoff, timezone);
    const storedById = new Map(
      listHealthWorkouts({ source: 'garmin', startDate: activityCutoff }).map((w) => [w.id, w])
    );

    let characteristics: HealthCharacteristics | undefined;
    const synced: Array<{
      workout: HealthWorkoutUpload;
      isRun: boolean;
      localDate: string;
      customName?: string;
    }> = [];
    for (const activity of activities) {
      const summary = garminActivityToHealthWorkout({ activity, timezone });
      if (!summary) continue;
      const { localDate, workout } = summary;
      const isRun = isHealthRunActivity(workout.activityType);
      const stored = storedById.get(workout.id);
      const hasDetail =
        Boolean(stored?.series && Object.keys(stored.series).length) &&
        // Trimmed or corrected on Garmin since
        stored?.startDate === workout.startDate &&
        stored?.endDate === workout.endDate;

      let built = summary;
      if (
        isRun &&
        localDate >= detailCutoff &&
        !hasDetail &&
        (options?.fullHistory || !withoutRecording.has(workout.id))
      ) {
        const file = await optional(async () => {
          const bytes = await client.downloadActivity(activity.activityId);
          const startMs = Date.parse(workout.startDate);
          const elapsedSeconds = (Date.parse(workout.endDate) - startMs) / 1000;
          const read =
            bytes &&
            (await readGarminActivityFile(bytes, { startMs, elapsedSeconds }).catch((err) => {
              console.warn(`[garmin] Could not read the recording of ${workout.id}:`, err);
              return null;
            }));
          if (read?.series) withoutRecording.delete(workout.id);
          else withoutRecording.add(workout.id);
          return read;
        });
        characteristics ??= file?.characteristics;
        built = garminActivityToHealthWorkout({ activity, file, timezone }) ?? summary;
      }
      synced.push({
        workout: keepStoredDetail(built.workout, stored),
        isRun,
        localDate,
        customName: built.customName,
      });
    }

    assertCurrent();
    const workoutsUpserted = upsertHealthWorkouts(synced, 'garmin');

    // Follow deletions and sport changes made on Garmin. An empty list is far more likely a Garmin
    // hiccup than a cleared account, and older activities may belong to a previous account.
    let updatedReports: WeeklyReportRecord[] = [];
    if (complete && activities.length > 0) {
      const listed = new Set(activities.map((a) => `garmin-${a.activityId}`));
      const since =
        meta.accountSince && meta.accountSince > activityCutoff ? meta.accountSince : activityCutoff;
      const deletedIds = listHealthWorkouts({ source: 'garmin', startDate: since })
        .map((w) => w.id)
        .filter((id) => !listed.has(id));
      const nonRunIds = synced.filter((item) => !item.isRun).map((item) => item.workout.id);
      const { removedRunIds, affectedStrengthDates } = deleteHealthWorkouts(
        deletedIds,
        nonRunIds,
        [],
        'garmin'
      );
      updatedReports = removeHealthRunReferences(removedRunIds, affectedStrengthDates, 'garmin');
    }

    // 2. Daily wellness metrics
    const dailyLookback = isInitial
      ? INITIAL_DAILY_LOOKBACK_DAYS
      : Math.min(
          INITIAL_DAILY_LOOKBACK_DAYS,
          Math.max(INCREMENTAL_DAILY_LOOKBACK_DAYS, daysSinceSync + 3)
        );
    const dailyStart = addDaysIso(todayIso, -(dailyLookback - 1));
    const [summaries, hrvRange, vo2Range, weightRange] = await Promise.all([
      optional(() => client.getDailySummaries(dailyStart, todayIso)),
      optional(() => client.getDailyHrvRange(dailyStart, todayIso)),
      optional(() => client.getVo2MaxRange(dailyStart, todayIso)),
      optional(() => client.getWeightRange(dailyStart, todayIso)),
    ]);
    const sleeps: GarminDailySleep[] = [];
    for (let from = dailyStart; from <= todayIso; from = addDaysIso(from, SLEEP_RANGE_DAYS)) {
      const last = addDaysIso(from, SLEEP_RANGE_DAYS - 1);
      const to = last < todayIso ? last : todayIso;
      sleeps.push(...((await optional(() => client.getDailySleep(from, to))) ?? []));
    }

    // A day is stored whole, so keep the metrics this sync didn't get.
    const storedDays = new Map(
      listHealthDailyMetrics({ source: 'garmin', startDate: dailyStart }).map((d) => [d.date, d])
    );
    const mergedDaily = mergeGarminDailyMetrics({
      summaries: summaries ?? [],
      sleeps,
      hrvRange,
      vo2Range: vo2Range ?? [],
      weightRange,
    }).map((day) => ({ ...storedDays.get(day.date), ...day }));
    assertCurrent();
    const dailyMetricsUpserted = upsertHealthDailyMetrics(mergedDaily, 'garmin');

    // 3. Project running workouts into `synced_runs` (source: 'garmin')
    const accountName = activities.find((a) => a.ownerFullName?.trim())?.ownerFullName?.trim();
    const previousMeta = getGarminMeta();
    const latestMeta: GarminMeta = {
      ...previousMeta,
      ...(accountName ? { accountName } : {}),
      ...(characteristics
        ? { characteristics: { ...characteristics, ...previousMeta.characteristics } }
        : {}),
    };
    // The heart-rate profile reads the characteristics from here.
    saveGarminMeta(latestMeta);
    const profile = getHeartRateProfile(todayIso, 'garmin');
    const hrProfileKey = profileKey(profile);
    const names = new Map(
      listSyncedRuns({ source: 'garmin', applyCorrections: false }).map((run) => [run.id, run.name])
    );
    for (const { workout, customName } of synced) {
      if (customName) names.set(workout.id, customName);
    }
    // Zones and TRIMP depend on max/resting HR: refresh every run when they move.
    const runsToProject =
      latestMeta.hrProfileKey !== hrProfileKey
        ? listHealthWorkouts({ source: 'garmin', runsOnly: true })
        : synced.filter((item) => item.isRun).map((item) => item.workout);
    const runsUpserted = upsertSyncedRuns(
      runsToProject.map((w) =>
        healthWorkoutToRun(w, profile, timezone, { source: 'garmin', name: names.get(w.id) })
      ),
      { timezone, sourceOverride: 'garmin' }
    );

    const limited = rateLimit as GarminRateLimitError | null;
    saveGarminMeta({
      ...latestMeta,
      hrProfileKey,
      // A first sync that was cut short stays the first sync, so the next one covers it all again.
      ...(limited && !latestMeta.lastSyncAt ? {} : { lastSyncAt: now.toISOString() }),
      lastSyncError: limited
        ? 'Garmin Connect rate-limited this sync, so some details are missing. The next sync fills them in.'
        : undefined,
    });
    if (getDataSource() === 'garmin') saveLiveRunsCache(null);

    return {
      workoutsUpserted,
      runsUpserted,
      dailyMetricsUpserted,
      updatedReports,
      status: getGarminStatus(),
    };
  } catch (err) {
    if (generation === syncGeneration) {
      saveGarminMeta({
        ...getGarminMeta(),
        lastSyncError: err instanceof Error ? err.message : String(err),
      });
    }
    throw err;
  }
}

/** Pulls activities and daily metrics from Garmin Connect. Callers share a sync already running. */
export function syncGarminInbound(options?: {
  client?: GarminClient;
  fullHistory?: boolean;
  now?: Date;
}): Promise<GarminInboundSyncResult> {
  if (syncInFlight) return syncInFlight;
  const sync = runInboundSync(options).finally(() => {
    if (syncInFlight === sync) syncInFlight = null;
  });
  syncInFlight = sync;
  return sync;
}

export function deleteGarminLocalData(): {
  deleted: { workouts: number; dailyMetrics: number; runs: number };
  status: GarminStatus;
} {
  cancelGarminSync();
  const deleted = deleteAllGarminData();
  return {
    deleted,
    status: getGarminStatus(),
  };
}
