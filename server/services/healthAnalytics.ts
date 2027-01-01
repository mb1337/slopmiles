/**
 * Pure analytics over Apple Health data: heart-rate profile and zones, per-workout analysis
 * (splits, laps, time in zone, TRIMP, aerobic decoupling, running dynamics), training load
 * (ATL/CTL/form/ACWR) and daily recovery baselines. Used both to project Apple Health runs
 * into `SyncedRun`s and to build the coach workspace's `context/health/` files.
 */
import type {
  HealthCharacteristics,
  HealthDailyMetrics,
  HealthDataSource,
  HealthLap,
  HealthRunSummary,
  HealthSeries,
  HealthWorkoutUpload,
  RunSplit,
  SyncedRun,
} from '../../shared/types.js';
import { addDaysIso } from '../../shared/trainingWeeks.js';
import { getRunLocalTimestamp } from '../../shared/workoutUtils.js';

/** HKWorkoutActivityType names counted as runs. */
const RUN_ACTIVITY_TYPES = new Set(['running']);

export function isHealthRunActivity(activityType: string | undefined | null): boolean {
  return Boolean(activityType && RUN_ACTIVITY_TYPES.has(activityType.trim().toLowerCase()));
}

const round = (value: number, digits = 0): number => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

const isNum = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

// ---------------------------------------------------------------------------
// Heart-rate profile
// ---------------------------------------------------------------------------

/** Lower bounds of zones 2–5 as a fraction of heart-rate reserve (zone 1 is everything below 60%). */
export const HR_ZONE_RESERVE_BOUNDS = [0.6, 0.7, 0.8, 0.9] as const;

export interface HeartRateZoneRange {
  zone: number;
  label: string;
  minBpm: number;
  maxBpm: number;
}

export interface HeartRateProfile {
  maxHr: number;
  maxHrSource: 'athlete' | 'observed' | 'age' | 'observed_and_age' | 'default';
  observedMaxHr?: number;
  ageMaxHr?: number;
  restingHr: number;
  restingHrSource: 'measured' | 'default';
  sex?: HealthCharacteristics['biologicalSex'];
  age?: number;
  /** Where zones 2–5 start when `zones` are the athlete's own from Apple Health, in bpm. */
  appleZoneStarts?: number[];
  zones: HeartRateZoneRange[];
}

const ZONE_LABELS = ['Recovery', 'Aerobic', 'Tempo', 'Threshold', 'VO2max'];

function ageOn(dateOfBirth: string | undefined, todayIso: string): number | undefined {
  if (!dateOfBirth || !/^\d{4}-\d{2}-\d{2}/.test(dateOfBirth)) return undefined;
  const [by, bm, bd] = dateOfBirth.slice(0, 10).split('-').map(Number);
  const [ty, tm, td] = todayIso.split('-').map(Number);
  let age = ty - by;
  if (tm < bm || (tm === bm && td < bd)) age--;
  return age > 5 && age < 110 ? age : undefined;
}

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Highest 15-second average heart rate in a series (filters single-sample optical spikes). */
function sustainedMaxHeartRate(series: HealthSeries | undefined): number | undefined {
  if (!series || series.length === 0) return undefined;
  let best: number | undefined;
  let start = 0;
  let sum = 0;
  for (let end = 0; end < series.length; end++) {
    sum += series[end][1];
    while (series[end][0] - series[start][0] > 15) {
      sum -= series[start][1];
      start++;
    }
    const count = end - start + 1;
    if (count >= 2 || series.length === 1) {
      const avg = sum / count;
      if (best === undefined || avg > best) best = avg;
    }
  }
  return best;
}

export function estimateHeartRateProfile(options: {
  workouts: HealthWorkoutUpload[];
  daily: HealthDailyMetrics[];
  characteristics?: HealthCharacteristics;
  /** The athlete's own, which goes before any estimate. */
  athleteMaxHr?: number | null;
  todayIso: string;
}): HeartRateProfile {
  const { workouts, daily, characteristics, athleteMaxHr, todayIso } = options;
  const yearAgo = addDaysIso(todayIso, -365);
  let observed: number | undefined;
  for (const w of workouts) {
    if (w.startDate.slice(0, 10) < yearAgo) continue;
    const sustained = sustainedMaxHeartRate(w.series?.heartRate);
    const candidate = sustained ?? w.stats?.heartRate?.max;
    if (isNum(candidate) && candidate >= 100 && candidate <= 225) {
      observed = observed === undefined ? candidate : Math.max(observed, candidate);
    }
  }
  const age = ageOn(characteristics?.dateOfBirth, todayIso);
  const ageMaxHr = age !== undefined ? 208 - 0.7 * age : undefined; // Tanaka et al.

  let maxHr: number;
  let maxHrSource: HeartRateProfile['maxHrSource'];
  if (athleteMaxHr) {
    maxHr = athleteMaxHr;
    maxHrSource = 'athlete';
  } else if (observed !== undefined && ageMaxHr !== undefined) {
    // A recorded effort proves the max is at least that high; otherwise trust the age formula.
    maxHr = Math.max(observed, ageMaxHr);
    maxHrSource = observed >= ageMaxHr ? 'observed' : 'observed_and_age';
  } else if (observed !== undefined) {
    maxHr = observed;
    maxHrSource = 'observed';
  } else if (ageMaxHr !== undefined) {
    maxHr = ageMaxHr;
    maxHrSource = 'age';
  } else {
    maxHr = 190;
    maxHrSource = 'default';
  }

  const monthAgo = addDaysIso(todayIso, -30);
  const recentResting = daily
    .filter((d) => d.date >= monthAgo && isNum(d.restingHeartRate))
    .map((d) => d.restingHeartRate as number);
  const allResting = daily.filter((d) => isNum(d.restingHeartRate)).map((d) => d.restingHeartRate as number);
  const measuredResting = median(recentResting.length >= 3 ? recentResting : allResting.slice(-30));
  const restingHr = measuredResting !== undefined ? measuredResting : 60;

  maxHr = round(maxHr);
  const rest = round(restingHr);
  const reserve = Math.max(1, maxHr - rest);
  const appleZoneStarts = characteristics?.heartRateZoneStarts;
  const starts = appleZoneStarts ?? HR_ZONE_RESERVE_BOUNDS.map((bound) => round(rest + bound * reserve));
  const lowest = round(rest + 0.5 * reserve);
  // Apple's zone 1 has no start and its zone 5 no end, and they don't have to agree with the maximum.
  const edges = appleZoneStarts
    ? [Math.min(lowest, starts[0] - 5), ...starts, Math.max(maxHr, starts[3] + 5)]
    : [lowest, ...starts, maxHr];
  const zones: HeartRateZoneRange[] = ZONE_LABELS.map((label, idx) => ({
    zone: idx + 1,
    label,
    minBpm: edges[idx],
    maxBpm: edges[idx + 1],
  }));

  return {
    maxHr,
    maxHrSource,
    ...(observed !== undefined ? { observedMaxHr: round(observed) } : {}),
    ...(ageMaxHr !== undefined ? { ageMaxHr: round(ageMaxHr) } : {}),
    restingHr: rest,
    restingHrSource: measuredResting !== undefined ? 'measured' : 'default',
    ...(characteristics?.biologicalSex ? { sex: characteristics.biologicalSex } : {}),
    ...(age !== undefined ? { age } : {}),
    ...(appleZoneStarts ? { appleZoneStarts } : {}),
    zones,
  };
}

function heartRateZone(bpm: number, profile: HeartRateProfile): number {
  if (profile.appleZoneStarts) return 1 + profile.appleZoneStarts.filter((start) => bpm >= start).length;
  const fraction = (bpm - profile.restingHr) / Math.max(1, profile.maxHr - profile.restingHr);
  let zone = 1;
  for (const bound of HR_ZONE_RESERVE_BOUNDS) {
    if (fraction >= bound) zone++;
  }
  return zone;
}

// ---------------------------------------------------------------------------
// Series helpers
// ---------------------------------------------------------------------------

/** Longest gap (seconds) one sample is assumed to cover. */
const MAX_SAMPLE_SPAN_SECONDS = 30;

export function sortedSeries(series: HealthSeries | undefined): HealthSeries {
  if (!Array.isArray(series)) return [];
  return series
    .filter((p) => Array.isArray(p) && isNum(p[0]) && isNum(p[1]))
    .toSorted((a, b) => a[0] - b[0]);
}

/** Linear interpolation of a time series at time `t` (clamped to its ends). */
export function interpolateAt(series: HealthSeries, t: number): number | undefined {
  if (series.length === 0) return undefined;
  if (t <= series[0][0]) return series[0][1];
  const last = series[series.length - 1];
  if (t >= last[0]) return last[1];
  let lo = 0;
  let hi = series.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (series[mid][0] <= t) lo = mid;
    else hi = mid;
  }
  const [t0, v0] = series[lo];
  const [t1, v1] = series[hi];
  return t1 === t0 ? v1 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
}

/** Time-weighted mean of a series over [from, to]. */
export function meanOver(series: HealthSeries, from: number, to: number): number | undefined {
  if (series.length === 0 || to <= from) return undefined;
  let weighted = 0;
  let total = 0;
  for (let i = 0; i < series.length; i++) {
    const t = series[i][0];
    const next = i + 1 < series.length ? series[i + 1][0] : t + 5;
    const span = Math.min(next - t, MAX_SAMPLE_SPAN_SECONDS);
    const start = Math.max(t, from);
    const end = Math.min(t + span, to);
    if (end > start) {
      weighted += series[i][1] * (end - start);
      total += end - start;
    }
  }
  if (total > 0) return weighted / total;
  // Sparse series: fall back to samples inside the window.
  const inside = series.filter((p) => p[0] >= from && p[0] <= to).map((p) => p[1]);
  return inside.length ? inside.reduce((a, b) => a + b, 0) / inside.length : undefined;
}

function maxOver(series: HealthSeries, from: number, to: number): number | undefined {
  let best: number | undefined;
  for (const [t, v] of series) {
    if (t < from || t > to) continue;
    if (best === undefined || v > best) best = v;
  }
  return best;
}

/** Cumulative distance series; derived from speed when no distance samples were sent. */
export function distanceSeries(w: HealthWorkoutUpload): HealthSeries {
  const distance = sortedSeries(w.series?.distance);
  if (distance.length >= 2) return distance;
  const speed = sortedSeries(w.series?.speed);
  if (speed.length < 2) return [];
  const out: HealthSeries = [[speed[0][0], 0]];
  let total = 0;
  for (let i = 1; i < speed.length; i++) {
    const dt = Math.min(speed[i][0] - speed[i - 1][0], MAX_SAMPLE_SPAN_SECONDS);
    total += ((speed[i][1] + speed[i - 1][1]) / 2) * dt;
    out.push([speed[i][0], total]);
  }
  if (isNum(w.distanceMeters) && w.distanceMeters > 0 && total > 0) {
    const scale = w.distanceMeters / total;
    return out.map(([t, d]) => [t, d * scale]);
  }
  return out;
}

/** Inverse of a monotone cumulative series: the time at which it reaches `value`. */
function timeAtValue(series: HealthSeries, value: number): number | undefined {
  for (let i = 1; i < series.length; i++) {
    const [t0, v0] = series[i - 1];
    const [t1, v1] = series[i];
    if (v1 >= value && v0 <= value) {
      return v1 === v0 ? t1 : t0 + ((value - v0) * (t1 - t0)) / (v1 - v0);
    }
  }
  return undefined;
}

/** Paused intervals in seconds since workout start (pause→resume and auto-pause). */
export function pausedIntervals(w: HealthWorkoutUpload): Array<[number, number]> {
  const startMs = Date.parse(w.startDate);
  const endSec = (Date.parse(w.endDate) - startMs) / 1000;
  if (!Number.isFinite(startMs) || !Array.isArray(w.events)) return [];
  const toSec = (iso: string) => (Date.parse(iso) - startMs) / 1000;
  const events = w.events
    .filter((e) => e && typeof e.start === 'string' && Number.isFinite(Date.parse(e.start)))
    .toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const intervals: Array<[number, number]> = [];
  let pausedAt: number | null = null;
  for (const e of events) {
    if (e.type === 'pause' || e.type === 'motionPaused') {
      if (pausedAt === null) pausedAt = toSec(e.start);
    } else if (e.type === 'resume' || e.type === 'motionResumed') {
      if (pausedAt !== null) {
        const resumedAt = toSec(e.start);
        if (resumedAt > pausedAt) intervals.push([pausedAt, resumedAt]);
        pausedAt = null;
      }
    }
  }
  if (pausedAt !== null && Number.isFinite(endSec) && endSec > pausedAt) {
    intervals.push([pausedAt, endSec]);
  }
  return intervals;
}

export function pausedSecondsBetween(intervals: Array<[number, number]>, from: number, to: number): number {
  let total = 0;
  for (const [a, b] of intervals) {
    const start = Math.max(a, from);
    const end = Math.min(b, to);
    if (end > start) total += end - start;
  }
  return total;
}

/** Elevation gain from an altitude series with a 2 m hysteresis to ignore GPS/barometer noise. */
function elevationGainFromAltitude(series: HealthSeries | undefined): number | undefined {
  const alt = sortedSeries(series);
  if (alt.length < 2) return undefined;
  let gain = 0;
  let anchor = alt[0][1];
  for (const [, value] of alt) {
    if (value - anchor >= 2) {
      gain += value - anchor;
      anchor = value;
    } else if (anchor - value >= 2) {
      anchor = value;
    }
  }
  return gain;
}

/** Elevation gain between two offsets (seconds) of a sorted altitude series. */
function elevationGainBetween(altitude: HealthSeries, from: number, to: number): number | undefined {
  if (altitude.length < 2) return undefined;
  const a0 = interpolateAt(altitude, from);
  const a1 = interpolateAt(altitude, to);
  if (a0 === undefined || a1 === undefined) return undefined;
  const inside = altitude.filter(([t]) => t > from && t < to);
  return elevationGainFromAltitude([[from, a0], ...inside, [to, a1]]);
}

// ---------------------------------------------------------------------------
// Per-workout analysis
// ---------------------------------------------------------------------------

export interface WorkoutAnalysis {
  movingSeconds: number;
  elapsedSeconds: number;
  distanceMeters?: number;
  averageSpeedMps?: number;
  maxSpeedMps?: number;
  averageHeartrate?: number;
  maxHeartrate?: number;
  minHeartrate?: number;
  averageCadenceSpm?: number;
  averagePowerWatts?: number;
  maxPowerWatts?: number;
  elevationGainMeters?: number;
  hrZoneSeconds?: number[];
  trimp?: number;
  aerobicDecouplingPct?: number;
  efficiencyFactor?: number; // meters per minute per bpm
  splits?: RunSplit[];
  mileSplits?: RunSplit[];
  laps?: HealthLap[];
}

function banisterWeight(sex: HeartRateProfile['sex']): number {
  return sex === 'female' ? 1.67 : 1.92;
}

/** Banister TRIMP for `minutes` at heart rate `bpm`. */
function trimpFor(minutes: number, bpm: number, profile: HeartRateProfile): number {
  const reserve = Math.max(1, profile.maxHr - profile.restingHr);
  const fraction = Math.min(1, Math.max(0, (bpm - profile.restingHr) / reserve));
  return minutes * fraction * 0.64 * Math.exp(banisterWeight(profile.sex) * fraction);
}

export function analyzeHealthWorkout(
  w: HealthWorkoutUpload,
  profile: HeartRateProfile
): WorkoutAnalysis {
  const startMs = Date.parse(w.startDate);
  const elapsedSeconds = Math.max(0, (Date.parse(w.endDate) - startMs) / 1000) || w.durationSeconds;
  const movingSeconds = isNum(w.durationSeconds) && w.durationSeconds > 0 ? w.durationSeconds : elapsedSeconds;
  const hr = sortedSeries(w.series?.heartRate);
  const power = sortedSeries(w.series?.power);
  const cadence = sortedSeries(w.series?.cadence);
  const altitude = sortedSeries(w.series?.altitude);
  const speed = sortedSeries(w.series?.speed);
  const dist = distanceSeries(w);
  const pauses = pausedIntervals(w);

  const distanceMeters =
    isNum(w.distanceMeters) && w.distanceMeters > 0
      ? w.distanceMeters
      : dist.length
        ? dist[dist.length - 1][1]
        : undefined;

  const averageHeartrate = w.stats?.heartRate?.avg ?? (hr.length ? meanOver(hr, 0, elapsedSeconds) : undefined);
  const maxHeartrate = w.stats?.heartRate?.max ?? (hr.length ? Math.max(...hr.map((p) => p[1])) : undefined);
  const minHeartrate = w.stats?.heartRate?.min ?? (hr.length ? Math.min(...hr.map((p) => p[1])) : undefined);

  let averageCadenceSpm: number | undefined;
  if (isNum(w.stats?.stepCount?.sum) && movingSeconds > 0 && isHealthRunActivity(w.activityType)) {
    averageCadenceSpm = (w.stats.stepCount.sum as number) / (movingSeconds / 60);
  } else if (cadence.length) {
    averageCadenceSpm = meanOver(cadence, 0, elapsedSeconds);
  } else if (isNum(w.stats?.cyclingCadence?.avg)) {
    averageCadenceSpm = w.stats?.cyclingCadence?.avg;
  }

  const averagePowerWatts =
    w.stats?.runningPower?.avg ?? w.stats?.cyclingPower?.avg ?? (power.length ? meanOver(power, 0, elapsedSeconds) : undefined);
  const maxPowerWatts =
    w.stats?.runningPower?.max ?? w.stats?.cyclingPower?.max ?? (power.length ? Math.max(...power.map((p) => p[1])) : undefined);

  const maxSpeedFromSeries = speed.length ? Math.max(...speed.map((p) => p[1])) : undefined;
  const maxSpeedMps = w.stats?.runningSpeed?.max ?? maxSpeedFromSeries;

  const elevationGainMeters = isNum(w.elevationAscendedMeters)
    ? w.elevationAscendedMeters
    : elevationGainFromAltitude(altitude);

  // Time in zones & TRIMP
  let hrZoneSeconds: number[] | undefined;
  let trimp: number | undefined;
  if (hr.length >= 2) {
    hrZoneSeconds = [0, 0, 0, 0, 0];
    trimp = 0;
    for (let i = 0; i < hr.length; i++) {
      const next = i + 1 < hr.length ? hr[i + 1][0] : Math.min(hr[i][0] + 5, elapsedSeconds);
      const dt = Math.max(0, Math.min(next - hr[i][0], MAX_SAMPLE_SPAN_SECONDS));
      if (dt <= 0) continue;
      if (pausedSecondsBetween(pauses, hr[i][0], hr[i][0] + dt) >= dt) continue;
      hrZoneSeconds[heartRateZone(hr[i][1], profile) - 1] += dt;
      trimp += trimpFor(dt / 60, hr[i][1], profile);
    }
    hrZoneSeconds = hrZoneSeconds.map((s) => round(s));
  } else if (isNum(averageHeartrate) && movingSeconds > 0) {
    trimp = trimpFor(movingSeconds / 60, averageHeartrate, profile);
  }

  // Aerobic decoupling (Pa:HR) over the moving portion, for steady workouts of 30+ minutes.
  let aerobicDecouplingPct: number | undefined;
  let efficiencyFactor: number | undefined;
  if (hr.length >= 10 && dist.length >= 10 && movingSeconds >= 30 * 60) {
    const totalEnd = Math.min(elapsedSeconds, dist[dist.length - 1][0]);
    const mid = totalEnd / 2;
    const half = (from: number, to: number) => {
      const d0 = interpolateAt(dist, from) ?? 0;
      const d1 = interpolateAt(dist, to) ?? 0;
      const moving = to - from - pausedSecondsBetween(pauses, from, to);
      const hrAvg = meanOver(hr, from, to);
      if (!hrAvg || moving <= 0 || d1 <= d0) return undefined;
      return ((d1 - d0) / (moving / 60)) / hrAvg;
    };
    const ef1 = half(0, mid);
    const ef2 = half(mid, totalEnd);
    if (ef1 && ef2) aerobicDecouplingPct = round(((ef1 - ef2) / ef1) * 100, 1);
    const whole = half(0, totalEnd);
    if (whole) efficiencyFactor = round(whole, 3);
  } else if (isNum(distanceMeters) && isNum(averageHeartrate) && averageHeartrate > 0 && movingSeconds > 0) {
    efficiencyFactor = round(distanceMeters / (movingSeconds / 60) / averageHeartrate, 3);
  }

  // Per-kilometer and per-mile splits
  const splitCtx = { dist, hr, altitude, pauses };
  const enoughForSplits = dist.length >= 2 && isNum(distanceMeters) && distanceMeters >= 500;
  const splits = enoughForSplits ? buildSplits(1000, splitCtx) : undefined;
  const mileSplits = enoughForSplits ? buildSplits(METERS_PER_MILE, splitCtx) : undefined;

  // Laps, segments, and activities of multi-activity workouts
  const laps = buildLaps(w, { hr, power, cadence, dist, altitude, pauses, elapsedSeconds });

  return {
    movingSeconds: round(movingSeconds),
    elapsedSeconds: round(elapsedSeconds),
    ...(distanceMeters !== undefined ? { distanceMeters: round(distanceMeters, 1) } : {}),
    ...(distanceMeters && movingSeconds > 0
      ? { averageSpeedMps: round(distanceMeters / movingSeconds, 3) }
      : {}),
    ...(isNum(maxSpeedMps) ? { maxSpeedMps: round(maxSpeedMps, 3) } : {}),
    ...(isNum(averageHeartrate) ? { averageHeartrate: round(averageHeartrate, 1) } : {}),
    ...(isNum(maxHeartrate) ? { maxHeartrate: round(maxHeartrate) } : {}),
    ...(isNum(minHeartrate) ? { minHeartrate: round(minHeartrate) } : {}),
    ...(isNum(averageCadenceSpm) ? { averageCadenceSpm: round(averageCadenceSpm, 1) } : {}),
    ...(isNum(averagePowerWatts) ? { averagePowerWatts: round(averagePowerWatts) } : {}),
    ...(isNum(maxPowerWatts) ? { maxPowerWatts: round(maxPowerWatts) } : {}),
    ...(isNum(elevationGainMeters) ? { elevationGainMeters: round(elevationGainMeters, 1) } : {}),
    ...(hrZoneSeconds ? { hrZoneSeconds } : {}),
    ...(isNum(trimp) ? { trimp: round(trimp, 1) } : {}),
    ...(aerobicDecouplingPct !== undefined ? { aerobicDecouplingPct } : {}),
    ...(efficiencyFactor !== undefined ? { efficiencyFactor } : {}),
    ...(splits ? { splits } : {}),
    ...(mileSplits ? { mileSplits } : {}),
    ...(laps.length ? { laps } : {}),
  };
}

const METERS_PER_MILE = 1609.344;

/** Splits every `unitMeters` of distance, with moving time (pauses removed), HR and elevation change. */
function buildSplits(
  unitMeters: number,
  ctx: { dist: HealthSeries; hr: HealthSeries; altitude: HealthSeries; pauses: Array<[number, number]> }
): RunSplit[] | undefined {
  const { dist, hr, altitude, pauses } = ctx;
  const splits: RunSplit[] = [];
  const total = dist[dist.length - 1][1];
  let prevT = dist[0][0];
  let prevD = 0;
  for (let n = 1; prevD < total - 1; n++) {
    const target = Math.min(n * unitMeters, total);
    const t = target >= total ? dist[dist.length - 1][0] : timeAtValue(dist, target);
    if (t === undefined) break;
    const segDist = target - prevD;
    if (segDist < 100 && target >= total) break; // ignore a tiny final fragment
    const moving = Math.max(1, t - prevT - pausedSecondsBetween(pauses, prevT, t));
    const avgHr = hr.length ? meanOver(hr, prevT, t) : undefined;
    const a0 = altitude.length ? interpolateAt(altitude, prevT) : undefined;
    const a1 = altitude.length ? interpolateAt(altitude, t) : undefined;
    const gain = elevationGainBetween(altitude, prevT, t);
    splits.push({
      splitNumber: n,
      distanceMeters: round(segDist, 1),
      elapsedSeconds: round(moving),
      averageSpeedMps: round(segDist / moving, 3),
      ...(a0 !== undefined && a1 !== undefined ? { elevationDiffMeters: round(a1 - a0, 1) } : {}),
      ...(gain !== undefined ? { elevationGainMeters: round(gain, 1) } : {}),
      ...(avgHr !== undefined ? { averageHeartrate: round(avgHr, 1) } : {}),
    });
    prevT = t;
    prevD = target;
  }
  return splits.length ? splits : undefined;
}

type TimeWindow = { from: number; to: number };

/**
 * Apple Watch logs a segment at every kilometer and at every mile, so a run carries two
 * overlapping segment series. Splits them apart (each series is back to back) and tags the
 * series with the shorter first segment `km`, the other `mi`, so clients can show the one in
 * the athlete's units. A single series, or anything other than two, passes through untagged.
 */
function splitSegmentSeries(ranged: TimeWindow[]): Array<TimeWindow & { unit?: HealthLap['unit'] }> {
  const series: TimeWindow[][] = [];
  for (const r of ranged) {
    let best: TimeWindow[] | undefined;
    let bestGap = Infinity;
    for (const s of series) {
      const gap = r.from - s[s.length - 1].to;
      if (gap >= -2 && Math.abs(gap) < bestGap) {
        best = s;
        bestGap = Math.abs(gap);
      }
    }
    if (best) best.push(r);
    else series.push([r]);
  }
  if (series.length !== 2) return ranged;
  const [km, mi] = series.toSorted((a, b) => a[0].to - b[0].to);
  return [...km.map((r) => ({ ...r, unit: 'km' as const })), ...mi.map((r) => ({ ...r, unit: 'mi' as const }))];
}

type LapWindow = TimeWindow & { kind: HealthLap['kind']; unit?: HealthLap['unit'] };

/**
 * Where the watch divided a workout, in seconds since it started: the steps of a custom workout,
 * else the athlete's button marks, else segments or laps.
 */
export function lapWindows(w: HealthWorkoutUpload, elapsedSeconds: number): LapWindow[] {
  const startMs = Date.parse(w.startDate);
  const toSec = (iso: string | undefined) =>
    iso && Number.isFinite(Date.parse(iso)) ? (Date.parse(iso) - startMs) / 1000 : undefined;
  const betweenInstants = (instants: number[], kind: HealthLap['kind']): LapWindow[] => {
    const bounds = [0, ...instants, elapsedSeconds];
    return bounds
      .slice(1)
      .map((to, i) => ({ kind, from: bounds[i], to }))
      .filter((window) => window.to - window.from >= 5);
  };

  const steps = (Array.isArray(w.activities) ? w.activities : [])
    .flatMap((a): LapWindow[] => {
      const from = toSec(a.start);
      const to = toSec(a.end) ?? (from !== undefined && isNum(a.durationSeconds) ? from + a.durationSeconds : undefined);
      return from !== undefined && to !== undefined && to > from ? [{ kind: 'activity', from, to }] : [];
    })
    .toSorted((a, b) => a.from - b.from)
    // The watch sometimes ends a step when the whole workout ends. The next step's start is right.
    .map((step, i, all) => ({ ...step, to: Math.min(step.to, all[i + 1]?.from ?? Infinity) }))
    .filter((step) => step.to > step.from);
  if (steps.length > 1) return steps;

  const events = Array.isArray(w.events) ? w.events : [];
  const instantsOf = (kind: string) =>
    events
      .filter((e) => e?.type === kind && !e.end)
      .map((e) => toSec(e.start))
      .filter((t): t is number => t !== undefined && t > 0 && t < elapsedSeconds)
      .toSorted((a, b) => a - b);

  const marks = instantsOf('marker');
  if (marks.length > 0) return betweenInstants(marks, 'lap');

  for (const kind of ['segment', 'lap'] as const) {
    const ranged = events
      .filter((e) => e?.type === kind)
      .map((e) => ({ from: toSec(e.start), to: toSec(e.end) }))
      .filter((r): r is TimeWindow => r.from !== undefined && r.to !== undefined && r.to > r.from)
      .toSorted((a, b) => a.from - b.from);
    if (ranged.length > 1) return splitSegmentSeries(ranged).map((window) => ({ kind, ...window }));
    // Laps recorded as instants: each lap runs from the previous marker to this one.
    const instants = instantsOf(kind);
    if (instants.length >= 1) return betweenInstants(instants, kind);
  }
  return [];
}

function buildLaps(
  w: HealthWorkoutUpload,
  ctx: {
    hr: HealthSeries;
    power: HealthSeries;
    cadence: HealthSeries;
    dist: HealthSeries;
    altitude: HealthSeries;
    pauses: Array<[number, number]>;
    elapsedSeconds: number;
  }
): HealthLap[] {
  const windows = lapWindows(w, ctx.elapsedSeconds);
  const nextIndex = new Map<HealthLap['unit'], number>();
  return windows.slice(0, 200).map((win) => {
    // Each unit series counts from 1 on its own.
    const index = (nextIndex.get(win.unit) ?? 0) + 1;
    nextIndex.set(win.unit, index);
    const moving = Math.max(0, win.to - win.from - pausedSecondsBetween(ctx.pauses, win.from, win.to));
    const d0 = ctx.dist.length ? interpolateAt(ctx.dist, win.from) : undefined;
    const d1 = ctx.dist.length ? interpolateAt(ctx.dist, win.to) : undefined;
    const distance = d0 !== undefined && d1 !== undefined ? d1 - d0 : undefined;
    const avgHr = ctx.hr.length ? meanOver(ctx.hr, win.from, win.to) : undefined;
    const maxHr = ctx.hr.length ? maxOver(ctx.hr, win.from, win.to) : undefined;
    const avgPower = ctx.power.length ? meanOver(ctx.power, win.from, win.to) : undefined;
    const avgCadence = ctx.cadence.length ? meanOver(ctx.cadence, win.from, win.to) : undefined;
    const gain = elevationGainBetween(ctx.altitude, win.from, win.to);
    return {
      index,
      kind: win.kind,
      ...(win.unit ? { unit: win.unit } : {}),
      startOffsetSeconds: round(win.from),
      durationSeconds: round(moving),
      ...(distance !== undefined && distance > 0 ? { distanceMeters: round(distance, 1) } : {}),
      ...(distance !== undefined && distance > 0 && moving > 0
        ? { averageSpeedMps: round(distance / moving, 3) }
        : {}),
      ...(avgHr !== undefined ? { averageHeartrate: round(avgHr, 1) } : {}),
      ...(maxHr !== undefined ? { maxHeartrate: round(maxHr) } : {}),
      ...(avgPower !== undefined ? { averagePowerWatts: round(avgPower) } : {}),
      ...(avgCadence !== undefined ? { averageCadenceSpm: round(avgCadence, 1) } : {}),
      ...(gain !== undefined ? { elevationGainMeters: round(gain, 1) } : {}),
    };
  });
}

// ---------------------------------------------------------------------------
// Projection into the shared run shape
// ---------------------------------------------------------------------------

function timeOfDayLabel(hour: number): string {
  if (hour >= 5 && hour < 12) return 'Morning';
  if (hour >= 12 && hour < 14) return 'Lunch';
  if (hour >= 14 && hour < 18) return 'Afternoon';
  if (hour >= 18 && hour < 22) return 'Evening';
  return 'Night';
}

export function healthWorkoutLocalTimestamp(w: HealthWorkoutUpload, fallbackTimezone?: string) {
  return getRunLocalTimestamp(w.startDate, w.timeZone || fallbackTimezone);
}

/** Turns a watch running workout (Apple Health or Garmin) into the shared run shape (plus `health` extras). */
export function healthWorkoutToRun(
  w: HealthWorkoutUpload,
  profile: HeartRateProfile,
  fallbackTimezone?: string,
  options?: { source?: HealthDataSource; name?: string }
): SyncedRun {
  const a = analyzeHealthWorkout(w, profile);
  const local = healthWorkoutLocalTimestamp(w, fallbackTimezone);
  const hour = Number(local.time.slice(0, 2));
  const fallbackName = `${Number.isFinite(hour) ? timeOfDayLabel(hour) : 'Morning'}${w.isIndoor ? ' Indoor' : ''} Run`;
  const name = options?.name?.trim() || w.adHocWorkout?.title || fallbackName;
  const health: HealthRunSummary = {
    activityType: w.activityType,
    ...(w.isIndoor !== undefined ? { isIndoor: w.isIndoor } : {}),
    ...(w.sourceName ? { sourceName: w.sourceName } : {}),
    ...(w.deviceName ? { deviceName: w.deviceName } : {}),
    ...(isNum(w.activeEnergyKcal) ? { activeEnergyKcal: round(w.activeEnergyKcal) } : {}),
    ...(isNum(w.effortScore) ? { effortScore: w.effortScore } : {}),
    ...(isNum(w.estimatedEffortScore) ? { estimatedEffortScore: round(w.estimatedEffortScore, 1) } : {}),
    ...(isNum(w.temperatureC) ? { temperatureC: round(w.temperatureC, 1) } : {}),
    ...(isNum(w.humidityPercent) ? { humidityPercent: round(w.humidityPercent) } : {}),
    ...(a.minHeartrate !== undefined ? { minHeartrate: a.minHeartrate } : {}),
    ...(isNum(w.heartRateRecoveryBpm) ? { heartRateRecoveryBpm: round(w.heartRateRecoveryBpm) } : {}),
    ...(a.averagePowerWatts !== undefined ? { averagePowerWatts: a.averagePowerWatts } : {}),
    ...(a.maxPowerWatts !== undefined ? { maxPowerWatts: a.maxPowerWatts } : {}),
    ...(isNum(w.stats?.strideLength?.avg)
      ? { averageStrideLengthMeters: round(w.stats.strideLength.avg as number, 2) }
      : {}),
    ...(isNum(w.stats?.verticalOscillation?.avg)
      ? { averageVerticalOscillationCm: round(w.stats.verticalOscillation.avg as number, 1) }
      : {}),
    ...(isNum(w.stats?.groundContactTime?.avg)
      ? { averageGroundContactTimeMs: round(w.stats.groundContactTime.avg as number) }
      : {}),
    ...(a.hrZoneSeconds ? { hrZoneSeconds: a.hrZoneSeconds } : {}),
    ...(a.aerobicDecouplingPct !== undefined ? { aerobicDecouplingPct: a.aerobicDecouplingPct } : {}),
    ...(a.trimp !== undefined ? { trimp: a.trimp } : {}),
    ...(a.laps?.length ? { laps: a.laps } : {}),
    hasSeries: Boolean(w.series && Object.values(w.series).some((s) => Array.isArray(s) && s.length > 0)),
  };

  return {
    id: w.id,
    name,
    sportType: 'Run',
    startDate: new Date(Date.parse(w.startDate)).toISOString(),
    ...(w.timeZone && local.dateTime ? { startDateLocal: `${local.dateTime}Z` } : {}),
    distanceMeters: a.distanceMeters ?? 0,
    movingTimeSeconds: a.movingSeconds,
    elapsedTimeSeconds: a.elapsedSeconds,
    totalElevationGainMeters: a.elevationGainMeters ?? 0,
    averageSpeedMps: a.averageSpeedMps ?? 0,
    ...(a.maxSpeedMps !== undefined ? { maxSpeedMps: a.maxSpeedMps } : {}),
    ...(a.averageHeartrate !== undefined ? { averageHeartrate: a.averageHeartrate } : {}),
    ...(a.maxHeartrate !== undefined ? { maxHeartrate: a.maxHeartrate } : {}),
    // Run cadence is stored per foot (half of steps per minute); tools double it to spm.
    ...(a.averageCadenceSpm !== undefined ? { averageCadence: round(a.averageCadenceSpm / 2, 1) } : {}),
    ...(isNum(w.effortScore) ? { perceivedExertion: w.effortScore } : {}),
    ...(a.splits ? { splits: a.splits } : {}),
    ...(a.mileSplits ? { mileSplits: a.mileSplits } : {}),
    source: options?.source ?? 'apple_health',
    health,
    ...(w.adHocWorkout ? { adHocWorkout: w.adHocWorkout } : {}),
  };
}

// ---------------------------------------------------------------------------
// Training load
// ---------------------------------------------------------------------------

export interface DailyLoad {
  date: string;
  trimp: number;
  atl: number; // 7-day acute load (EWMA)
  ctl: number; // 42-day chronic load (EWMA)
  form: number; // CTL - ATL entering the day
  acwr?: number; // 7-day mean / 28-day mean load
}

export function computeTrainingLoad(
  trimpByDate: Map<string, number>,
  startDate: string,
  endDate: string
): DailyLoad[] {
  const out: DailyLoad[] = [];
  if (startDate > endDate) return out;
  const atlAlpha = 1 - Math.exp(-1 / 7);
  const ctlAlpha = 1 - Math.exp(-1 / 42);
  let atl = 0;
  let ctl = 0;
  const history: number[] = [];
  let firstLoadIndex = -1;
  for (let date = startDate; date <= endDate; date = addDaysIso(date, 1)) {
    const load = trimpByDate.get(date) ?? 0;
    if (load > 0 && firstLoadIndex < 0) firstLoadIndex = history.length;
    const form = ctl - atl;
    atl += atlAlpha * (load - atl);
    ctl += ctlAlpha * (load - ctl);
    history.push(load);
    const last7 = history.slice(-7);
    const last28 = history.slice(-28);
    const mean7 = last7.reduce((a, b) => a + b, 0) / 7;
    const mean28 = last28.reduce((a, b) => a + b, 0) / 28;
    out.push({
      date,
      trimp: round(load, 1),
      atl: round(atl, 1),
      ctl: round(ctl, 1),
      form: round(form, 1),
      // Only once four weeks of recorded training exist; before that the ratio just reflects
      // when the data starts.
      ...(firstLoadIndex >= 0 && history.length - firstLoadIndex >= 28 && mean28 > 0
        ? { acwr: round(mean7 / mean28, 2) }
        : {}),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Daily recovery baselines
// ---------------------------------------------------------------------------

export interface MetricBaseline {
  mean: number;
  sd: number;
  n: number;
}

export interface DailyRecoveryEntry extends HealthDailyMetrics {
  baselines?: {
    restingHeartRate?: MetricBaseline;
    hrvSdnnMs?: MetricBaseline;
    asleepMinutes?: MetricBaseline;
    respiratoryRate?: MetricBaseline;
    wristTemperatureC?: MetricBaseline;
  };
  wristTemperatureDeltaC?: number;
  flags?: string[];
  readiness?: 'good' | 'fair' | 'low';
}

function baseline(values: number[]): MetricBaseline | undefined {
  if (values.length < 5) return undefined;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
  return { mean: round(mean, 1), sd: round(sd, 2), n: values.length };
}

/** Adds 28-day personal baselines (excluding the day itself) and recovery flags to each day. */
export function computeDailyRecovery(daily: HealthDailyMetrics[]): DailyRecoveryEntry[] {
  const sorted = daily.toSorted((a, b) => a.date.localeCompare(b.date));
  const byDate = new Map(sorted.map((d) => [d.date, d]));
  return sorted.map((day) => {
    const windowStart = addDaysIso(day.date, -28);
    const prior: HealthDailyMetrics[] = [];
    for (let d = windowStart; d < day.date; d = addDaysIso(d, 1)) {
      const entry = byDate.get(d);
      if (entry) prior.push(entry);
    }
    const pick = (get: (d: HealthDailyMetrics) => number | undefined) =>
      prior.map(get).filter(isNum);
    const baselines = {
      restingHeartRate: baseline(pick((d) => d.restingHeartRate)),
      hrvSdnnMs: baseline(pick((d) => d.hrvSdnnMs)),
      asleepMinutes: baseline(pick((d) => d.sleep?.asleepMinutes)),
      respiratoryRate: baseline(pick((d) => d.respiratoryRate)),
      wristTemperatureC: baseline(pick((d) => d.wristTemperatureC)),
    };
    const flags: string[] = [];
    const b = baselines;
    if (isNum(day.hrvSdnnMs) && b.hrvSdnnMs && day.hrvSdnnMs < b.hrvSdnnMs.mean - Math.max(b.hrvSdnnMs.sd, 0.1 * b.hrvSdnnMs.mean)) {
      flags.push('hrv_low');
    }
    if (isNum(day.restingHeartRate) && b.restingHeartRate && day.restingHeartRate > b.restingHeartRate.mean + Math.max(b.restingHeartRate.sd, 3)) {
      flags.push('resting_hr_high');
    }
    const asleep = day.sleep?.asleepMinutes;
    if (isNum(asleep) && (asleep < 360 || (b.asleepMinutes && asleep < b.asleepMinutes.mean - 60))) {
      flags.push('short_sleep');
    }
    if (isNum(day.respiratoryRate) && b.respiratoryRate && day.respiratoryRate > b.respiratoryRate.mean + Math.max(1, 1.5 * b.respiratoryRate.sd)) {
      flags.push('respiratory_rate_high');
    }
    let wristTemperatureDeltaC: number | undefined;
    if (isNum(day.wristTemperatureC) && b.wristTemperatureC) {
      wristTemperatureDeltaC = round(day.wristTemperatureC - b.wristTemperatureC.mean, 2);
      if (wristTemperatureDeltaC >= 0.5) flags.push('wrist_temp_high');
    }
    const hasRecoveryData =
      isNum(day.hrvSdnnMs) || isNum(day.restingHeartRate) || isNum(asleep) || isNum(day.respiratoryRate);
    const cleanBaselines = Object.fromEntries(
      Object.entries(baselines).filter(([, v]) => v !== undefined)
    ) as DailyRecoveryEntry['baselines'];
    return {
      ...day,
      ...(cleanBaselines && Object.keys(cleanBaselines).length ? { baselines: cleanBaselines } : {}),
      ...(wristTemperatureDeltaC !== undefined ? { wristTemperatureDeltaC } : {}),
      ...(flags.length ? { flags } : {}),
      ...(hasRecoveryData
        ? { readiness: flags.length === 0 ? 'good' : flags.length === 1 ? 'fair' : 'low' }
        : {}),
    } satisfies DailyRecoveryEntry;
  });
}

/** Downsamples a series to one point per `bucketSeconds` (bucket means), for coach context files. */
export function downsampleSeries(series: HealthSeries | undefined, bucketSeconds: number): HealthSeries {
  const sorted = sortedSeries(series);
  if (sorted.length === 0 || bucketSeconds <= 0) return sorted;
  const out: HealthSeries = [];
  let bucket = Math.floor(sorted[0][0] / bucketSeconds);
  let sum = 0;
  let count = 0;
  for (const [t, v] of sorted) {
    const b = Math.floor(t / bucketSeconds);
    if (b !== bucket && count > 0) {
      out.push([bucket * bucketSeconds, round(sum / count, 2)]);
      sum = 0;
      count = 0;
    }
    bucket = b;
    sum += v;
    count++;
  }
  if (count > 0) out.push([bucket * bucketSeconds, round(sum / count, 2)]);
  return out;
}
