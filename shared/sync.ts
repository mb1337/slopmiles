/**
 * Unified delta sync contract shared between the SlopMiles server (`POST /api/sync`,
 * `/api/blobs/:hash`) and native local-first clients (`ios/SlopMiles/Sync/`).
 *
 * Entities are split into three sync tiers:
 *   - Tier 1 (bidirectional, user-authored): planned workouts, saved workouts, shoes, courses,
 *     races, VDOT entries, run overlays (shoe/notes/corrections), and athlete settings.
 *   - Tier 2 (telemetry summaries, lightweight without 1 Hz series): runs, non-run activities,
 *     and daily health metrics.
 *   - Tier 3 (server-owned coach artifacts, replicated down for offline reading): weekly reviews
 *     (decoupled from planned workouts), assessments, roadmaps, coach memories, and chat history.
 */
import type {
  AssessmentRecord,
  AthleteProfile,
  CoachChatMessage,
  CoachChatSession,
  CoachMemory,
  DataSourceMode,
  DefaultWorkoutTimes,
  CoachFollowUpQuestion,
  GeneratorMode,
  HealthDailyMetrics,
  HealthWorkoutUpload,
  MacrocycleRoadmap,
  MeasuredCourse,
  PlannedWorkout,
  PushNotificationConfig,
  RaceEvent,
  RunCorrection,
  RunNote,
  RunShoeAssignment,
  SavedWorkout,
  ScheduleConfig,
  Shoe,
  SyncedRun,
  ThemeColorId,
  ThemeMode,
  VdotHistoryEntry,
  VdotRecord,
} from './types.js';

export type SyncEntityType =
  // Tier 1: user-authored, bidirectional
  | 'planned_workout'
  | 'saved_workout'
  | 'shoe'
  | 'course'
  | 'race'
  | 'vdot_entry'
  | 'run_shoe'
  | 'run_note'
  | 'run_correction'
  | 'athlete_settings'
  // Tier 2: lightweight telemetry summaries
  | 'activity_run'
  | 'activity_other'
  | 'daily_metrics'
  // Tier 3: coach artifacts (server-owned)
  | 'weekly_review'
  | 'assessment'
  | 'roadmap'
  | 'coach_memory'
  | 'coach_chat_session'
  | 'coach_chat_message';

export interface SyncTombstone {
  entityType: SyncEntityType;
  entityId: string;
  deletedAt: string;
  syncRev: number;
}

/**
 * First-class planned workout record, decoupled from `weekly_reports.analysis_json`.
 * `reportId` links back to the coach review that generated it (if any); manual plans leave it null.
 */
export interface SyncPlannedWorkout {
  id: string;
  date: string;
  reportId: string | null;
  dataSource: DataSourceMode;
  origin: 'manual' | 'coach';
  workout: PlannedWorkout;
  createdAt: string;
  updatedAt: string;
  syncRev?: number;
}

/**
 * Coach weekly review record (review markdown, follow-up Q&A, week metadata) decoupled from the
 * planned workouts table so editing a day never rewrites review records.
 */
export interface SyncWeeklyReview {
  id: string;
  createdAt: string;
  amendedAt?: string;
  assessmentId?: string;
  weekStartDate: string;
  weekEndDate: string;
  planStartDate: string;
  planEndDate: string;
  dataSource: DataSourceMode;
  generatorMode: GeneratorMode;
  modelUsed: string;
  triggerType: 'manual' | 'scheduled' | 'webhook';
  runsCount: number;
  totalDistanceKm: number;
  totalMovingSeconds: number;
  totalElevationMeters: number;
  avgHeartrate: number | null;
  reviewMarkdown: string;
  nextWeekTargetDistanceKm?: number;
  nextWeekTargetMinutes?: number;
  followUpQuestions?: CoachFollowUpQuestion[];
  planVdot?: VdotRecord | null;
  unread: boolean;
  syncRev?: number;
}

export interface SyncedSettingsPayload {
  athlete?: { value: AthleteProfile; updatedAt: string };
  schedule?: { value: ScheduleConfig; updatedAt: string };
  defaultWorkoutTimes?: { value: DefaultWorkoutTimes; updatedAt: string };
  notifications?: { value: PushNotificationConfig; updatedAt: string };
  themeColor?: { value: ThemeColorId; updatedAt: string };
  themeMode?: { value: ThemeMode; updatedAt: string };
}

export interface SyncDailyMetricsRecord {
  source: 'apple_health' | 'garmin';
  metrics: HealthDailyMetrics;
  updatedAt: string;
}

export interface SyncOtherActivityRecord {
  source: 'apple_health' | 'garmin';
  workout: HealthWorkoutUpload;
  updatedAt: string;
}

export interface SyncMutationBatch {
  plannedWorkouts?: SyncPlannedWorkout[];
  savedWorkouts?: SavedWorkout[];
  shoes?: Shoe[];
  courses?: MeasuredCourse[];
  races?: RaceEvent[];
  vdotEntries?: VdotHistoryEntry[];
  runShoes?: RunShoeAssignment[];
  runNotes?: RunNote[];
  runCorrections?: RunCorrection[];
  settings?: SyncedSettingsPayload;
  tombstones?: Array<{
    entityType: SyncEntityType;
    entityId: string;
    deletedAt: string;
  }>;
}

export interface SyncEntityBatch {
  plannedWorkouts: SyncPlannedWorkout[];
  savedWorkouts: SavedWorkout[];
  shoes: Shoe[];
  courses: MeasuredCourse[];
  races: RaceEvent[];
  vdotEntries: VdotHistoryEntry[];
  runShoes: RunShoeAssignment[];
  runNotes: RunNote[];
  runCorrections: RunCorrection[];
  settings?: SyncedSettingsPayload;
  // Tier 2 (included when `includeHealth` is true or rows changed)
  activityRuns: SyncedRun[];
  activityOthers: SyncOtherActivityRecord[];
  dailyMetrics: SyncDailyMetricsRecord[];
  // Tier 3 (server-owned coach artifacts)
  weeklyReviews: SyncWeeklyReview[];
  assessments: Array<AssessmentRecord & { unread?: boolean }>;
  roadmaps: MacrocycleRoadmap[];
  coachMemories: CoachMemory[];
  coachChatSessions: CoachChatSession[];
  coachChatMessages: CoachChatMessage[];
}

export interface SyncConflict {
  entityType: SyncEntityType;
  entityId: string;
  date?: string;
  reason: string;
  resolution: 'server_kept' | 'client_applied';
}

export interface SyncRequest {
  cursor: number;
  deviceId?: string;
  /** Dry-run check (used on first pair to preview overlapping plans without committing). */
  check?: boolean;
  /** Whether to include Tier 2 activity summaries and daily metrics in the pull response. */
  includeHealth?: boolean;
  changes?: SyncMutationBatch;
}

export interface SyncServerState {
  coachEnabled: boolean;
  dataSource: DataSourceMode;
  garminConnected: boolean;
  onboardingCompleted: boolean;
  appleHealthUploader?: { id?: string; name?: string };
}

export interface SyncResponse {
  cursor: number;
  serverTime: string;
  /** True when the server wiped data and the client should reset its local Tier 2/3 cache before applying. */
  resetRequired?: boolean;
  upserts: SyncEntityBatch;
  tombstones: SyncTombstone[];
  conflicts: SyncConflict[];
  serverState: SyncServerState;
}
