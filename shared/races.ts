import { formatClock } from './format.js';

const METERS_PER_MILE = 1609.344;

/** The race model is fitted to 1500 m through the marathon; ultras are out of its range. */
const MIN_MODEL_METERS = 1500;
const MAX_MODEL_METERS = 42_500;

/** Faster than any 1500 m or longer has been run: the time was read in the wrong units. */
const MAX_RACE_SPEED_MPS = 7.5;

/** Meters in a race's free-text distance ("5K", "10 Mi", "Half Marathon"), if it names one. */
export function parseRaceDistanceMeters(distance: string): number | null {
  const s = distance.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (/^(half(marathon)?|hm|13\.1(mi(les?)?)?|21\.1k(m)?)$/.test(s)) return 21_097.5;
  if (/^((full)?marathon|full|fm|26\.2(mi(les?)?)?|42\.2k(m)?)$/.test(s)) return 42_195;
  if (s === 'mile') return METERS_PER_MILE;
  const m = s.match(/^(\d+(?:\.\d+)?)(m|meters?|km?|kilometers?|mi|miles?)$/);
  if (!m) return null;
  const value = Number(m[1]);
  if (!(value > 0)) return null;
  if (m[2].startsWith('mi')) return value * METERS_PER_MILE;
  return m[2].startsWith('k') ? value * 1000 : value;
}

/** Whether VDOT can predict (or be worked out from) a race of this distance. */
export function isVdotRaceDistance(meters: number | null): meters is number {
  return meters !== null && meters >= MIN_MODEL_METERS && meters <= MAX_MODEL_METERS;
}

/** Seconds in a clock time: "22:31", "1:40:05". */
export function parseClockSeconds(raw: string): number | null {
  const m = raw.trim().match(/^(?:(\d{1,3}):)?(\d{1,3}):([0-5]\d)(?:\.\d+)?$/);
  if (!m) return null;
  const [hours, minutes, seconds] = [Number(m[1] ?? 0), Number(m[2]), Number(m[3])];
  if (m[1] !== undefined && minutes > 59) return null;
  const total = hours * 3600 + minutes * 60 + seconds;
  return total > 0 ? total : null;
}

export type FinishTimeResult = { ok: true; finishTime: string } | { ok: false; error: string };

/** Checks a finish time and writes it one way ("3:29:41"). */
export function parseFinishTime(raw: string, distance: string): FinishTimeResult {
  const seconds = parseClockSeconds(raw);
  if (seconds === null) {
    return { ok: false, error: 'Enter the finish time as h:mm:ss or mm:ss, like 1:40:05 or 22:31.' };
  }
  const meters = parseRaceDistanceMeters(distance);
  if (meters !== null && meters / seconds > MAX_RACE_SPEED_MPS) {
    return {
      ok: false,
      error: `${formatClock(seconds)} is too fast for ${distance.trim()}. Enter hours, minutes and seconds, like 1:40:05.`,
    };
  }
  return { ok: true, finishTime: formatClock(seconds) };
}
