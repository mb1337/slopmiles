/**
 * Garmin Connect two-way sync service:
 *  - Inbound: fetches activities (plus detail series, laps, and weather for recent runs) and daily
 *    wellness metrics (sleep, HRV, resting HR, VO2max, steps, Body Battery, stress, readiness,
 *    weight), normalizes them into `health_workouts` (source `garmin`), `health_daily_metrics`
 *    (source `garmin`), and `synced_runs` (source `garmin`).
 *  - Outbound: pushes and schedules upcoming planned runs and structured strength workouts to the
 *    Garmin Connect calendar, keeping them in sync when plans change or workouts complete.
 */
import type {
  GarminDomain,
  GarminStatus,
  GarminWorkoutPushResult,
  HealthCharacteristics,
  HealthDailyMetrics,
  HealthSeries,
  HealthWorkoutEvent,
  HealthWorkoutUpload,
  SyncedRun,
  WeeklyReportRecord,
} from '../../shared/types.js';
import { addDaysIso, diffDaysIso } from '../../shared/trainingWeeks.js';
import { getLocalDateIso, getRunLocalTimestamp } from '../../shared/workoutUtils.js';
import {
  clearGarminScheduledWorkouts,
  deleteAllGarminData,
  deleteGarminScheduledWorkout,
  deleteHealthWorkouts,
  getAthleteProfile,
  getDataSource,
  getGarminMeta,
  getGarminStatus,
  getGarminTokens,
  getScheduleConfig,
  listGarminScheduledWorkouts,
  listHealthDailyMetrics,
  listHealthWorkouts,
  listSyncedRuns,
  listWeeklyReports,
  removeHealthRunReferences,
  saveDataSource,
  saveGarminMeta,
  saveGarminTokens,
  saveLiveRunsCache,
  upsertGarminScheduledWorkout,
  upsertHealthDailyMetrics,
  upsertHealthWorkouts,
  upsertSyncedRuns,
  type GarminMeta,
  type GarminScheduledWorkoutRecord,
} from '../db.js';
import { getHeartRateProfile, profileKey } from './appleHealth.js';
import {
  GarminApiError,
  GarminAuthError,
  GarminClient,
  GarminRateLimitError,
  clearPendingGarminMfa,
  hasPendingGarminMfa,
  normalizeGarminDomain,
  type GarminActivityDetails,
  type GarminActivitySplits,
  type GarminActivitySummary,
  type GarminActivityWeather,
  type GarminDailySleep,
  type GarminDailySummary,
  type GarminHrvRangeResponse,
  type GarminLoginResult,
  type GarminMaxMetEntry,
  type GarminTrainingReadinessEntry,
  type GarminWeightRangeResponse,
} from './garminClient.js';
import {
  buildGarminWorkoutsForDay,
  type BuiltGarminWorkout,
} from './garminWorkoutBuilder.js';
import { healthWorkoutToRun, isHealthRunActivity } from './healthAnalytics.js';

const INITIAL_ACTIVITY_LOOKBACK_DAYS = 365 * 2;
const INCREMENTAL_ACTIVITY_LOOKBACK_DAYS = 21;
const DETAIL_FETCH_WINDOW_DAYS = 90;
const INITIAL_DAILY_LOOKBACK_DAYS = 90;
const INCREMENTAL_DAILY_LOOKBACK_DAYS = 10;
const DAILY_DETAIL_DAYS = 28;
const ACTIVITY_PAGE_SIZE = 50;
const MAX_ACTIVITY_PAGES = 12;
const MAX_SERIES_POINTS = 20_000;

let syncInFlight: Promise<GarminInboundSyncResult> | null = null;
/** Goes up when synced data is deleted or the account signs out, so a running sync stops writing. */
let syncGeneration = 0;

// ---------------------------------------------------------------------------
// Normalization helpers (Garmin API -> HealthWorkoutUpload & HealthDailyMetrics)
// ---------------------------------------------------------------------------

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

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

export function parseGarminUtcTimestamp(raw: string | undefined): string | null {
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

/**
 * Extracts time-series arrays from Garmin's column-oriented `activityDetailMetrics`.
 * Deliberately ignores GPS coordinates (`directLatitude`/`directLongitude`) so routes never hit
 * the server database.
 */
export function extractGarminSeries(
  details: GarminActivityDetails | null | undefined,
  startMs: number
): HealthWorkoutUpload['series'] | undefined {
  if (!details?.metricDescriptors?.length || !details.activityDetailMetrics?.length) {
    return undefined;
  }
  const indexByKey = new Map<string, number>();
  for (const desc of details.metricDescriptors) {
    if (desc.key && typeof desc.metricsIndex === 'number') {
      indexByKey.set(desc.key, desc.metricsIndex);
    }
  }
  const tsIdx = indexByKey.get('directTimestamp');
  const elapsedIdx = indexByKey.get('sumElapsedDuration') ?? indexByKey.get('sumDuration');
  if (tsIdx === undefined && elapsedIdx === undefined) return undefined;

  const hrIdx = indexByKey.get('directHeartRate');
  const distIdx = indexByKey.get('sumDistance');
  const speedIdx = indexByKey.get('directSpeed');
  const powerIdx = indexByKey.get('directPower');
  // Double cadence counts both feet. Run cadence counts one on some watches and both on others, so
  // decide from the whole run: doubling single samples would turn walking breaks into sprints.
  const doubleCadenceIdx = indexByKey.get('directDoubleCadence');
  const cadenceIdx = doubleCadenceIdx ?? indexByKey.get('directRunCadence');
  const cadenceSamples =
    cadenceIdx === undefined
      ? []
      : details.activityDetailMetrics
          .map((row) => row.metrics?.[cadenceIdx])
          .filter((v): v is number => isNum(v) && v > 0)
          .toSorted((a, b) => a - b);
  const cadenceFactor =
    doubleCadenceIdx === undefined && cadenceSamples[cadenceSamples.length >> 1] < 115 ? 2 : 1;
  const strideIdx = indexByKey.get('directStrideLength');
  const voIdx = indexByKey.get('directVerticalOscillation');
  const gctIdx = indexByKey.get('directGroundContactTime') ?? indexByKey.get('directStanceTime');
  const altIdx = indexByKey.get('directCorrectedElevation') ?? indexByKey.get('directElevation') ?? indexByKey.get('directAltitude');

  const heartRate: HealthSeries = [];
  const distance: HealthSeries = [];
  const speed: HealthSeries = [];
  const power: HealthSeries = [];
  const cadence: HealthSeries = [];
  const strideLength: HealthSeries = [];
  const verticalOscillation: HealthSeries = [];
  const groundContactTime: HealthSeries = [];
  const altitude: HealthSeries = [];

  for (const row of details.activityDetailMetrics) {
    const m = row.metrics;
    if (!Array.isArray(m)) continue;
    let offsetSec: number | null = null;
    if (tsIdx !== undefined && isNum(m[tsIdx])) {
      const rawTs = m[tsIdx] as number;
      const tsMs = rawTs > 1e11 ? rawTs : rawTs * 1000;
      offsetSec = Math.max(0, (tsMs - startMs) / 1000);
    } else if (elapsedIdx !== undefined && isNum(m[elapsedIdx])) {
      offsetSec = Math.max(0, m[elapsedIdx] as number);
    }
    if (offsetSec === null || offsetSec > 7 * 86400) continue;

    if (hrIdx !== undefined && isNum(m[hrIdx]) && (m[hrIdx] as number) >= 20 && (m[hrIdx] as number) <= 260) {
      heartRate.push([offsetSec, m[hrIdx] as number]);
    }
    if (distIdx !== undefined && isNum(m[distIdx]) && (m[distIdx] as number) >= 0) {
      distance.push([offsetSec, m[distIdx] as number]);
    }
    if (speedIdx !== undefined && isNum(m[speedIdx]) && (m[speedIdx] as number) >= 0 && (m[speedIdx] as number) <= 30) {
      speed.push([offsetSec, m[speedIdx] as number]);
    }
    if (powerIdx !== undefined && isNum(m[powerIdx]) && (m[powerIdx] as number) >= 0 && (m[powerIdx] as number) <= 3000) {
      power.push([offsetSec, m[powerIdx] as number]);
    }
    if (cadenceIdx !== undefined && isNum(m[cadenceIdx]) && (m[cadenceIdx] as number) > 0 && (m[cadenceIdx] as number) <= 400) {
      cadence.push([offsetSec, (m[cadenceIdx] as number) * cadenceFactor]);
    }
    if (strideIdx !== undefined && isNum(m[strideIdx]) && (m[strideIdx] as number) > 0) {
      const rawStride = m[strideIdx] as number;
      strideLength.push([offsetSec, rawStride > 5 ? rawStride / 100 : rawStride]);
    }
    if (voIdx !== undefined && isNum(m[voIdx]) && (m[voIdx] as number) > 0) {
      const rawVo = m[voIdx] as number;
      verticalOscillation.push([offsetSec, rawVo > 25 ? rawVo / 10 : rawVo]);
    }
    if (gctIdx !== undefined && isNum(m[gctIdx]) && (m[gctIdx] as number) > 0 && (m[gctIdx] as number) <= 2000) {
      groundContactTime.push([offsetSec, m[gctIdx] as number]);
    }
    if (altIdx !== undefined && isNum(m[altIdx]) && (m[altIdx] as number) >= -500 && (m[altIdx] as number) <= 9000) {
      altitude.push([offsetSec, m[altIdx] as number]);
    }
    if (heartRate.length >= MAX_SERIES_POINTS) break;
  }

  const series: NonNullable<HealthWorkoutUpload['series']> = {};
  if (heartRate.length) series.heartRate = heartRate;
  if (distance.length) series.distance = distance;
  if (speed.length) series.speed = speed;
  if (power.length) series.power = power;
  if (cadence.length) series.cadence = cadence;
  if (strideLength.length) series.strideLength = strideLength;
  if (verticalOscillation.length) series.verticalOscillation = verticalOscillation;
  if (groundContactTime.length) series.groundContactTime = groundContactTime;
  if (altitude.length) series.altitude = altitude;
  return Object.keys(series).length ? series : undefined;
}

export function extractGarminLapEvents(
  splits: GarminActivitySplits | null | undefined,
  startIso: string
): HealthWorkoutEvent[] | undefined {
  const laps = splits?.lapDTOs;
  if (!Array.isArray(laps) || laps.length <= 1) return undefined;
  const events: HealthWorkoutEvent[] = [];
  let cursorMs = Date.parse(startIso);
  for (const lap of laps) {
    const start = parseGarminUtcTimestamp(lap.startTimeGMT) ?? new Date(cursorMs).toISOString();
    const durSec = isNum(lap.duration) && lap.duration > 0 ? lap.duration : 0;
    const endMs = Date.parse(start) + durSec * 1000;
    const end = durSec > 0 ? new Date(endMs).toISOString() : undefined;
    events.push({ type: 'lap', start, ...(end ? { end } : {}) });
    cursorMs = endMs;
  }
  return events.length ? events : undefined;
}

export function garminActivityToHealthWorkout(options: {
  activity: GarminActivitySummary;
  details?: GarminActivityDetails | null;
  splits?: GarminActivitySplits | null;
  weather?: GarminActivityWeather | null;
  timezone?: string;
}): { workout: HealthWorkoutUpload; localDate: string; customName?: string } | null {
  const { activity, details, splits, weather, timezone } = options;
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

  const series = extractGarminSeries(details, startMs);
  const events = extractGarminLapEvents(splits, startDate);

  // Garmin weather endpoint returns temperature in Fahrenheit
  const temperatureC =
    weather && isNum(weather.temp)
      ? Math.round((((weather.temp - 32) * 5) / 9) * 10) / 10
      : undefined;
  const humidityPercent =
    weather && isNum(weather.relativeHumidity) ? Math.round(weather.relativeHumidity) : undefined;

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
    ...(activity.deviceName ? { deviceName: activity.deviceName } : {}),
    ...(temperatureC !== undefined ? { temperatureC } : {}),
    ...(humidityPercent !== undefined ? { humidityPercent } : {}),
    ...(effortScore !== undefined ? { effortScore } : {}),
    ...(Object.keys(stats).length ? { stats } : {}),
    ...(events ? { events } : {}),
    ...(series ? { series } : {}),
  };

  const customName =
    activity.activityName?.trim() && activity.activityName.trim().toLowerCase() !== 'untitled'
      ? activity.activityName.trim()
      : undefined;

  return { workout, localDate, customName };
}

export function mergeGarminDailyMetrics(options: {
  dates: string[];
  summaries: Map<string, GarminDailySummary>;
  sleeps: Map<string, GarminDailySleep>;
  hrvRange: GarminHrvRangeResponse | null;
  vo2Range: GarminMaxMetEntry[] | null;
  weightRange: GarminWeightRangeResponse | null;
  readiness: Map<string, GarminTrainingReadinessEntry[]>;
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

  for (const date of options.dates) {
    const s = options.summaries.get(date);
    if (s) {
      const m = ensure(date);
      if (isNum(s.restingHeartRate) && s.restingHeartRate > 25 && s.restingHeartRate < 150) {
        m.restingHeartRate = s.restingHeartRate;
      }
      if (isNum(s.totalSteps) && s.totalSteps >= 0) m.steps = Math.round(s.totalSteps);
      if (isNum(s.activeKilocalories) && s.activeKilocalories >= 0) {
        m.activeEnergyKcal = Math.round(s.activeKilocalories);
      }
      const mod = isNum(s.moderateIntensityMinutes) ? s.moderateIntensityMinutes : 0;
      const vig = isNum(s.vigorousIntensityMinutes) ? s.vigorousIntensityMinutes : 0;
      if (mod + vig > 0) m.exerciseMinutes = Math.round(mod + vig);
      if (isNum(s.averageStressLevel) && s.averageStressLevel > 0) {
        m.stressAvg = Math.round(s.averageStressLevel);
      }
      if (isNum(s.bodyBatteryHighestValue) && s.bodyBatteryHighestValue >= 0) {
        m.bodyBatteryHigh = Math.round(s.bodyBatteryHighestValue);
      }
      if (isNum(s.bodyBatteryLowestValue) && s.bodyBatteryLowestValue >= 0) {
        m.bodyBatteryLow = Math.round(s.bodyBatteryLowestValue);
      }
      if (isNum(s.averageSpo2) && s.averageSpo2 >= 50 && s.averageSpo2 <= 100) {
        m.oxygenSaturationPct = Math.round(s.averageSpo2 * 10) / 10;
      }
    }

    const sl = options.sleeps.get(date)?.dailySleepDTO;
    if (sl && isNum(sl.sleepTimeSeconds) && sl.sleepTimeSeconds > 0) {
      const m = ensure(date);
      m.sleep = {
        asleepMinutes: Math.round(sl.sleepTimeSeconds / 60),
        ...(isNum(sl.lightSleepSeconds) ? { coreMinutes: Math.round(sl.lightSleepSeconds / 60) } : {}),
        ...(isNum(sl.deepSleepSeconds) ? { deepMinutes: Math.round(sl.deepSleepSeconds / 60) } : {}),
        ...(isNum(sl.remSleepSeconds) ? { remMinutes: Math.round(sl.remSleepSeconds / 60) } : {}),
        ...(isNum(sl.awakeSleepSeconds) ? { awakeMinutes: Math.round(sl.awakeSleepSeconds / 60) } : {}),
        ...(isNum(sl.sleepStartTimestampGMT)
          ? { bedtime: new Date(sl.sleepStartTimestampGMT).toISOString() }
          : {}),
        ...(isNum(sl.sleepEndTimestampGMT)
          ? { wakeTime: new Date(sl.sleepEndTimestampGMT).toISOString() }
          : {}),
      };
      // Only the overnight rate: the waking one runs higher and would look like an illness signal.
      if (isNum(sl.averageRespirationValue) && sl.averageRespirationValue >= 4) {
        m.respiratoryRate = Math.round(sl.averageRespirationValue * 10) / 10;
      }
      if (isNum(sl.averageSpO2Value) && sl.averageSpO2Value >= 50) {
        m.oxygenSaturationPct = Math.round(sl.averageSpO2Value * 10) / 10;
      }
      if (isNum(sl.avgSkinTempDeviationC)) {
        m.wristTemperatureC = Math.round((36.5 + sl.avgSkinTempDeviationC) * 100) / 100;
      }
    }

    const tr = options.readiness.get(date);
    const latestTr = tr?.find((item) => isNum(item.score));
    if (latestTr && isNum(latestTr.score)) {
      ensure(date).trainingReadinessScore = Math.round(latestTr.score);
    }
  }

  for (const hrv of options.hrvRange?.hrvSummaries ?? []) {
    if (!hrv.calendarDate || !isNum(hrv.lastNightAvg) || hrv.lastNightAvg <= 0) continue;
    const m = ensure(hrv.calendarDate);
    m.hrvSdnnMs = Math.round(hrv.lastNightAvg);
    m.hrvMethod = 'rmssd';
  }

  for (const entry of options.vo2Range ?? []) {
    if (!entry.calendarDate) continue;
    const val = entry.generic?.vo2MaxPreciseValue ?? entry.generic?.vo2MaxValue;
    if (isNum(val) && val > 10 && val < 100) {
      ensure(entry.calendarDate).vo2Max = Math.round(val * 10) / 10;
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
// Auth orchestration (login, MFA, service ticket, disconnect)
// ---------------------------------------------------------------------------

/** Birth date, sex and height, or undefined when the account has none of them. */
async function fetchGarminCharacteristics(
  client: GarminClient
): Promise<HealthCharacteristics | undefined> {
  const ud = (await client.getUserSettings())?.userData;
  if (!ud) return undefined;
  const gender = ud.gender?.toLowerCase();
  const characteristics: HealthCharacteristics = {
    ...(ud.birthDate && /^\d{4}-\d{2}-\d{2}/.test(ud.birthDate)
      ? { dateOfBirth: ud.birthDate.slice(0, 10) }
      : {}),
    ...(gender === 'female' || gender === 'male' ? { biologicalSex: gender } : {}),
    ...(isNum(ud.height) && ud.height > 80 && ud.height < 260 ? { heightCm: ud.height } : {}),
  };
  return Object.keys(characteristics).length ? characteristics : undefined;
}

async function finalizeGarminConnection(
  client: GarminClient,
  domain: GarminDomain,
  fallbackAccountName?: string,
  enable = true
): Promise<GarminStatus> {
  let displayName: string | undefined;
  let accountName = fallbackAccountName;
  let characteristics: HealthCharacteristics | undefined;

  try {
    const profile = await client.getSocialProfile();
    displayName = profile?.displayName || profile?.userName || undefined;
    accountName = profile?.fullName || profile?.displayName || profile?.userName || accountName;
  } catch {
    // Non-fatal: profile fetch may fail temporarily while tokens are valid
  }

  try {
    characteristics = await fetchGarminCharacteristics(client);
  } catch {
    // Optional
  }

  let prev = getGarminMeta();
  if (prev.displayName && displayName && prev.displayName !== displayName) {
    // Another account: nothing pushed to the old calendar or synced from it applies to this one.
    clearGarminScheduledWorkouts();
    prev = {
      autoPushWorkouts: prev.autoPushWorkouts,
      accountSince: getLocalDateIso(new Date(), getScheduleConfig().timezone),
    };
  }
  const nextMeta: GarminMeta = {
    ...prev,
    domain,
    ...(accountName ? { accountName } : {}),
    ...(displayName ? { displayName } : {}),
    ...(characteristics ? { characteristics } : {}),
    autoPushWorkouts: prev.autoPushWorkouts ?? true,
    lastSyncError: undefined,
  };
  saveGarminMeta(nextMeta);

  if (enable && getDataSource() !== 'garmin') {
    saveDataSource('garmin');
    saveLiveRunsCache(null);
  }
  return getGarminStatus({ mfaPending: hasPendingGarminMfa() });
}

export async function startGarminLogin(options: {
  email?: string;
  password?: string;
  serviceTicket?: string;
  domain?: GarminDomain;
  enable?: boolean;
  client?: GarminClient;
}): Promise<
  | { status: 'mfa_required'; mfaSessionId: string; message: string; garmin: GarminStatus }
  | { status: 'connected'; garmin: GarminStatus }
> {
  const client = options.client ?? new GarminClient();
  const domain = normalizeGarminDomain(options.domain);
  const enable = options.enable !== false;

  if (options.serviceTicket?.trim()) {
    await client.loginWithServiceTicket({ serviceTicket: options.serviceTicket, domain });
    const garmin = await finalizeGarminConnection(client, domain, undefined, enable);
    return { status: 'connected', garmin };
  }

  const result: GarminLoginResult = await client.login({
    email: options.email ?? '',
    password: options.password ?? '',
    domain,
  });

  if (result.status === 'mfa_required') {
    return {
      status: 'mfa_required',
      mfaSessionId: result.mfaSessionId,
      message: result.message,
      garmin: getGarminStatus({ mfaPending: true }),
    };
  }

  const garmin = await finalizeGarminConnection(client, domain, options.email?.trim(), enable);
  return { status: 'connected', garmin };
}

export async function verifyGarminMfa(options: {
  mfaSessionId: string;
  code: string;
  enable?: boolean;
  client?: GarminClient;
}): Promise<{ status: 'connected'; garmin: GarminStatus }> {
  const client = options.client ?? new GarminClient();
  const res = await client.completeMfa({ mfaSessionId: options.mfaSessionId, code: options.code });
  const garmin = await finalizeGarminConnection(
    client,
    res.tokens.domain,
    undefined,
    options.enable !== false
  );
  return { status: 'connected', garmin };
}

/** Makes a running sync stop before it writes anything more. */
export function cancelGarminSync(): void {
  syncGeneration++;
  syncInFlight = null;
}

export function disconnectGarmin(): GarminStatus {
  cancelGarminSync();
  clearPendingGarminMfa();
  saveGarminTokens(null);
  const meta = getGarminMeta();
  saveGarminMeta({
    ...meta,
    lastSyncError: undefined,
    lastWorkoutPushError: undefined,
  });
  return getGarminStatus({ mfaPending: false });
}

export function updateGarminPreferences(patch: { autoPushWorkouts?: boolean }): GarminStatus {
  const meta = getGarminMeta();
  const next: GarminMeta = {
    ...meta,
    ...(typeof patch.autoPushWorkouts === 'boolean'
      ? { autoPushWorkouts: patch.autoPushWorkouts }
      : {}),
  };
  saveGarminMeta(next);
  return getGarminStatus({ mfaPending: hasPendingGarminMfa() });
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
  if (!workout.series && stored.series) kept.series = stored.series;
  if (!workout.events && stored.events) kept.events = stored.events;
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
  const tokens = getGarminTokens();
  if (!tokens?.accessToken || !tokens?.refreshToken) {
    throw new GarminAuthError(
      'Garmin Connect is not connected. Sign in under Settings → Connection.'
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
      else if (err instanceof GarminAuthError && !getGarminTokens()) throw err;
      return null;
    }
  };

  try {
    let displayName = meta.displayName;
    if (!displayName) {
      const profile = await optional(() => client.getSocialProfile());
      displayName = profile?.displayName || profile?.userName || undefined;
      if (displayName) {
        assertCurrent();
        const latest = getGarminMeta();
        saveGarminMeta({
          ...latest,
          displayName,
          ...(profile?.fullName && !latest.accountName ? { accountName: profile.fullName } : {}),
        });
      }
    }
    if (!meta.characteristics) {
      const characteristics = await optional(async () => (await fetchGarminCharacteristics(client)) ?? null);
      assertCurrent();
      if (characteristics) saveGarminMeta({ ...getGarminMeta(), characteristics });
    }

    // 1. Activities, with series, laps and weather for recent runs that don't have them yet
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
    const refreshCutoff = addDaysIso(todayIso, -3);
    const { activities, complete } = await listGarminActivitiesSince(client, activityCutoff, timezone);
    const storedById = new Map(
      listHealthWorkouts({ source: 'garmin', startDate: activityCutoff }).map((w) => [w.id, w])
    );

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
      if (isRun && localDate >= detailCutoff && (!hasDetail || localDate >= refreshCutoff)) {
        const [details, splits, weather] = await Promise.all([
          optional(() => client.getActivityDetails(activity.activityId)),
          optional(() => client.getActivitySplits(activity.activityId)),
          workout.isIndoor
            ? null
            : optional(() => client.getActivityWeather(activity.activityId)),
        ]);
        built =
          garminActivityToHealthWorkout({ activity, details, splits, weather, timezone }) ?? summary;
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

    // 2. Daily wellness metrics: ranges, then summary, sleep and readiness day by day
    const dailyLookback = isInitial
      ? INITIAL_DAILY_LOOKBACK_DAYS
      : Math.min(
          INITIAL_DAILY_LOOKBACK_DAYS,
          Math.max(INCREMENTAL_DAILY_LOOKBACK_DAYS, daysSinceSync + 3)
        );
    const dailyStart = addDaysIso(todayIso, -(dailyLookback - 1));
    const [hrvRange, vo2Range, weightRange] = await Promise.all([
      optional(() => client.getDailyHrvRange(dailyStart, todayIso)),
      optional(() => client.getVo2MaxRange(dailyStart, todayIso)),
      optional(() => client.getWeightRange(dailyStart, todayIso)),
    ]);

    const recentDates: string[] = [];
    for (let i = Math.min(dailyLookback, DAILY_DETAIL_DAYS) - 1; i >= 0; i--) {
      recentDates.push(addDaysIso(todayIso, -i));
    }
    const summaries = new Map<string, GarminDailySummary>();
    const sleeps = new Map<string, GarminDailySleep>();
    const readiness = new Map<string, GarminTrainingReadinessEntry[]>();
    if (displayName) {
      const name = displayName;
      const readinessStart = addDaysIso(todayIso, -7);
      // Four days at a time, to stay polite to Garmin's rate limits
      for (let i = 0; i < recentDates.length; i += 4) {
        await Promise.all(
          recentDates.slice(i, i + 4).map(async (date) => {
            const [summary, sleep, ready] = await Promise.all([
              optional(() => client.getDailySummary(name, date)),
              optional(() => client.getDailySleep(name, date)),
              date >= readinessStart ? optional(() => client.getTrainingReadiness(date)) : null,
            ]);
            if (summary) summaries.set(date, summary);
            if (sleep) sleeps.set(date, sleep);
            if (ready) readiness.set(date, ready);
          })
        );
      }
    }

    // A day is stored whole, so keep the metrics this sync didn't get.
    const storedDays = new Map(
      listHealthDailyMetrics({ source: 'garmin', startDate: dailyStart }).map((d) => [d.date, d])
    );
    const mergedDaily = mergeGarminDailyMetrics({
      dates: recentDates,
      summaries,
      sleeps,
      hrvRange,
      vo2Range,
      weightRange,
      readiness,
    }).map((day) => ({ ...storedDays.get(day.date), ...day }));
    assertCurrent();
    const dailyMetricsUpserted = upsertHealthDailyMetrics(mergedDaily, 'garmin');

    // 3. Project running workouts into `synced_runs` (source: 'garmin')
    const latestMeta = getGarminMeta();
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
      ...(displayName ? { displayName } : {}),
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
      status: getGarminStatus({ mfaPending: hasPendingGarminMfa() }),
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

// ---------------------------------------------------------------------------
// Outbound workout sync (SlopMiles plans -> Garmin Connect calendar)
// ---------------------------------------------------------------------------

function collectDesiredGarminWorkouts(todayIso: string): BuiltGarminWorkout[] {
  const units = getAthleteProfile().units;
  const plannedDates = new Set<string>();
  const desired: BuiltGarminWorkout[] = [];
  // Newest plan first. It decides the whole day, as on Training, even when it says to rest.
  for (const report of listWeeklyReports(6, 'garmin')) {
    for (const workout of report.analysis.plan) {
      if (plannedDates.has(workout.date)) continue;
      plannedDates.add(workout.date);
      desired.push(...buildGarminWorkoutsForDay({ reportId: report.id, workout, units, todayIso }));
    }
  }
  return desired.toSorted((a, b) => a.plannedDate.localeCompare(b.plannedDate));
}

// Everything that changes the Garmin calendar takes turns, so no workout is added twice.
let calendarTail: Promise<unknown> = Promise.resolve();
function withGarminCalendar<T>(task: () => Promise<T>): Promise<T> {
  const result = calendarTail.then(task);
  calendarTail = result.catch(() => undefined);
  return result;
}

/** Takes a pushed workout off the Garmin calendar and out of the library, and stops tracking it. */
async function removePushedWorkout(
  client: GarminClient,
  record: GarminScheduledWorkoutRecord
): Promise<void> {
  const ignoreGone = (err: unknown) => {
    if (!(err instanceof GarminApiError && [403, 404, 410].includes(err.status))) throw err;
  };
  if (record.garminScheduleId) {
    await client.unscheduleWorkout(record.garminScheduleId).catch(ignoreGone);
  }
  await client.deleteWorkout(record.garminWorkoutId).catch(ignoreGone);
  deleteGarminScheduledWorkout(record.key);
}

/** True when every other request would fail the same way, so there is no point going on. */
const stopsGarminRequests = (err: unknown) =>
  err instanceof GarminRateLimitError || err instanceof GarminAuthError;

async function pushWorkouts(options: {
  client?: GarminClient;
  force: boolean;
  now?: Date;
}): Promise<GarminWorkoutPushResult> {
  const result: GarminWorkoutPushResult = { pushed: 0, updated: 0, removed: 0, skipped: 0, errors: [] };
  const tokens = getGarminTokens();
  if (!tokens?.accessToken || !tokens?.refreshToken) return result;
  if (!options.force && getGarminMeta().autoPushWorkouts === false) return result;

  const client = options.client ?? new GarminClient();
  const now = options.now ?? new Date();
  const desired = collectDesiredGarminWorkouts(getLocalDateIso(now, getScheduleConfig().timezone));
  const desiredKeys = new Set(desired.map((w) => w.key));
  const existing = listGarminScheduledWorkouts();
  const existingByKey = new Map(existing.map((r) => [r.key, r]));
  let stopped = false;
  const attempt = async (label: string, work: () => Promise<void>) => {
    if (stopped) return;
    try {
      await work();
    } catch (err) {
      stopped = stopsGarminRequests(err);
      result.errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // 1. Remove workouts that are no longer planned (completed, deleted, past, replaced)
  for (const record of existing) {
    if (desiredKeys.has(record.key)) continue;
    await attempt(`Remove ${record.plannedDate}`, async () => {
      await removePushedWorkout(client, record);
      result.removed++;
    });
  }

  // 2. Push new or changed workouts
  for (const item of desired) {
    const previous = existingByKey.get(item.key);
    if (previous?.contentHash === item.contentHash) {
      result.skipped++;
      continue;
    }
    await attempt(`Push ${item.payload.workoutName} (${item.plannedDate})`, async () => {
      if (previous) await removePushedWorkout(client, previous);
      const { workoutId } = await client.createWorkout(
        item.payload as unknown as Record<string, unknown>
      );
      const record: GarminScheduledWorkoutRecord = {
        key: item.key,
        reportId: item.reportId,
        workoutId: item.workoutId,
        kind: item.kind,
        plannedDate: item.plannedDate,
        // No hash until it's on the calendar: if scheduling and cleanup both fail, the next push
        // knows about this copy and replaces it instead of adding another.
        contentHash: '',
        garminWorkoutId: workoutId,
        pushedAt: now.toISOString(),
      };
      upsertGarminScheduledWorkout(record);
      try {
        const { workoutScheduleId } = await client.scheduleWorkout(workoutId, item.plannedDate);
        upsertGarminScheduledWorkout({
          ...record,
          contentHash: item.contentHash,
          garminScheduleId: workoutScheduleId,
        });
      } catch (err) {
        await removePushedWorkout(client, record).catch(() => undefined);
        throw err;
      }
      if (previous) result.updated++;
      else result.pushed++;
    });
  }

  saveGarminMeta({
    ...getGarminMeta(),
    lastWorkoutPushAt: now.toISOString(),
    lastWorkoutPushError: result.errors[0],
  });
  return result;
}

let queuedPush: { force: boolean; promise: Promise<GarminWorkoutPushResult> } | null = null;

/**
 * Brings the Garmin calendar in line with the plan. Callers share a push that hasn't started, but
 * not one that has: it may have read the plan before their change.
 */
export function syncGarminScheduledWorkouts(options?: {
  client?: GarminClient;
  force?: boolean;
  now?: Date;
}): Promise<GarminWorkoutPushResult> {
  if (queuedPush) {
    queuedPush.force ||= Boolean(options?.force);
    return queuedPush.promise;
  }
  let force = Boolean(options?.force);
  const promise = withGarminCalendar(() => {
    force = queuedPush?.force ?? force;
    queuedPush = null;
    return pushWorkouts({ ...options, force });
  });
  queuedPush = { force, promise };
  return promise;
}

/**
 * Removes every SlopMiles-pushed workout from the Garmin Connect calendar and library, and turns
 * automatic pushing off, since the next sync would otherwise put them all back.
 */
export function clearAllPushedGarminWorkouts(options?: {
  client?: GarminClient;
}): Promise<{ removed: number; errors: string[]; status: GarminStatus }> {
  return withGarminCalendar(async () => {
    const existing = listGarminScheduledWorkouts();
    const tokens = getGarminTokens();
    if (existing.length > 0 && !(tokens?.accessToken && tokens?.refreshToken)) {
      throw new GarminAuthError('Sign in to Garmin Connect first to remove its workouts.');
    }
    saveGarminMeta({ ...getGarminMeta(), autoPushWorkouts: false });

    const client = options?.client ?? new GarminClient();
    const errors: string[] = [];
    let removed = 0;
    for (const record of existing) {
      try {
        await removePushedWorkout(client, record);
        removed++;
      } catch (err) {
        errors.push(
          `Remove ${record.plannedDate}: ${err instanceof Error ? err.message : String(err)}`
        );
        if (stopsGarminRequests(err)) break;
      }
    }
    saveGarminMeta({ ...getGarminMeta(), lastWorkoutPushError: errors[0] });
    return { removed, errors, status: getGarminStatus({ mfaPending: hasPendingGarminMfa() }) };
  });
}

/**
 * Non-blocking helper called whenever a plan changes (review generated/amended, proposal applied,
 * workout edited/completed/deleted) while Garmin is the active source with auto-push enabled.
 */
export function triggerGarminWorkoutPushInBackground(): void {
  if (process.env.NODE_ENV === 'test' || process.execArgv.includes('--test')) return;
  if (getDataSource() !== 'garmin') return;
  const status = getGarminStatus();
  if (!status.connected || !status.autoPushWorkouts) return;
  void syncGarminScheduledWorkouts().catch((err) => {
    console.error('[garmin] Background workout push failed:', err);
  });
}

export function deleteGarminLocalData(): {
  deleted: { workouts: number; dailyMetrics: number; runs: number };
  status: GarminStatus;
} {
  cancelGarminSync();
  const deleted = deleteAllGarminData();
  return {
    deleted,
    status: getGarminStatus({ mfaPending: hasPendingGarminMfa() }),
  };
}
