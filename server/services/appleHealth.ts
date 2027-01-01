/**
 * Apple Health data pushed by the iOS app (`POST /api/apple-health/sync`).
 *
 * Every workout is kept with its full series in `health_workouts`. Running workouts are also
 * projected into `synced_runs` (source `apple_health`) so plans, reviews and the run list work
 * the same as other runs, and strength workouts auto-complete matching-date planned strength
 * workouts and add-ons. Daily metrics (sleep, HRV, resting HR, VO2max, …) live in
 * `health_daily_metrics`. `buildHealthCoachContext` turns all of it into the coach workspace's
 * `context/health/` files.
 */
import type {
  AdHocStrength,
  AppleHealthSyncRequest,
  HealthCharacteristics,
  HealthDailyMetrics,
  HealthDataSource,
  HealthLap,
  HealthSeries,
  HealthSleepSummary,
  HealthWorkoutUpload,
  RunCorrection,
  RunSplit,
  WeeklyReportRecord,
} from '../../shared/types.js';
import { addDaysIso, getDayOfWeekName } from '../../shared/trainingWeeks.js';
import { parseWorkoutTemplate } from '../../shared/workoutTemplates.js';
import {
  getHealthWorkoutLocalDateIso,
  getLocalDateIso,
  isEligibleHealthStrengthWorkout,
  toMatchedHealthStrength,
} from '../../shared/workoutUtils.js';
import {
  deleteHealthWorkouts,
  getAppleHealthMeta,
  getAppleHealthStatus,
  getAppleHealthUploader,
  getAthleteProfile,
  getDataSource,
  getGarminMeta,
  getRunShoeId,
  getScheduleConfig,
  getShoeById,
  listHealthDailyMetrics,
  listHealthWorkouts,
  listRunCorrections,
  listSyncedRuns,
  removeHealthRunReferences,
  saveAppleHealthMeta,
  saveAppleHealthUploader,
  saveGarminMeta,
  saveLiveRunsCache,
  setRunShoe,
  upsertHealthDailyMetrics,
  upsertHealthWorkouts,
  upsertSyncedRuns,
  withTransaction,
  type AppleHealthUploader,
} from '../db.js';
import {
  analyzeHealthWorkout,
  computeDailyRecovery,
  computeTrainingLoad,
  downsampleSeries,
  estimateHeartRateProfile,
  healthWorkoutLocalTimestamp,
  healthWorkoutToRun,
  isHealthRunActivity,
  type DailyLoad,
  type DailyRecoveryEntry,
  type HeartRateProfile,
} from './healthAnalytics.js';

export const MAX_WORKOUTS_PER_SYNC = 200;
export const MAX_DAILY_METRICS_PER_SYNC = 800;
const MAX_SERIES_POINTS = 20_000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class AppleHealthValidationError extends Error {}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const num = (value: unknown, min = -Infinity, max = Infinity): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value
    : undefined;

const str = (value: unknown, maxLength = 200): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, maxLength) : undefined;

const isoTimestamp = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};

function compact<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}

function cleanStat(value: unknown) {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  const out = compact({ avg: num(v.avg), min: num(v.min), max: num(v.max), sum: num(v.sum, 0) });
  return Object.keys(out).length ? out : undefined;
}

function cleanSeries(value: unknown, min = -Infinity, max = Infinity): HealthSeries | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: HealthSeries = [];
  for (const point of value) {
    if (!Array.isArray(point) || point.length < 2) continue;
    const t = num(point[0], 0, 7 * 86400);
    const v = num(point[1], min, max);
    if (t === undefined || v === undefined) continue;
    out.push([t, v]);
    if (out.length >= MAX_SERIES_POINTS) break;
  }
  out.sort((a, b) => a[0] - b[0]);
  return out.length ? out : undefined;
}

export function sanitizeHealthWorkout(raw: unknown): HealthWorkoutUpload | null {
  if (!raw || typeof raw !== 'object') return null;
  const w = raw as Record<string, unknown>;
  const id = str(w.id, 100);
  const activityType = str(w.activityType, 60);
  const startDate = isoTimestamp(w.startDate);
  const endDate = isoTimestamp(w.endDate);
  if (!id || !activityType || !startDate || !endDate) return null;
  if (Date.parse(endDate) < Date.parse(startDate)) return null;
  const elapsed = (Date.parse(endDate) - Date.parse(startDate)) / 1000;
  const durationSeconds = num(w.durationSeconds, 0, 7 * 86400) ?? elapsed;

  const stats = (w.stats && typeof w.stats === 'object' ? w.stats : {}) as Record<string, unknown>;
  const series = (w.series && typeof w.series === 'object' ? w.series : {}) as Record<string, unknown>;
  const cleanedStats = compact({
    heartRate: cleanStat(stats.heartRate),
    runningPower: cleanStat(stats.runningPower),
    runningSpeed: cleanStat(stats.runningSpeed),
    strideLength: cleanStat(stats.strideLength),
    verticalOscillation: cleanStat(stats.verticalOscillation),
    groundContactTime: cleanStat(stats.groundContactTime),
    stepCount: cleanStat(stats.stepCount),
    cyclingPower: cleanStat(stats.cyclingPower),
    cyclingCadence: cleanStat(stats.cyclingCadence),
  });
  const cleanedSeries = compact({
    heartRate: cleanSeries(series.heartRate, 20, 260),
    distance: cleanSeries(series.distance, 0, 1_000_000),
    speed: cleanSeries(series.speed, 0, 30),
    power: cleanSeries(series.power, 0, 3000),
    cadence: cleanSeries(series.cadence, 0, 400),
    strideLength: cleanSeries(series.strideLength, 0, 5),
    verticalOscillation: cleanSeries(series.verticalOscillation, 0, 50),
    groundContactTime: cleanSeries(series.groundContactTime, 0, 2000),
    altitude: cleanSeries(series.altitude, -500, 9000),
  });

  const events = Array.isArray(w.events)
    ? w.events
        .slice(0, 2000)
        .map((e) => {
          if (!e || typeof e !== 'object') return null;
          const ev = e as Record<string, unknown>;
          const type = str(ev.type, 40);
          const start = isoTimestamp(ev.start);
          if (!type || !start) return null;
          const end = isoTimestamp(ev.end);
          return compact({ type, start, end });
        })
        .filter((e): e is NonNullable<typeof e> => e !== null)
    : undefined;

  const activities = Array.isArray(w.activities)
    ? w.activities
        .slice(0, 200)
        .map((a) => {
          if (!a || typeof a !== 'object') return null;
          const act = a as Record<string, unknown>;
          const type = str(act.activityType, 60);
          const start = isoTimestamp(act.start);
          if (!type || !start) return null;
          return compact({
            activityType: type,
            start,
            end: isoTimestamp(act.end),
            durationSeconds: num(act.durationSeconds, 0),
            distanceMeters: num(act.distanceMeters, 0),
            averageHeartrate: num(act.averageHeartrate, 20, 260),
          });
        })
        .filter((a): a is NonNullable<typeof a> => a !== null)
    : undefined;

  let timeZone = str(w.timeZone, 64);
  if (timeZone) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone });
    } catch {
      timeZone = undefined;
    }
  }

  const adHocWorkout = w.adHocWorkout ? parseWorkoutTemplate(w.adHocWorkout) : undefined;

  return compact({
    id,
    activityType,
    isIndoor: typeof w.isIndoor === 'boolean' ? w.isIndoor : undefined,
    startDate,
    endDate,
    timeZone,
    durationSeconds,
    distanceMeters: num(w.distanceMeters, 0, 1_000_000),
    activeEnergyKcal: num(w.activeEnergyKcal, 0, 50_000),
    elevationAscendedMeters: num(w.elevationAscendedMeters, 0, 20_000),
    elevationDescendedMeters: num(w.elevationDescendedMeters, 0, 20_000),
    sourceName: str(w.sourceName, 100),
    sourceBundleId: str(w.sourceBundleId, 200),
    deviceName: str(w.deviceName, 100),
    deviceModel: str(w.deviceModel, 100),
    temperatureC: num(w.temperatureC, -60, 70),
    humidityPercent: num(w.humidityPercent, 0, 100),
    averageMETs: num(w.averageMETs, 0, 40),
    effortScore: num(w.effortScore, 0, 10),
    estimatedEffortScore: num(w.estimatedEffortScore, 0, 10),
    heartRateRecoveryBpm: num(w.heartRateRecoveryBpm, 0, 150),
    shoeId: str(w.shoeId, 100),
    adHocWorkout: adHocWorkout?.ok ? adHocWorkout.workout : undefined,
    stats: Object.keys(cleanedStats).length ? cleanedStats : undefined,
    events: events?.length ? events : undefined,
    activities: activities?.length ? activities : undefined,
    series: Object.keys(cleanedSeries).length ? cleanedSeries : undefined,
  });
}

function cleanSleep(value: unknown): HealthSleepSummary | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const s = value as Record<string, unknown>;
  const minutes = (v: unknown) => num(v, 0, 24 * 60);
  const out = compact({
    inBedMinutes: minutes(s.inBedMinutes),
    asleepMinutes: minutes(s.asleepMinutes),
    coreMinutes: minutes(s.coreMinutes),
    deepMinutes: minutes(s.deepMinutes),
    remMinutes: minutes(s.remMinutes),
    awakeMinutes: minutes(s.awakeMinutes),
    bedtime: isoTimestamp(s.bedtime),
    wakeTime: isoTimestamp(s.wakeTime),
  });
  return Object.keys(out).length ? out : undefined;
}

export function sanitizeHealthDailyMetrics(raw: unknown): HealthDailyMetrics | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.date !== 'string' || !ISO_DATE_RE.test(d.date)) return null;
  const out = compact({
    date: d.date,
    restingHeartRate: num(d.restingHeartRate, 20, 200),
    hrvSdnnMs: num(d.hrvSdnnMs, 1, 500),
    respiratoryRate: num(d.respiratoryRate, 3, 80),
    oxygenSaturationPct: num(d.oxygenSaturationPct, 50, 100),
    wristTemperatureC: num(d.wristTemperatureC, 25, 45),
    vo2Max: num(d.vo2Max, 10, 100),
    walkingHeartRateAverage: num(d.walkingHeartRateAverage, 20, 220),
    heartRateRecoveryBpm: num(d.heartRateRecoveryBpm, 0, 150),
    steps: num(d.steps, 0, 500_000),
    activeEnergyKcal: num(d.activeEnergyKcal, 0, 50_000),
    exerciseMinutes: num(d.exerciseMinutes, 0, 24 * 60),
    daylightMinutes: num(d.daylightMinutes, 0, 24 * 60),
    bodyMassKg: num(d.bodyMassKg, 20, 400),
    bodyFatPct: num(d.bodyFatPct, 1, 80),
    sleep: cleanSleep(d.sleep),
  });
  return Object.keys(out).length > 1 ? out : null;
}

/** Four rising heart rates, or an empty list for no zones. */
function cleanZoneStarts(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const starts = value.map((bpm) => num(bpm, 40, 230)).filter((bpm) => bpm !== undefined).map(Math.round);
  const isRising = starts.every((bpm, i) => i === 0 || bpm > starts[i - 1]);
  return starts.length === value.length && (starts.length === 0 || starts.length === 4) && isRising ? starts : undefined;
}

function cleanCharacteristics(value: unknown): HealthCharacteristics | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const c = value as Record<string, unknown>;
  const sex = c.biologicalSex;
  const out = compact({
    dateOfBirth:
      typeof c.dateOfBirth === 'string' && ISO_DATE_RE.test(c.dateOfBirth.slice(0, 10))
        ? c.dateOfBirth.slice(0, 10)
        : undefined,
    biologicalSex: (sex === 'female' || sex === 'male' || sex === 'other' ? sex : undefined) as
      | HealthCharacteristics['biologicalSex']
      | undefined,
    heightCm: num(c.heightCm, 50, 260),
    heartRateZoneStarts: cleanZoneStarts(c.heartRateZoneStarts),
  });
  return Object.keys(out).length ? out : undefined;
}

export interface ParsedAppleHealthSync {
  enable: boolean;
  takeOver: boolean;
  final: boolean;
  deviceId?: string;
  device?: NonNullable<AppleHealthSyncRequest['device']>;
  characteristics?: HealthCharacteristics;
  workouts: HealthWorkoutUpload[];
  deletedWorkoutIds: string[];
  dailyMetrics: HealthDailyMetrics[];
  rejectedWorkouts: number;
}

export function parseAppleHealthSyncRequest(body: unknown): ParsedAppleHealthSync {
  if (!body || typeof body !== 'object') {
    throw new AppleHealthValidationError('Expected a JSON object.');
  }
  const b = body as AppleHealthSyncRequest & Record<string, unknown>;
  const rawWorkouts = Array.isArray(b.workouts) ? b.workouts : [];
  const rawDaily = Array.isArray(b.dailyMetrics) ? b.dailyMetrics : [];
  if (rawWorkouts.length > MAX_WORKOUTS_PER_SYNC) {
    throw new AppleHealthValidationError(
      `Send at most ${MAX_WORKOUTS_PER_SYNC} workouts per request.`
    );
  }
  if (rawDaily.length > MAX_DAILY_METRICS_PER_SYNC) {
    throw new AppleHealthValidationError(
      `Send at most ${MAX_DAILY_METRICS_PER_SYNC} days of metrics per request.`
    );
  }
  const workouts: HealthWorkoutUpload[] = [];
  let rejectedWorkouts = 0;
  for (const raw of rawWorkouts) {
    const w = sanitizeHealthWorkout(raw);
    if (w) workouts.push(w);
    else rejectedWorkouts++;
  }
  const dailyMetrics = rawDaily
    .map(sanitizeHealthDailyMetrics)
    .filter((d): d is HealthDailyMetrics => d !== null);
  const deletedWorkoutIds = Array.isArray(b.deletedWorkoutIds)
    ? b.deletedWorkoutIds
        .map((id) => str(id, 100))
        .filter((id): id is string => Boolean(id))
        .slice(0, 5000)
    : [];
  const device =
    b.device && typeof b.device === 'object'
      ? compact({
          name: str(b.device.name, 100),
          model: str(b.device.model, 100),
          systemVersion: str(b.device.systemVersion, 40),
          appVersion: str(b.device.appVersion, 40),
        })
      : undefined;
  const deviceId = str(b.device?.id, 100);
  const characteristics = cleanCharacteristics(b.characteristics);
  return {
    enable: b.enable === true,
    takeOver: b.takeOver === true,
    final: b.final !== false,
    ...(deviceId ? { deviceId } : {}),
    ...(device && Object.keys(device).length ? { device } : {}),
    ...(characteristics ? { characteristics } : {}),
    workouts,
    deletedWorkoutIds,
    dailyMetrics,
    rejectedWorkouts,
  };
}

// ---------------------------------------------------------------------------
// Ingest
// ---------------------------------------------------------------------------

function todayIsoFor(timezone: string): string {
  return getLocalDateIso(new Date(), timezone);
}

export function getHeartRateProfile(
  todayIso?: string,
  source: HealthDataSource = 'apple_health'
): HeartRateProfile {
  const timezone = getScheduleConfig().timezone;
  const today = todayIso ?? todayIsoFor(timezone);
  return estimateHeartRateProfile({
    workouts: listHealthWorkouts({ source, startDate: addDaysIso(today, -366) }),
    daily: listHealthDailyMetrics({ source, startDate: addDaysIso(today, -60) }),
    characteristics: (source === 'garmin' ? getGarminMeta() : getAppleHealthMeta()).characteristics,
    athleteMaxHr: getAthleteProfile().maxHeartRate,
    todayIso: today,
  });
}

/** Raise this when runs are read differently from the same upload, so stored ones are refreshed at the next sync. */
const PROJECTION_VERSION = 2;

export const profileKey = (p: HeartRateProfile) =>
  `${p.maxHr}/${p.restingHr}/${p.sex ?? ''}/v${PROJECTION_VERSION}${p.appleZoneStarts ? `/${p.appleZoneStarts.join('-')}` : ''}`;

/** Re-projects Apple Health running workouts into synced runs (all of them, or `ids`). */
export function reprojectHealthRuns(profile: HeartRateProfile, ids?: string[]): number {
  const timezone = getScheduleConfig().timezone;
  const workouts = listHealthWorkouts({ runsOnly: true, ...(ids ? { ids } : {}) });
  const runs = workouts.map((w) => healthWorkoutToRun(w, profile, timezone));
  return upsertSyncedRuns(runs, { timezone, sourceOverride: 'apple_health' });
}

/** Works out the time in zones and the training load of every run again, once the athlete changed their maximum heart rate. */
export function refreshHealthRuns(): void {
  for (const source of ['apple_health', 'garmin'] as const) {
    const storedKey = (source === 'garmin' ? getGarminMeta() : getAppleHealthMeta()).hrProfileKey;
    // Without one no runs were read yet, and the first sync does all of them.
    if (!storedKey) continue;
    const profile = getHeartRateProfile(undefined, source);
    const hrProfileKey = profileKey(profile);
    if (hrProfileKey === storedKey) continue;
    if (source === 'garmin') {
      const timezone = getScheduleConfig().timezone;
      const names = new Map(
        listSyncedRuns({ source, applyCorrections: false }).map((run) => [run.id, run.name])
      );
      upsertSyncedRuns(
        listHealthWorkouts({ source, runsOnly: true }).map((w) =>
          healthWorkoutToRun(w, profile, timezone, { source, name: names.get(w.id) })
        ),
        { timezone, sourceOverride: source }
      );
      saveGarminMeta({ ...getGarminMeta(), hrProfileKey });
    } else {
      reprojectHealthRuns(profile);
      saveAppleHealthMeta({ ...getAppleHealthMeta(), hrProfileKey });
    }
    if (getDataSource() === source) saveLiveRunsCache(null);
  }
}

export interface AppleHealthIngestResult {
  upserted: { workouts: number; runs: number; days: number };
  deleted: number;
  rejectedWorkouts: number;
  updatedReports: WeeklyReportRecord[];
}

/** Another device uploads Apple Health, and only one may. */
export class AppleHealthOtherDeviceError extends Error {
  readonly code = 'HEALTH_OTHER_DEVICE';
}

/** Who sent a request: the app's own ID, and its sign-in for apps that don't send one. */
export interface HealthDevice {
  deviceId?: string;
  sessionId?: string;
}

/** The uploading device, when it's known not to be `device`. */
export function otherHealthUploader(device: HealthDevice): AppleHealthUploader | null {
  const uploader = getAppleHealthUploader();
  if (!uploader) return null;
  const isSame =
    uploader.deviceId && device.deviceId
      ? uploader.deviceId === device.deviceId
      : Boolean(device.sessionId) && uploader.sessionId === device.sessionId;
  return isSame ? null : uploader;
}

/** Two devices would overwrite each other's days of metrics, so the first one to upload holds the place. */
function claimHealthUploads(parsed: ParsedAppleHealthSync, sessionId?: string): void {
  const { deviceId } = parsed;
  const other = otherHealthUploader({ deviceId, sessionId });
  if (other && !(parsed.takeOver && (deviceId || sessionId))) {
    throw new AppleHealthOtherDeviceError(
      `Apple Health is already uploaded from ${other.name ? `another device (${other.name})` : 'another device'}. Only one device can upload at a time, so turn it off there first.`
    );
  }
  // Nothing to recognize the device by next time.
  if (!deviceId && !sessionId) return;
  const previous = other ? null : getAppleHealthUploader();
  const name = parsed.device?.name ?? parsed.device?.model ?? previous?.name;
  const id = deviceId ?? previous?.deviceId;
  saveAppleHealthUploader({
    ...(id ? { deviceId: id } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(name ? { name } : {}),
  });
}

export function ingestAppleHealthSync(
  parsed: ParsedAppleHealthSync,
  sessionId?: string
): AppleHealthIngestResult {
  return withTransaction(() => {
    claimHealthUploads(parsed, sessionId);
    return ingestBatch(parsed);
  });
}

/**
 * Tags runs with the shoe picked on the watch. Only the first time a run arrives with it, and never
 * over another tag: the same workout can be uploaded again after the athlete changed or cleared it.
 * Call before the workouts are stored.
 */
function tagNewRunShoes(runs: HealthWorkoutUpload[]): void {
  const picked = runs.filter((run) => run.shoeId);
  if (!picked.length) return;
  const known = new Map(
    listHealthWorkouts({ ids: picked.map((run) => run.id) }).map((run) => [run.id, run.shoeId])
  );
  for (const { id, shoeId } of picked) {
    if (!shoeId || known.get(id) === shoeId || getRunShoeId(id)) continue;
    // It may have been deleted since the watch last heard about the shoes.
    if (getShoeById(shoeId)) setRunShoe(id, shoeId);
  }
}

function ingestBatch(parsed: ParsedAppleHealthSync): AppleHealthIngestResult {
  const timezone = getScheduleConfig().timezone;
  const previousMeta = getAppleHealthMeta();
  const characteristics = parsed.characteristics && { ...parsed.characteristics };
  if (characteristics) {
    const zoneStarts = characteristics.heartRateZoneStarts ?? previousMeta.characteristics?.heartRateZoneStarts;
    if (zoneStarts?.length) characteristics.heartRateZoneStarts = zoneStarts;
    else delete characteristics.heartRateZoneStarts;
  }
  saveAppleHealthMeta({
    ...previousMeta,
    lastSyncAt: new Date().toISOString(),
    ...(parsed.device ? { device: parsed.device } : {}),
    ...(characteristics ? { characteristics } : {}),
  });

  const workoutRows = parsed.workouts.map((workout) => ({
    workout,
    isRun: isHealthRunActivity(workout.activityType),
    localDate: healthWorkoutLocalTimestamp(workout, timezone).date,
  }));
  // Replacing a run with another activity also invalidates its old run projection,
  // and replacing/deleting a strength workout may clear auto-completed strength slots.
  const nonRunIds = workoutRows.filter((row) => !row.isRun).map((row) => row.workout.id);
  const replacedIds = workoutRows.map((row) => row.workout.id);
  const { deleted, removedRunIds, affectedStrengthDates } = deleteHealthWorkouts(
    parsed.deletedWorkoutIds,
    nonRunIds,
    replacedIds
  );
  for (const row of workoutRows) if (row.isRun) removedRunIds.delete(row.workout.id);
  tagNewRunShoes(workoutRows.filter((row) => row.isRun).map((row) => row.workout));
  const workoutsUpserted = upsertHealthWorkouts(workoutRows);
  const days = upsertHealthDailyMetrics(parsed.dailyMetrics);
  if (parsed.enable && !getAppleHealthStatus().hasData) {
    throw new AppleHealthValidationError('No Apple Health data found. Check Health access and sync again.');
  }

  const profile = getHeartRateProfile();
  const key = profileKey(profile);
  const storedKey = getAppleHealthMeta().hrProfileKey;
  let runs: number;
  if (parsed.final && key !== storedKey) {
    // Zones and TRIMP depend on max/resting HR: refresh every run when they move.
    runs = reprojectHealthRuns(profile);
    saveAppleHealthMeta({ ...getAppleHealthMeta(), hrProfileKey: key });
  } else {
    const runIds = workoutRows.filter((r) => r.isRun).map((r) => r.workout.id);
    runs = runIds.length ? reprojectHealthRuns(profile, runIds) : 0;
  }

  return {
    upserted: { workouts: workoutsUpserted, runs, days },
    deleted,
    rejectedWorkouts: parsed.rejectedWorkouts,
    updatedReports: removeHealthRunReferences(removedRunIds, affectedStrengthDates),
  };
}

// ---------------------------------------------------------------------------
// Coach context
// ---------------------------------------------------------------------------

export interface HealthWorkoutDigest {
  id: string;
  date: string;
  dayOfWeek: string;
  startTimeLocal?: string;
  activityType: string;
  isRun: boolean;
  isIndoor?: boolean;
  movingSeconds: number;
  elapsedSeconds: number;
  distanceMeters?: number;
  averageSpeedMps?: number;
  maxSpeedMps?: number;
  averageHeartrate?: number;
  maxHeartrate?: number;
  minHeartrate?: number;
  cadenceSpm?: number;
  averagePowerWatts?: number;
  maxPowerWatts?: number;
  strideLengthMeters?: number;
  verticalOscillationCm?: number;
  groundContactTimeMs?: number;
  elevationGainMeters?: number;
  temperatureC?: number;
  humidityPercent?: number;
  activeEnergyKcal?: number;
  effortScore?: number;
  estimatedEffortScore?: number;
  heartRateRecoveryBpm?: number;
  hrZoneSeconds?: number[];
  trimp?: number;
  aerobicDecouplingPct?: number;
  efficiencyFactor?: number;
  splits?: RunSplit[];
  laps?: HealthLap[];
  source?: string;
  hasSeries: boolean;
}

export interface HealthCoachContext {
  source: HealthDataSource;
  todayIso: string;
  lastSyncAt?: string;
  device?: string;
  heartRateProfile: HeartRateProfile;
  characteristics?: HealthCharacteristics & { age?: number };
  daily: DailyRecoveryEntry[];
  load: DailyLoad[];
  workouts: HealthWorkoutDigest[];
  /** Downsampled series (10 s buckets) for recent workouts, keyed by workout id. */
  series: Record<string, Record<string, HealthSeries>>;
  /** A few Markdown lines for the workspace instructions. */
  snapshot: string;
}

const SERIES_BUCKET_SECONDS = 10;

export function buildHealthCoachContextFromData(options: {
  source?: HealthDataSource;
  todayIso: string;
  timezone?: string;
  workouts: HealthWorkoutUpload[];
  daily: HealthDailyMetrics[];
  runCorrections?: RunCorrection[];
  characteristics?: HealthCharacteristics;
  athleteMaxHr?: number | null;
  lastSyncAt?: string;
  device?: string;
  historyDays?: number;
  seriesDays?: number;
}): HealthCoachContext {
  const source: HealthDataSource = options.source ?? 'apple_health';
  const { todayIso, timezone } = options;
  const historyDays = options.historyDays ?? 365;
  const seriesStart = addDaysIso(todayIso, options.seriesDays === 0 ? 1 : -(options.seriesDays ?? 90));
  const startDate = addDaysIso(todayIso, -historyDays);
  const profile = estimateHeartRateProfile({
    workouts: options.workouts,
    daily: options.daily,
    characteristics: options.characteristics,
    athleteMaxHr: options.athleteMaxHr,
    todayIso,
  });

  const correctionsById = new Map((options.runCorrections ?? []).map((c) => [c.runId, c]));
  const trimpByDate = new Map<string, number>();
  const series: HealthCoachContext['series'] = {};
  const workouts: HealthWorkoutDigest[] = [];
  for (const w of options.workouts.toSorted((a, b) => b.startDate.localeCompare(a.startDate))) {
    const local = healthWorkoutLocalTimestamp(w, timezone);
    if (!local.date || local.date < startDate || local.date > todayIso) continue;
    const a = analyzeHealthWorkout(w, profile);
    if (a.trimp) trimpByDate.set(local.date, (trimpByDate.get(local.date) ?? 0) + a.trimp);
    const corr = correctionsById.get(w.id)?.overrides;
    const movingSeconds = corr?.movingTimeSeconds ?? a.movingSeconds;
    const elapsedSeconds = corr?.elapsedTimeSeconds ?? a.elapsedSeconds;
    const distanceMeters = corr?.distanceMeters ?? a.distanceMeters;
    const averageHeartrate =
      corr?.averageHeartrate === null
        ? undefined
        : corr?.averageHeartrate !== undefined
          ? corr.averageHeartrate
          : a.averageHeartrate;
    const maxHeartrate =
      corr?.maxHeartrate === null
        ? undefined
        : corr?.maxHeartrate !== undefined
          ? corr.maxHeartrate
          : a.maxHeartrate;
    const distanceOrTimeChanged =
      corr?.distanceMeters !== undefined || corr?.movingTimeSeconds !== undefined;
    const averageSpeedMps = distanceOrTimeChanged
      ? distanceMeters !== undefined && movingSeconds > 0
        ? Math.round((distanceMeters / movingSeconds) * 1000) / 1000
        : undefined
      : a.averageSpeedMps;
    const efficiencyFactor =
      distanceOrTimeChanged || corr?.averageHeartrate !== undefined
        ? distanceMeters !== undefined &&
          distanceMeters > 0 &&
          movingSeconds > 0 &&
          averageHeartrate !== undefined &&
          averageHeartrate > 0
          ? Math.round((distanceMeters / (movingSeconds / 60) / averageHeartrate) * 1000) / 1000
          : undefined
        : a.efficiencyFactor;
    const hasSeries = Boolean(w.series && Object.values(w.series).some((s) => s?.length));
    workouts.push(
      compact({
        id: w.id,
        date: local.date,
        dayOfWeek: getDayOfWeekName(local.date),
        startTimeLocal: local.time || undefined,
        activityType: w.activityType,
        isRun: isHealthRunActivity(w.activityType),
        isIndoor: w.isIndoor,
        movingSeconds,
        elapsedSeconds,
        distanceMeters,
        averageSpeedMps,
        maxSpeedMps: a.maxSpeedMps,
        averageHeartrate,
        maxHeartrate,
        minHeartrate: a.minHeartrate,
        cadenceSpm: a.averageCadenceSpm,
        averagePowerWatts: a.averagePowerWatts,
        maxPowerWatts: a.maxPowerWatts,
        strideLengthMeters: w.stats?.strideLength?.avg,
        verticalOscillationCm: w.stats?.verticalOscillation?.avg,
        groundContactTimeMs: w.stats?.groundContactTime?.avg,
        elevationGainMeters: corr?.totalElevationGainMeters ?? a.elevationGainMeters,
        temperatureC: w.temperatureC,
        humidityPercent: w.humidityPercent,
        activeEnergyKcal: w.activeEnergyKcal,
        effortScore:
          corr?.perceivedExertion === null
            ? undefined
            : corr?.perceivedExertion !== undefined
              ? corr.perceivedExertion
              : w.effortScore,
        estimatedEffortScore: w.estimatedEffortScore,
        heartRateRecoveryBpm: w.heartRateRecoveryBpm,
        hrZoneSeconds: a.hrZoneSeconds,
        trimp: a.trimp,
        aerobicDecouplingPct: a.aerobicDecouplingPct,
        efficiencyFactor,
        splits: a.splits,
        laps: a.laps,
        source: [w.sourceName, w.deviceName].filter(Boolean).join(' · ') || undefined,
        hasSeries,
      })
    );
    if (hasSeries && local.date >= seriesStart && w.series) {
      const entry: Record<string, HealthSeries> = {};
      for (const [key, values] of Object.entries(w.series)) {
        const down = downsampleSeries(values as HealthSeries, SERIES_BUCKET_SECONDS);
        if (down.length) entry[key] = down;
      }
      if (Object.keys(entry).length) series[w.id] = entry;
    }
  }

  const daily = computeDailyRecovery(options.daily).filter(
    (d) => d.date >= startDate && d.date <= todayIso
  );
  const loadStart = addDaysIso(todayIso, -(historyDays + 42));
  const load = computeTrainingLoad(trimpByDate, loadStart, todayIso).filter(
    (d) => d.date >= startDate
  );
  const age = profile.age;
  const characteristics = options.characteristics
    ? { ...options.characteristics, ...(age !== undefined ? { age } : {}) }
    : undefined;

  return {
    source,
    todayIso,
    ...(options.lastSyncAt ? { lastSyncAt: options.lastSyncAt } : {}),
    ...(options.device ? { device: options.device } : {}),
    heartRateProfile: profile,
    ...(characteristics ? { characteristics } : {}),
    daily,
    load,
    workouts,
    series,
    snapshot: buildHealthSnapshot({ source, todayIso, daily, load, workouts, profile }),
  };
}

function fmtMinutes(min: number | undefined): string {
  if (min === undefined) return '?';
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}` : `${m}m`;
}

function buildHealthSnapshot(options: {
  source: HealthDataSource;
  todayIso: string;
  daily: DailyRecoveryEntry[];
  load: DailyLoad[];
  workouts: HealthWorkoutDigest[];
  profile: HeartRateProfile;
}): string {
  const { source, todayIso, daily, load, workouts, profile } = options;
  const watchLabel = source === 'garmin' ? 'Garmin' : 'Apple Watch';
  const lines: string[] = [];
  const latest = daily
    .filter((d) => d.date >= addDaysIso(todayIso, -2))
    .toReversed()
    .find(
      (d) =>
        d.readiness ||
        d.sleep ||
        d.bodyBatteryHigh !== undefined ||
        d.trainingReadinessScore !== undefined
    );
  if (latest) {
    const parts: string[] = [];
    if (latest.sleep?.asleepMinutes !== undefined) {
      const stages = [
        latest.sleep.deepMinutes !== undefined ? `deep ${fmtMinutes(latest.sleep.deepMinutes)}` : '',
        latest.sleep.remMinutes !== undefined ? `REM ${fmtMinutes(latest.sleep.remMinutes)}` : '',
      ].filter(Boolean);
      parts.push(`sleep ${fmtMinutes(latest.sleep.asleepMinutes)}${stages.length ? ` (${stages.join(', ')})` : ''}`);
    }
    if (latest.hrvSdnnMs !== undefined) {
      const b = latest.baselines?.hrvSdnnMs;
      parts.push(`HRV ${Math.round(latest.hrvSdnnMs)} ms${b ? ` (28-day ${Math.round(b.mean)}±${Math.round(b.sd)})` : ''}`);
    }
    if (latest.restingHeartRate !== undefined) {
      const b = latest.baselines?.restingHeartRate;
      parts.push(`resting HR ${Math.round(latest.restingHeartRate)}${b ? ` (28-day ${Math.round(b.mean)})` : ''}`);
    }
    if (latest.wristTemperatureDeltaC !== undefined) {
      parts.push(`wrist temp ${latest.wristTemperatureDeltaC >= 0 ? '+' : ''}${latest.wristTemperatureDeltaC.toFixed(1)}°C`);
    }
    if (latest.bodyBatteryHigh !== undefined) {
      parts.push(
        `Body Battery ${Math.round(latest.bodyBatteryHigh)}${latest.bodyBatteryLow !== undefined ? `–${Math.round(latest.bodyBatteryLow)}` : ''}`
      );
    }
    if (latest.stressAvg !== undefined) {
      parts.push(`stress ${Math.round(latest.stressAvg)}`);
    }
    if (latest.trainingReadinessScore !== undefined) {
      parts.push(`Garmin readiness ${Math.round(latest.trainingReadinessScore)}/100`);
    }
    const readiness = latest.readiness
      ? ` → readiness **${latest.readiness}**${latest.flags?.length ? ` (${latest.flags.join(', ')})` : ''}`
      : '';
    if (parts.length) lines.push(`- Recovery ${latest.date}: ${parts.join(', ')}${readiness}`);
  }
  const today = load.find((d) => d.date === todayIso) ?? load[load.length - 1];
  if (today && (today.ctl > 0 || today.atl > 0)) {
    lines.push(
      `- Training load (TRIMP): fitness/CTL ${today.ctl.toFixed(0)}, fatigue/ATL ${today.atl.toFixed(0)}, form ${today.form >= 0 ? '+' : ''}${today.form.toFixed(0)}${today.acwr !== undefined ? `, ACWR ${today.acwr.toFixed(2)}` : ''}`
    );
  }
  const vo2 = daily.toReversed().find((d) => d.vo2Max !== undefined);
  if (vo2) lines.push(`- ${watchLabel} VO2max estimate: ${vo2.vo2Max?.toFixed(1)} (${vo2.date})`);
  const cross = workouts.filter((w) => !w.isRun && w.date >= addDaysIso(todayIso, -6));
  if (cross.length) {
    const byType = new Map<string, number>();
    for (const w of cross) byType.set(w.activityType, (byType.get(w.activityType) ?? 0) + w.movingSeconds / 60);
    lines.push(
      `- Other workouts in the last 7 days: ${Array.from(byType.entries())
        .map(([type, min]) => `${type} ${Math.round(min)}m`)
        .join(', ')}`
    );
  }
  lines.push(
    `- ${
      profile.appleZoneStarts
        ? `HR zones are the athlete's own from Apple Health (max ${profile.maxHr} (${profile.maxHrSource}), resting ${profile.restingHr} bpm)`
        : `HR zones use max ${profile.maxHr} (${profile.maxHrSource}) and resting ${profile.restingHr} bpm`
    }: ${profile.zones
      .map((z) => `Z${z.zone} ${z.minBpm}–${z.maxBpm}`)
      .join(', ')}`
  );
  return lines.join('\n');
}

/** Health context for coach workspaces, or null unless a health watch source (Apple Health or Garmin) is active. */
export function buildHealthCoachContext(options: {
  source?: HealthDataSource;
  todayIso: string;
  timezone?: string;
  active: boolean;
  /** How many days of workouts keep their time series (90 by default; 0 for none). */
  seriesDays?: number;
}): HealthCoachContext | null {
  if (!options.active) return null;
  const source: HealthDataSource = options.source ?? 'apple_health';
  const startDate = addDaysIso(options.todayIso, -(365 + 30));
  const workouts = listHealthWorkouts({ source, startDate });
  const daily = listHealthDailyMetrics({ source, startDate });
  if (workouts.length === 0 && daily.length === 0) return null;
  const athleteMaxHr = getAthleteProfile().maxHeartRate;
  if (source === 'garmin') {
    const meta = getGarminMeta();
    return buildHealthCoachContextFromData({
      source: 'garmin',
      todayIso: options.todayIso,
      timezone: options.timezone,
      workouts,
      daily,
      runCorrections: listRunCorrections(),
      characteristics: meta.characteristics,
      athleteMaxHr,
      lastSyncAt: meta.lastSyncAt,
      device: 'Garmin Connect',
      ...(options.seriesDays !== undefined ? { seriesDays: options.seriesDays } : {}),
    });
  }
  const meta = getAppleHealthMeta();
  const device = [meta.device?.name, meta.device?.model].filter(Boolean).join(' · ');
  return buildHealthCoachContextFromData({
    source: 'apple_health',
    todayIso: options.todayIso,
    timezone: options.timezone,
    workouts,
    daily,
    runCorrections: listRunCorrections(),
    characteristics: meta.characteristics,
    athleteMaxHr,
    lastSyncAt: meta.lastSyncAt,
    ...(device ? { device } : {}),
    ...(options.seriesDays !== undefined ? { seriesDays: options.seriesDays } : {}),
  });
}

/** Strength workouts started as a workout of their own, newest first. No plan lists them. */
export function listAdHocStrength(
  source: HealthDataSource,
  range: { startDate?: string; endDate?: string } = {}
): AdHocStrength[] {
  const { timezone } = getScheduleConfig();
  return listHealthWorkouts({ ...range, source, nonRunsOnly: true, adHocOnly: true })
    .filter(isEligibleHealthStrengthWorkout)
    .flatMap((workout) => {
      const date = getHealthWorkoutLocalDateIso(workout, timezone);
      if (!date || !workout.adHocWorkout) return [];
      return [{ ...toMatchedHealthStrength(workout), date, title: workout.adHocWorkout.title }];
    });
}
