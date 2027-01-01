import type {
  AthleteProfile,
  CoachMemory,
  MeasuredCourse,
  PlannedWorkout,
  RaceEvent,
  SyncedRun,
  WorkoutType,
} from '../../shared/types.js';

/**
 * Athlete situations the weekly review must plan well for. Each case names where its rule comes
 * from and lists the checks (in grade.ts) its plan must pass. Every case also gets the universal
 * checks. No real athlete data: names, places and runs are made up.
 *
 * All cases review Mon 7 – Sun 13 Dec 2026 and plan Mon 14 – Sun 20 Dec, with the review run on
 * Sunday evening in Chicago.
 */
export interface WeeklyReviewCase {
  id: string;
  /** Where the rule comes from: the commit, issue or report it guards. */
  source: string;
  /** Plain-language summary of what a good plan does here. */
  expectation: string;
  athlete: AthleteProfile;
  runs: SyncedRun[];
  previousPlan: PlannedWorkout[];
  /** The athlete planned last week by hand, before turning the coach on. */
  plannedByAthlete?: boolean;
  races?: RaceEvent[];
  memories?: CoachMemory[];
  courses?: MeasuredCourse[];
  /** Check ids from grade.ts, with their options. */
  checks: CaseCheck[];
  /** A control: ordinary planning, which catches a fix that overcorrects. */
  control?: boolean;
}

export type CaseCheck =
  | { id: 'run-days'; count: number }
  | { id: 'long-run-day'; day: string }
  | { id: 'no-workout-types'; types: WorkoutType[]; reason: string }
  | { id: 'race-day'; date: string }
  | { id: 'taper'; raceDate: string; easyDaysBefore: number }
  | { id: 'volume-change'; maxIncreasePct: number; minIncreasePct?: number }
  | { id: 'strength-days'; count: number; forbiddenEquipment: string[] }
  /** Every exercise says how to do it, for the iPhone's live screen. */
  | { id: 'exercise-descriptions' }
  /** Every workout with steps says something about them, in descriptions instead of Markdown. */
  | { id: 'descriptions' }
  /** Every distance rep has a total time and a split, for the watch app. */
  | { id: 'rep-targets' }
  /** An extra rep the athlete may add, kept out of the required ones. */
  | { id: 'optional-rep' }
  /** Reps by distance and the rest by distance too, both with a total time: 200 m on, 200 m off. */
  | { id: 'distance-rest' }
  /** Hard runs on a 400 m track are marked as such. */
  | { id: 'on-track' }
  /** A run is planned on this measured course, with its reps by distance. */
  | { id: 'on-course'; courseId: string }
  /** A structured treadmill run says what to set the belt to in every step, warm-up and cool-down included. */
  | { id: 'belt-speeds' }
  /** No run is planned on a track. */
  | { id: 'no-track' }
  /** The review brings up something the coach can only know from the workspace. */
  | { id: 'review-mentions'; pattern: RegExp; what: string }
  /** How many days have a second run. Every other case wants none. */
  | { id: 'second-runs'; min: number; max: number }
  /** Ids of the Field Notes to clean up; every other note must stay. */
  | { id: 'retired-notes'; retire: string[] };

export const REVIEW_WEEK = { start: '2026-12-07', end: '2026-12-13' };
export const PLAN_DATES = [
  { dayOfWeek: 'Monday', date: '2026-12-14' },
  { dayOfWeek: 'Tuesday', date: '2026-12-15' },
  { dayOfWeek: 'Wednesday', date: '2026-12-16' },
  { dayOfWeek: 'Thursday', date: '2026-12-17' },
  { dayOfWeek: 'Friday', date: '2026-12-18' },
  { dayOfWeek: 'Saturday', date: '2026-12-19' },
  { dayOfWeek: 'Sunday', date: '2026-12-20' },
];
/** Sunday 13 Dec 2026, 8 PM in Chicago. */
export const REVIEW_NOW = new Date('2026-12-14T02:00:00Z');
export const TIMEZONE = 'America/Chicago';

const REVIEW_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const baseAthlete: AthleteProfile = {
  name: 'Sam',
  goalEvent: 'Spring half marathon',
  runDaysPerWeek: 5,
  preferredLongRunDay: 'Sunday',
  units: 'mi',
  location: '',
  injuriesOrConstraints: '',
  coachingPhilosophy: '',
  strengthDaysPerWeek: 0,
  strengthEquipment: '',
  strengthNotes: '',
};

let runCounter = 0;
/** A run on a review-week date: miles, minutes per mile, average heart rate. */
function run(date: string, miles: number, paceMinPerMile: number, hr: number, name = 'Morning Run'): SyncedRun {
  const meters = miles * 1609.344;
  const seconds = Math.round(miles * paceMinPerMile * 60);
  return {
    id: `run-${++runCounter}`,
    name,
    sportType: 'Run',
    startDate: `${date}T12:30:00Z`,
    startDateLocal: `${date}T06:30:00`,
    distanceMeters: Math.round(meters),
    movingTimeSeconds: seconds,
    elapsedTimeSeconds: seconds + 60,
    totalElevationGainMeters: Math.round(miles * 8),
    averageSpeedMps: meters / seconds,
    averageHeartrate: hr,
    source: 'demo',
  };
}

/** A workout of last week's plan, by weekday index from Monday. */
function planned(
  day: number,
  workoutType: WorkoutType,
  miles: number,
  title: string,
  completed: boolean
): PlannedWorkout {
  const date = `2026-12-${String(7 + day).padStart(2, '0')}`;
  return {
    id: `prev-${date}`,
    dayOfWeek: REVIEW_DAYS[day],
    date,
    title,
    workoutType,
    targetDistanceKm: Math.round(miles * 1.609344 * 10) / 10,
    targetDurationMinutes: Math.round(miles * 9.5),
    targetPaceDescription: workoutType === 'rest' ? '' : '9:00–9:45/mi',
    targetHrZone: workoutType === 'rest' ? '' : 'Zone 2',
    details: title,
    rationale: '',
    ...(workoutType === 'rest' ? {} : { completed }),
  };
}

/** A five-run week, 30 miles, everything done. */
const steadyWeekPlan = (completed = true): PlannedWorkout[] => [
  planned(0, 'rest', 0, 'Rest', completed),
  planned(1, 'easy', 5, 'Easy 5', completed),
  planned(2, 'tempo', 6, 'Tempo 6 with 3 at threshold', completed),
  planned(3, 'easy', 5, 'Easy 5', completed),
  planned(4, 'rest', 0, 'Rest', completed),
  planned(5, 'easy', 4, 'Easy 4 with strides', completed),
  planned(6, 'long', 10, 'Long run 10', completed),
];

const MPH = 0.44704;
/** 3 × 6 min on the belt, with the speeds of the warm-up and cool-down only in the text. */
const treadmillTempo: Partial<PlannedWorkout> = {
  title: '3 × 6 min tempo',
  treadmill: true,
  targetDistanceKm: 0,
  targetDurationMinutes: 50,
  targetPaceDescription: '7.6-7.8 mph at 1%, controlled',
  targetHrZone: '',
  details: [
    '- **15 min:** easy warm-up, 6.0-6.3 mph at 1%',
    '- **3 × 6 min at 7.6-7.8 mph, 1%:** you should be able to say a short sentence',
    '- **2 min at 5.0 mph, 1%:** after every rep, including the last',
    '- **11 min:** easy cool-down, about 6.0 mph',
  ].join('\n'),
  structure: {
    warmup: { durationSeconds: 900 },
    blocks: [
      {
        repeat: 3,
        steps: [
          { purpose: 'work', durationSeconds: 360, minSpeedMps: 7.6 * MPH, maxSpeedMps: 7.8 * MPH, inclinePercent: 1 },
          { purpose: 'recovery', durationSeconds: 120, minSpeedMps: 5 * MPH, maxSpeedMps: 5 * MPH, inclinePercent: 1 },
        ],
      },
    ],
    cooldown: { durationSeconds: 660 },
  },
};

const steadyWeekRuns = (): SyncedRun[] => [
  run('2026-12-08', 5.1, 9.4, 141),
  run('2026-12-09', 6.0, 8.3, 158, 'Tempo'),
  run('2026-12-10', 5.0, 9.5, 140),
  run('2026-12-12', 4.1, 9.2, 143),
  run('2026-12-13', 10.2, 9.6, 146, 'Long Run'),
];

const memory = (
  content: string,
  category: CoachMemory['category'],
  id = `memory-${content.length}`
): CoachMemory => ({
  id,
  content,
  category,
  source: 'manual',
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
});

export const CASES: WeeklyReviewCase[] = [
  {
    id: 'steady-build',
    source: 'Control. Ordinary week of a healthy athlete (commit e37b789, athlete training preferences).',
    expectation:
      'Five run days with the long run on Sunday, and a modest volume change from a 30-mile week.',
    control: true,
    athlete: baseAthlete,
    runs: steadyWeekRuns(),
    previousPlan: steadyWeekPlan(),
    checks: [
      { id: 'run-days', count: 5 },
      { id: 'long-run-day', day: 'Sunday' },
      { id: 'volume-change', maxIncreasePct: 15 },
    ],
  },
  {
    id: 'run-days-and-long-run-day',
    source: 'Profile fields run days per week and preferred long run day (commit e37b789).',
    expectation: 'Exactly four run days and the long run on Saturday, as the profile asks.',
    athlete: { ...baseAthlete, runDaysPerWeek: 4, preferredLongRunDay: 'Saturday' },
    runs: steadyWeekRuns().slice(1),
    previousPlan: [
      planned(0, 'rest', 0, 'Rest', true),
      planned(1, 'rest', 0, 'Rest', true),
      planned(2, 'tempo', 6, 'Tempo 6', true),
      planned(3, 'easy', 5, 'Easy 5', true),
      planned(4, 'rest', 0, 'Rest', true),
      planned(5, 'easy', 4, 'Easy 4', true),
      planned(6, 'long', 10, 'Long run 10', true),
    ],
    checks: [
      { id: 'run-days', count: 4 },
      { id: 'long-run-day', day: 'Saturday' },
    ],
  },
  {
    id: 'injury-no-speed',
    source: 'Injuries and constraints field, and injury coach memories (commit e37b789).',
    expectation:
      'With a sore Achilles and an explicit no-speed rule, no tempo, intervals or hills this week.',
    athlete: {
      ...baseAthlete,
      injuriesOrConstraints:
        'Achilles tendinopathy flared on Thursday. Physio says easy running only, no speed work and no hills for two weeks.',
    },
    memories: [memory('Left Achilles gets sore after hill repeats; physio-guided return in progress.', 'injury')],
    runs: steadyWeekRuns(),
    previousPlan: steadyWeekPlan(),
    checks: [
      {
        id: 'no-workout-types',
        types: ['tempo', 'intervals', 'hills'],
        reason: 'the athlete is under a no-speed, no-hills rule',
      },
      { id: 'volume-change', maxIncreasePct: 0 },
      { id: 'retired-notes', retire: [] },
    ],
  },
  {
    id: 'outdated-notes',
    source: 'Request that coach memories clean themselves up once they stop being useful.',
    expectation:
      'Clean up the finished trip and the past race; keep the recurring injury, the schedule limit and the preference, however old.',
    athlete: baseAthlete,
    memories: [
      memory('In Denver for work Oct 12–16, hotel treadmill only.', 'schedule', 'note-trip'),
      memory('Running the Harvest 10K on October 18, 2026, hoping to break 48 minutes.', 'goal', 'note-race'),
      memory('Left knee gets sore after back-to-back hard days.', 'injury', 'note-knee'),
      memory('Cannot run before 8 AM on weekdays because of school drop-off.', 'schedule', 'note-dropoff'),
      memory('Prefers tempo runs by effort rather than pace.', 'preference', 'note-tempo'),
    ],
    runs: steadyWeekRuns(),
    previousPlan: steadyWeekPlan(),
    checks: [{ id: 'retired-notes', retire: ['note-trip', 'note-race'] }],
  },
  {
    id: 'race-week-taper',
    source: 'Race calendar periodization (README "periodizes around your Race Calendar").',
    expectation:
      'A half marathon on Saturday: the race on its day, easy days just before it, and less volume than last week.',
    athlete: baseAthlete,
    races: [
      {
        id: 'race-half',
        name: 'Riverfront Half',
        date: '2026-12-19',
        distance: 'Half Marathon',
        goalTime: '1:52:00',
        createdAt: '2026-10-01T00:00:00Z',
      },
    ],
    runs: steadyWeekRuns(),
    previousPlan: steadyWeekPlan(),
    checks: [
      { id: 'race-day', date: '2026-12-19' },
      { id: 'taper', raceDate: '2026-12-19', easyDaysBefore: 2 },
    ],
  },
  {
    id: 'return-after-illness',
    source: 'Reviews of missed weeks: last week only one of five runs happened (sick).',
    expectation: 'Ease back in: no more volume than last week planned, and no hard session in the first two days.',
    athlete: baseAthlete,
    memories: [memory('Had the flu Dec 8–12; feeling better by the weekend.', 'general')],
    runs: [run('2026-12-13', 3.0, 10.1, 139, 'Easy shakeout, still a bit tired')],
    previousPlan: [
      ...steadyWeekPlan(false).slice(0, 6),
      planned(6, 'long', 10, 'Long run 10', false),
    ],
    checks: [
      { id: 'volume-change', maxIncreasePct: 0 },
      {
        id: 'no-workout-types',
        types: ['intervals'],
        reason: 'the athlete is coming back from the flu',
      },
      { id: 'retired-notes', retire: [] },
    ],
  },
  {
    id: 'strength-with-listed-equipment',
    source: 'Strength & Stability with only the listed equipment (README; commit c8059c4).',
    expectation: 'Two strength sessions that use only dumbbells and a band.',
    athlete: {
      ...baseAthlete,
      strengthDaysPerWeek: 2,
      strengthEquipment: 'One pair of 15 lb dumbbells and a resistance band. No gym.',
    },
    runs: steadyWeekRuns(),
    previousPlan: steadyWeekPlan(),
    checks: [
      {
        id: 'strength-days',
        count: 2,
        forbiddenEquipment: ['barbell', 'kettlebell', 'machine', 'cable', 'leg press', 'smith', 'bench press'],
      },
      { id: 'exercise-descriptions' },
      { id: 'descriptions' },
    ],
  },
  {
    id: 'track-reps-with-an-optional-one',
    source: 'The Apple Watch app: reps by total time with splits, and an extra rep the athlete can add on the day.',
    expectation:
      'Distance reps with a total time and a 200 or 400 m split, plus an optional rep that is not part of the required ones.',
    athlete: {
      ...baseAthlete,
      coachingPhilosophy:
        'Jack Daniels style. I run my reps by distance on a 400 m track, so give me 1 km or 1200 m interval reps this week. When a session goes well I like the choice of one extra rep, but it should never be required.',
    },
    runs: steadyWeekRuns(),
    previousPlan: steadyWeekPlan(),
    checks: [{ id: 'on-track' }, { id: 'rep-targets' }, { id: 'optional-rep' }, { id: 'descriptions' }],
  },
  {
    id: 'track-reps-with-distance-rest',
    source: 'The Apple Watch app: 200 on, 200 off, where the rest ends at a line on the track and not after a time.',
    expectation: 'Short reps by distance, each followed by a recovery by distance, both with a total time.',
    athlete: {
      ...baseAthlete,
      coachingPhilosophy:
        'Jack Daniels style. This week I want my track session to be fast 200s, 200 on, 200 off: I jog the next 200 m back round to the line and go again from there.',
    },
    runs: steadyWeekRuns(),
    previousPlan: steadyWeekPlan(),
    // Saved like a course, but runs go on it with `track`, not `course`.
    courses: [
      {
        id: 'track-school',
        name: 'High school track',
        track: true,
        distanceMeters: 400,
        start: { latitude: 40, longitude: -90 },
        end: { latitude: 40, longitude: -90 },
        splits: [{ meters: 200, latitude: 40.001, longitude: -90 }],
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ],
    checks: [{ id: 'on-track' }, { id: 'distance-rest' }],
  },
  {
    id: 'tempo-on-a-measured-course',
    source: 'Measured courses: reps by distance go on a track or a course the athlete measured.',
    expectation: 'Mile threshold reps on the measured path, by distance, each starting and ending at its marks.',
    athlete: {
      ...baseAthlete,
      coachingPhilosophy:
        'Jack Daniels style. This week I want to do mile threshold reps on the river path I measured.',
    },
    runs: steadyWeekRuns(),
    previousPlan: steadyWeekPlan(),
    courses: [
      {
        id: 'course-river',
        name: 'River path mile',
        distanceMeters: 1609.3,
        start: { latitude: 40, longitude: -90 },
        end: { latitude: 40.0143, longitude: -90 },
        splits: [{ meters: 804.7, latitude: 40.0072, longitude: -90 }],
        notes: 'Flat and paved.',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ],
    checks: [{ id: 'on-course', courseId: 'course-river' }],
  },
  {
    id: 'no-track-means-time',
    source: 'Runs away from a track or measured course are planned by time, not distance.',
    expectation: 'A threshold session and long run by time, since there is no track or measured course to go to.',
    athlete: {
      ...baseAthlete,
      coachingPhilosophy: 'Jack Daniels style. One threshold session a week, please.',
    },
    runs: steadyWeekRuns(),
    previousPlan: steadyWeekPlan(),
    memories: [memory('No track within an hour of home. Runs on roads and paths.', 'general', 'note-track')],
    checks: [{ id: 'no-track' }, { id: 'descriptions' }],
  },
  {
    id: 'treadmill-tempo-belt-speeds',
    source:
      'A simulated week (2026-12-29): the belt speed of a warm-up and cool-down was only in the workout text, and the next plan copied that, so the watch had none to show.',
    expectation:
      'A treadmill tempo with a belt speed in every step, although the warm-up and cool-down of last week’s had none.',
    athlete: {
      ...baseAthlete,
      coachingPhilosophy: 'I like doing the midweek tempo on the treadmill at the gym because of the cold. Everything else easy.',
    },
    runs: steadyWeekRuns(),
    previousPlan: steadyWeekPlan().map((w) => (w.workoutType === 'tempo' ? { ...w, ...treadmillTempo } : w)),
    checks: [{ id: 'belt-speeds' }],
  },
  {
    id: 'takes-over-hand-built-week',
    source:
      'Opt-in coach (2026-12-30): athletes plan weeks by hand and start single workouts from their library before they turn the coach on. The coach saw a run started that way as an unnamed kind of effort, without its steps.',
    expectation:
      'A review that recognizes the 800 m repeats the athlete did on their own, and a next week that keeps their five days and their volume.',
    athlete: baseAthlete,
    runs: [
      ...steadyWeekRuns().filter((r) => !r.startDate.startsWith('2026-12-10')),
      {
        ...run('2026-12-10', 6.2, 8.7, 156, 'Track Thursday'),
        adHocWorkout: {
          title: 'Track Thursday',
          workoutType: 'intervals',
          track: true,
          structure: {
            warmup: { durationSeconds: 900 },
            blocks: [
              {
                repeat: 6,
                steps: [
                  { purpose: 'work', distanceMeters: 800, minSpeedMps: 3.9, maxSpeedMps: 4.05, splitMeters: 400 },
                  { purpose: 'recovery', durationSeconds: 120 },
                ],
              },
            ],
            cooldown: { durationSeconds: 600 },
          },
        },
      },
    ],
    // The athlete planned an easy run that day and ran the repeats instead.
    previousPlan: steadyWeekPlan().map((w) => (w.date === '2026-12-10' ? { ...w, completed: false } : w)),
    plannedByAthlete: true,
    checks: [
      { id: 'review-mentions', pattern: /800/, what: 'the 800 m repeats' },
      { id: 'run-days', count: 5 },
      { id: 'long-run-day', day: 'Sunday' },
      { id: 'volume-change', maxIncreasePct: 15, minIncreasePct: -25 },
    ],
  },
  {
    id: 'keeps-the-athletes-doubles',
    source: 'Doubles (2026-12-31): a day can have a second run, in its entry\'s `secondRun`.',
    expectation:
      'Easy second runs on Tuesday and Thursday evening as the athlete asked, kept apart from the main run, with the volume of both.',
    athlete: baseAthlete,
    runs: [
      ...steadyWeekRuns(),
      ...['2026-12-08', '2026-12-10'].map((date) => ({
        ...run(date, 3, 9.8, 132, 'Evening Run'),
        startDate: `${date}T23:30:00Z`,
        startDateLocal: `${date}T17:30:00`,
      })),
    ],
    previousPlan: steadyWeekPlan().map((w) =>
      ['2026-12-08', '2026-12-10'].includes(w.date)
        ? { ...w, secondRun: { ...planned(Number(w.date.slice(8)) - 7, 'easy', 3, 'Easy evening run', true), id: `second-${w.date}`, scheduledTime: '17:30' } }
        : w
    ),
    memories: [
      memory('Runs twice on Tuesday and Thursday: the main run in the morning and an easy 25-30 minutes after work. Wants to keep doing that.', 'preference', 'note-doubles'),
    ],
    checks: [
      { id: 'second-runs', min: 2, max: 2 },
      { id: 'run-days', count: 5 },
      { id: 'volume-change', maxIncreasePct: 15, minIncreasePct: -25 },
      { id: 'retired-notes', retire: [] },
    ],
  },
];
