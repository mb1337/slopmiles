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
import { addDaysIso } from '../../shared/trainingWeeks.js';
import { getLocalDateIso } from '../../shared/workoutUtils.js';
import {
  clearGarminScheduledWorkouts,
  deleteAllGarminData,
  deleteGarminScheduledWorkout,
  getAthleteProfile,
  getDataSource,
  getGarminMeta,
  getGarminStatus,
  getGarminTokens,
  getScheduleConfig,
  listGarminScheduledWorkouts,
  listHealthDailyMetrics,
  listHealthWorkouts,
  listWeeklyReports,
  saveDataSource,
  saveGarminMeta,
  saveGarminTokens,
  saveLiveRunsCache,
  upsertGarminScheduledWorkout,
  upsertHealthDailyMetrics,
  upsertHealthWorkouts,
  upsertSyncedRuns,
  type GarminMeta,
} from '../db.js';
import {
  GarminClient,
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
import {
  estimateHeartRateProfile,
  healthWorkoutLocalTimestamp,
  healthWorkoutToRun,
  isHealthRunActivity,
} from './healthAnalytics.js';

const INITIAL_ACTIVITY_LOOKBACK_DAYS = 365 * 2;
const INCREMENTAL_ACTIVITY_LOOKBACK_DAYS = 21;
const DETAIL_FETCH_WINDOW_DAYS = 90;
const INITIAL_DAILY_LOOKBACK_DAYS = 90;
const INCREMENTAL_DAILY_LOOKBACK_DAYS = 10;
const MAX_SERIES_POINTS = 20_000;

let syncInFlight: Promise<GarminInboundSyncResult> | null = null;
let pushInFlight: Promise<GarminWorkoutPushResult> | null = null;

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
    case 'fitness_equipment':
      return { activityType: 'traditionalStrengthTraining', isIndoor: true };
    case 'hiit':
    case 'functional_strength_training':
    case 'cross_fit':
    case 'indoor_cardio':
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
  const cadenceIdx = indexByKey.get('directRunCadence') ?? indexByKey.get('directDoubleCadence');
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
      // Garmin directRunCadence can be steps/min (double) or strides/min (single) depending on watch.
      const rawCad = m[cadenceIdx] as number;
      cadence.push([offsetSec, rawCad < 115 ? rawCad * 2 : rawCad]);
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
  const durationSeconds =
    isNum(activity.movingDuration) && activity.movingDuration > 0
      ? activity.movingDuration
      : isNum(activity.duration) && activity.duration > 0
        ? activity.duration
        : elapsedSeconds;
  const endDate = new Date(startMs + Math.max(elapsedSeconds, durationSeconds) * 1000).toISOString();
  const { activityType, isIndoor } = mapGarminActivityType(activity.activityType?.typeKey);
  const localDate = extractGarminLocalDate(activity.startTimeLocal, startDate, timezone);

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
    ...(timezone ? { timeZone: timezone } : {}),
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
      if (isNum(s.avgWakingRespirationValue) && s.avgWakingRespirationValue >= 4 && s.avgWakingRespirationValue <= 60) {
        m.respiratoryRate = Math.round(s.avgWakingRespirationValue * 10) / 10;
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
    const userSettings = await client.getUserSettings();
    const ud = userSettings?.userData;
    if (ud) {
      const sex =
        ud.gender?.toLowerCase() === 'female'
          ? 'female'
          : ud.gender?.toLowerCase() === 'male'
            ? 'male'
            : undefined;
      characteristics = {
        ...(ud.birthDate && /^\d{4}-\d{2}-\d{2}/.test(ud.birthDate)
          ? { dateOfBirth: ud.birthDate.slice(0, 10) }
          : {}),
        ...(sex ? { biologicalSex: sex } : {}),
        ...(isNum(ud.height) && ud.height > 80 && ud.height < 260 ? { heightCm: ud.height } : {}),
      };
    }
  } catch {
    // Optional
  }

  const prev = getGarminMeta();
  const nextMeta: GarminMeta = {
    ...prev,
    domain,
    ...(accountName ? { accountName } : {}),
    ...(displayName ? { displayName } : {}),
    ...(characteristics && Object.keys(characteristics).length ? { characteristics } : {}),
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

export function disconnectGarmin(): GarminStatus {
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
  status: GarminStatus;
}

export async function syncGarminInbound(options?: {
  client?: GarminClient;
  fullHistory?: boolean;
  now?: Date;
}): Promise<GarminInboundSyncResult> {
  if (syncInFlight && !options?.client) {
    return syncInFlight;
  }

  const run = async (): Promise<GarminInboundSyncResult> => {
    const tokens = getGarminTokens();
    if (!tokens?.accessToken || !tokens?.refreshToken) {
      throw new Error('Garmin Connect is not connected. Sign in under Settings → Connection.');
    }
    const client = options?.client ?? new GarminClient();
    const timezone = getScheduleConfig().timezone;
    const now = options?.now ?? new Date();
    const todayIso = getLocalDateIso(now, timezone);
    const meta = getGarminMeta();
    const isInitial = options?.fullHistory || !meta.lastSyncAt;

    try {
      let displayName = meta.displayName;
      if (!displayName) {
        const profile = await client.getSocialProfile().catch(() => null);
        displayName = profile?.displayName || profile?.userName || undefined;
        if (displayName) {
          saveGarminMeta({
            ...meta,
            displayName,
            ...(profile?.fullName && !meta.accountName ? { accountName: profile.fullName } : {}),
          });
        }
      }

      // 1. Fetch activities (paged until cutoff)
      const lookbackDays = isInitial
        ? INITIAL_ACTIVITY_LOOKBACK_DAYS
        : INCREMENTAL_ACTIVITY_LOOKBACK_DAYS;
      const activityCutoff = addDaysIso(todayIso, -lookbackDays);
      const detailCutoff = addDaysIso(todayIso, -DETAIL_FETCH_WINDOW_DAYS);

      const activities: GarminActivitySummary[] = [];
      const pageSize = 50;
      const maxPages = isInitial ? 12 : 3;
      for (let page = 0; page < maxPages; page++) {
        const batch = await client.getActivities(page * pageSize, pageSize);
        if (batch.length === 0) break;
        let hitCutoff = false;
        for (const act of batch) {
          const utc =
            parseGarminUtcTimestamp(act.startTimeGMT) ??
            parseGarminUtcTimestamp(act.startTimeLocal);
          if (!utc) continue;
          const localDate = extractGarminLocalDate(act.startTimeLocal, utc, timezone);
          if (localDate < activityCutoff) {
            hitCutoff = true;
            continue;
          }
          activities.push(act);
        }
        if (hitCutoff || batch.length < pageSize) break;
      }

      // Fetch rich details/splits/weather for recent runs that don't already have series cached
      const existingRecentIds = new Set(
        listHealthWorkouts({ source: 'garmin', startDate: detailCutoff })
          .filter((w) => w.series && Object.keys(w.series).length > 0)
          .map((w) => w.id)
      );

      const normalizedWorkouts: Array<{
        workout: HealthWorkoutUpload;
        isRun: boolean;
        localDate: string;
        customName?: string;
      }> = [];

      for (const act of activities) {
        const mapped = mapGarminActivityType(act.activityType?.typeKey);
        const id = `garmin-${act.activityId}`;
        const utc =
          parseGarminUtcTimestamp(act.startTimeGMT) ??
          parseGarminUtcTimestamp(act.startTimeLocal);
        const localDate = utc ? extractGarminLocalDate(act.startTimeLocal, utc, timezone) : todayIso;
        const shouldFetchExtras =
          isHealthRunActivity(mapped.activityType) &&
          localDate >= detailCutoff &&
          (!existingRecentIds.has(id) || localDate >= addDaysIso(todayIso, -3));

        let details: GarminActivityDetails | null = null;
        let splits: GarminActivitySplits | null = null;
        let weather: GarminActivityWeather | null = null;
        if (shouldFetchExtras) {
          [details, splits, weather] = await Promise.all([
            client.getActivityDetails(act.activityId).catch(() => null),
            client.getActivitySplits(act.activityId).catch(() => null),
            client.getActivityWeather(act.activityId).catch(() => null),
          ]);
        }

        const built = garminActivityToHealthWorkout({
          activity: act,
          details,
          splits,
          weather,
          timezone,
        });
        if (!built) continue;
        normalizedWorkouts.push({
          workout: built.workout,
          isRun: isHealthRunActivity(built.workout.activityType),
          localDate: built.localDate,
          customName: built.customName,
        });
      }

      const workoutsUpserted = upsertHealthWorkouts(
        normalizedWorkouts.map(({ workout, isRun, localDate }) => ({
          workout,
          isRun,
          localDate,
        })),
        'garmin'
      );

      // 2. Fetch daily wellness metrics (range endpoints + per-day summary/sleep for recent days)
      const dailyLookback = isInitial
        ? INITIAL_DAILY_LOOKBACK_DAYS
        : INCREMENTAL_DAILY_LOOKBACK_DAYS;
      const dailyStart = addDaysIso(todayIso, -(dailyLookback - 1));

      const [hrvRange, vo2Range, weightRange] = await Promise.all([
        client.getDailyHrvRange(dailyStart, todayIso).catch(() => null),
        client.getVo2MaxRange(dailyStart, todayIso).catch(() => null),
        client.getWeightRange(dailyStart, todayIso).catch(() => null),
      ]);

      // Fetch per-day summary/sleep/readiness for the most recent days (capped to stay polite to Garmin's rate limits)
      const perDayCount = isInitial ? 28 : Math.min(dailyLookback, 10);
      const recentDates: string[] = [];
      for (let i = perDayCount - 1; i >= 0; i--) {
        recentDates.push(addDaysIso(todayIso, -i));
      }

      const summaries = new Map<string, GarminDailySummary>();
      const sleeps = new Map<string, GarminDailySleep>();
      const readiness = new Map<string, GarminTrainingReadinessEntry[]>();

      if (displayName) {
        // Fetch in small batches of 4 days to avoid hitting 429 rate limits
        for (let i = 0; i < recentDates.length; i += 4) {
          const chunk = recentDates.slice(i, i + 4);
          await Promise.all(
            chunk.map(async (date) => {
              const [summary, sleep, ready] = await Promise.all([
                client.getDailySummary(displayName as string, date).catch(() => null),
                client.getDailySleep(displayName as string, date).catch(() => null),
                date >= addDaysIso(todayIso, -7)
                  ? client.getTrainingReadiness(date).catch(() => null)
                  : Promise.resolve(null),
              ]);
              if (summary) summaries.set(date, summary);
              if (sleep) sleeps.set(date, sleep);
              if (ready) readiness.set(date, ready);
            })
          );
        }
      }

      const mergedDaily = mergeGarminDailyMetrics({
        dates: recentDates,
        summaries,
        sleeps,
        hrvRange,
        vo2Range,
        weightRange,
        readiness,
      });
      const dailyMetricsUpserted = upsertHealthDailyMetrics(mergedDaily, 'garmin');

      // 3. Project Garmin running workouts into `synced_runs` (source: 'garmin')
      const allWorkouts = listHealthWorkouts({ source: 'garmin' });
      const allDaily = listHealthDailyMetrics({ source: 'garmin' });
      const latestMeta = getGarminMeta();
      const profile = estimateHeartRateProfile({
        workouts: allWorkouts,
        daily: allDaily,
        characteristics: latestMeta.characteristics,
        todayIso,
      });
      const hrProfileKey = `${profile.maxHr}:${profile.restingHr}`;
      const reprojectAll = Boolean(latestMeta.hrProfileKey && latestMeta.hrProfileKey !== hrProfileKey);
      const customNames = new Map(
        normalizedWorkouts
          .filter((item) => item.customName)
          .map((item) => [item.workout.id, item.customName as string])
      );

      const runsToProject = reprojectAll
        ? allWorkouts.filter((w) => isHealthRunActivity(w.activityType))
        : normalizedWorkouts.filter((item) => item.isRun).map((item) => item.workout);

      const projectedRuns: SyncedRun[] = runsToProject.map((w) => {
        const local = healthWorkoutLocalTimestamp(w, timezone);
        const run = healthWorkoutToRun(w, profile, timezone, {
          source: 'garmin',
          name: customNames.get(w.id),
        });
        return {
          ...run,
          ...(local.dateTime ? { startDateLocal: `${local.dateTime}Z` } : {}),
        };
      });

      const runsUpserted = upsertSyncedRuns(projectedRuns, {
        timezone,
        sourceOverride: 'garmin',
      });

      saveGarminMeta({
        ...latestMeta,
        ...(displayName ? { displayName } : {}),
        hrProfileKey,
        lastSyncAt: now.toISOString(),
        lastSyncError: undefined,
      });

      if (getDataSource() === 'garmin') {
        saveLiveRunsCache(null);
      }

      return {
        workoutsUpserted,
        runsUpserted,
        dailyMetricsUpserted,
        status: getGarminStatus({ mfaPending: hasPendingGarminMfa() }),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const latestMeta = getGarminMeta();
      saveGarminMeta({
        ...latestMeta,
        lastSyncError: msg,
      });
      throw err;
    }
  };

  if (options?.client) {
    return run();
  }
  syncInFlight = run().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

// ---------------------------------------------------------------------------
// Outbound workout sync (SlopMiles plans -> Garmin Connect calendar)
// ---------------------------------------------------------------------------

function collectDesiredGarminWorkouts(todayIso: string): BuiltGarminWorkout[] {
  const reports: WeeklyReportRecord[] = listWeeklyReports(6, 'garmin');
  const units = getAthleteProfile().units;
  // Prefer the newest report when multiple reports cover the same date (e.g. amended/next week)
  const seenSlots = new Set<string>();
  const desired: BuiltGarminWorkout[] = [];

  for (const report of reports) {
    for (const workout of report.analysis.plan) {
      const builtList = buildGarminWorkoutsForDay({
        reportId: report.id,
        workout,
        units,
        todayIso,
      });
      for (const built of builtList) {
        const slot = `${built.plannedDate}:${built.kind}`;
        if (seenSlots.has(slot)) continue;
        seenSlots.add(slot);
        desired.push(built);
      }
    }
  }
  return desired.toSorted((a, b) => a.plannedDate.localeCompare(b.plannedDate));
}

export async function syncGarminScheduledWorkouts(options?: {
  client?: GarminClient;
  force?: boolean;
  now?: Date;
}): Promise<GarminWorkoutPushResult> {
  if (pushInFlight && !options?.client) {
    return pushInFlight;
  }

  const run = async (): Promise<GarminWorkoutPushResult> => {
    const tokens = getGarminTokens();
    const meta = getGarminMeta();
    if (!tokens?.accessToken || !tokens?.refreshToken) {
      return { pushed: 0, updated: 0, removed: 0, skipped: 0, errors: [] };
    }
    if (!options?.force && meta.autoPushWorkouts === false) {
      return { pushed: 0, updated: 0, removed: 0, skipped: 0, errors: [] };
    }

    const client = options?.client ?? new GarminClient();
    const timezone = getScheduleConfig().timezone;
    const now = options?.now ?? new Date();
    const todayIso = getLocalDateIso(now, timezone);

    const desired = collectDesiredGarminWorkouts(todayIso);
    const desiredByKey = new Map(desired.map((w) => [w.key, w]));
    const existing = listGarminScheduledWorkouts();
    const existingByKey = new Map(existing.map((r) => [r.key, r]));

    let pushed = 0;
    let updated = 0;
    let removed = 0;
    let skipped = 0;
    const errors: string[] = [];

    // 1. Remove scheduled workouts that are no longer desired (completed, deleted, past, replaced)
    for (const rec of existing) {
      if (desiredByKey.has(rec.key)) continue;
      try {
        if (rec.garminScheduleId) {
          await client.unscheduleWorkout(rec.garminScheduleId);
        }
        await client.deleteWorkout(rec.garminWorkoutId);
        deleteGarminScheduledWorkout(rec.key);
        removed++;
      } catch (err) {
        errors.push(
          `Remove ${rec.plannedDate}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    // 2. Push new or changed workouts
    for (const item of desired) {
      const prev = existingByKey.get(item.key);
      if (prev && prev.contentHash === item.contentHash && prev.plannedDate === item.plannedDate) {
        skipped++;
        continue;
      }
      try {
        if (prev) {
          if (prev.garminScheduleId) {
            await client.unscheduleWorkout(prev.garminScheduleId).catch(() => undefined);
          }
          await client.deleteWorkout(prev.garminWorkoutId).catch(() => undefined);
        }
        const created = await client.createWorkout(item.payload as unknown as Record<string, unknown>);
        const scheduled = await client.scheduleWorkout(created.workoutId, item.plannedDate);
        upsertGarminScheduledWorkout({
          key: item.key,
          reportId: item.reportId,
          workoutId: item.workoutId,
          kind: item.kind,
          plannedDate: item.plannedDate,
          contentHash: item.contentHash,
          garminWorkoutId: created.workoutId,
          garminScheduleId: scheduled.workoutScheduleId,
          pushedAt: now.toISOString(),
        });
        if (prev) updated++;
        else pushed++;
      } catch (err) {
        errors.push(
          `Push ${item.payload.workoutName} (${item.plannedDate}): ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    saveGarminMeta({
      ...getGarminMeta(),
      lastWorkoutPushAt: now.toISOString(),
      lastWorkoutPushError: errors.length ? errors[0] : undefined,
    });

    return { pushed, updated, removed, skipped, errors };
  };

  if (options?.client) {
    return run();
  }
  pushInFlight = run().finally(() => {
    pushInFlight = null;
  });
  return pushInFlight;
}

/**
 * Removes every SlopMiles-pushed workout from Garmin Connect calendar and library.
 * Provides a clean reverse state when the athlete disables workout pushing or wants a clean slate.
 */
export async function clearAllPushedGarminWorkouts(options?: {
  client?: GarminClient;
}): Promise<{ removed: number; errors: string[]; status: GarminStatus }> {
  const existing = listGarminScheduledWorkouts();
  const tokens = getGarminTokens();
  const errors: string[] = [];
  let removed = 0;

  if (tokens?.accessToken && tokens?.refreshToken && existing.length > 0) {
    const client = options?.client ?? new GarminClient();
    for (const rec of existing) {
      try {
        if (rec.garminScheduleId) {
          await client.unscheduleWorkout(rec.garminScheduleId);
        }
        await client.deleteWorkout(rec.garminWorkoutId);
        deleteGarminScheduledWorkout(rec.key);
        removed++;
      } catch (err) {
        errors.push(
          `Remove ${rec.plannedDate}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  } else {
    removed = clearGarminScheduledWorkouts();
  }

  saveGarminMeta({
    ...getGarminMeta(),
    lastWorkoutPushError: errors.length ? errors[0] : undefined,
  });

  return {
    removed,
    errors,
    status: getGarminStatus({ mfaPending: hasPendingGarminMfa() }),
  };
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
  const deleted = deleteAllGarminData();
  return {
    deleted,
    status: getGarminStatus({ mfaPending: hasPendingGarminMfa() }),
  };
}
