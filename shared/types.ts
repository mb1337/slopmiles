/**
 * Where runs come from. `apple_health` is pushed by the iOS app (HealthKit); `garmin` syncs
 * directly from Garmin Connect; `demo` is synthetic runs for trying the app outside production,
 * with a plan/review history of its own.
 */
export type DataSourceMode = 'demo' | 'apple_health' | 'garmin';
/** Real watch/health data sources that carry workouts, series, and daily metrics. */
export type HealthDataSource = 'apple_health' | 'garmin';
// Supported local AI CLI providers
export type AiProviderMode = 'antigravity_cli' | 'codex_cli' | 'pi_cli' | 'claude_cli';
/** What wrote a review or plan: an AI provider, the preview without one, or the athlete by hand. */
export type GeneratorMode = AiProviderMode | 'demo_fallback' | 'manual';
export type ThemeColorId = 'tangerine' | 'cobalt' | 'matcha' | 'berry' | 'grape' | 'slate';
export type ThemeMode = 'system' | 'light' | 'dark';
export type UnitPreference = 'mi' | 'km';
export type WeekdayKey =
  | 'sunday'
  | 'monday'
  | 'tuesday'
  | 'wednesday'
  | 'thursday'
  | 'friday'
  | 'saturday';

export type DefaultWorkoutTimes = Record<WeekdayKey, string>; // Local 24h "HH:MM" per weekday
export type WorkoutType =
  | 'easy'
  | 'recovery'
  | 'tempo'
  | 'intervals'
  | 'long'
  | 'hills'
  | 'race'
  | 'strength'
  | 'cross'
  | 'rest';

export interface RunSplit {
  splitNumber: number;
  distanceMeters: number;
  elapsedSeconds: number;
  averageSpeedMps: number;
  /** Net change from start to end. */
  elevationDiffMeters?: number;
  /** Climbing within the split (Apple Health runs). */
  elevationGainMeters?: number;
  averageHeartrate?: number;
}

export interface RunCorrectionFields {
  name?: string;
  sportType?: string;
  distanceMeters?: number;
  movingTimeSeconds?: number;
  elapsedTimeSeconds?: number;
  totalElevationGainMeters?: number;
  averageHeartrate?: number | null;
  maxHeartrate?: number | null;
  perceivedExertion?: number | null;
  description?: string;
}

export interface RunCorrectionOriginal {
  name: string;
  sportType: string;
  distanceMeters: number;
  movingTimeSeconds: number;
  elapsedTimeSeconds: number;
  totalElevationGainMeters: number;
  averageSpeedMps: number;
  averageHeartrate?: number;
  maxHeartrate?: number;
  perceivedExertion?: number;
  description?: string;
}

export interface RunCorrection {
  runId: string;
  reason: string;
  overrides: RunCorrectionFields;
  originalSnapshot?: RunCorrectionOriginal;
  source: 'coach_chat' | 'manual';
  createdAt: string;
  updatedAt: string;
}

export interface RunCorrectionInfo {
  reason: string;
  correctedAt: string;
  source: 'coach_chat' | 'manual';
  overrides: RunCorrectionFields;
  original: RunCorrectionOriginal;
}

export interface RunNote {
  id: string;
  runId: string;
  content: string;
  source: 'coach_chat' | 'manual';
  sessionId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SyncedRun {
  id: string;
  name: string;
  sportType: string;
  startDate: string; // ISO string (UTC)
  startDateLocal?: string; // Local wall-clock ISO string (date where run occurred)
  distanceMeters: number;
  movingTimeSeconds: number;
  elapsedTimeSeconds: number;
  totalElevationGainMeters: number;
  averageSpeedMps: number;
  maxSpeedMps?: number;
  averageHeartrate?: number;
  maxHeartrate?: number;
  averageCadence?: number;
  workoutType?: string;
  description?: string;
  perceivedExertion?: number;
  /** Per-kilometer splits. */
  splits?: RunSplit[];
  /** Per-mile splits, when known. */
  mileSplits?: RunSplit[];
  source: DataSourceMode;
  correction?: RunCorrectionInfo;
  notes?: RunNote[];
  /** True for indoor/treadmill runs (Apple Health `isIndoor`). */
  isIndoor?: boolean;
  /** Assigned running shoe ID (if tagged by the athlete). */
  shoeId?: string;
  /** Extra metrics recorded by Apple Health or Garmin Connect. */
  health?: HealthRunSummary;
  /** The workout it was started as on the watch, when that wasn't the plan's. It never completes a planned one. */
  adHocWorkout?: WorkoutTemplate;
}

export interface Shoe {
  id: string;
  /** Model or nickname; may be empty. Use `shoeDisplayName` for a label. */
  name: string;
  brand?: string;
  /** Mileage already on the shoe before tracking in SlopMiles (in meters). */
  initialDistanceMeters: number;
  /** Target lifespan mileage (in meters), e.g. 643738m (400 mi). */
  maxDistanceMeters?: number;
  /** Retired: always false. Kept so older native clients still decode shoes. */
  isDefault: boolean;
  retired: boolean;
  retiredAt?: string;
  hasImage: boolean;
  imageUpdatedAt?: string;
  /** SHA-256 hex digest of the stored image file for content-addressed blob sync (`/api/blobs/:hash`). */
  imageHash?: string;
  notes?: string;
  /** The shoe's most distinctive color as `#rrggbb`, picked from its photo or by the athlete. */
  accentColor?: string;
  /** A small model is reading the photo to fill in blank details; reload the shoes to get them. */
  curationPending?: boolean;
  /** Position in the athlete's rotation (ascending). Retired shoes leave the rotation. */
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ShoeWithStats extends Shoe {
  /** Sum of distances of synced runs assigned to this shoe (in meters). */
  loggedDistanceMeters: number;
  /** initialDistanceMeters + loggedDistanceMeters (in meters). */
  totalDistanceMeters: number;
  runsCount: number;
  /** Local YYYY-MM-DD of the most recent run logged in this shoe. */
  lastUsedDate?: string;
}

export interface RunShoeAssignment {
  runId: string;
  shoeId: string;
  assignedAt: string;
}

// ---------------------------------------------------------------------------
// Apple Health (pushed by the iOS app; see MOBILE_API.md)
// ---------------------------------------------------------------------------

/** A time series as `[secondsSinceWorkoutStart, value]` pairs, in time order. */
export type HealthSeries = Array<[number, number]>;

export interface HealthStat {
  avg?: number;
  min?: number;
  max?: number;
  sum?: number;
}

export type HealthWorkoutEventType =
  | 'pause'
  | 'resume'
  | 'motionPaused'
  | 'motionResumed'
  | 'pauseOrResumeRequest'
  | 'lap'
  | 'segment'
  | 'marker';

export interface HealthWorkoutEvent {
  type: HealthWorkoutEventType | string;
  start: string; // ISO timestamp
  end?: string; // ISO timestamp (segments and laps)
}

/** One activity of a multi-activity workout (e.g. a custom workout's warm-up or a swim/bike/run leg). */
export interface HealthWorkoutActivity {
  activityType: string;
  start: string;
  end?: string;
  durationSeconds?: number;
  distanceMeters?: number;
  averageHeartrate?: number;
}

/** One workout as the iOS app uploads it (`POST /api/apple-health/sync`). */
export interface HealthWorkoutUpload {
  id: string; // HKWorkout UUID
  activityType: string; // HKWorkoutActivityType name, e.g. "running", "cycling", "traditionalStrengthTraining"
  isIndoor?: boolean;
  startDate: string; // ISO timestamp
  endDate: string; // ISO timestamp
  timeZone?: string; // IANA zone the workout was recorded in
  durationSeconds: number; // Active time (excludes pauses)
  distanceMeters?: number;
  activeEnergyKcal?: number;
  elevationAscendedMeters?: number;
  elevationDescendedMeters?: number;
  sourceName?: string;
  sourceBundleId?: string;
  deviceName?: string;
  deviceModel?: string;
  temperatureC?: number;
  humidityPercent?: number;
  averageMETs?: number;
  effortScore?: number; // Athlete-rated workout effort, 1–10
  estimatedEffortScore?: number; // Apple Watch estimated effort, 1–10
  heartRateRecoveryBpm?: number; // HR drop one minute after the workout
  shoeId?: string; // Shoe the athlete picked in the watch app when starting the run
  /** What the watch app recorded, when it was a workout started by itself and not the plan's. */
  adHocWorkout?: WorkoutTemplate;
  stats?: {
    heartRate?: HealthStat;
    runningPower?: HealthStat;
    runningSpeed?: HealthStat;
    strideLength?: HealthStat; // meters
    verticalOscillation?: HealthStat; // centimeters
    groundContactTime?: HealthStat; // milliseconds
    stepCount?: HealthStat;
    cyclingPower?: HealthStat;
    cyclingCadence?: HealthStat;
  };
  events?: HealthWorkoutEvent[];
  activities?: HealthWorkoutActivity[];
  series?: {
    heartRate?: HealthSeries; // bpm
    distance?: HealthSeries; // cumulative meters
    speed?: HealthSeries; // m/s
    power?: HealthSeries; // watts
    cadence?: HealthSeries; // steps per minute
    strideLength?: HealthSeries; // meters
    verticalOscillation?: HealthSeries; // centimeters
    groundContactTime?: HealthSeries; // milliseconds
    altitude?: HealthSeries; // meters (from the route; no coordinates are sent)
  };
}

export interface HealthSleepSummary {
  inBedMinutes?: number;
  asleepMinutes?: number;
  coreMinutes?: number;
  deepMinutes?: number;
  remMinutes?: number;
  awakeMinutes?: number;
  bedtime?: string; // ISO timestamp
  wakeTime?: string; // ISO timestamp
}

/** Daily health metrics for one local day. Sleep belongs to the night ending that morning. */
export interface HealthDailyMetrics {
  date: string; // YYYY-MM-DD
  restingHeartRate?: number;
  hrvSdnnMs?: number;
  /** Apple Watch reports SDNN; Garmin reports overnight RMSSD. */
  hrvMethod?: 'sdnn' | 'rmssd';
  respiratoryRate?: number;
  oxygenSaturationPct?: number;
  wristTemperatureC?: number;
  vo2Max?: number;
  walkingHeartRateAverage?: number;
  heartRateRecoveryBpm?: number;
  steps?: number;
  activeEnergyKcal?: number;
  exerciseMinutes?: number;
  daylightMinutes?: number;
  bodyMassKg?: number;
  bodyFatPct?: number;
  /** Garmin Body Battery daily high/low (0–100). */
  bodyBatteryHigh?: number;
  bodyBatteryLow?: number;
  /** Garmin daily average stress (0–100). */
  stressAvg?: number;
  /** Garmin Training Readiness score (0–100). */
  trainingReadinessScore?: number;
  sleep?: HealthSleepSummary;
}

export interface HealthCharacteristics {
  dateOfBirth?: string; // YYYY-MM-DD
  biologicalSex?: 'female' | 'male' | 'other';
  heightCm?: number;
  /**
   * Where the athlete's heart rate zones 2 to 5 start in Apple Health, in bpm. In an upload, an empty list
   * means that there are none, and leaving it out keeps the ones from before.
   */
  heartRateZoneStarts?: number[];
}

export interface AppleHealthSyncRequest {
  /** Switch the data source to Apple Health (from demo data). */
  enable?: boolean;
  /** `id` tells devices apart and stays the same between syncs. Send it with every request. */
  device?: { id?: string; name?: string; model?: string; systemVersion?: string; appVersion?: string };
  /** Make this the uploading device when another one is, which is refused from then on. Ask the athlete first. */
  takeOver?: boolean;
  characteristics?: HealthCharacteristics;
  workouts?: HealthWorkoutUpload[];
  deletedWorkoutIds?: string[];
  dailyMetrics?: HealthDailyMetrics[];
  /** Last batch of this sync: match runs to plans and maybe amend last week's review. */
  final?: boolean;
}

export interface GarminStatus {
  /** Garmin is the active data source. */
  enabled: boolean;
  /** A Garmin Connect Personal API key is stored on the server. */
  connected: boolean;
  /** Any Garmin data has been synced. */
  hasData: boolean;
  /** The athlete's name on Garmin Connect. */
  accountName?: string;
  lastSyncAt?: string;
  lastSyncError?: string;
  workoutsCount: number;
  runsCount: number;
  dailyMetricsCount: number;
  earliestWorkoutDate?: string;
  latestWorkoutDate?: string;
  latestDailyDate?: string;
}

export interface AppleHealthStatus {
  /** Apple Health is the active data source. */
  enabled: boolean;
  /** Any Apple Health data has been uploaded. */
  hasData: boolean;
  lastSyncAt?: string;
  deviceLabel?: string;
  /** The one device whose uploads are accepted. `id` is missing for apps that don't send one. */
  uploader?: { id?: string; name?: string };
  workoutsCount: number;
  runsCount: number;
  dailyMetricsCount: number;
  earliestWorkoutDate?: string;
  latestWorkoutDate?: string;
  latestDailyDate?: string;
}

export interface HealthLap {
  index: number;
  kind: 'lap' | 'segment' | 'activity';
  /**
   * Set on segments when the watch logged both kilometer and mile segments: the run then carries
   * both series (each indexed from 1), and clients show the one in the athlete's units.
   */
  unit?: UnitPreference;
  startOffsetSeconds: number;
  durationSeconds: number;
  distanceMeters?: number;
  averageSpeedMps?: number;
  averageHeartrate?: number;
  maxHeartrate?: number;
  averagePowerWatts?: number;
  averageCadenceSpm?: number;
  elevationGainMeters?: number;
}

/** Summary of an Apple Health run, attached to `SyncedRun.health`. Series stay on the server. */
export interface HealthRunSummary {
  activityType: string;
  isIndoor?: boolean;
  sourceName?: string;
  deviceName?: string;
  activeEnergyKcal?: number;
  effortScore?: number;
  estimatedEffortScore?: number;
  temperatureC?: number;
  humidityPercent?: number;
  minHeartrate?: number;
  heartRateRecoveryBpm?: number;
  averagePowerWatts?: number;
  maxPowerWatts?: number;
  averageStrideLengthMeters?: number;
  averageVerticalOscillationCm?: number;
  averageGroundContactTimeMs?: number;
  /** Seconds in heart-rate zones 1–5 (heart-rate reserve), when HR was recorded. */
  hrZoneSeconds?: number[];
  /** Pace:HR decoupling between the first and second half, in percent. */
  aerobicDecouplingPct?: number;
  /** Banister TRIMP training load. */
  trimp?: number;
  laps?: HealthLap[];
  hasSeries?: boolean;
}

export type WorkoutCompletionSource = 'manual' | 'synced_run' | 'synced_health';
export type StrengthCompletionSource = 'manual' | 'synced_health';

/** The Apple Health strength workout that completed a strength day or strength add-on. */
export interface MatchedHealthStrength {
  workoutId: string; // HKWorkout UUID
  activityType: string;
  startDate: string; // ISO timestamp
  endDate: string; // ISO timestamp
  timeZone?: string; // IANA zone the workout was recorded in
  durationSeconds: number; // Active time (excludes pauses)
  activeEnergyKcal?: number;
  averageHeartrate?: number;
  maxHeartrate?: number;
  /** Athlete-rated effort, else Apple Watch's estimate, 1–10. */
  effortScore?: number;
}

export interface MatchedSyncedRun {
  runId: string;
  name: string;
  sportType: string;
  startDate: string;
  distanceMeters: number;
  movingTimeSeconds: number;
  averageSpeedMps: number;
  averageHeartrate?: number;
}

/**
 * One step of a structured workout. It lasts for a time or a distance, never both; with neither,
 * the athlete ends it. A step targets pace or heart rate, not both, except on a treadmill, where
 * the speed is what to set the belt to and heart rate is how hard it should be. This has the same
 * shape as Apple's WorkoutKit, so a plan can become a watch workout without guessing.
 */
export interface WorkoutStep {
  durationSeconds?: number;
  distanceMeters?: number;
  minSpeedMps?: number;
  maxSpeedMps?: number;
  minHeartrate?: number;
  maxHeartrate?: number;
  /**
   * The zone that the pace or heart rate range is. In a saved or shared workout it comes without the range, which is
   * worked out when the workout is put on a day (shared/targetZones.ts).
   */
  targetZone?: TargetZone;
  /** What to set a treadmill's incline to. Only on treadmill runs. */
  inclinePercent?: number;
  /** How far apart the watch app gives splits on a distance step. Missing means every mile or km. */
  splitMeters?: SplitMeters;
  /** How the step should feel, in a few words, for steps run by feel. */
  cue?: string;
  /** How to run it, in a sentence or two. */
  description?: string;
}

export type SplitMeters = 200 | 400;

/**
 * Daniels' easy, marathon, threshold or interval pace by VDOT, the same by maximum heart rate, heart rate zones 1 to 5
 * as in the fitness charts, or a range of one's own in percent of VO2max or of the maximum heart rate: `vo2max:75-84`.
 */
export type TargetZone =
  | `pace${'E' | 'M' | 'T' | 'I'}`
  | `hr${'E' | 'M' | 'T' | 'I'}`
  | `hrZ${1 | 2 | 3 | 4 | 5}`
  | `${'vo2max' | 'hrmax'}:${number}-${number}`;

export interface WorkoutIntervalStep extends WorkoutStep {
  purpose: 'work' | 'recovery';
}

/** Steps done in order, the whole set `repeat` times. */
export interface WorkoutBlock {
  repeat: number;
  steps: WorkoutIntervalStep[];
  /** What the set is for or how to run it, in a sentence or two. */
  description?: string;
  /**
   * More repeats the athlete may add on the day. They aren't part of `repeat` or of the workout's
   * planned time and distance, and leaving them out never counts as missed.
   */
  optional?: { repeat: number; /** When to add them: "you feel good". */ condition: string };
}

export interface WorkoutStructure {
  warmup?: WorkoutStep;
  blocks: WorkoutBlock[];
  cooldown?: WorkoutStep;
}

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

/** A mark along a course, `meters` from its start. */
export interface CourseSplit extends GeoPoint {
  meters: number;
}

/**
 * A stretch the athlete measured by hand, with the GPS position of its start, end and any split
 * marks in between. It's a loop when it ends where it starts (`isLoopCourse`).
 */
export interface MeasuredCourse {
  id: string;
  name: string;
  /**
   * A 400 m track: a loop from the start line with one split, the 200 m line. Workouts aren't
   * planned on it as a `course` but with their own `track: true`.
   */
  track?: true;
  /** As measured, start to end. */
  distanceMeters: number;
  start: GeoPoint;
  end: GeoPoint;
  /** In order, without the start and end. */
  splits: CourseSplit[];
  /** Surface, traffic, hills: anything that helps choose it. The coach reads this. */
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

/** The course as a planned workout keeps it. */
export type WorkoutCourse = Pick<
  MeasuredCourse,
  'id' | 'name' | 'distanceMeters' | 'start' | 'end' | 'splits'
>;

export type StrengthActivityType = 'traditional' | 'functional' | 'core';

/**
 * One step of a structured strength workout. Timed holds and rests use `durationSeconds`; rep-based
 * sets leave it out (so the athlete advances on the watch when done) and carry `reps` (e.g. "10" or
 * "8/leg"). `name` appears on the Apple Watch step screen, so keep it concise.
 */
export interface StrengthStep {
  name?: string;
  durationSeconds?: number;
  reps?: string;
  /** How to do it, in a sentence or two. The iPhone's live screen shows it. Missing on older plans. */
  description?: string;
}

export interface StrengthIntervalStep extends StrengthStep {
  purpose: 'work' | 'recovery';
}

/** Strength steps done in order, repeated `repeat` times (sets of one exercise or rounds of a circuit). */
export interface StrengthBlock {
  repeat: number;
  steps: StrengthIntervalStep[];
  /** What the set is for or how to do it, in a sentence or two. */
  description?: string;
}

export interface StrengthStructure {
  title?: string;
  activity?: StrengthActivityType;
  warmup?: StrengthStep;
  blocks: StrengthBlock[];
  cooldown?: StrengthStep;
}

/**
 * What can be skipped on a day: its workout, the strength added to it, or the warmup or cooldown that a
 * race day records by itself.
 */
export type WorkoutPart = 'main' | 'strength' | 'warmup' | 'cooldown';

export interface PlannedWorkout {
  id: string;
  dayOfWeek: string; // Monday..Sunday
  date: string; // YYYY-MM-DD
  scheduledTime?: string; // Local 24h "HH:MM" (e.g. "07:00")
  scheduledTimeCustomized?: boolean; // True when manually overridden from weekday default
  title: string;
  workoutType: WorkoutType;
  targetDistanceKm: number;
  targetDurationMinutes: number;
  targetPaceDescription: string;
  targetHrZone: string;
  /**
   * What the coach says about the whole workout, as plain text. Sets and steps have descriptions of their own in
   * `structure` and `strengthStructure`.
   */
  description?: string;
  /** Instructions in Markdown, from before `description`. Empty on newer plans. */
  details: string;
  /** The steps of a run with distinct parts. Missing for steady runs and plans saved before it existed. */
  structure?: WorkoutStructure;
  /**
   * A run to do on a treadmill. Recorded treadmill distance and pace can't be trusted, so it is
   * planned by time, belt speed, incline and heart rate, `targetDistanceKm` is 0, and only time and heart
   * rate are compared afterwards. Left out of other workouts.
   */
  treadmill?: true;
  /**
   * A run to do on a 400 m track. Only runs with this or `course`, and races, have steps by distance;
   * all others go by time. At most one of `treadmill`, `track` and `course` is set.
   */
  track?: true;
  /** The measured course to run it on. A copy, so the plan keeps working if the course is deleted. */
  course?: WorkoutCourse;
  strengthAddon?: string;
  /** Structured strength steps for Apple Watch, on standalone strength days or strength add-ons. */
  strengthStructure?: StrengthStructure;
  rationale: string;
  completed?: boolean;
  /** `synced_health` on a strength day an Apple Health workout completed; it can't be unchecked. */
  completionSource?: WorkoutCompletionSource;
  /** The main (longest) run of `matchedRuns`, for clients that only know about one. */
  matchedRun?: MatchedSyncedRun;
  /**
   * Every run recorded for this workout, in the order they were run. Together they are the session
   * to compare with the targets. Missing on older plans; read it with `getSessionRuns`.
   */
  matchedRuns?: MatchedSyncedRun[];
  strengthCompleted?: boolean;
  /** `synced_health` when an Apple Health workout completed the add-on; it can't be unchecked. */
  strengthCompletionSource?: StrengthCompletionSource;
  /**
   * The Apple Health workout that completed this day's strength: the strength day itself, or its
   * strength add-on. Present while that completion is `synced_health`, which can't be unchecked.
   */
  matchedStrength?: MatchedHealthStrength;
  /**
   * What the athlete decided not to do. Never counts as done, and nothing recorded that day completes it
   * until the skip is taken back. Read it with `isPartSkipped`.
   */
  skipped?: WorkoutPart[];
  athleteNotes?: string;
  /**
   * The day's other run, on a day with two. It has its own ID, time, results and skip, and never
   * strength or a second run of its own. See shared/doubles.ts.
   */
  secondRun?: PlannedWorkout;
}

/**
 * A workout by itself, on no day: what the athlete builds, saves, shares, and starts when they like.
 * Its fields mean the same as in `PlannedWorkout`. Read one from outside with `parseWorkoutTemplate`.
 */
export type WorkoutTemplate = Pick<
  PlannedWorkout,
  'title' | 'workoutType' | 'structure' | 'treadmill' | 'track' | 'strengthStructure'
> &
  Partial<
    Pick<
      PlannedWorkout,
      'targetDurationMinutes' | 'targetDistanceKm' | 'targetPaceDescription' | 'targetHrZone'
    >
  > & {
    /** The measured course to run it on, one of the athlete's own. Shared files leave it out. */
    courseId?: string;
  };

export interface SavedWorkout {
  id: string;
  workout: WorkoutTemplate;
  createdAt: string;
  updatedAt: string;
  /** When it was last started or put on a day. */
  lastUsedAt?: string;
}

/** `GET /api/saved-workouts`, and the answer to every change of one. */
export interface SavedWorkoutsResponse {
  workouts: SavedWorkout[];
}

/** A strength workout started by itself, for the day it was done on. */
export interface AdHocStrength extends MatchedHealthStrength {
  /** Local YYYY-MM-DD. */
  date: string;
  title: string;
}

export type AssessmentTriggerType =
  | 'initial'
  | 'scheduled'
  | 'manual'
  | 'coach'
  | 'post_race'
  | 'end_of_cycle';

export interface AssessmentRecord {
  id: string;
  createdAt: string;
  updatedAt?: string;
  windowStartDate: string; // YYYY-MM-DD
  windowEndDate: string; // YYYY-MM-DD
  lookbackDays: number;
  dataSource: DataSourceMode;
  generatorMode: GeneratorMode;
  modelUsed: string;
  triggerType: AssessmentTriggerType;
  triggerReason?: string;
  raceId?: string;
  raceName?: string;
  roadmapId?: string; // The macrocycle roadmap evaluated by this assessment (undefined for initial)
  runsCount: number;
  totalDistanceKm: number;
  totalMovingSeconds: number;
  totalElevationMeters: number;
  avgHeartrate: number | null;
  markdown: string;
}

export type MacrocyclePhaseType =
  | 'base'
  | 'build'
  | 'peak'
  | 'taper'
  | 'recovery'
  | 'transition'
  | 'race';

export interface RoadmapPhase {
  id: string;
  name: string;
  phaseType: MacrocyclePhaseType;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  weeksCount: number;
  targetWeeklyMinutesMin: number;
  targetWeeklyMinutesMax: number;
  targetWeeklyDistanceKmMin?: number;
  targetWeeklyDistanceKmMax?: number;
  details: string; // Markdown
}

export interface MacrocycleRoadmap {
  id: string;
  createdAt: string;
  updatedAt?: string;
  dataSource: DataSourceMode;
  generatorMode: GeneratorMode;
  modelUsed: string;
  title: string;
  summary: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  goalRaceId?: string;
  goalRaceName?: string;
  goalRaceDate?: string;
  sourceAssessmentId?: string; // Assessment that generated this upcoming roadmap
  phases: RoadmapPhase[];
}

/** A question the coach asked the athlete at the end of a weekly review. */
export interface CoachFollowUpQuestion {
  id: string;
  question: string;
  askedAt: string; // ISO timestamp
  answer?: string;
  answeredAt?: string; // ISO timestamp
}

export interface WeeklyReviewAnalysis {
  reviewMarkdown: string;
  nextWeekTargetMinutes?: number;
  nextWeekTargetDistanceKm?: number;
  plan: PlannedWorkout[];
  followUpQuestions?: CoachFollowUpQuestion[];
}

export interface WeeklyReportRecord {
  id: string;
  createdAt: string;
  amendedAt?: string;
  assessmentId?: string;
  weekStartDate: string; // Reviewed week start YYYY-MM-DD
  weekEndDate: string; // Reviewed week end YYYY-MM-DD
  planStartDate: string; // Next week plan start YYYY-MM-DD
  planEndDate: string; // Next week plan end YYYY-MM-DD
  dataSource: DataSourceMode;
  generatorMode: GeneratorMode;
  modelUsed: string;
  triggerType: 'manual' | 'scheduled' | 'webhook';
  runsCount: number;
  totalDistanceKm: number;
  totalMovingSeconds: number;
  totalElevationMeters: number;
  avgHeartrate: number | null;
  runsSnapshot: SyncedRun[];
  analysis: WeeklyReviewAnalysis;
  /** VDOT in effect when this week's plan was generated, amended, or last changed in chat. */
  planVdot?: VdotRecord | null;
}

/** `GET /api/unread`: weekly reviews and assessments that haven't been on screen on any device. */
export interface UnreadResponse {
  reportIds: string[];
  assessmentIds: string[];
}

export interface RaceEvent {
  id: string;
  name: string;
  date: string; // YYYY-MM-DD
  distance: string; // e.g. "5K", "10K", "Half Marathon", "Marathon", custom
  goalTime?: string;
  /** Official result as "h:mm:ss" or "m:ss", once the race is run. */
  finishTime?: string;
  /** The synced run the finish time came from. */
  finishRunId?: string;
  notes?: string;
  createdAt: string;
  updatedAt?: string;
}

/** What the current VDOT and the logged runs say about one race. */
export interface RaceInsight {
  raceId: string;
  /** Finish time the current VDOT predicts (upcoming races). */
  predictedSeconds?: number;
  goalSeconds?: number;
  finishSeconds?: number;
  /** The VDOT the result is worth. */
  resultVdot?: number;
  /** A logged run that looks like this race, offered while there is no result. */
  suggestedResult?: { runId: string; runName: string; distanceMeters: number; finishTime: string };
  /** Body for `PUT /api/vdot`, on the latest result when it is newer than the current VDOT's effort. */
  vdotSuggestion?: {
    value: number;
    source: VdotSource;
    detail: string;
    effortDate: string;
    runId?: string;
  };
}

/** `GET /api/fitness`: everything the Races tab shows besides the race list. */
export interface FitnessResponse {
  todayIso: string;
  currentVdot: VdotRecord | null;
  vdotHistory: VdotHistoryEntry[];
  /** VDOT by the date of the effort behind it, oldest first; each value holds until the next. */
  vdotTrend: Array<{ date: string; value: number }>;
  /** Predicted finish times at the current VDOT; empty when there is none. */
  predictions: Array<{ label: string; distanceMeters: number; seconds: number }>;
  races: RaceInsight[];
  /** Null unless Apple Health is the run source and has data. */
  health: FitnessHealth | null;
}

/** Training trends from Apple Health, oldest first. The coach works from the same numbers. */
export interface FitnessHealth {
  /** Daily training load: 42-day fitness, 7-day fatigue, and form (fitness minus fatigue) going into the day. */
  load: Array<{ date: string; fitness: number; fatigue: number; form: number }>;
  /** Seconds the week's runs spent in heart rate zones 1 to 5. */
  zoneWeeks: Array<{ weekStartDate: string; zoneSeconds: number[] }>;
  zones: Array<{ zone: number; minBpm: number; maxBpm: number }>;
  /** Set when `zones` are the athlete's own from Apple Health. Otherwise they go by the maximum and resting heart rate. */
  zonesSource?: 'apple_health';
  /** The athlete's own, else the highest measured or the one for their age. Missing when none is known, only guessed. */
  maxHeartRate?: number;
  /** Pace-to-heart-rate drift of longer easy outdoor runs, in percent. */
  decoupling: Array<{ runId: string; date: string; pct: number }>;
  /** Apple Watch VO2max estimates. */
  vo2Max: Array<{ date: string; value: number }>;
}

export interface AthleteProfile {
  name: string;
  goalEvent?: string;
  runDaysPerWeek: number | null;
  preferredLongRunDay: string; // '' means no preference / coach decides
  units: UnitPreference;
  /** Where the athlete usually runs (e.g. "Denver, CO"), for weather lookups. Blank skips them. */
  location?: string;
  injuriesOrConstraints: string;
  coachingPhilosophy: string;
  strengthDaysPerWeek: number;
  strengthEquipment: string;
  strengthNotes: string;
  /** In bpm, as the athlete knows it. Without one it's estimated from their runs and age. */
  maxHeartRate?: number | null;
}

/** What `AthleteProfile.maxHeartRate` can be. */
export const MAX_HEART_RATE_RANGE = { min: 100, max: 230 } as const;

export interface LiveRunsSyncState {
  source: DataSourceMode;
  lookbackDays: number;
  fetchedAt: string; // ISO timestamp
  runs: SyncedRun[];
  fromCache?: boolean;
}

export interface ScheduleConfig {
  /** The same as `coachEnabled`, which turns the weekly review on and off. Setting it does nothing. */
  enabled: boolean;
  dayOfWeek: number; // 0 (Sunday) - 6 (Saturday)
  hour: number; // 0-23
  minute: number; // 0-59
  timezone: string;
  lookbackDays: number;
  assessmentLookbackDays: number; // Default multi-week assessment window (default 84 = 12 weeks)
}

export interface AiModelInfo {
  id: string;
  label: string;
  reasoningEfforts?: string[];
  defaultReasoningEffort?: string;
  isDefault?: boolean;
}

export type PushNotificationCategory = 'workout' | 'weekly_review' | 'assessment' | 'chat' | 'test';

export interface PushNotificationConfig {
  workoutsEnabled: boolean;
  workoutLeadMinutes: number; // Minutes before workout's scheduledTime (0..1440)
  weeklyReviewsEnabled: boolean;
  assessmentsEnabled: boolean;
  /** Coach replies the athlete wasn't in the chat to see. */
  chatRepliesEnabled: boolean;
}

/** `web`: a browser/PWA Web Push subscription. `apns`: a native app's APNs device token. */
export type PushSubscriptionKind = 'web' | 'apns';

export interface PushSubscriptionSummary {
  id: string;
  /** Web Push endpoint URL, or `apns:<id>` for a native device (never the raw device token). */
  endpoint: string;
  endpointHost: string;
  label: string;
  createdAt: string;
  updatedAt: string;
  lastSentAt?: string;
  lastError?: string;
  /** Absent on servers that predate native push; treat as `web`. */
  kind?: PushSubscriptionKind;
}

export type ApnsEnvironment = 'development' | 'production';

/** Whether the server can send native (APNs) push notifications. */
export interface ApnsStatus {
  configured: boolean;
  /** Why APNs is not available (missing env vars, unreadable key), when `configured` is false. */
  error?: string;
  /**
   * The server can also send through the hosted push relay, with no APNs key of its own, to apps that
   * register with a `relay`. Absent on servers from before it.
   */
  relay?: true;
}

export const APNS_ENCRYPTION_KEY_BYTES = 32;

export interface PushStatusResponse {
  vapidPublicKey: string;
  config: PushNotificationConfig;
  subscriptions: PushSubscriptionSummary[];
  apns?: ApnsStatus;
}

/** `POST /api/push/apns/register` */
export interface ApnsRegisterRequest {
  /** Hex device token from `didRegisterForRemoteNotificationsWithDeviceToken`. */
  deviceToken: string;
  /** The app's bundle identifier, used as the APNs topic. */
  bundleId: string;
  /** `development` for Xcode/debug builds (APNs sandbox), `production` for TestFlight/App Store. */
  environment: ApnsEnvironment;
  label?: string;
  /** Send to this device through the push relay instead of straight to APNs. */
  relay?: {
    /** The relay's `https://` address. */
    url: string;
    /** The device's credential, which the relay sent it in a notification. */
    credential: string;
    /** Base64 of a 32-byte AES key that the app made, which its notifications are encrypted with. */
    encryptionKey: string;
  };
}

export interface ApnsRegisterResponse {
  device: PushSubscriptionSummary;
  subscriptions: PushSubscriptionSummary[];
  apns: ApnsStatus;
}

export interface PushTestResult {
  ok: boolean;
  sent: number;
  failed: number;
  removed: number;
  error?: string;
}

export type VdotSource = 'race' | 'time_trial' | 'workout' | 'estimate' | 'manual';

/** The athlete's current Daniels VDOT, which anchors training paces. */
export interface VdotRecord {
  value: number; // 20–90, one decimal
  source: VdotSource;
  detail: string; // What it is based on, e.g. "Turkey Trot 5K in 19:57"
  effortDate: string; // Local YYYY-MM-DD of the effort it is based on
  runId?: string;
  setBy: 'coach' | 'athlete';
  updatedAt: string; // ISO timestamp
}

/** One change to the athlete's VDOT. `value` is null when the athlete cleared it. */
export interface VdotHistoryEntry {
  id: string;
  recordedAt: string; // ISO timestamp
  setBy: 'coach' | 'athlete';
  value: number | null;
  source?: VdotSource;
  detail?: string;
  effortDate?: string;
  runId?: string;
}

export interface AppSettings {
  dataSource: DataSourceMode;
  /** False in production (`NODE_ENV=production`), where synthetic demo runs are disabled. */
  demoDataAvailable?: boolean;
  aiProvider: AiProviderMode;
  themeColor: ThemeColorId;
  themeMode: ThemeMode;
  agyModel: string;
  agyChatModel: string;
  agyReasoningEffort: string;
  agyChatReasoningEffort: string;
  /** Small model for chat titles and reply summaries; blank picks one automatically. */
  agySummaryModel?: string;
  agySummaryReasoningEffort?: string;
  agyCliPath: string;
  agyCliAvailable: boolean;
  codexModel: string;
  codexChatModel: string;
  codexReasoningEffort: string;
  codexChatReasoningEffort: string;
  codexSummaryModel?: string;
  codexSummaryReasoningEffort?: string;
  codexCliPath: string;
  codexCliAvailable: boolean;
  piModel: string;
  piChatModel: string;
  piThinkingLevel: string;
  piChatThinkingLevel: string;
  piSummaryModel?: string;
  piSummaryThinkingLevel?: string;
  piCliPath: string;
  piCliAvailable: boolean;
  claudeModel?: string;
  claudeChatModel?: string;
  claudeEffort?: string;
  claudeChatEffort?: string;
  claudeSummaryModel?: string;
  claudeSummaryEffort?: string;
  claudeCliPath?: string;
  claudeCliAvailable?: boolean;
  athlete: AthleteProfile;
  schedule: ScheduleConfig;
  defaultWorkoutTimes?: DefaultWorkoutTimes;
  notifications?: PushNotificationConfig;
  currentVdot?: VdotRecord | null;
  appleHealth?: AppleHealthStatus;
  garmin?: GarminStatus;
  /** False until first-run setup is finished (or skipped); apps show onboarding while false. */
  onboardingCompleted: boolean;
  /** Whether the AI coach is on. Missing from servers that always have it on. */
  coachEnabled?: boolean;
}

export interface SchedulerLogEntry {
  id: string;
  timestamp: string;
  triggerType: 'manual' | 'scheduled' | 'webhook';
  status: 'success' | 'error';
  message: string;
  reportId?: string;
}

export type ActiveGenerationJobKind =
  | 'assessment'
  | 'initial_assessment'
  | 'weekly_review'
  | 'amendment'
  | 'auto_amendment';

export interface ActiveGenerationJob {
  id: string;
  kind: ActiveGenerationJobKind;
  startedAt: string; // ISO timestamp
}

export interface CompletedGenerationJob {
  id: string;
  kind: ActiveGenerationJobKind;
  startedAt: string;
  finishedAt: string;
  status: 'success' | 'error';
  message?: string;
  reportId?: string;
  assessmentId?: string;
}

export interface SchedulerStatus {
  cronExpression: string;
  enabled: boolean;
  nextRunIso: string | null;
  isRunningNow: boolean;
  activeJob: ActiveGenerationJob | null;
  lastCompletedJob?: CompletedGenerationJob | null;
  /** When the scheduled review that hit the coach's usage limit runs again, if it will. */
  usageLimitRetryAt?: string | null;
  recentLogs: SchedulerLogEntry[];
}

export type CoachMemoryCategory =
  | 'injury'
  | 'schedule'
  | 'preference'
  | 'goal'
  | 'general';

export interface CoachMemory {
  id: string;
  content: string;
  category: CoachMemoryCategory;
  source: 'coach_chat' | 'manual';
  createdAt: string;
  updatedAt: string;
  /** Set once the coach retired the note: it no longer reads it, but the athlete can restore it. */
  retiredAt?: string;
  retiredReason?: string;
  /** Set when the athlete restored a retired note: reviews never retire it again on their own. */
  keptAt?: string;
}

/** `retired` holds the notes the coach cleaned up, newest first. */
export interface CoachMemoriesResponse {
  memories: CoachMemory[];
  retired: CoachMemory[];
}

export interface WorkoutAdjustmentSummary {
  date: string;
  dayOfWeek: string;
  previousTitle: string;
  newTitle: string;
  previousType: WorkoutType;
  newType: WorkoutType;
  previousDurationMinutes: number;
  newDurationMinutes: number;
  changeSummary: string;
}

export interface RaceUpdateSummary {
  id: string;
  name: string;
  date: string;
  distance: string;
  goalTime?: string;
  finishTime?: string;
  notes?: string;
  previousName: string;
  previousDate: string;
  previousDistance: string;
  previousGoalTime?: string;
  previousFinishTime?: string;
  previousNotes?: string;
  changeSummary: string;
}

/** 'superseded': a newer proposal in the same chat changes the same workout, race, review or roadmap. */
export type ProposalStatus = 'pending' | 'applied' | 'discarded' | 'superseded';

export interface ProposedWorkoutPatch {
  title: string;
  workoutType: WorkoutType;
  targetDistanceKm: number;
  targetDurationMinutes: number;
  targetPaceDescription: string;
  targetHrZone: string;
  description?: string;
  details: string;
  structure?: WorkoutStructure;
  treadmill?: true;
  track?: true;
  course?: WorkoutCourse;
  strengthAddon: string;
  strengthStructure?: StrengthStructure;
  rationale: string;
  /** The day's second run afterwards. Left out when it has none. */
  secondRun?: ProposedSecondRun;
}

export type ProposedSecondRun = Omit<ProposedWorkoutPatch, 'strengthAddon' | 'strengthStructure' | 'secondRun'>;

export interface ProposedWorkoutChange extends WorkoutAdjustmentSummary {
  patch: ProposedWorkoutPatch;
  expectedPrevious?: ProposedWorkoutPatch;
}

export interface ProposedRaceAddition {
  tempId: string;
  name: string;
  date: string;
  distance: string;
  goalTime?: string;
  finishTime?: string;
  notes?: string;
}

export interface ProposedRaceRemoval {
  id: string;
  name: string;
  date: string;
  distance: string;
  finishTime?: string | null;
}

export interface ProposedNoteRemoval {
  id: string;
  content: string;
  category: CoachMemoryCategory;
}

export interface RunNoteActionSummary {
  id: string;
  runId: string;
  runName: string;
  runDate: string; // YYYY-MM-DD (local date of the run)
  content: string;
  previousContent?: string;
}

export interface ProposedRunNoteRemoval {
  id: string;
  runId: string;
  runName: string;
  runDate: string; // YYYY-MM-DD (local date of the run)
  content: string;
}

export interface ProposedRunCorrection {
  runId: string;
  runName: string;
  runDate: string;
  reason: string;
  overrides: RunCorrectionFields;
  original: RunCorrectionOriginal;
  previousOverrides?: RunCorrectionFields;
  previousReason?: string;
  isUpdate?: boolean;
  changeSummary: string;
}

export interface ProposedRunCorrectionRemoval {
  runId: string;
  runName: string;
  runDate: string;
  previousReason: string;
  previousOverrides: RunCorrectionFields;
  original?: RunCorrectionOriginal;
}

export interface ProposedReviewAmendment {
  reportId: string;
  weekStartDate: string;
  weekEndDate: string;
  planStartDate: string;
  planEndDate: string;
  reason: string;
  amendedAt?: string;
  extendedWeekEndDate?: string;
  summary?: string;
}

export interface ProposedRoadmapDraft {
  title: string;
  summary: string;
  startDate: string;
  endDate: string;
  goalRaceId?: string;
  goalRaceName?: string;
  goalRaceDate?: string;
  phases: RoadmapPhase[];
}

export interface ProposedRoadmapChange {
  roadmapId?: string; // Existing roadmap id if updating, undefined if creating new
  isNew: boolean;
  draft: ProposedRoadmapDraft;
  previousTitle?: string;
  previousUpdatedAt?: string;
  changeSummary: string;
}

export interface CoachChatProposal {
  status: ProposalStatus;
  reportId?: string;
  decidedAt?: string;
  workouts?: ProposedWorkoutChange[];
  racesAdded?: ProposedRaceAddition[];
  racesUpdated?: RaceUpdateSummary[];
  racesRemoved?: ProposedRaceRemoval[];
  notesRemoved?: ProposedNoteRemoval[];
  runNotesRemoved?: ProposedRunNoteRemoval[];
  runCorrections?: ProposedRunCorrection[];
  runCorrectionsRemoved?: ProposedRunCorrectionRemoval[];
  reviewAmendment?: ProposedReviewAmendment;
  roadmap?: ProposedRoadmapChange;
}

export interface AuthSessionSummary {
  id: string;
  label: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current?: boolean;
}

export interface AuthStatusResponse {
  authRequired: boolean;
  authenticated: boolean;
  session?: AuthSessionSummary | null;
}

/** Response of POST /api/auth/token: a bearer token for native clients (see MOBILE_API.md). */
export interface AuthTokenResponse {
  ok: true;
  /** Null only when the server runs with AUTH_DISABLED=true. */
  token: string | null;
  session: AuthSessionSummary | null;
}

/** Response of POST /api/auth/pairing-code: one-time mobile QR pairing payload. */
export interface MobilePairingCodeResponse {
  /** Opaque lookup ID for polling pairing status (null when AUTH_DISABLED=true). */
  id: string | null;
  authRequired: boolean;
  /** Single-use login code (null when AUTH_DISABLED=true). */
  code: string | null;
  /** ISO expiry timestamp (null when AUTH_DISABLED=true). */
  expiresAt: string | null;
  /** Recommended reachable base URL for the mobile app. */
  serverUrl: string;
  /** True when the server could only determine a localhost/loopback URL. */
  serverUrlIsLoopback: boolean;
  /** `slopmiles://pair?server=...&code=...` URI encoded into the QR code. */
  pairingUrl: string;
}

export type MobilePairingCodeStatus = 'pending' | 'paired' | 'expired';

/** Response of GET /api/auth/pairing-code/:id */
export interface MobilePairingStatusResponse {
  id: string;
  status: MobilePairingCodeStatus;
  expiresAt: string;
  session: AuthSessionSummary | null;
}

export type AuthMethod = 'cookie' | 'bearer';

/** Response of the public GET /api/meta handshake used by native clients. */
export interface ServerMetaResponse {
  app: 'slopmiles';
  apiVersion: number;
  minSupportedApiVersion: number;
  authRequired: boolean;
  authMethods: AuthMethod[];
  serverTime: string;
}

export interface CoachChatActions {
  updatedWorkouts?: WorkoutAdjustmentSummary[];
  memoriesAdded?: CoachMemory[];
  memoriesUpdated?: CoachMemory[];
  memoriesRemoved?: Array<{ id: string; content: string }>;
  runNotesAdded?: RunNoteActionSummary[];
  runNotesUpdated?: RunNoteActionSummary[];
  runNotesRemoved?: ProposedRunNoteRemoval[];
  vdotUpdated?: VdotRecord;
  runCorrectionsApplied?: ProposedRunCorrection[];
  runCorrectionsRemoved?: ProposedRunCorrectionRemoval[];
  reviewAmended?: ProposedReviewAmendment;
  proposal?: CoachChatProposal;
}

export interface CoachChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  messageCount: number;
  /** A summary of the last reply when one was written, else the last message cut to fit. */
  lastMessagePreview?: string;
  /** A title or reply summary is still being written: reload the list shortly to show it. */
  summaryPending?: boolean;
  /** The coach's last reply hasn't been on screen yet, on any device. */
  unread?: boolean;
}

export interface CoachChatMessage {
  id: string;
  sessionId?: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  modelUsed?: string;
  generatorMode?: GeneratorMode;
  reportId?: string;
  actions?: CoachChatActions;
}

/** What the coach is doing in a chat turn that has no reply yet. */
export interface CoachChatTurnProgress {
  id: string;
  startedAt: string;
  /** The latest step in words, such as "Looking through your runs"; null before the first one. */
  activity: string | null;
  /** Markdown of the coach's latest message so far. It can be a remark that the reply replaces. */
  text: string;
}

/** `GET /api/coach/chat/turns/:turnId`: null when no such turn is running. */
export interface CoachChatTurnResponse {
  turn: CoachChatTurnProgress | null;
}

export interface DeletedDataCounts {
  syncedRuns: number;
  runCorrections: number;
  runNotes: number;
  weeklyReports: number;
  assessments: number;
  roadmaps: number;
  coachMemories: number;
  chatSessions: number;
  chatMessages: number;
  races: number;
  schedulerLogs: number;
  healthWorkouts?: number;
  healthDailyMetrics?: number;
  shoes?: number;
  runShoes?: number;
  courses?: number;
  savedWorkouts?: number;
}

export interface DeleteAllDataResponse {
  ok: boolean;
  deleted: DeletedDataCounts;
  scheduler: SchedulerStatus;
  settings?: AppSettings;
}

export type HarnessInstallSource = 'managed' | 'system' | 'none';
export type HarnessJobAction = 'install' | 'update';
export type HarnessJobStatus = 'running' | 'success' | 'error';

export interface HarnessJobState {
  action: HarnessJobAction;
  status: HarnessJobStatus;
  startedAt: string;
  finishedAt?: string;
  message?: string;
  error?: string;
  outputTail?: string;
}

export interface HarnessInfo {
  provider: AiProviderMode;
  cliName: string;
  displayName: string;
  installed: boolean;
  /** 'managed': installed by SlopMiles in HARNESS_DIR; 'system': already installed on host; 'none': not found. */
  source: HarnessInstallSource;
  path: string | null;
  version: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  /** True when SlopMiles can update the active installation directly. */
  canUpdate: boolean;
  /** True when SlopMiles can install a managed copy into HARNESS_DIR. */
  canInstallManaged: boolean;
  /** True when the active binary is managed by SlopMiles and can be removed. */
  canUninstall: boolean;
  /** How to update a system copy a package manager owns, which SlopMiles leaves alone. */
  manualUpdateHint?: string;
  job: HarnessJobState | null;
}

export interface HarnessesStatusResponse {
  harnesses: HarnessInfo[];
  harnessesDir: string;
  inDocker: boolean;
  checkedAt: string;
}

export interface HarnessActionResponse {
  ok: boolean;
  started: boolean;
  harness: HarnessInfo;
  harnesses: HarnessInfo[];
  settings: AppSettings;
}
