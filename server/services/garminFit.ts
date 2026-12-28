/**
 * Reads the activity file a Garmin watch recorded (FIT, zipped by Garmin Connect): second-by-second
 * series and laps, which the Garmin Connect Personal API has no endpoint for.
 */
import zlib from 'node:zlib';
import FitParser, { type ParsedFit } from 'fit-file-parser';
import type {
  HealthCharacteristics,
  HealthSeries,
  HealthWorkoutEvent,
  HealthWorkoutUpload,
} from '../../shared/types.js';

const MAX_FIT_BYTES = 50 * 1024 * 1024;
/** Watches record every second. A year of runs is read at once, so longer ones are thinned out. */
const MAX_SERIES_POINTS = 2000;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const isFit = (bytes: Buffer) => bytes.length >= 14 && bytes.toString('latin1', 8, 12) === '.FIT';

/** The first FIT file in a ZIP archive, or null when there is none (a manual entry, a GPX upload). */
export function extractFitFile(bytes: Buffer): Buffer | null {
  if (isFit(bytes)) return bytes;
  // The central directory lists every file with its real size; local headers may leave the size out.
  const end = bytes.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  if (end < 0 || end + 22 > bytes.length) return null;
  const entries = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < entries; i++) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== 0x02014b50) return null;
    const method = bytes.readUInt16LE(at + 10);
    const compressedSize = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const headerAt = bytes.readUInt32LE(at + 42);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    if (!name.toLowerCase().endsWith('.fit')) continue;
    if (method !== 0 && method !== 8) continue;
    if (headerAt + 30 > bytes.length || bytes.readUInt32LE(headerAt) !== 0x04034b50) continue;
    const dataAt =
      headerAt + 30 + bytes.readUInt16LE(headerAt + 26) + bytes.readUInt16LE(headerAt + 28);
    if (dataAt + compressedSize > bytes.length) continue;
    const data = bytes.subarray(dataAt, dataAt + compressedSize);
    if (method === 0 && data.length > MAX_FIT_BYTES) continue;
    const file =
      method === 0 ? data : zlib.inflateRawSync(data, { maxOutputLength: MAX_FIT_BYTES });
    if (isFit(file)) return file;
  }
  return null;
}

export interface GarminActivityFile {
  series?: HealthWorkoutUpload['series'];
  events?: HealthWorkoutEvent[];
  /** Sex and height from the watch's user profile. */
  characteristics?: HealthCharacteristics;
}

/** Reads a downloaded activity file, or returns null when it holds no FIT recording. */
export async function readGarminActivityFile(
  bytes: Buffer,
  window: { startMs: number; elapsedSeconds: number }
): Promise<GarminActivityFile | null> {
  const file = extractFitFile(bytes);
  if (!file) return null;
  const fit = await new FitParser({ force: true, mode: 'list' }).parseAsync(Buffer.from(file));
  const series = extractFitSeries(fit.records ?? [], window);
  const events = extractFitLaps(fit.laps ?? [], window);
  const profile = fit.user_profile;
  const heightCm = isNum(profile?.height) ? Math.round(profile.height * 100) : undefined;
  const characteristics: HealthCharacteristics = {
    ...(profile?.gender === 'female' || profile?.gender === 'male'
      ? { biologicalSex: profile.gender }
      : {}),
    ...(heightCm !== undefined && heightCm > 80 && heightCm < 260 ? { heightCm } : {}),
  };
  return {
    ...(series ? { series } : {}),
    ...(events ? { events } : {}),
    ...(Object.keys(characteristics).length ? { characteristics } : {}),
  };
}

/**
 * Turns FIT records into time series. Deliberately ignores GPS coordinates (`position_lat`/
 * `position_long`) so routes never hit the server database.
 */
function extractFitSeries(
  records: NonNullable<ParsedFit['records']>,
  { startMs, elapsedSeconds }: { startMs: number; elapsedSeconds: number }
): HealthWorkoutUpload['series'] | undefined {
  // Run cadence counts one foot in FIT files, but some apps write both. Decide from the whole run:
  // doubling single samples would turn walking breaks into sprints.
  const cadences = records
    .map((r) => r.cadence)
    .filter((v): v is number => isNum(v) && v > 0)
    .toSorted((a, b) => a - b);
  const cadenceFactor = cadences[cadences.length >> 1] < 115 ? 2 : 1;

  const series = {
    heartRate: [] as HealthSeries,
    distance: [] as HealthSeries,
    speed: [] as HealthSeries,
    power: [] as HealthSeries,
    cadence: [] as HealthSeries,
    strideLength: [] as HealthSeries,
    verticalOscillation: [] as HealthSeries,
    groundContactTime: [] as HealthSeries,
    altitude: [] as HealthSeries,
  };
  // An activity trimmed on Garmin Connect keeps its original file, so skip what was cut off.
  let trimmedStart = false;
  let lastBefore: { at: number; distance: number } | undefined;
  const kept: Array<{ at: number; r: (typeof records)[number] }> = [];
  for (const r of records) {
    const at = (new Date(r.timestamp as Date | string).getTime() - startMs) / 1000;
    if (!Number.isFinite(at)) continue;
    if (at < -1) {
      trimmedStart = true;
      if (isNum(r.distance)) lastBefore = { at, distance: r.distance };
    } else if (elapsedSeconds <= 0 || at <= elapsedSeconds + 1) {
      kept.push({ at, r });
    }
  }
  const firstAtZero = kept.findIndex(({ at }) => at >= 0);
  if (trimmedStart && firstAtZero > 0) {
    const dropped = kept[firstAtZero - 1];
    if (isNum(dropped.r.distance)) lastBefore = { at: dropped.at, distance: dropped.r.distance };
    kept.splice(0, firstAtZero);
  }
  let distanceOffset = 0;
  if (trimmedStart) {
    const firstDist = kept.find(({ r }) => isNum(r.distance));
    if (firstDist && isNum(firstDist.r.distance)) {
      if (lastBefore && firstDist.at > 0 && firstDist.at > lastBefore.at) {
        distanceOffset =
          lastBefore.distance +
          ((firstDist.r.distance - lastBefore.distance) * (0 - lastBefore.at)) /
            (firstDist.at - lastBefore.at);
      } else {
        distanceOffset = firstDist.r.distance;
      }
    } else if (lastBefore) {
      distanceOffset = lastBefore.distance;
    }
  }
  const step = Math.ceil(kept.length / MAX_SERIES_POINTS);
  for (const [i, { at, r }] of kept.entries()) {
    if (i % step !== 0 && i !== kept.length - 1) continue;
    const t = Math.max(0, at);
    const add = (name: keyof typeof series, value: unknown, min: number, max: number, scale = 1) => {
      if (isNum(value) && value >= min && value <= max) series[name].push([t, round3(value * scale)]);
    };
    add('heartRate', r.heart_rate, 20, 260);
    if (isNum(r.distance) && r.distance >= distanceOffset) {
      series.distance.push([t, round3(r.distance - distanceOffset)]);
    }
    add('speed', r.enhanced_speed ?? r.speed, 0, 30);
    add('power', r.power, 0, 3000);
    if (isNum(r.cadence) && r.cadence > 0) {
      const cadence = r.cadence + (isNum(r.fractional_cadence) ? r.fractional_cadence : 0);
      add('cadence', cadence, 1, 254, cadenceFactor);
    }
    add('strideLength', r.step_length, 1, 5000, 1 / 1000); // mm -> m
    add('verticalOscillation', r.vertical_oscillation, 1, 1000, 1 / 10); // mm -> cm
    add('groundContactTime', r.stance_time, 1, 2000);
    add('altitude', r.enhanced_altitude ?? r.altitude, -500, 9000);
  }
  const filled = Object.entries(series).filter(([, points]) => points.length > 0);
  return filled.length ? Object.fromEntries(filled) : undefined;
}

function extractFitLaps(
  laps: NonNullable<ParsedFit['laps']>,
  { startMs, elapsedSeconds }: { startMs: number; elapsedSeconds: number }
): HealthWorkoutEvent[] | undefined {
  const endMs = startMs + elapsedSeconds * 1000;
  const events = laps.flatMap((lap): HealthWorkoutEvent[] => {
    const lapStart = lap.start_time ? new Date(lap.start_time).getTime() : NaN;
    const seconds = lap.total_elapsed_time ?? lap.total_timer_time;
    if (!Number.isFinite(lapStart) || !isNum(seconds) || seconds <= 0) return [];
    const from = Math.max(startMs, lapStart);
    const to = Math.min(endMs > startMs ? endMs : Infinity, lapStart + seconds * 1000);
    if (to <= from) return [];
    return [{ type: 'lap', start: new Date(from).toISOString(), end: new Date(to).toISOString() }];
  });
  return events.length > 1 ? events : undefined;
}
