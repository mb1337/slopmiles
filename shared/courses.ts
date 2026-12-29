import type {
  CourseSplit,
  GeoPoint,
  MeasuredCourse,
  PlannedWorkout,
  UnitPreference,
  WorkoutCourse,
  WorkoutType,
} from './types.js';
import { formatStepGoal } from './workoutStructure.js';

export const MAX_COURSE_NAME_LENGTH = 60;
export const MAX_COURSE_NOTES_LENGTH = 500;
export const MAX_COURSE_SPLITS = 60;
export const MIN_COURSE_METERS = 100;
export const MAX_COURSE_METERS = 50_000;
/** Marks closer than this can't be told apart by GPS. */
export const MIN_SPLIT_GAP_METERS = 50;
/** A course that ends this close to its start is a loop, and can be run lap after lap. */
export const LOOP_GAP_METERS = 25;
export const TRACK_METERS = 400;
/** The start and 200 m lines of a standard track are about 112 m apart, corner to corner. */
const TRACK_LINE_GAP_METERS = { min: 95, max: 130 };
/** GPS can put both ends of a stretch this much too far apart in all. */
const GPS_SLACK_METERS = 30;
/** How far a rep may be from the distance between two marks, for rounding: a mile is 1609 m. */
const MARK_TOLERANCE_METERS = 5;

/** Straight-line meters between two points. */
export function pointGapMeters(a: GeoPoint, b: GeoPoint): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.latitude - a.latitude) * rad) / 2) ** 2 +
    Math.cos(a.latitude * rad) *
      Math.cos(b.latitude * rad) *
      Math.sin(((b.longitude - a.longitude) * rad) / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const isLoopCourse = (course: Pick<MeasuredCourse, 'start' | 'end'>): boolean =>
  pointGapMeters(course.start, course.end) <= LOOP_GAP_METERS;

type CourseShape = { distanceMeters: number; loop: boolean; splits: ReadonlyArray<{ meters: number }> };

/**
 * Whether a step of this length can start and end at marks of the course (its start, end and
 * splits). A loop goes on for more laps; any other course turns around at its ends.
 *
 * Mirrored in server/workspaceTools/validate.mjs and ios/SlopMilesRun/Course.swift.
 */
export function isCourseDistance({ distanceMeters: length, loop, splits }: CourseShape, meters: number): boolean {
  const marks = [0, ...splits.map((split) => split.meters), length];
  // Unrolled, a loop's marks come back every lap, and a there-and-back's every two lengths, mirrored.
  const period = loop ? length : 2 * length;
  const unrolled = loop ? marks : marks.flatMap((mark) => [mark, -mark]);
  return unrolled.some((from) =>
    unrolled.some((to) => {
      const past = (((meters - (to - from)) % period) + period) % period;
      return Math.min(past, period - past) <= MARK_TOLERANCE_METERS;
    })
  );
}

export const courseShape = (course: WorkoutCourse): CourseShape => ({
  distanceMeters: course.distanceMeters,
  loop: isLoopCourse(course),
  splits: course.splits,
});

/** What a planned workout keeps of its course, so it still works if the course is deleted. */
export const toWorkoutCourse = ({ id, name, distanceMeters, start, end, splits }: WorkoutCourse): WorkoutCourse => ({
  id,
  name,
  distanceMeters,
  start,
  end,
  splits,
});

type Place = Pick<PlannedWorkout, 'treadmill' | 'track' | 'course'>;

/** "Treadmill", "Track" or the course's name. Empty for a run anywhere else. */
export const workoutPlaceLabel = (workout: Place): string =>
  workout.treadmill ? 'Treadmill' : workout.track ? 'Track' : (workout.course?.name ?? '');

/** The same place for both, so moving a run between two courses counts as a change. */
export const samePlace = (a: Place, b: Place): boolean =>
  Boolean(a.treadmill) === Boolean(b.treadmill) &&
  Boolean(a.track) === Boolean(b.track) &&
  (a.course?.id ?? '') === (b.course?.id ?? '');

/**
 * Whether a step can go by distance. GPS alone isn't exact enough to pace a rep, so only a track or
 * a measured course allows it, and there it has to end at a mark. A race is as long as it is.
 */
export function allowsStepMeters(
  { workoutType, track, course }: Pick<PlannedWorkout, 'track' | 'course'> & { workoutType: WorkoutType },
  meters: number,
  kind: 'warmup' | 'work' | 'recovery' | 'cooldown'
): boolean {
  if (track) return true;
  if (course && isCourseDistance(courseShape(course), meters)) return true;
  return workoutType === 'race' && kind === 'work';
}

/** A course measured in miles reads as "0.75 mi", not "1207 m". */
function formatCourseLength(meters: number, units: UnitPreference): string {
  const miles = Math.round(meters / 16.09344) / 100;
  if (units === 'mi' && Math.abs(miles * 1609.344 - meters) <= 1) return `${miles} mi`;
  return formatStepGoal({ distanceMeters: Math.round(meters) }, units);
}

/** "1 mi loop · 3 splits" or "400 m track" */
export function describeCourse(course: WorkoutCourse & { track?: true }, units: UnitPreference): string {
  if (course.track) return `${TRACK_METERS} m track`;
  const shape = isLoopCourse(course) ? 'loop' : 'one way';
  const marks = course.splits.length;
  return `${formatCourseLength(course.distanceMeters, units)} ${shape}${
    marks ? ` · ${marks} ${marks === 1 ? 'split' : 'splits'}` : ''
  }`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const inRange = (value: unknown, limit: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit;

function parsePoint(raw: unknown): GeoPoint | null {
  if (!isRecord(raw) || !inRange(raw.latitude, 90) || !inRange(raw.longitude, 180)) return null;
  // Seven decimals are about a centimeter.
  const round = (value: number) => Math.round(value * 1e7) / 1e7;
  return { latitude: round(raw.latitude), longitude: round(raw.longitude) };
}

/** Reads coordinates pasted from a map: "41.88032, -87.62345" or "41.88032° N, 87.62345° W". */
export function parseCoordinates(text: string): GeoPoint | null {
  const match =
    /^\s*\(?\s*([+-]?\d{1,2}(?:\.\d+)?)\s*°?\s*([NS])?\s*[,\s]\s*([+-]?\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])?\s*\)?\s*$/i.exec(
      text
    );
  if (!match) return null;
  const [, latRaw, latHem, lonRaw, lonHem] = match;
  if ((latHem && /^[+-]/.test(latRaw)) || (lonHem && /^[+-]/.test(lonRaw))) return null;
  const latitude = Number(latRaw) * (latHem?.toUpperCase() === 'S' ? -1 : 1);
  const longitude = Number(lonRaw) * (lonHem?.toUpperCase() === 'W' ? -1 : 1);
  return parsePoint({ latitude, longitude });
}

export const formatCoordinates = ({ latitude, longitude }: GeoPoint): string =>
  `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;

/** What to tell the athlete when a track's lines are too close or far apart for a 400 m track. */
export function trackLineWarning(start: GeoPoint, half: GeoPoint): string | null {
  const gap = pointGapMeters(start, half);
  if (gap >= TRACK_LINE_GAP_METERS.min && gap <= TRACK_LINE_GAP_METERS.max) return null;
  return `These lines are ${Math.round(gap)} m apart. On a 400 m track it's about 112 m, so check both points.`;
}

export type CourseFields = Pick<MeasuredCourse, 'name' | 'track' | 'distanceMeters' | 'start' | 'end' | 'splits' | 'notes'>;

/** Reads and checks a course from an API body. */
export function parseCourseFields(
  body: Record<string, unknown>
): { ok: true; course: CourseFields } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  const name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
  if (!name) return fail(`Give the ${body.track === true ? 'track' : 'course'} a name.`);
  if (name.length > MAX_COURSE_NAME_LENGTH) {
    return fail(`Keep the name under ${MAX_COURSE_NAME_LENGTH + 1} characters.`);
  }
  const notes = typeof body.notes === 'string' ? body.notes.trim() : '';
  if (notes.length > MAX_COURSE_NOTES_LENGTH) {
    return fail(`Keep the notes under ${MAX_COURSE_NOTES_LENGTH + 1} characters.`);
  }
  const track = body.track === true;
  const distanceMeters = track ? TRACK_METERS : body.distanceMeters;
  if (
    typeof distanceMeters !== 'number' ||
    !(distanceMeters >= MIN_COURSE_METERS && distanceMeters <= MAX_COURSE_METERS)
  ) {
    return fail(`The measured distance must be from ${MIN_COURSE_METERS} m to ${MAX_COURSE_METERS / 1000} km.`);
  }
  const start = parsePoint(body.start);
  if (!start) return fail(track ? 'Set the start line.' : 'Set the start point.');
  const end = track ? start : parsePoint(body.end);
  if (!end) return fail('Set the end point.');

  let rawSplits = body.splits ?? [];
  if (track) {
    const half = Array.isArray(rawSplits) && rawSplits.length === 1 ? parsePoint(rawSplits[0]) : null;
    if (!half) return fail('Set the 200 m line.');
    if (pointGapMeters(start, half) < MIN_SPLIT_GAP_METERS) {
      return fail('The start line and the 200 m line are in the same place. They are on opposite sides of the track.');
    }
    rawSplits = [{ meters: TRACK_METERS / 2, ...half }];
  }
  if (!Array.isArray(rawSplits) || rawSplits.length > MAX_COURSE_SPLITS) {
    return fail(`A course can have up to ${MAX_COURSE_SPLITS} splits.`);
  }
  const splits: CourseSplit[] = [];
  for (const raw of rawSplits as unknown[]) {
    const point = parsePoint(raw);
    const meters = isRecord(raw) ? raw.meters : undefined;
    if (!point || typeof meters !== 'number' || !Number.isFinite(meters)) {
      return fail('Every split needs its distance from the start and a point.');
    }
    splits.push({ meters: Math.round(meters * 10) / 10, ...point });
  }
  splits.sort((a, b) => a.meters - b.meters);

  const length = Math.round(distanceMeters * 10) / 10;
  const marks = [{ meters: 0, ...start }, ...splits, { meters: length, ...end }];
  for (const [i, mark] of marks.slice(1).entries()) {
    const from = marks[i];
    if (mark.meters - from.meters < MIN_SPLIT_GAP_METERS) {
      return fail(`Splits must be between the start and end, at least ${MIN_SPLIT_GAP_METERS} m apart.`);
    }
  }
  // No path is shorter than a straight line, so this catches a wrong point or distance.
  for (const [i, a] of marks.entries()) {
    for (const b of marks.slice(i + 1)) {
      const gap = pointGapMeters(a, b);
      if (gap > b.meters - a.meters + GPS_SLACK_METERS) {
        const label = (meters: number) => (meters === 0 ? 'start' : meters === length ? 'end' : `${meters} m split`);
        return fail(
          `The ${label(a.meters)} and ${label(b.meters)} are ${Math.round(gap)} m apart in a straight line, more than the ${Math.round(b.meters - a.meters)} m measured between them. Check the points and distances.`
        );
      }
    }
  }
  return {
    ok: true,
    course: { name, ...(track && { track }), distanceMeters: length, start, end, splits, ...(notes && { notes }) },
  };
}
