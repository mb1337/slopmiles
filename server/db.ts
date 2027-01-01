import {
  allWorkouts,
  asSecondRun,
  canHaveSecondRun,
  dayWorkouts,
  findWorkout,
  mapWorkouts,
  secondRunTime,
} from '../shared/doubles.js';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PushRelayRegistration } from './services/pushRelay.js';
import type {
  ApnsEnvironment,
  AiProviderMode,
  AppleHealthStatus,
  AppSettings,
  AssessmentRecord,
  AssessmentTriggerType,
  AthleteProfile,
  AuthSessionSummary,
  CoachChatActions,
  CoachChatMessage,
  CoachChatSession,
  CoachMemory,
  CoachMemoryCategory,
  DataSourceMode,
  DefaultWorkoutTimes,
  DeletedDataCounts,
  GarminStatus,
  GeneratorMode,
  HealthCharacteristics,
  HealthDailyMetrics,
  HealthDataSource,
  HealthWorkoutUpload,
  LiveRunsSyncState,
  MacrocycleRoadmap,
  PlannedWorkout,
  PushNotificationConfig,
  PushSubscriptionSummary,
  UnreadResponse,
  MeasuredCourse,
  RaceEvent,
  RoadmapPhase,
  RunCorrection,
  RunCorrectionFields,
  RunCorrectionOriginal,
  RunNote,
  RunShoeAssignment,
  SavedWorkout,
  ScheduleConfig,
  SchedulerLogEntry,
  Shoe,
  ShoeWithStats,
  SyncedRun,
  ThemeColorId,
  ThemeMode,
  WeeklyReportRecord,
  WeeklyReviewAnalysis,
  VdotHistoryEntry,
  VdotRecord,
  WorkoutTemplate,
  WorkoutPart,
} from '../shared/types.js';
import { MAX_HEART_RATE_RANGE } from '../shared/types.js';
import type { ModelChoice } from '../shared/aiModels.js';
import type { VdotDraft } from '../shared/vdot.js';
import { applyRunCorrections, stripRunCorrection } from '../shared/runCorrections.js';
import { applyRunNotes, stripRunNotes } from '../shared/runNotes.js';
import {
  applyRunShoes,
  computeShoesWithStats,
  normalizeAccentColor,
  sortShoesForDisplay,
  stripRunShoe,
} from '../shared/runShoes.js';
import { addDaysIso, buildTrainingWeeks, mergeRunsById } from '../shared/trainingWeeks.js';
import { applyFollowUpAnswers } from '../shared/followUpQuestions.js';
import { cutChatPreview } from '../shared/chatSessions.js';
import { toWorkoutCourse } from '../shared/courses.js';
import { historySourcesFor, isDataSourceMode, receivesRuns } from '../shared/dataSources.js';
import { DEFAULT_THEME_COLOR, isThemeColorId } from '../shared/pwaIcons.js';
import {
  getHealthWorkoutLocalDateIso,
  getLocalDateIso,
  getRunLocalDateIso,
  getWeekdayKeyFromDateIso,
  hasScheduledWorkoutActivity,
  isHealthStrengthActivity,
  isStrengthCompletionLocked,
  withSkippedParts,
  isValidIsoDate,
  matchHealthStrengthWorkoutsToPlan,
  matchSyncedRunsToPlan,
  canManuallyCompleteWorkout,
  withRestDayCompletion,
  normalizeDefaultWorkoutTimes,
  normalizeScheduledTime,
  normalizeStrengthAddon,
} from '../shared/workoutUtils.js';
import {
  isAgyCliInstalled,
  resolveAgyCliPath,
  splitLegacyAgyModelId,
} from './services/agyCli.js';
import { isCodexCliInstalled, resolveCodexCliPath } from './services/codexCli.js';
import {
  DEMO_UNAVAILABLE_IN_PRODUCTION_MESSAGE,
  isDemoDataAvailable,
} from './services/demoData.js';
import { getKnownModels, pickSummaryModel, resolveCoachModel } from './services/modelChoice.js';
import { isPiCliInstalled, resolvePiCliPath } from './services/piCli.js';
import { isClaudeCliInstalled, resolveClaudeCliPath } from './services/claudeCli.js';
import type { CliRunStats, CliRunStep } from './services/cliRuntime.js';
import type {
  SyncEntityType,
  SyncPlannedWorkout,
  SyncTombstone,
  SyncWeeklyReview,
} from '../shared/sync.js';
import {
  deleteAllShoeImageFiles,
  deleteShoeImageFile,
  hashShoeImageFile,
  resolveShoeImagePath,
} from './services/shoeImages.js';

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'slopmiles.db');
const db = new DatabaseSync(DB_PATH);
const isNewDatabase = !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'kv_store'").get();

export function closeDb(): void {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.close();
  } catch {
    // ignore if already closed
  }
}

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS kv_store (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS weekly_reports (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    amended_at TEXT,
    assessment_id TEXT,
    week_start_date TEXT NOT NULL,
    week_end_date TEXT NOT NULL,
    plan_start_date TEXT NOT NULL,
    plan_end_date TEXT NOT NULL,
    data_source TEXT NOT NULL,
    generator_mode TEXT NOT NULL,
    model_used TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    runs_count INTEGER NOT NULL,
    total_distance_km REAL NOT NULL,
    total_moving_seconds INTEGER NOT NULL,
    total_elevation_meters REAL NOT NULL,
    avg_heartrate REAL,
    runs_snapshot_json TEXT NOT NULL,
    analysis_json TEXT NOT NULL,
    plan_vdot_json TEXT
  );

  CREATE TABLE IF NOT EXISTS assessments (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated_at TEXT,
    window_start_date TEXT NOT NULL,
    window_end_date TEXT NOT NULL,
    lookback_days INTEGER NOT NULL,
    data_source TEXT NOT NULL,
    generator_mode TEXT NOT NULL,
    model_used TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    trigger_reason TEXT,
    race_id TEXT,
    race_name TEXT,
    roadmap_id TEXT,
    runs_count INTEGER NOT NULL,
    total_distance_km REAL NOT NULL,
    total_moving_seconds INTEGER NOT NULL,
    total_elevation_meters REAL NOT NULL,
    avg_heartrate REAL,
    markdown TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS roadmaps (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated_at TEXT,
    data_source TEXT NOT NULL,
    generator_mode TEXT NOT NULL,
    model_used TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    goal_race_id TEXT,
    goal_race_name TEXT,
    goal_race_date TEXT,
    source_assessment_id TEXT,
    phases_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS scheduler_logs (
    id TEXT PRIMARY KEY,
    timestamp TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    status TEXT NOT NULL,
    message TEXT NOT NULL,
    report_id TEXT
  );

  CREATE TABLE IF NOT EXISTS coach_runs (
    id TEXT PRIMARY KEY,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    label TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    status TEXT NOT NULL,
    error TEXT,
    external_id TEXT,
    stats TEXT,
    steps TEXT
  );

  CREATE TABLE IF NOT EXISTS decision_cache (
    key TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    answer_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS races (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    date TEXT NOT NULL,
    distance TEXT NOT NULL,
    goal_time TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    finish_time TEXT,
    finish_run_id TEXT
  );

  CREATE TABLE IF NOT EXISTS coach_memories (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    category TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    retired_at TEXT,
    retired_reason TEXT,
    kept_at TEXT
  );

  CREATE TABLE IF NOT EXISTS coach_chat_sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT
  );

  CREATE TABLE IF NOT EXISTS coach_chat_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    model_used TEXT,
    generator_mode TEXT,
    report_id TEXT,
    actions_json TEXT
  );

  CREATE TABLE IF NOT EXISTS auth_login_codes (
    code_hash TEXT PRIMARY KEY,
    id TEXT,
    label TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    session_id TEXT
  );

  CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT UNIQUE NOT NULL,
    label TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS run_corrections (
    run_id TEXT PRIMARY KEY,
    reason TEXT NOT NULL,
    overrides_json TEXT NOT NULL,
    original_snapshot_json TEXT,
    source TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS run_notes (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    content TEXT NOT NULL,
    source TEXT NOT NULL,
    session_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS shoes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    brand TEXT,
    initial_distance_meters REAL NOT NULL DEFAULT 0,
    max_distance_meters REAL,
    is_default INTEGER NOT NULL DEFAULT 0,
    retired INTEGER NOT NULL DEFAULT 0,
    retired_at TEXT,
    image_filename TEXT,
    image_mime TEXT,
    image_updated_at TEXT,
    notes TEXT,
    accent_color TEXT,
    curated_image_at TEXT,
    curated_json TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS run_shoes (
    run_id TEXT PRIMARY KEY,
    shoe_id TEXT NOT NULL,
    assigned_at TEXT NOT NULL
  );

  -- Workouts the athlete keeps to start again, on no day
  CREATE TABLE IF NOT EXISTS saved_workouts (
    id TEXT PRIMARY KEY,
    workout_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_used_at TEXT
  );

  CREATE TABLE IF NOT EXISTS courses (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    distance_meters REAL NOT NULL,
    start_json TEXT NOT NULL,
    end_json TEXT NOT NULL,
    splits_json TEXT NOT NULL,
    notes TEXT,
    is_track INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS synced_runs (
    id TEXT NOT NULL,
    source TEXT NOT NULL,
    start_date TEXT NOT NULL,
    start_date_local TEXT,
    local_date TEXT NOT NULL,
    run_json TEXT NOT NULL,
    first_synced_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (id, source)
  );

  CREATE TABLE IF NOT EXISTS health_workouts (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL DEFAULT 'apple_health',
    activity_type TEXT NOT NULL,
    is_run INTEGER NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    local_date TEXT NOT NULL,
    workout_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS health_daily_metrics (
    date TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'apple_health',
    metrics_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (date, source)
  );

  CREATE TABLE IF NOT EXISTS planned_workouts (
    id TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    report_id TEXT,
    data_source TEXT NOT NULL DEFAULT 'apple_health',
    origin TEXT NOT NULL DEFAULT 'manual',
    title TEXT NOT NULL,
    workout_type TEXT NOT NULL,
    scheduled_time TEXT,
    scheduled_time_customized INTEGER NOT NULL DEFAULT 0,
    target_distance_km REAL NOT NULL DEFAULT 0,
    target_duration_minutes REAL NOT NULL DEFAULT 0,
    target_pace_description TEXT NOT NULL DEFAULT '',
    target_hr_zone TEXT NOT NULL DEFAULT '',
    details TEXT NOT NULL DEFAULT '',
    rationale TEXT NOT NULL DEFAULT '',
    treadmill INTEGER NOT NULL DEFAULT 0,
    track INTEGER NOT NULL DEFAULT 0,
    course_id TEXT,
    course_snapshot_json TEXT,
    structure_json TEXT,
    strength_addon TEXT,
    strength_structure_json TEXT,
    athlete_notes TEXT,
    manual_completed INTEGER,
    manual_strength_completed INTEGER,
    workout_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    sync_rev INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS workout_matches (
    planned_workout_id TEXT NOT NULL,
    activity_id TEXT NOT NULL,
    match_kind TEXT NOT NULL,
    matched_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (planned_workout_id, activity_id, match_kind)
  );

  CREATE TABLE IF NOT EXISTS sync_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sync_tombstones (
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    sync_rev INTEGER NOT NULL,
    PRIMARY KEY (entity_type, entity_id)
  );

  CREATE TABLE IF NOT EXISTS blobs (
    hash TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    filename TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS vdot_history (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT UNIQUE NOT NULL,
    recorded_at TEXT NOT NULL,
    set_by TEXT NOT NULL,
    value REAL,
    source TEXT,
    detail TEXT,
    effort_date TEXT,
    run_id TEXT
  );

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    endpoint TEXT UNIQUE NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    label TEXT NOT NULL,
    user_agent TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_sent_at TEXT,
    last_error TEXT
  );

  CREATE TABLE IF NOT EXISTS apns_devices (
    id TEXT PRIMARY KEY,
    device_token TEXT UNIQUE NOT NULL,
    bundle_id TEXT NOT NULL,
    environment TEXT NOT NULL,
    label TEXT NOT NULL,
    auth_session_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_sent_at TEXT,
    last_error TEXT,
    relay_url TEXT,
    relay_credential TEXT,
    relay_encryption_key TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions (expires_at);
  CREATE INDEX IF NOT EXISTS idx_coach_chat_messages_session ON coach_chat_messages (session_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_run_notes_run_id ON run_notes (run_id, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_run_shoes_shoe_id ON run_shoes (shoe_id);
  CREATE INDEX IF NOT EXISTS idx_synced_runs_source_start ON synced_runs (source, start_date DESC);
  CREATE INDEX IF NOT EXISTS idx_synced_runs_source_local ON synced_runs (source, local_date DESC);
  CREATE INDEX IF NOT EXISTS idx_assessments_source_created ON assessments (data_source, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_roadmaps_source_end ON roadmaps (data_source, end_date DESC, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_push_subscriptions_updated ON push_subscriptions (updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_health_workouts_start ON health_workouts (start_date DESC);
  CREATE INDEX IF NOT EXISTS idx_planned_workouts_source_date ON planned_workouts (data_source, date);
  CREATE INDEX IF NOT EXISTS idx_planned_workouts_report ON planned_workouts (report_id);
  CREATE INDEX IF NOT EXISTS idx_planned_workouts_sync_rev ON planned_workouts (sync_rev);
  CREATE INDEX IF NOT EXISTS idx_sync_tombstones_rev ON sync_tombstones (sync_rev);
`);

// iOS devices that get their notifications through the push relay.
{
  const cols = new Set(
    (db.prepare('PRAGMA table_info(apns_devices)').all() as unknown as Array<{ name: string }>).map(
      (c) => c.name
    )
  );
  for (const col of ['relay_url', 'relay_credential', 'relay_encryption_key']) {
    if (!cols.has(col)) db.exec(`ALTER TABLE apns_devices ADD COLUMN ${col} TEXT`);
  }
}

// Scope health_workouts and health_daily_metrics by source so Apple Health and Garmin data stay
// isolated from each other while sharing the same analytics tables.
{
  const workoutCols = new Set(
    (
      db.prepare('PRAGMA table_info(health_workouts)').all() as unknown as Array<{ name: string }>
    ).map((c) => c.name)
  );
  if (!workoutCols.has('source')) {
    db.exec(`ALTER TABLE health_workouts ADD COLUMN source TEXT NOT NULL DEFAULT 'apple_health'`);
  }
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_health_workouts_source_start ON health_workouts (source, start_date DESC);`
  );
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_health_workouts_source_local ON health_workouts (source, local_date DESC);`
  );

  const dailyCols = new Set(
    (
      db.prepare('PRAGMA table_info(health_daily_metrics)').all() as unknown as Array<{ name: string }>
    ).map((c) => c.name)
  );
  if (!dailyCols.has('source')) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE health_daily_metrics_new (
        date TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'apple_health',
        metrics_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (date, source)
      );
      INSERT INTO health_daily_metrics_new (date, source, metrics_json, updated_at)
        SELECT date, 'apple_health', metrics_json, updated_at FROM health_daily_metrics;
      DROP TABLE health_daily_metrics;
      ALTER TABLE health_daily_metrics_new RENAME TO health_daily_metrics;
      COMMIT;
    `);
  }
}

// Backfill columns on pre-existing auth_login_codes tables for QR pairing status tracking.
{
  const cols = new Set(
    (
      db.prepare('PRAGMA table_info(auth_login_codes)').all() as unknown as Array<{ name: string }>
    ).map((c) => c.name)
  );
  if (!cols.has('id')) {
    db.exec('ALTER TABLE auth_login_codes ADD COLUMN id TEXT');
  }
  if (!cols.has('session_id')) {
    db.exec('ALTER TABLE auth_login_codes ADD COLUMN session_id TEXT');
  }
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_login_codes_id ON auth_login_codes (id) WHERE id IS NOT NULL'
  );
}

// A short summary of a long coach reply, shown under the chat's title in the chat list.
{
  const cols = new Set(
    (
      db.prepare('PRAGMA table_info(coach_chat_messages)').all() as unknown as Array<{ name: string }>
    ).map((c) => c.name)
  );
  if (!cols.has('summary')) {
    db.exec('ALTER TABLE coach_chat_messages ADD COLUMN summary TEXT');
  }
  // Claude's summaries were once saved as the JSON they came in, cut short. Without one, the list
  // shows the start of the reply.
  db.exec(`UPDATE coach_chat_messages SET summary = NULL WHERE summary LIKE '{%"summary"%'`);
}

// Set when the coach writes something, until a client reports that it was on screen.
for (const table of ['coach_chat_sessions', 'weekly_reports', 'assessments']) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'unread')) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN unread INTEGER NOT NULL DEFAULT 0`);
  }
}

// Notes the coach retired once they stopped being useful, and ones the athlete restored.
{
  const cols = new Set(
    (
      db.prepare('PRAGMA table_info(coach_memories)').all() as unknown as Array<{ name: string }>
    ).map((c) => c.name)
  );
  for (const col of ['retired_at', 'retired_reason', 'kept_at']) {
    if (!cols.has(col)) db.exec(`ALTER TABLE coach_memories ADD COLUMN ${col} TEXT`);
  }
}

// Race results.
{
  const cols = new Set(
    (db.prepare('PRAGMA table_info(races)').all() as unknown as Array<{ name: string }>).map(
      (c) => c.name
    )
  );
  // Race results & updated_at for sync LWW.
  for (const col of ['finish_time', 'finish_run_id', 'updated_at']) {
    if (!cols.has(col)) db.exec(`ALTER TABLE races ADD COLUMN ${col} TEXT`);
  }
  db.exec('UPDATE races SET updated_at = created_at WHERE updated_at IS NULL');
}

// Backfill the athlete-chosen shoe order on pre-existing shoes tables, keeping the order they
// were shown in before (primary first, then oldest).
{
  const cols = new Set(
    (db.prepare('PRAGMA table_info(shoes)').all() as unknown as Array<{ name: string }>).map(
      (c) => c.name
    )
  );
  if (!cols.has('sort_order')) {
    db.exec('ALTER TABLE shoes ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0');
    const ids = db
      .prepare('SELECT id FROM shoes ORDER BY retired ASC, is_default DESC, created_at ASC')
      .all() as unknown as Array<{ id: string }>;
    const update = db.prepare('UPDATE shoes SET sort_order = ? WHERE id = ?');
    ids.forEach((row, index) => update.run(index, row.id));
  }
  // The accent color, content hash, the photo a model last read (its image_updated_at), and what it wrote.
  for (const col of ['accent_color', 'image_hash', 'curated_image_at', 'curated_json']) {
    if (!cols.has(col)) db.exec(`ALTER TABLE shoes ADD COLUMN ${col} TEXT`);
  }
  // "Primary" shoes were replaced by the athlete's rotation order.
  db.exec('UPDATE shoes SET is_default = 0 WHERE is_default != 0');
}

// Monotonic sync_rev column across all syncable tables for incremental delta sync (`/api/sync`).
const SYNCABLE_TABLES = [
  'weekly_reports',
  'assessments',
  'roadmaps',
  'races',
  'coach_memories',
  'coach_chat_sessions',
  'coach_chat_messages',
  'run_corrections',
  'run_notes',
  'shoes',
  'run_shoes',
  'saved_workouts',
  'courses',
  'vdot_history',
  'synced_runs',
  'health_workouts',
  'health_daily_metrics',
] as const;

for (const table of SYNCABLE_TABLES) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'sync_rev')) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN sync_rev INTEGER NOT NULL DEFAULT 0`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_sync_rev ON ${table} (sync_rev)`);
}

function getSyncMeta(key: string): string | null {
  const row = db.prepare('SELECT value FROM sync_meta WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : null;
}

function setSyncMeta(key: string, value: string): void {
  db.prepare(
    'INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
}

export function getCurrentSyncRev(): number {
  const raw = getSyncMeta('sync_seq');
  const parsed = raw ? Number(raw) : 0;
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

export function nextSyncRev(): number {
  const next = getCurrentSyncRev() + 1;
  setSyncMeta('sync_seq', String(next));
  return next;
}

export function getSyncResetEpoch(): number {
  const raw = getSyncMeta('sync_reset_epoch');
  const parsed = raw ? Number(raw) : 0;
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

export function getSyncResetRev(): number {
  const raw = getSyncMeta('sync_reset_rev');
  const parsed = raw ? Number(raw) : 0;
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

export function recordSyncTombstone(
  entityType: SyncEntityType,
  entityId: string,
  deletedAt = new Date().toISOString()
): number {
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO sync_tombstones (entity_type, entity_id, deleted_at, sync_rev)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(entity_type, entity_id) DO UPDATE SET
       deleted_at = excluded.deleted_at,
       sync_rev = excluded.sync_rev`
  ).run(entityType, entityId, deletedAt, rev);
  return rev;
}

/** When the row was deleted here, unless it came back since. */
export function getSyncTombstoneDeletedAt(entityType: SyncEntityType, entityId: string): string | null {
  const row = db
    .prepare('SELECT deleted_at FROM sync_tombstones WHERE entity_type = ? AND entity_id = ?')
    .get(entityType, entityId) as { deleted_at: string } | undefined;
  return row?.deleted_at ?? null;
}

/** Tells paired phones that all runs, workouts and days of a source go. Call it before deleting them. */
function recordHealthSourceTombstones(source: HealthDataSource): void {
  const rev = nextSyncRev();
  const deletedAt = new Date().toISOString();
  for (const [entityType, select] of [
    ['activity_run', 'SELECT id AS key FROM synced_runs WHERE source = ?'],
    ['activity_other', 'SELECT id AS key FROM health_workouts WHERE source = ? AND is_run = 0'],
    ['daily_metrics', 'SELECT date AS key FROM health_daily_metrics WHERE source = ?'],
  ] as const) {
    db.prepare(
      `INSERT INTO sync_tombstones (entity_type, entity_id, deleted_at, sync_rev)
       SELECT ?, ? || ':' || key, ?, ? FROM (${select}) WHERE true
       ON CONFLICT(entity_type, entity_id) DO UPDATE SET
         deleted_at = excluded.deleted_at,
         sync_rev = excluded.sync_rev`
    ).run(entityType, source, deletedAt, rev, source);
  }
}

export function clearSyncTombstone(entityType: SyncEntityType, entityId: string): void {
  db.prepare('DELETE FROM sync_tombstones WHERE entity_type = ? AND entity_id = ?').run(
    entityType,
    entityId
  );
}

const SYNCED_SETTINGS_KV_KEYS = new Set([
  'athlete_profile',
  'schedule_config',
  'default_workout_times',
  'push_notification_config',
  'theme_color',
  'theme_mode',
]);

export function getSettingsSyncRev(): number {
  const raw = getSyncMeta('settings_sync_rev');
  const parsed = raw ? Number(raw) : 0;
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

function bumpSettingsSyncRev(): number {
  const rev = nextSyncRev();
  setSyncMeta('settings_sync_rev', String(rev));
  return rev;
}

function writePlannedWorkoutRow(
  workout: PlannedWorkout,
  meta: {
    reportId: string | null;
    dataSource: DataSourceMode;
    origin: 'manual' | 'coach';
    createdAt: string;
    updatedAt: string;
    syncRev: number;
  }
): void {
  const manualCompleted =
    workout.completionSource === 'manual' ? (workout.completed ? 1 : 0) : null;
  const manualStrengthCompleted =
    workout.strengthCompletionSource === 'manual' ? (workout.strengthCompleted ? 1 : 0) : null;
  db.prepare(
    `INSERT INTO planned_workouts (
       id, date, report_id, data_source, origin, title, workout_type,
       scheduled_time, scheduled_time_customized, target_distance_km, target_duration_minutes,
       target_pace_description, target_hr_zone, details, rationale,
       treadmill, track, course_id, course_snapshot_json, structure_json,
       strength_addon, strength_structure_json, athlete_notes,
       manual_completed, manual_strength_completed, workout_json,
       created_at, updated_at, sync_rev
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       date = excluded.date,
       report_id = excluded.report_id,
       data_source = excluded.data_source,
       origin = excluded.origin,
       title = excluded.title,
       workout_type = excluded.workout_type,
       scheduled_time = excluded.scheduled_time,
       scheduled_time_customized = excluded.scheduled_time_customized,
       target_distance_km = excluded.target_distance_km,
       target_duration_minutes = excluded.target_duration_minutes,
       target_pace_description = excluded.target_pace_description,
       target_hr_zone = excluded.target_hr_zone,
       details = excluded.details,
       rationale = excluded.rationale,
       treadmill = excluded.treadmill,
       track = excluded.track,
       course_id = excluded.course_id,
       course_snapshot_json = excluded.course_snapshot_json,
       structure_json = excluded.structure_json,
       strength_addon = excluded.strength_addon,
       strength_structure_json = excluded.strength_structure_json,
       athlete_notes = excluded.athlete_notes,
       manual_completed = excluded.manual_completed,
       manual_strength_completed = excluded.manual_strength_completed,
       workout_json = excluded.workout_json,
       updated_at = excluded.updated_at,
       sync_rev = excluded.sync_rev`
  ).run(
    workout.id,
    workout.date,
    meta.reportId,
    meta.dataSource,
    meta.origin,
    workout.title,
    workout.workoutType,
    workout.scheduledTime ?? null,
    workout.scheduledTimeCustomized ? 1 : 0,
    workout.targetDistanceKm ?? 0,
    workout.targetDurationMinutes ?? 0,
    workout.targetPaceDescription ?? '',
    workout.targetHrZone ?? '',
    workout.details ?? '',
    workout.rationale ?? '',
    workout.treadmill ? 1 : 0,
    workout.track ? 1 : 0,
    workout.course?.id ?? null,
    workout.course ? JSON.stringify(workout.course) : null,
    workout.structure ? JSON.stringify(workout.structure) : null,
    workout.strengthAddon ?? null,
    workout.strengthStructure ? JSON.stringify(workout.strengthStructure) : null,
    workout.athleteNotes ?? null,
    manualCompleted,
    manualStrengthCompleted,
    JSON.stringify(workout),
    meta.createdAt,
    meta.updatedAt,
    meta.syncRev
  );
  clearSyncTombstone('planned_workout', workout.id);

  // Sync derived workout_matches cache for this planned workout.
  db.prepare('DELETE FROM workout_matches WHERE planned_workout_id = ?').run(workout.id);
  const insertMatch = db.prepare(
    `INSERT OR REPLACE INTO workout_matches (planned_workout_id, activity_id, match_kind, matched_json, updated_at)
     VALUES (?, ?, ?, ?, ?)`
  );
  const runs = workout.matchedRuns ?? (workout.matchedRun ? [workout.matchedRun] : []);
  for (const run of runs) {
    if (run?.runId) {
      insertMatch.run(workout.id, run.runId, 'run', JSON.stringify(run), meta.updatedAt);
    }
  }
  if (workout.matchedStrength?.workoutId) {
    insertMatch.run(
      workout.id,
      workout.matchedStrength.workoutId,
      'strength',
      JSON.stringify(workout.matchedStrength),
      meta.updatedAt
    );
  }
}

/**
 * What the athlete or the coach wrote in a workout, without what its runs add. Only a change to this
 * counts as newer than an edit made on a phone meanwhile.
 */
function authoredWorkout(workout: PlannedWorkout, todayIso: string): string {
  const {
    matchedRun: _run,
    matchedRuns: _runs,
    matchedStrength: _strength,
    completed,
    completionSource,
    strengthCompleted,
    strengthCompletionSource,
    secondRun,
    ...authored
  } = normalizeStoredWorkout(workout, todayIso);
  const parts = {
    ...authored,
    ...(secondRun ? { secondRun: authoredWorkout(secondRun, todayIso) } : {}),
    ...(completionSource === 'manual' ? { completed } : {}),
    ...(strengthCompletionSource === 'manual' ? { strengthCompleted } : {}),
  };
  return JSON.stringify(Object.entries(parts).filter(([, value]) => value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function syncPlannedWorkoutsForReport(
  report: WeeklyReportRecord,
  options?: { nowIso?: string; syncRev?: number }
): void {
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const todayIso = getLocalTodayIso(getScheduleConfig().timezone);
  const origin: 'manual' | 'coach' = report.generatorMode === 'manual' ? 'manual' : 'coach';
  const existingRows = db
    .prepare('SELECT id, workout_json, created_at, updated_at FROM planned_workouts WHERE report_id = ?')
    .all(report.id) as unknown as Array<{
    id: string;
    workout_json: string;
    created_at: string;
    updated_at: string;
  }>;
  const existingById = new Map(existingRows.map((r) => [r.id, r]));
  const lookupAny = db.prepare('SELECT id, workout_json, created_at, updated_at FROM planned_workouts WHERE id = ?');
  const incomingIds = new Set<string>();

  for (const workout of report.analysis.plan ?? []) {
    if (!workout?.id) continue;
    incomingIds.add(workout.id);
    const prev =
      existingById.get(workout.id) ??
      (lookupAny.get(workout.id) as
        | { id: string; workout_json: string; created_at: string; updated_at: string }
        | undefined);
    const nextJson = JSON.stringify(workout);
    if (prev && prev.workout_json === nextJson && existingById.has(workout.id)) continue;
    const rev = options?.syncRev ?? nextSyncRev();
    const isUnchanged =
      prev &&
      authoredWorkout(JSON.parse(prev.workout_json) as PlannedWorkout, todayIso) === authoredWorkout(workout, todayIso);
    writePlannedWorkoutRow(workout, {
      reportId: report.id,
      dataSource: report.dataSource,
      origin,
      createdAt: prev?.created_at ?? report.createdAt ?? nowIso,
      updatedAt: isUnchanged ? prev.updated_at : nowIso,
      syncRev: rev,
    });
  }

  for (const prev of existingRows) {
    if (!incomingIds.has(prev.id)) {
      db.prepare('DELETE FROM workout_matches WHERE planned_workout_id = ?').run(prev.id);
      db.prepare('DELETE FROM planned_workouts WHERE id = ?').run(prev.id);
      recordSyncTombstone('planned_workout', prev.id, nowIso);
    }
  }
}

// One-time lossless in-place migration for existing server databases:
// 1. Backfill `planned_workouts` + `workout_matches` from existing `weekly_reports.analysis_json`.
// 2. Backfill `shoes.image_hash` + `blobs` from existing shoe image files.
// 3. Stamp initial `sync_rev = 1` on existing rows so newly paired clients pull everything from cursor 0.
if (!getSyncMeta('migrated_local_first_v1')) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const initialRev = Math.max(1, nextSyncRev());
    const nowIso = new Date().toISOString();

    const reportRows = db
      .prepare('SELECT id, created_at, data_source, generator_mode, analysis_json FROM weekly_reports')
      .all() as unknown as Array<{
      id: string;
      created_at: string;
      data_source: DataSourceMode;
      generator_mode: GeneratorMode;
      analysis_json: string;
    }>;

    for (const row of reportRows) {
      let plan: PlannedWorkout[] = [];
      try {
        const parsed = JSON.parse(row.analysis_json) as WeeklyReviewAnalysis;
        if (Array.isArray(parsed?.plan)) plan = parsed.plan;
      } catch {
        plan = [];
      }
      const origin: 'manual' | 'coach' = row.generator_mode === 'manual' ? 'manual' : 'coach';
      for (const workout of plan) {
        if (!workout?.id) continue;
        writePlannedWorkoutRow(workout, {
          reportId: row.id,
          dataSource: row.data_source,
          origin,
          createdAt: row.created_at || nowIso,
          updatedAt: row.created_at || nowIso,
          syncRev: initialRev,
        });
      }
    }

    // Backfill content hashes for existing shoe photos.
    const shoeRows = db
      .prepare('SELECT id, image_filename, image_mime FROM shoes WHERE image_filename IS NOT NULL AND image_hash IS NULL')
      .all() as unknown as Array<{ id: string; image_filename: string; image_mime: string | null }>;
    for (const shoe of shoeRows) {
      const hash = hashShoeImageFile(shoe.image_filename);
      if (hash) {
        db.prepare('UPDATE shoes SET image_hash = ? WHERE id = ?').run(hash, shoe.id);
      }
    }

    for (const table of SYNCABLE_TABLES) {
      db.prepare(`UPDATE ${table} SET sync_rev = ? WHERE sync_rev = 0`).run(initialRev);
    }
    if (getSettingsSyncRev() === 0) {
      setSyncMeta('settings_sync_rev', String(initialRev));
    }
    setSyncMeta('migrated_local_first_v1', nowIso);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

removeStravaData();

/**
 * Strava import was removed, and its API terms require deleting Strava data once an app stops
 * using it. Deletes the imported runs (with their corrections, notes and shoe tags), the run
 * snapshots and matched runs that copied them into reviews, and the saved tokens, client
 * secrets and webhook state. Plans, reviews, assessments and roadmaps move to the Apple Health
 * history so the training plan carries on. A shoe keeps the mileage of its Strava runs as
 * starting mileage, and a workout a Strava run completed stays completed. Runs once: after it,
 * nothing is left for it to find.
 */
export function removeStravaData(): void {
  const LEGACY = 'strava_api';
  const runRows = db
    .prepare('SELECT id, run_json FROM synced_runs WHERE source = ?')
    .all(LEGACY) as unknown as Array<{ id: string; run_json: string }>;
  const stravaRunIds = new Set(runRows.map((row) => row.id));
  const reportRows = db
    .prepare(
      `SELECT id, data_source, runs_snapshot_json, analysis_json FROM weekly_reports
       WHERE data_source = ? OR runs_snapshot_json LIKE '%"source":"strava_api"%'`
    )
    .all(LEGACY) as unknown as Array<{
    id: string;
    data_source: string;
    runs_snapshot_json: string;
    analysis_json: string;
  }>;
  const kvKeys = ['strava_tokens', 'strava_webhook', 'secrets'];
  const hasLegacyKv =
    Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM kv_store WHERE key IN (?, ?, ?)
             OR (key IN ('data_source', 'live_runs_cache') AND value LIKE '%strava_api%')`
          )
          .get(...kvKeys) as { n: number }
      ).n
    ) > 0;
  const hasLegacyRecords =
    Number(
      (
        db
          .prepare(
            `SELECT (SELECT COUNT(*) FROM assessments WHERE data_source = ?)
                  + (SELECT COUNT(*) FROM roadmaps WHERE data_source = ?) AS n`
          )
          .get(LEGACY, LEGACY) as { n: number }
      ).n
    ) > 0;
  if (runRows.length === 0 && reportRows.length === 0 && !hasLegacyKv && !hasLegacyRecords) return;

  const parse = <T>(json: string | null | undefined): T | null => {
    if (!json) return null;
    try {
      return JSON.parse(json) as T;
    } catch {
      return null;
    }
  };

  // Snapshots in reviews can hold Strava runs that have since left synced_runs.
  for (const row of reportRows) {
    for (const run of parse<Array<{ id?: string; source?: string }>>(row.runs_snapshot_json) ?? []) {
      if (run?.source === LEGACY && run.id) stravaRunIds.add(run.id);
    }
  }

  db.exec('BEGIN');
  try {
    // Shoe mileage is the sum of its tagged runs, so fold the Strava runs' distance into the
    // shoe's starting mileage before they go.
    const corrections = new Map(
      (
        db.prepare('SELECT run_id, overrides_json FROM run_corrections').all() as unknown as Array<{
          run_id: string;
          overrides_json: string;
        }>
      ).map((row) => [row.run_id, parse<{ distanceMeters?: number }>(row.overrides_json)])
    );
    const shoeTags = db.prepare('SELECT shoe_id FROM run_shoes WHERE run_id = ?');
    const addShoeDistance = db.prepare(
      'UPDATE shoes SET initial_distance_meters = initial_distance_meters + ? WHERE id = ?'
    );
    for (const row of runRows) {
      const tag = shoeTags.get(row.id) as { shoe_id: string } | undefined;
      if (!tag) continue;
      const run = parse<{ distanceMeters?: number }>(row.run_json);
      const distance = corrections.get(row.id)?.distanceMeters ?? run?.distanceMeters;
      if (typeof distance === 'number' && Number.isFinite(distance) && distance > 0) {
        addShoeDistance.run(distance, tag.shoe_id);
      }
    }

    const deleteForRun = [
      db.prepare('DELETE FROM run_shoes WHERE run_id = ?'),
      db.prepare('DELETE FROM run_corrections WHERE run_id = ?'),
      db.prepare('DELETE FROM run_notes WHERE run_id = ?'),
    ];
    for (const id of stravaRunIds) {
      for (const stmt of deleteForRun) stmt.run(id);
    }
    db.prepare('DELETE FROM synced_runs WHERE source = ?').run(LEGACY);

    // Reviews: drop Strava runs from the snapshot and from the plan's matched runs. A workout a
    // Strava run completed stays completed, as a manual check, until an Apple Health run matches it.
    type LegacyWorkout = {
      completed?: boolean;
      completionSource?: string;
      matchedRun?: { runId?: string; distanceMeters?: number };
      matchedRuns?: Array<{ runId?: string; distanceMeters?: number }>;
    };
    const updateReport = db.prepare(
      'UPDATE weekly_reports SET data_source = ?, runs_snapshot_json = ?, analysis_json = ? WHERE id = ?'
    );
    for (const row of reportRows) {
      const snapshot = (parse<Array<{ id?: string; source?: string }>>(row.runs_snapshot_json) ?? []).filter(
        (run) => run?.source !== LEGACY
      );
      const analysis = parse<{ plan?: LegacyWorkout[] }>(row.analysis_json);
      if (analysis && Array.isArray(analysis.plan)) {
        analysis.plan = analysis.plan.map((workout) => {
          const runs = workout.matchedRuns ?? (workout.matchedRun ? [workout.matchedRun] : []);
          if (!runs.some((run) => run?.runId && stravaRunIds.has(run.runId))) return workout;
          const { matchedRun: _run, matchedRuns: _runs, ...rest } = workout;
          const kept = runs.filter((run) => !run?.runId || !stravaRunIds.has(run.runId));
          if (kept.length > 0) {
            const main = kept.reduce((a, b) => ((b.distanceMeters ?? 0) > (a.distanceMeters ?? 0) ? b : a));
            return { ...rest, matchedRuns: kept, matchedRun: main };
          }
          return workout.completed ? { ...rest, completed: true, completionSource: 'manual' } : rest;
        });
      }
      updateReport.run(
        row.data_source === LEGACY ? 'apple_health' : row.data_source,
        JSON.stringify(snapshot),
        analysis ? JSON.stringify(analysis) : row.analysis_json,
        row.id
      );
    }
    db.prepare("UPDATE assessments SET data_source = 'apple_health' WHERE data_source = ?").run(LEGACY);
    db.prepare("UPDATE roadmaps SET data_source = 'apple_health' WHERE data_source = ?").run(LEGACY);

    db.prepare('DELETE FROM kv_store WHERE key IN (?, ?, ?)').run(...kvKeys);
    db.prepare("DELETE FROM kv_store WHERE key = 'live_runs_cache' AND value LIKE '%strava_api%'").run();
    db.prepare(
      `UPDATE kv_store SET value = '"apple_health"' WHERE key = 'data_source' AND value = '"strava_api"'`
    ).run();
    // Cached coach decisions can quote the deleted runs.
    if (stravaRunIds.size > 0) db.prepare('DELETE FROM decision_cache').run();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  console.log(`[db] Removed Strava data: ${stravaRunIds.size} runs, ${reportRows.length} reviews updated`);
}

/** A fresh install starts blank: onboarding asks for each of these instead of assuming them. */
const DEFAULT_ATHLETE: AthleteProfile = {
  name: '',
  goalEvent: '',
  runDaysPerWeek: null,
  preferredLongRunDay: '',
  units: 'mi',
  location: '', // Optional; only asked for in Settings.
  injuriesOrConstraints: '',
  coachingPhilosophy: '',
  strengthDaysPerWeek: 0,
  strengthEquipment: '',
  strengthNotes: '',
};

const DEFAULT_SCHEDULE: ScheduleConfig = {
  enabled: true,
  dayOfWeek: 0, // Sunday
  hour: 19,
  minute: 0,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago',
  lookbackDays: 7,
  assessmentLookbackDays: 84, // 12 weeks default for multi-week & initial assessments
};

const DEFAULT_PUSH_NOTIFICATION_CONFIG: PushNotificationConfig = {
  workoutsEnabled: true,
  workoutLeadMinutes: 30,
  weeklyReviewsEnabled: true,
  assessmentsEnabled: true,
  chatRepliesEnabled: true,
};

export interface StoredVapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
  createdAt: string;
}

export interface StoredPushSubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  userAgent: string | null;
  createdAt: string;
  updatedAt: string;
  lastSentAt?: string;
  lastError?: string;
}

function getKv<T>(key: string): T | null {
  const row = db.prepare('SELECT value FROM kv_store WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

function setKv(key: string, value: unknown): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO kv_store (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, JSON.stringify(value), now);
  if (SYNCED_SETTINGS_KV_KEYS.has(key)) {
    bumpSettingsSyncRev();
  }
}

export function getKvUpdatedAt(key: string): string | null {
  const row = db.prepare('SELECT updated_at FROM kv_store WHERE key = ?').get(key) as
    | { updated_at: string }
    | undefined;
  return row?.updated_at ?? null;
}

/** Keeps when a synced setting was really changed, so a change made elsewhere meanwhile still counts as newer. */
export function setKvUpdatedAt(key: string, updatedAt: string): void {
  db.prepare('UPDATE kv_store SET updated_at = ? WHERE key = ? AND updated_at > ?').run(updatedAt, key, updatedAt);
}

/** Makes a synced setting newer than a version from elsewhere, whose clock can be ahead, so that it's taken there. */
export function outdateKvVersion(key: string, version: string): void {
  const after = new Date((Date.parse(version) || 0) + 1).toISOString();
  db.prepare('UPDATE kv_store SET updated_at = ? WHERE key = ? AND updated_at < ?').run(after, key, after);
}

function touchCoachContextUpdatedAt(): void {
  setKv('coach_context_updated_at', new Date().toISOString());
}

const ONBOARDING_COMPLETED_KEY = 'onboarding_completed_at';

export function isOnboardingCompleted(): boolean {
  return Boolean(getKv<string>(ONBOARDING_COMPLETED_KEY));
}

/** Marks onboarding finished, or (false) asks every app to show it again. */
export function saveOnboardingCompleted(completed: boolean): void {
  if (completed) {
    if (!isOnboardingCompleted()) setKv(ONBOARDING_COMPLETED_KEY, new Date().toISOString());
  } else {
    db.prepare('DELETE FROM kv_store WHERE key = ?').run(ONBOARDING_COMPLETED_KEY);
  }
}

const COACH_ENABLED_KEY = 'coach_enabled';
// Servers from before the coach could be turned off keep theirs.
if (isNewDatabase) setKv(COACH_ENABLED_KEY, false);

/** Whether the AI coach may run at all. `assertCoachEnabled` in services/coachSwitch.ts enforces it. */
export function isCoachEnabled(): boolean {
  return getKv<boolean>(COACH_ENABLED_KEY) !== false;
}

export function saveCoachEnabled(enabled: boolean): void {
  setKv(COACH_ENABLED_KEY, enabled);
}

export function getAthleteProfile(): AthleteProfile {
  return { ...DEFAULT_ATHLETE, ...(getKv<Partial<AthleteProfile>>('athlete_profile') ?? {}) };
}

const ATHLETE_TEXT_LIMITS: Record<
  Exclude<keyof AthleteProfile, 'runDaysPerWeek' | 'units' | 'strengthDaysPerWeek' | 'maxHeartRate'>,
  number
> = {
  name: 120,
  goalEvent: 500,
  preferredLongRunDay: 20,
  location: 200,
  injuriesOrConstraints: 10_000,
  coachingPhilosophy: 10_000,
  strengthEquipment: 2_000,
  strengthNotes: 10_000,
};

/**
 * Keeps only known profile fields with valid values from an untrusted patch (`PUT /api/settings`),
 * so a bad value can never reach the coach prompts or break a native client's decoding.
 */
export function sanitizeAthleteProfilePatch(raw: unknown): Partial<AthleteProfile> {
  if (!raw || typeof raw !== 'object') return {};
  const input = raw as Record<string, unknown>;
  const patch: Partial<AthleteProfile> = {};
  for (const [key, limit] of Object.entries(ATHLETE_TEXT_LIMITS) as Array<
    [keyof typeof ATHLETE_TEXT_LIMITS, number]
  >) {
    const value = input[key];
    if (typeof value === 'string') patch[key] = value.slice(0, limit);
  }
  if ('runDaysPerWeek' in input) {
    const value = input.runDaysPerWeek;
    if (value === null) {
      patch.runDaysPerWeek = null;
    } else if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 7) {
      patch.runDaysPerWeek = value;
    }
  }
  if (input.units === 'mi' || input.units === 'km') patch.units = input.units;
  const strength = input.strengthDaysPerWeek;
  if (typeof strength === 'number' && Number.isInteger(strength) && strength >= 0 && strength <= 7) {
    patch.strengthDaysPerWeek = strength;
  }
  const maxHeartRate = input.maxHeartRate;
  if (
    maxHeartRate === null ||
    (typeof maxHeartRate === 'number' &&
      Number.isInteger(maxHeartRate) &&
      maxHeartRate >= MAX_HEART_RATE_RANGE.min &&
      maxHeartRate <= MAX_HEART_RATE_RANGE.max)
  ) {
    patch.maxHeartRate = maxHeartRate;
  }
  return patch;
}

export function saveAthleteProfile(patch: Partial<AthleteProfile>): AthleteProfile {
  const next = { ...getAthleteProfile(), ...sanitizeAthleteProfilePatch(patch) };
  setKv('athlete_profile', next);
  return next;
}

function normalizePositiveInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function isScheduleInteger(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
}

function isScheduleTimezone(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    if (value.trim()) new Intl.DateTimeFormat('en', { timeZone: value.trim() });
    return true;
  } catch {
    return false;
  }
}

export function getScheduleConfig(): ScheduleConfig {
  const stored = getKv<Partial<ScheduleConfig>>('schedule_config') ?? {};
  const raw = { ...DEFAULT_SCHEDULE, ...stored };
  const assessmentLookbackDays = normalizePositiveInt(
    stored.assessmentLookbackDays ?? DEFAULT_SCHEDULE.assessmentLookbackDays,
    DEFAULT_SCHEDULE.assessmentLookbackDays,
    14,
    365
  );
  return {
    ...raw,
    enabled: isCoachEnabled(),
    dayOfWeek: isScheduleInteger(raw.dayOfWeek, 6) ? raw.dayOfWeek : DEFAULT_SCHEDULE.dayOfWeek,
    hour: isScheduleInteger(raw.hour, 23) ? raw.hour : DEFAULT_SCHEDULE.hour,
    minute: isScheduleInteger(raw.minute, 59) ? raw.minute : DEFAULT_SCHEDULE.minute,
    timezone: isScheduleTimezone(raw.timezone) ? raw.timezone.trim() : DEFAULT_SCHEDULE.timezone,
    lookbackDays: normalizePositiveInt(raw.lookbackDays, DEFAULT_SCHEDULE.lookbackDays, 1, 90),
    assessmentLookbackDays,
  };
}

export function saveScheduleConfig(patch: Partial<ScheduleConfig>): ScheduleConfig {
  const merged = { ...getScheduleConfig(), ...patch, enabled: isCoachEnabled() };
  if (!isScheduleTimezone(merged.timezone)) {
    throw new Error('Enter a valid timezone, such as America/Chicago.');
  }
  if (
    !isScheduleInteger(merged.dayOfWeek, 6) ||
    !isScheduleInteger(merged.hour, 23) ||
    !isScheduleInteger(merged.minute, 59)
  ) {
    throw new Error('Enter a valid review day and time.');
  }
  const assessmentLookbackDays = normalizePositiveInt(
    patch.assessmentLookbackDays ?? merged.assessmentLookbackDays,
    DEFAULT_SCHEDULE.assessmentLookbackDays,
    14,
    365
  );
  const next: ScheduleConfig = {
    ...merged,
    timezone: merged.timezone.trim(),
    lookbackDays: normalizePositiveInt(merged.lookbackDays, DEFAULT_SCHEDULE.lookbackDays, 1, 90),
    assessmentLookbackDays,
  };
  setKv('schedule_config', next);
  return next;
}

export function getDefaultWorkoutTimes(): DefaultWorkoutTimes {
  const stored = getKv<Partial<DefaultWorkoutTimes>>('default_workout_times');
  return normalizeDefaultWorkoutTimes(stored);
}

function getLocalTodayIso(timezone?: string): string {
  return getLocalDateIso(new Date(), timezone);
}

export function saveDefaultWorkoutTimes(
  patch: Partial<DefaultWorkoutTimes>,
  options?: { syncUpcomingPlans?: boolean; todayIso?: string }
): { defaultWorkoutTimes: DefaultWorkoutTimes; updatedReports: WeeklyReportRecord[] } {
  const current = getDefaultWorkoutTimes();
  const next = normalizeDefaultWorkoutTimes({ ...current, ...patch });
  setKv('default_workout_times', next);

  const updatedReports: WeeklyReportRecord[] = [];
  if (options?.syncUpcomingPlans !== false) {
    const todayIso = options?.todayIso ?? getLocalTodayIso(getScheduleConfig().timezone);
    const reports = listWeeklyReports(-1).filter((report) => report.planEndDate >= todayIso);
    for (const report of reports) {
      let changed = false;
      const updatedPlan = report.analysis.plan.map((workout) => {
        if (!hasScheduledWorkoutActivity(workout)) return workout;
        if (workout.date < todayIso || workout.completed || workout.scheduledTimeCustomized) {
          return workout;
        }
        const expected = next[getWeekdayKeyFromDateIso(workout.date)];
        if (workout.scheduledTime === expected) return workout;
        changed = true;
        return {
          ...workout,
          scheduledTime: expected,
        };
      });
      if (changed) {
        const updatedReport: WeeklyReportRecord = {
          ...report,
          analysis: {
            ...report.analysis,
            plan: updatedPlan,
          },
        };
        saveWeeklyReport(updatedReport);
        updatedReports.push(updatedReport);
      }
    }
  }

  return { defaultWorkoutTimes: next, updatedReports };
}

export function getPushNotificationConfig(): PushNotificationConfig {
  const stored = getKv<Partial<PushNotificationConfig>>('push_notification_config') ?? {};
  const merged = { ...DEFAULT_PUSH_NOTIFICATION_CONFIG, ...stored };
  return {
    workoutsEnabled: Boolean(merged.workoutsEnabled),
    workoutLeadMinutes: normalizePositiveInt(
      merged.workoutLeadMinutes,
      DEFAULT_PUSH_NOTIFICATION_CONFIG.workoutLeadMinutes,
      0,
      1440
    ),
    weeklyReviewsEnabled: Boolean(merged.weeklyReviewsEnabled),
    assessmentsEnabled: Boolean(merged.assessmentsEnabled),
    chatRepliesEnabled: Boolean(merged.chatRepliesEnabled),
  };
}

export function savePushNotificationConfig(
  patch: Partial<PushNotificationConfig>
): PushNotificationConfig {
  const current = getPushNotificationConfig();
  const next: PushNotificationConfig = {
    workoutsEnabled:
      patch.workoutsEnabled !== undefined ? Boolean(patch.workoutsEnabled) : current.workoutsEnabled,
    workoutLeadMinutes: normalizePositiveInt(
      patch.workoutLeadMinutes ?? current.workoutLeadMinutes,
      current.workoutLeadMinutes,
      0,
      1440
    ),
    weeklyReviewsEnabled:
      patch.weeklyReviewsEnabled !== undefined
        ? Boolean(patch.weeklyReviewsEnabled)
        : current.weeklyReviewsEnabled,
    assessmentsEnabled:
      patch.assessmentsEnabled !== undefined
        ? Boolean(patch.assessmentsEnabled)
        : current.assessmentsEnabled,
    chatRepliesEnabled:
      patch.chatRepliesEnabled !== undefined
        ? Boolean(patch.chatRepliesEnabled)
        : current.chatRepliesEnabled,
  };
  setKv('push_notification_config', next);
  return next;
}

export function getStoredVapidKeys(): StoredVapidKeys | null {
  return getKv<StoredVapidKeys>('push_vapid_keys');
}

export function saveStoredVapidKeys(keys: StoredVapidKeys): void {
  setKv('push_vapid_keys', keys);
}

export function hasSentWorkoutPush(dataSource: DataSourceMode, dedupKey: string): boolean {
  const raw = getKv<Record<string, string> | string>(`push_workout_sent:${dataSource}`);
  if (!raw || typeof raw !== 'object') return false;
  return Object.hasOwn(raw, dedupKey);
}

export function markSentWorkoutPush(
  dataSource: DataSourceMode,
  dedupKey: string,
  workoutDateIso: string
): void {
  const raw = getKv<Record<string, string> | string>(`push_workout_sent:${dataSource}`);
  const map: Record<string, string> =
    raw && typeof raw === 'object' ? { ...raw } : {};
  map[dedupKey] = workoutDateIso;

  // Prune sent markers older than 7 days so the kv entry stays tiny
  const cutoffDate = new Date(`${workoutDateIso.slice(0, 10)}T12:00:00Z`);
  if (!Number.isNaN(cutoffDate.getTime())) {
    cutoffDate.setUTCDate(cutoffDate.getUTCDate() - 7);
    const cutoffIso = cutoffDate.toISOString().slice(0, 10);
    for (const [k, d] of Object.entries(map)) {
      if (d < cutoffIso) delete map[k];
    }
  }
  setKv(`push_workout_sent:${dataSource}`, map);
}

export function getLiveRunsCache(): LiveRunsSyncState | null {
  return getKv<LiveRunsSyncState>('live_runs_cache');
}

export function saveLiveRunsCache(cache: LiveRunsSyncState | null): void {
  if (!cache) {
    db.prepare('DELETE FROM kv_store WHERE key = ?').run('live_runs_cache');
    return;
  }
  setKv('live_runs_cache', cache);
}

interface SyncedRunRow {
  id: string;
  source: DataSourceMode;
  start_date: string;
  start_date_local: string | null;
  local_date: string;
  run_json: string;
  first_synced_at: string;
  updated_at: string;
}

function mergePersistedRunDetails(existing: SyncedRun | null, incoming: SyncedRun): SyncedRun {
  const cleanIncoming = stripRunShoe(stripRunNotes(stripRunCorrection(incoming)));
  if (!existing) return cleanIncoming;
  const cleanExisting = stripRunShoe(stripRunNotes(stripRunCorrection(existing)));
  return {
    ...cleanExisting,
    ...cleanIncoming,
    startDateLocal: cleanIncoming.startDateLocal ?? cleanExisting.startDateLocal,
    maxSpeedMps:
      cleanIncoming.maxSpeedMps !== undefined
        ? cleanIncoming.maxSpeedMps
        : cleanExisting.maxSpeedMps,
    averageCadence:
      cleanIncoming.averageCadence !== undefined
        ? cleanIncoming.averageCadence
        : cleanExisting.averageCadence,
    description:
      cleanIncoming.description !== undefined
        ? cleanIncoming.description
        : cleanExisting.description,
    perceivedExertion:
      cleanIncoming.perceivedExertion !== undefined
        ? cleanIncoming.perceivedExertion
        : cleanExisting.perceivedExertion,
    splits: cleanIncoming.splits?.length ? cleanIncoming.splits : cleanExisting.splits,
    mileSplits: cleanIncoming.mileSplits?.length ? cleanIncoming.mileSplits : cleanExisting.mileSplits,
  };
}

let transactionSavepointSeq = 0;

export function withTransaction<T>(fn: () => T): T {
  const savepoint = `slopmiles_write_${++transactionSavepointSeq}`;
  db.exec(`SAVEPOINT ${savepoint}`);
  try {
    const result = fn();
    db.exec(`RELEASE ${savepoint}`);
    return result;
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
}

function upsertSyncedRunsInternal(
  runs: SyncedRun[],
  options?: { timezone?: string; sourceOverride?: DataSourceMode }
): number {
  if (!runs || runs.length === 0) return 0;
  const timezone = options?.timezone ?? getScheduleConfig().timezone;
  const nowIso = new Date().toISOString();

  const selectStmt = db.prepare(
    'SELECT run_json FROM synced_runs WHERE id = ? AND source = ?'
  );
  const upsertStmt = db.prepare(
    `INSERT INTO synced_runs (
      id, source, start_date, start_date_local, local_date, run_json, first_synced_at, updated_at, sync_rev
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id, source) DO UPDATE SET
      start_date = excluded.start_date,
      start_date_local = excluded.start_date_local,
      local_date = excluded.local_date,
      run_json = excluded.run_json,
      updated_at = excluded.updated_at,
      sync_rev = excluded.sync_rev`
  );

  let upserted = 0;
  const rev = nextSyncRev();
  for (const run of runs) {
    if (!run || !run.id) continue;
    const source: DataSourceMode = options?.sourceOverride ?? run.source ?? 'apple_health';
    const existingRow = selectStmt.get(run.id, source) as { run_json: string } | undefined;
    let existingRun: SyncedRun | null = null;
    if (existingRow) {
      try {
        existingRun = JSON.parse(existingRow.run_json) as SyncedRun;
      } catch {
        existingRun = null;
      }
    }
    const merged: SyncedRun = {
      ...mergePersistedRunDetails(existingRun, run),
      source,
    };
    const localDate =
      getRunLocalDateIso(merged.startDate, timezone, merged.startDateLocal) ||
      merged.startDate.slice(0, 10);

    upsertStmt.run(
      merged.id,
      source,
      merged.startDate,
      merged.startDateLocal ?? null,
      localDate,
      JSON.stringify(merged),
      nowIso,
      nowIso,
      rev
    );
    clearSyncTombstone('activity_run', `${source}:${merged.id}`);
    upserted++;
  }
  return upserted;
}

export function upsertSyncedRuns(
  runs: SyncedRun[],
  options?: { timezone?: string; sourceOverride?: DataSourceMode }
): number {
  if (!runs || runs.length === 0) return 0;
  return withTransaction(() => upsertSyncedRunsInternal(runs, options));
}

export function reconcileSyncedRunsInWindow(
  runs: SyncedRun[],
  options: {
    source: DataSourceMode;
    windowStartIso: string;
    timezone?: string;
  }
): { upserted: number; deletedIds: string[] } {
  const { source, windowStartIso, timezone } = options;
  return withTransaction(() => {
    const upserted = upsertSyncedRunsInternal(runs, { timezone, sourceOverride: source });
    const incomingIds = new Set(runs.map((r) => r.id));

    const existingInWindow = db
      .prepare('SELECT id FROM synced_runs WHERE source = ? AND start_date >= ?')
      .all(source, windowStartIso) as unknown as Array<{ id: string }>;

    const deletedIds: string[] = [];
    const deleteStmt = db.prepare('DELETE FROM synced_runs WHERE id = ? AND source = ?');
    for (const row of existingInWindow) {
      if (!incomingIds.has(row.id)) {
        deleteStmt.run(row.id, source);
        recordSyncTombstone('activity_run', `${source}:${row.id}`);
        deletedIds.push(row.id);
      }
    }
    return { upserted, deletedIds };
  });
}

export function listSyncedRuns(options?: {
  source?: DataSourceMode;
  startDate?: string;
  endDate?: string;
  limit?: number;
  applyCorrections?: boolean;
}): SyncedRun[] {
  const source = options?.source ?? getDataSource();
  if (source === 'demo' && !isDemoDataAvailable()) return [];
  const clauses: string[] = ['source = ?'];
  const params: Array<string | number> = [source];

  if (options?.startDate) {
    clauses.push('local_date >= ?');
    params.push(options.startDate);
  }
  if (options?.endDate) {
    clauses.push('local_date <= ?');
    params.push(options.endDate);
  }

  let sql = `SELECT * FROM synced_runs WHERE ${clauses.join(' AND ')} ORDER BY start_date DESC`;
  if (typeof options?.limit === 'number' && options.limit > 0) {
    sql += ' LIMIT ?';
    params.push(Math.floor(options.limit));
  }

  const rows = db.prepare(sql).all(...params) as unknown as SyncedRunRow[];
  const runs: SyncedRun[] = [];
  for (const row of rows) {
    try {
      runs.push(JSON.parse(row.run_json) as SyncedRun);
    } catch {
      // skip malformed row
    }
  }

  if (options?.applyCorrections === false) {
    return runs;
  }
  return applyRunShoes(
    applyRunNotes(applyRunCorrections(runs, listRunCorrections()), listRunNotes()),
    listRunShoeAssignments()
  );
}

export function getSyncedRunById(
  id: string,
  source?: DataSourceMode,
  shouldApplyCorrections = true
): SyncedRun | null {
  const targetSource = source ?? getDataSource();
  const row = db
    .prepare('SELECT * FROM synced_runs WHERE id = ? AND source = ?')
    .get(id, targetSource) as unknown as SyncedRunRow | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.run_json) as SyncedRun;
    if (!shouldApplyCorrections) return parsed;
    const withCorrection = applyRunCorrections([parsed], listRunCorrections())[0] ?? parsed;
    const withNotes = applyRunNotes([withCorrection], listRunNotes(parsed.id))[0] ?? withCorrection;
    const shoeId = getRunShoeId(parsed.id);
    return shoeId ? { ...withNotes, shoeId } : stripRunShoe(withNotes);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Apple Health (uploaded by the iOS app)
// ---------------------------------------------------------------------------

export interface AppleHealthMeta {
  lastSyncAt?: string;
  device?: { name?: string; model?: string; systemVersion?: string; appVersion?: string };
  characteristics?: HealthCharacteristics;
  /** Max/resting HR the projected runs' zones were computed with. */
  hrProfileKey?: string;
}

export function getAppleHealthMeta(): AppleHealthMeta {
  return getKv<AppleHealthMeta>('apple_health_meta') ?? {};
}

export function saveAppleHealthMeta(meta: AppleHealthMeta): void {
  setKv('apple_health_meta', meta);
}

/** The one device whose uploads are accepted. Kept apart from the meta so deleting all data doesn't free its place. */
export interface AppleHealthUploader {
  /** Missing for apps that don't send one; `sessionId` identifies those. */
  deviceId?: string;
  sessionId?: string;
  name?: string;
}

/** Null when no device uploads, or the one that did was signed out. */
export function getAppleHealthUploader(): AppleHealthUploader | null {
  const uploader = getKv<AppleHealthUploader>('apple_health_uploader');
  if (!uploader) return null;
  if (uploader.sessionId) {
    const session = db
      .prepare('SELECT 1 FROM auth_sessions WHERE id = ? AND expires_at > ?')
      .get(uploader.sessionId, new Date().toISOString());
    if (!session) return null;
  }
  return uploader;
}

export function saveAppleHealthUploader(uploader: AppleHealthUploader | null): void {
  if (uploader) setKv('apple_health_uploader', uploader);
  else db.prepare("DELETE FROM kv_store WHERE key = 'apple_health_uploader'").run();
}

interface HealthWorkoutRow {
  id: string;
  source: string;
  activity_type: string;
  is_run: number;
  start_date: string;
  end_date: string;
  local_date: string;
  workout_json: string;
  updated_at: string;
}

export function upsertHealthWorkouts(
  workouts: Array<{ workout: HealthWorkoutUpload; isRun: boolean; localDate: string }>,
  source: HealthDataSource = 'apple_health'
): number {
  if (workouts.length === 0) return 0;
  const nowIso = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO health_workouts (
      id, source, activity_type, is_run, start_date, end_date, local_date, workout_json, updated_at, sync_rev
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      source = excluded.source,
      activity_type = excluded.activity_type,
      is_run = excluded.is_run,
      start_date = excluded.start_date,
      end_date = excluded.end_date,
      local_date = excluded.local_date,
      workout_json = excluded.workout_json,
      updated_at = excluded.updated_at,
      sync_rev = excluded.sync_rev`
  );
  return withTransaction(() => {
    const rev = nextSyncRev();
    for (const { workout, isRun, localDate } of workouts) {
      stmt.run(
        workout.id,
        source,
        workout.activityType,
        isRun ? 1 : 0,
        workout.startDate,
        workout.endDate,
        localDate,
        JSON.stringify(workout),
        nowIso,
        rev
      );
      clearSyncTombstone('activity_other', `${source}:${workout.id}`);
    }
    return workouts.length;
  });
}

/** A workout can be deleted or replaced with another activity under the same ID. */
export function deleteHealthWorkouts(
  ids: string[],
  nonRunIds: string[] = [],
  replacedIds: string[] = [],
  source: HealthDataSource = 'apple_health'
) {
  const removedRunIds = new Set<string>();
  const affectedStrengthDates = new Set<string>();
  if (!ids.length && !nonRunIds.length && !replacedIds.length) {
    return { deleted: 0, removedRunIds, affectedStrengthDates };
  }
  return withTransaction(() => {
    let deleted = 0;
    const timezone = getScheduleConfig().timezone;
    const selectWorkoutMeta = db.prepare(
      'SELECT activity_type, local_date, workout_json FROM health_workouts WHERE id = ? AND source = ?'
    );
    const delWorkout = db.prepare('DELETE FROM health_workouts WHERE id = ? AND source = ?');
    const delRun = db.prepare('DELETE FROM synced_runs WHERE id = ? AND source = ?');
    const recordStrengthDate = (id: string) => {
      const existing = selectWorkoutMeta.get(id, source) as
        | { activity_type: string; local_date: string; workout_json?: string | null }
        | undefined;
      if (!existing || !isHealthStrengthActivity(existing.activity_type)) return;
      if (existing.local_date) affectedStrengthDates.add(existing.local_date);
      if (existing.workout_json) {
        try {
          const parsed = JSON.parse(existing.workout_json) as HealthWorkoutUpload;
          const computed = getHealthWorkoutLocalDateIso(parsed, timezone);
          if (computed) affectedStrengthDates.add(computed);
        } catch {
          // Ignore malformed JSON; local_date was already recorded.
        }
      }
    };
    for (const id of ids) {
      recordStrengthDate(id);
      const a = Number(delWorkout.run(id, source).changes) || 0;
      const b = Number(delRun.run(id, source).changes) || 0;
      if (a || b) deleted++;
      if (a) recordSyncTombstone('activity_other', `${source}:${id}`);
      if (b) {
        removedRunIds.add(id);
        recordSyncTombstone('activity_run', `${source}:${id}`);
      }
    }
    for (const id of nonRunIds) {
      if (delRun.run(id, source).changes) {
        removedRunIds.add(id);
        recordSyncTombstone('activity_run', `${source}:${id}`);
      }
    }
    for (const id of replacedIds) {
      recordStrengthDate(id);
    }
    return { deleted, removedRunIds, affectedStrengthDates };
  });
}

/** Remove copies of deleted runs and orphaned Health strength completions without discarding plans or reviews. */
export function removeHealthRunReferences(
  ids: ReadonlySet<string> | 'all',
  affectedStrengthDates?: ReadonlySet<string>,
  source: HealthDataSource = 'apple_health'
): WeeklyReportRecord[] {
  const isClearAll = ids === 'all';
  const hasStrengthDates = Boolean(affectedStrengthDates?.size);
  if (!isClearAll && !ids.size && !hasStrengthDates) return [];
  if (getLiveRunsCache()?.source === source) saveLiveRunsCache(null);
  const reports = listWeeklyReports(-1, source);
  let deletedRunIds: ReadonlySet<string>;
  if (isClearAll) {
    // Include snapshots left by older versions even if the projection was already removed.
    const rows = db.prepare('SELECT id FROM synced_runs WHERE source = ?').all(source);
    const all = new Set(rows.map((row) => String(row.id)));
    for (const report of reports) {
      for (const run of report.runsSnapshot) if (run.source === source) all.add(run.id);
    }
    deletedRunIds = all;
  } else {
    deletedRunIds = ids;
  }

  const timezone = getScheduleConfig().timezone;
  let remainingStrengthWorkouts: HealthWorkoutUpload[] = [];
  if (!isClearAll && affectedStrengthDates && affectedStrengthDates.size > 0) {
    const sortedDates = Array.from(affectedStrengthDates).sort();
    remainingStrengthWorkouts = listHealthWorkouts({
      source,
      nonRunsOnly: true,
      startDate: addDaysIso(sortedDates[0], -2),
      endDate: addDaysIso(sortedDates[sortedDates.length - 1], 2),
    });
  }

  const updated: WeeklyReportRecord[] = [];
  for (const report of reports) {
    const runs = deletedRunIds.size
      ? report.runsSnapshot.filter((run) => run.source !== source || !deletedRunIds.has(run.id))
      : report.runsSnapshot;
    const runMatch = deletedRunIds.size
      ? matchSyncedRunsToPlan(report.analysis.plan, [], { deletedRunIds })
      : { plan: report.analysis.plan, changed: false, newlyCompletedCount: 0 };
    const strengthMatch =
      isClearAll || hasStrengthDates
        ? matchHealthStrengthWorkoutsToPlan(runMatch.plan, remainingStrengthWorkouts, {
            timezone,
            ...(isClearAll ? { reconcileMissing: true } : { reconcileDates: affectedStrengthDates }),
          })
        : { plan: runMatch.plan, changed: false, newlyCompletedCount: 0 };
    if (!runMatch.changed && !strengthMatch.changed && runs.length === report.runsSnapshot.length) {
      continue;
    }
    report.runsSnapshot = runs;
    report.analysis.plan = strengthMatch.plan;
    saveWeeklyReport(report);
    updated.push(report);
  }
  return updated;
}

export function listHealthWorkouts(options?: {
  source?: HealthDataSource;
  startDate?: string; // local YYYY-MM-DD
  endDate?: string;
  runsOnly?: boolean;
  nonRunsOnly?: boolean;
  /** Only those started as a workout of their own. Finds them without reading every series. */
  adHocOnly?: boolean;
  ids?: string[];
  limit?: number;
}): HealthWorkoutUpload[] {
  const source: HealthDataSource = options?.source ?? 'apple_health';
  const clauses: string[] = ['source = ?'];
  const params: Array<string | number> = [source];
  if (options?.startDate) {
    clauses.push('local_date >= ?');
    params.push(options.startDate);
  }
  if (options?.endDate) {
    clauses.push('local_date <= ?');
    params.push(options.endDate);
  }
  if (options?.runsOnly) clauses.push('is_run = 1');
  if (options?.nonRunsOnly) clauses.push('is_run = 0');
  if (options?.adHocOnly) clauses.push(`instr(workout_json, '"adHocWorkout"') > 0`);
  if (options?.ids) {
    if (options.ids.length === 0) return [];
    clauses.push(`id IN (${options.ids.map(() => '?').join(', ')})`);
    params.push(...options.ids);
  }
  let sql = `SELECT * FROM health_workouts WHERE ${clauses.join(' AND ')} ORDER BY start_date DESC`;
  if (typeof options?.limit === 'number' && options.limit > 0) {
    sql += ' LIMIT ?';
    params.push(Math.floor(options.limit));
  }
  const rows = db.prepare(sql).all(...params) as unknown as HealthWorkoutRow[];
  const out: HealthWorkoutUpload[] = [];
  for (const row of rows) {
    try {
      out.push(JSON.parse(row.workout_json) as HealthWorkoutUpload);
    } catch {
      // skip malformed row
    }
  }
  return out;
}

export function upsertHealthDailyMetrics(
  days: HealthDailyMetrics[],
  source: HealthDataSource = 'apple_health'
): number {
  if (days.length === 0) return 0;
  const nowIso = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO health_daily_metrics (date, source, metrics_json, updated_at, sync_rev) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(date, source) DO UPDATE SET metrics_json = excluded.metrics_json, updated_at = excluded.updated_at, sync_rev = excluded.sync_rev`
  );
  return withTransaction(() => {
    const rev = nextSyncRev();
    for (const day of days) {
      stmt.run(day.date, source, JSON.stringify(day), nowIso, rev);
      clearSyncTombstone('daily_metrics', `${source}:${day.date}`);
    }
    return days.length;
  });
}

export function listHealthDailyMetrics(options?: {
  source?: HealthDataSource;
  startDate?: string;
  endDate?: string;
}): HealthDailyMetrics[] {
  const source: HealthDataSource = options?.source ?? 'apple_health';
  const clauses: string[] = ['source = ?'];
  const params: string[] = [source];
  if (options?.startDate) {
    clauses.push('date >= ?');
    params.push(options.startDate);
  }
  if (options?.endDate) {
    clauses.push('date <= ?');
    params.push(options.endDate);
  }
  const rows = db
    .prepare(
      `SELECT metrics_json FROM health_daily_metrics WHERE ${clauses.join(' AND ')} ORDER BY date ASC`
    )
    .all(...params) as unknown as Array<{ metrics_json: string }>;
  const out: HealthDailyMetrics[] = [];
  for (const row of rows) {
    try {
      out.push(JSON.parse(row.metrics_json) as HealthDailyMetrics);
    } catch {
      // skip malformed row
    }
  }
  return out;
}

/** Removes every uploaded Apple Health workout, daily metric and projected run. */
export function deleteAllAppleHealthData(): { workouts: number; dailyMetrics: number; runs: number } {
  return withTransaction(() => {
    removeHealthRunReferences('all', undefined, 'apple_health');
    recordHealthSourceTombstones('apple_health');
    const workouts =
      Number(db.prepare("DELETE FROM health_workouts WHERE source = 'apple_health'").run().changes) || 0;
    const dailyMetrics =
      Number(db.prepare("DELETE FROM health_daily_metrics WHERE source = 'apple_health'").run().changes) || 0;
    const runs =
      Number(db.prepare("DELETE FROM synced_runs WHERE source = 'apple_health'").run().changes) || 0;
    db.prepare("DELETE FROM kv_store WHERE key = 'apple_health_meta'").run();
    saveAppleHealthUploader(null);
    return { workouts, dailyMetrics, runs };
  });
}

export function getAppleHealthStatus(): AppleHealthStatus {
  const meta = getAppleHealthMeta();
  const uploader = getAppleHealthUploader();
  const workoutStats = db
    .prepare(
      "SELECT COUNT(*) AS total, SUM(is_run) AS runs, MIN(local_date) AS earliest, MAX(local_date) AS latest FROM health_workouts WHERE source = 'apple_health'"
    )
    .get() as { total: number; runs: number | null; earliest: string | null; latest: string | null };
  const dailyStats = db
    .prepare("SELECT COUNT(*) AS total, MAX(date) AS latest FROM health_daily_metrics WHERE source = 'apple_health'")
    .get() as { total: number; latest: string | null };
  const workoutsCount = Number(workoutStats.total) || 0;
  const dailyMetricsCount = Number(dailyStats.total) || 0;
  const deviceLabel = [meta.device?.name, meta.device?.model]
    .filter((part): part is string => Boolean(part && part.trim()))
    .filter((part, idx, arr) => arr.indexOf(part) === idx)
    .join(' · ');
  return {
    enabled: getDataSource() === 'apple_health',
    hasData: workoutsCount > 0 || dailyMetricsCount > 0,
    ...(meta.lastSyncAt ? { lastSyncAt: meta.lastSyncAt } : {}),
    ...(deviceLabel ? { deviceLabel } : {}),
    ...(uploader
      ? {
          uploader: {
            ...(uploader.deviceId ? { id: uploader.deviceId } : {}),
            ...(uploader.name ? { name: uploader.name } : {}),
          },
        }
      : {}),
    workoutsCount,
    runsCount: Number(workoutStats.runs) || 0,
    dailyMetricsCount,
    ...(workoutStats.earliest ? { earliestWorkoutDate: workoutStats.earliest } : {}),
    ...(workoutStats.latest ? { latestWorkoutDate: workoutStats.latest } : {}),
    ...(dailyStats.latest ? { latestDailyDate: dailyStats.latest } : {}),
  };
}

// ---------------------------------------------------------------------------
// Garmin Connect (Personal API key and metadata)
// ---------------------------------------------------------------------------

export interface GarminCredentials {
  /** The athlete's Garmin Connect Personal API key. Never leaves the server except to Garmin. */
  apiKey: string;
  accessToken?: string;
  /** Epoch milliseconds when the access token expires. */
  expiresAt?: number;
}

export interface GarminMeta {
  accountName?: string;
  displayName?: string;
  lastSyncAt?: string;
  lastSyncError?: string;
  characteristics?: HealthCharacteristics;
  hrProfileKey?: string;
  /** Local date a different Garmin account was connected. Older activities belong to the previous one. */
  accountSince?: string;
}

export function getGarminCredentials(): GarminCredentials | null {
  return getKv<GarminCredentials>('garmin_api_key');
}

export function saveGarminCredentials(credentials: GarminCredentials | null): void {
  if (credentials) setKv('garmin_api_key', credentials);
  else db.prepare("DELETE FROM kv_store WHERE key = 'garmin_api_key'").run();
}

export function getGarminMeta(): GarminMeta {
  return getKv<GarminMeta>('garmin_meta') ?? {};
}

export function saveGarminMeta(meta: GarminMeta): void {
  setKv('garmin_meta', meta);
}

/** Forgets what was synced from Garmin, keeping the account. */
function forgetGarminSyncState(): void {
  const { accountName, displayName } = getGarminMeta();
  saveGarminMeta({ accountName, displayName });
}

/** Removes every synced Garmin workout, daily metric and projected run. */
export function deleteAllGarminData(): { workouts: number; dailyMetrics: number; runs: number } {
  return withTransaction(() => {
    removeHealthRunReferences('all', undefined, 'garmin');
    recordHealthSourceTombstones('garmin');
    const workouts =
      Number(db.prepare("DELETE FROM health_workouts WHERE source = 'garmin'").run().changes) || 0;
    const dailyMetrics =
      Number(db.prepare("DELETE FROM health_daily_metrics WHERE source = 'garmin'").run().changes) || 0;
    const runs =
      Number(db.prepare("DELETE FROM synced_runs WHERE source = 'garmin'").run().changes) || 0;
    forgetGarminSyncState();
    return { workouts, dailyMetrics, runs };
  });
}

export function getGarminStatus(): GarminStatus {
  const credentials = getGarminCredentials();
  const meta = getGarminMeta();
  const workoutStats = db
    .prepare(
      "SELECT COUNT(*) AS total, SUM(is_run) AS runs, MIN(local_date) AS earliest, MAX(local_date) AS latest FROM health_workouts WHERE source = 'garmin'"
    )
    .get() as { total: number; runs: number | null; earliest: string | null; latest: string | null };
  const dailyStats = db
    .prepare("SELECT COUNT(*) AS total, MAX(date) AS latest FROM health_daily_metrics WHERE source = 'garmin'")
    .get() as { total: number; latest: string | null };
  const workoutsCount = Number(workoutStats.total) || 0;
  const dailyMetricsCount = Number(dailyStats.total) || 0;
  return {
    enabled: getDataSource() === 'garmin',
    connected: Boolean(credentials?.apiKey),
    hasData: workoutsCount > 0 || dailyMetricsCount > 0,
    ...(meta.accountName ? { accountName: meta.accountName } : {}),
    ...(meta.lastSyncAt ? { lastSyncAt: meta.lastSyncAt } : {}),
    ...(meta.lastSyncError ? { lastSyncError: meta.lastSyncError } : {}),
    workoutsCount,
    runsCount: Number(workoutStats.runs) || 0,
    dailyMetricsCount,
    ...(workoutStats.earliest ? { earliestWorkoutDate: workoutStats.earliest } : {}),
    ...(workoutStats.latest ? { latestWorkoutDate: workoutStats.latest } : {}),
    ...(dailyStats.latest ? { latestDailyDate: dailyStats.latest } : {}),
  };
}

export function getDataSource(): DataSourceMode {
  const stored = getKv<string>('data_source');
  if (isDataSourceMode(stored)) {
    if (stored !== 'demo' || isDemoDataAvailable()) return stored;
  }
  return isDemoDataAvailable() ? 'demo' : 'apple_health';
}

export function saveDataSource(mode: DataSourceMode): void {
  if (mode === 'demo' && !isDemoDataAvailable()) {
    throw new Error(DEMO_UNAVAILABLE_IN_PRODUCTION_MESSAGE);
  }
  setKv('data_source', mode);
}

export function getThemeColor(): ThemeColorId {
  return getKv<ThemeColorId>('theme_color') || DEFAULT_THEME_COLOR;
}

export function saveThemeColor(theme: ThemeColorId): void {
  setKv('theme_color', theme);
}

export function getThemeMode(): ThemeMode {
  const stored = getKv<string>('theme_mode');
  if (stored === 'light' || stored === 'dark' || stored === 'system') {
    return stored;
  }
  return 'system';
}

export function saveThemeMode(mode: ThemeMode): void {
  setKv('theme_mode', mode);
}

export const SUPPORTED_AI_PROVIDERS: readonly AiProviderMode[] = [
  'antigravity_cli',
  'codex_cli',
  'pi_cli',
  'claude_cli',
];

export function getAiProvider(): AiProviderMode {
  const stored = getKv<string>('ai_provider');
  if (stored && (SUPPORTED_AI_PROVIDERS as readonly string[]).includes(stored)) {
    return stored as AiProviderMode;
  }
  const envProvider = process.env.AI_PROVIDER?.trim();
  if (envProvider && (SUPPORTED_AI_PROVIDERS as readonly string[]).includes(envProvider)) {
    return envProvider as AiProviderMode;
  }
  // Auto-detect an already-installed harness on first run before falling back.
  if (isAgyCliInstalled(getKv<string>('agy_cli_path'))) return 'antigravity_cli';
  if (isCodexCliInstalled(getKv<string>('codex_cli_path'))) return 'codex_cli';
  if (isPiCliInstalled(getKv<string>('pi_cli_path'))) return 'pi_cli';
  if (isClaudeCliInstalled(getKv<string>('claude_cli_path'))) return 'claude_cli';
  return 'antigravity_cli';
}

export function getStoredCliPath(provider: AiProviderMode): string | null {
  switch (provider) {
    case 'codex_cli':
      return getKv<string>('codex_cli_path');
    case 'pi_cli':
      return getKv<string>('pi_cli_path');
    case 'claude_cli':
      return getKv<string>('claude_cli_path');
    case 'antigravity_cli':
      return getKv<string>('agy_cli_path');
  }
}

export function saveCliPathForProvider(provider: AiProviderMode, cliPath: string): void {
  switch (provider) {
    case 'codex_cli':
      saveCodexCliPath(cliPath);
      return;
    case 'pi_cli':
      savePiCliPath(cliPath);
      return;
    case 'claude_cli':
      saveClaudeCliPath(cliPath);
      return;
    case 'antigravity_cli':
      saveAgyCliPath(cliPath);
      return;
  }
}

export function saveAiProvider(mode: AiProviderMode): void {
  setKv('ai_provider', mode);
}

function createInheritedKvSetting(opts: {
  baseKey: string;
  chatKey: string;
  baseEnv: string;
  chatEnv: string;
  fallback?: string;
  normalize?: (value: string) => string;
  treatEmptyAsMissing?: boolean;
}) {
  const norm = opts.normalize ?? ((v: string) => v.trim());
  const getBase = (): string => {
    const stored = getKv<string>(opts.baseKey);
    if (opts.treatEmptyAsMissing) {
      return stored || process.env[opts.baseEnv] || opts.fallback || '';
    }
    if (stored !== null) return stored;
    return norm(process.env[opts.baseEnv] ?? '') || opts.fallback || '';
  };
  const saveBase = (value: string): void => {
    if (getKv<string>(opts.chatKey) === null) {
      setKv(opts.chatKey, getBase());
    }
    setKv(opts.baseKey, opts.treatEmptyAsMissing ? value : norm(value));
  };
  const getChat = (): string => {
    const stored = getKv<string>(opts.chatKey);
    if (opts.treatEmptyAsMissing) {
      return stored || process.env[opts.chatEnv] || getBase();
    }
    if (stored !== null) return stored;
    if (process.env[opts.chatEnv] !== undefined) {
      return norm(process.env[opts.chatEnv] ?? '');
    }
    return getBase();
  };
  const saveChat = (value: string): void => {
    setKv(opts.chatKey, opts.treatEmptyAsMissing ? value : norm(value));
  };
  return { getBase, saveBase, getChat, saveChat };
}

function resolveCliSettingPath(
  kvKey: string,
  envKey: string,
  resolver: (configured?: string | null) => string | null,
  fallbackName: string
): string {
  const envVal = process.env[envKey]?.trim();
  if (envVal && fs.existsSync(envVal)) return envVal;
  const stored = getKv<string>(kvKey);
  if (stored && fs.existsSync(stored)) return stored;
  return resolver(stored) || fallbackName;
}

const lowerTrim = (v: string) => v.trim().toLowerCase();

function migrateLegacyAgyModelSettings(): void {
  const migratePair = (modelKey: string, effortKey: string) => {
    const storedModel = getKv<string>(modelKey);
    if (!storedModel) return;
    const split = splitLegacyAgyModelId(storedModel);
    if (!split.effort) return;
    setKv(modelKey, split.model);
    if (getKv<string>(effortKey) === null) {
      setKv(effortKey, split.effort);
    }
  };
  migratePair('agy_model', 'agy_reasoning_effort');
  migratePair('agy_chat_model', 'agy_chat_reasoning_effort');
}
migrateLegacyAgyModelSettings();

function readAgyEnvSlot(
  modelEnv: string,
  effortEnv: string
): { hasModel: boolean; model: string; hasEffort: boolean; effort: string } {
  const hasModel = process.env[modelEnv] !== undefined;
  const split = splitLegacyAgyModelId(process.env[modelEnv] ?? '');
  const hasExplicitEffort = process.env[effortEnv] !== undefined;
  const effort = hasExplicitEffort ? lowerTrim(process.env[effortEnv] ?? '') : split.effort;
  return {
    hasModel,
    model: split.model,
    hasEffort: hasExplicitEffort || Boolean(split.effort),
    effort,
  };
}

export function getAgyModel(): string {
  const stored = getKv<string>('agy_model');
  if (stored !== null) return splitLegacyAgyModelId(stored).model;
  return readAgyEnvSlot('AGY_MODEL', 'AGY_REASONING_EFFORT').model;
}
export function saveAgyModel(value: string): void {
  if (getKv<string>('agy_chat_model') === null) {
    setKv('agy_chat_model', getAgyModel());
  }
  setKv('agy_model', value.trim());
}
export function getAgyChatModel(): string {
  const stored = getKv<string>('agy_chat_model');
  if (stored !== null) return splitLegacyAgyModelId(stored).model;
  const envChat = readAgyEnvSlot('AGY_CHAT_MODEL', 'AGY_CHAT_REASONING_EFFORT');
  if (envChat.hasModel) return envChat.model;
  return getAgyModel();
}
export function saveAgyChatModel(value: string): void {
  setKv('agy_chat_model', value.trim());
}

export function getAgyReasoningEffort(): string {
  const stored = getKv<string>('agy_reasoning_effort');
  if (stored !== null) return stored;
  const storedModel = getKv<string>('agy_model');
  if (storedModel !== null) {
    const legacy = splitLegacyAgyModelId(storedModel).effort;
    if (legacy) return legacy;
  }
  return readAgyEnvSlot('AGY_MODEL', 'AGY_REASONING_EFFORT').effort;
}
export function saveAgyReasoningEffort(value: string): void {
  if (getKv<string>('agy_chat_reasoning_effort') === null) {
    setKv('agy_chat_reasoning_effort', getAgyReasoningEffort());
  }
  setKv('agy_reasoning_effort', lowerTrim(value));
}
export function getAgyChatReasoningEffort(): string {
  const stored = getKv<string>('agy_chat_reasoning_effort');
  if (stored !== null) return stored;
  const storedChatModel = getKv<string>('agy_chat_model');
  if (storedChatModel !== null) {
    const legacy = splitLegacyAgyModelId(storedChatModel).effort;
    if (legacy) return legacy;
  }
  const envChat = readAgyEnvSlot('AGY_CHAT_MODEL', 'AGY_CHAT_REASONING_EFFORT');
  if (envChat.hasEffort) return envChat.effort;
  return getAgyReasoningEffort();
}
export function saveAgyChatReasoningEffort(value: string): void {
  setKv('agy_chat_reasoning_effort', lowerTrim(value));
}
export const getAgyCliPath = (): string =>
  resolveCliSettingPath('agy_cli_path', 'AGY_CLI_PATH', resolveAgyCliPath, 'agy');
export const saveAgyCliPath = (cliPath: string): void => setKv('agy_cli_path', cliPath.trim());

const codexModelSetting = createInheritedKvSetting({
  baseKey: 'codex_model',
  chatKey: 'codex_chat_model',
  baseEnv: 'CODEX_MODEL',
  chatEnv: 'CODEX_CHAT_MODEL',
});
export const getCodexModel = codexModelSetting.getBase;
export const saveCodexModel = codexModelSetting.saveBase;
export const getCodexChatModel = codexModelSetting.getChat;
export const saveCodexChatModel = codexModelSetting.saveChat;

const codexEffortSetting = createInheritedKvSetting({
  baseKey: 'codex_reasoning_effort',
  chatKey: 'codex_chat_reasoning_effort',
  baseEnv: 'CODEX_REASONING_EFFORT',
  chatEnv: 'CODEX_CHAT_REASONING_EFFORT',
  normalize: lowerTrim,
});
export const getCodexReasoningEffort = codexEffortSetting.getBase;
export const saveCodexReasoningEffort = codexEffortSetting.saveBase;
export const getCodexChatReasoningEffort = codexEffortSetting.getChat;
export const saveCodexChatReasoningEffort = codexEffortSetting.saveChat;
export const getCodexCliPath = (): string =>
  resolveCliSettingPath('codex_cli_path', 'CODEX_CLI_PATH', resolveCodexCliPath, 'codex');
export const saveCodexCliPath = (cliPath: string): void => setKv('codex_cli_path', cliPath.trim());

// These hold what was saved; `resolveCoachModel` turns a blank into a real model and effort.
// pi models are "provider/model" ids.
const piModelSetting = createInheritedKvSetting({
  baseKey: 'pi_model',
  chatKey: 'pi_chat_model',
  baseEnv: 'PI_MODEL',
  chatEnv: 'PI_CHAT_MODEL',
});
export const getPiModel = piModelSetting.getBase;
export const savePiModel = piModelSetting.saveBase;
export const getPiChatModel = piModelSetting.getChat;
export const savePiChatModel = piModelSetting.saveChat;

const piThinkingSetting = createInheritedKvSetting({
  baseKey: 'pi_thinking_level',
  chatKey: 'pi_chat_thinking_level',
  baseEnv: 'PI_THINKING_LEVEL',
  chatEnv: 'PI_CHAT_THINKING_LEVEL',
  normalize: lowerTrim,
});
export const getPiThinkingLevel = piThinkingSetting.getBase;
export const savePiThinkingLevel = piThinkingSetting.saveBase;
export const getPiChatThinkingLevel = piThinkingSetting.getChat;
export const savePiChatThinkingLevel = piThinkingSetting.saveChat;
/**
 * The small model that writes chat titles and reply summaries. A blank model picks a small one
 * the provider is known to offer; a blank effort uses the model's lowest.
 */
function createPlainKvSetting(key: string, env: string, fallback: string, normalize = (v: string) => v.trim()) {
  return {
    get: (): string => {
      const stored = getKv<string>(key);
      if (stored !== null) return stored;
      const fromEnv = process.env[env];
      return fromEnv !== undefined ? normalize(fromEnv) : fallback;
    },
    save: (value: string): void => setKv(key, normalize(value)),
  };
}
const agySummaryModelSetting = createPlainKvSetting('agy_summary_model', 'AGY_SUMMARY_MODEL', 'gemini-helium');
const agySummaryEffortSetting = createPlainKvSetting('agy_summary_reasoning_effort', 'AGY_SUMMARY_REASONING_EFFORT', 'low', lowerTrim);
const codexSummaryModelSetting = createPlainKvSetting('codex_summary_model', 'CODEX_SUMMARY_MODEL', 'gpt-6-luna');
const codexSummaryEffortSetting = createPlainKvSetting('codex_summary_reasoning_effort', 'CODEX_SUMMARY_REASONING_EFFORT', 'low', lowerTrim);
const piSummaryModelSetting = createPlainKvSetting('pi_summary_model', 'PI_SUMMARY_MODEL', '');
const piSummaryThinkingSetting = createPlainKvSetting('pi_summary_thinking_level', 'PI_SUMMARY_THINKING_LEVEL', '', lowerTrim);
export const getAgySummaryModel = agySummaryModelSetting.get;
export const saveAgySummaryModel = agySummaryModelSetting.save;
export const getAgySummaryReasoningEffort = agySummaryEffortSetting.get;
export const saveAgySummaryReasoningEffort = agySummaryEffortSetting.save;
export const getCodexSummaryModel = codexSummaryModelSetting.get;
export const saveCodexSummaryModel = codexSummaryModelSetting.save;
export const getCodexSummaryReasoningEffort = codexSummaryEffortSetting.get;
export const saveCodexSummaryReasoningEffort = codexSummaryEffortSetting.save;
export const getPiSummaryModel = piSummaryModelSetting.get;
export const savePiSummaryModel = piSummaryModelSetting.save;
export const getPiSummaryThinkingLevel = piSummaryThinkingSetting.get;
export const savePiSummaryThinkingLevel = piSummaryThinkingSetting.save;

export const getPiCliPath = (): string =>
  resolveCliSettingPath('pi_cli_path', 'PI_CLI_PATH', resolvePiCliPath, 'pi');
export const savePiCliPath = (cliPath: string): void => setKv('pi_cli_path', cliPath.trim());

const claudeModelSetting = createInheritedKvSetting({
  baseKey: 'claude_model',
  chatKey: 'claude_chat_model',
  baseEnv: 'CLAUDE_MODEL',
  chatEnv: 'CLAUDE_CHAT_MODEL',
});
export const getClaudeModel = claudeModelSetting.getBase;
export const saveClaudeModel = claudeModelSetting.saveBase;
export const getClaudeChatModel = claudeModelSetting.getChat;
export const saveClaudeChatModel = claudeModelSetting.saveChat;

const claudeEffortSetting = createInheritedKvSetting({
  baseKey: 'claude_effort',
  chatKey: 'claude_chat_effort',
  baseEnv: 'CLAUDE_EFFORT',
  chatEnv: 'CLAUDE_CHAT_EFFORT',
  normalize: lowerTrim,
});
export const getClaudeEffort = claudeEffortSetting.getBase;
export const saveClaudeEffort = claudeEffortSetting.saveBase;
export const getClaudeChatEffort = claudeEffortSetting.getChat;
export const saveClaudeChatEffort = claudeEffortSetting.saveChat;

const claudeSummaryModelSetting = createPlainKvSetting('claude_summary_model', 'CLAUDE_SUMMARY_MODEL', 'claude-haiku-5-5');
const claudeSummaryEffortSetting = createPlainKvSetting('claude_summary_effort', 'CLAUDE_SUMMARY_EFFORT', 'low', lowerTrim);
export const getClaudeSummaryModel = claudeSummaryModelSetting.get;
export const saveClaudeSummaryModel = claudeSummaryModelSetting.save;
export const getClaudeSummaryEffort = claudeSummaryEffortSetting.get;
export const saveClaudeSummaryEffort = claudeSummaryEffortSetting.save;

export const getClaudeCliPath = (): string =>
  resolveCliSettingPath('claude_cli_path', 'CLAUDE_CLI_PATH', resolveClaudeCliPath, 'claude');
export const saveClaudeCliPath = (cliPath: string): void => setKv('claude_cli_path', cliPath.trim());

interface VdotHistoryRow {
  id: string;
  recorded_at: string;
  set_by: VdotRecord['setBy'];
  value: number | null;
  source: VdotRecord['source'] | null;
  detail: string | null;
  effort_date: string | null;
  run_id: string | null;
}

function rowToVdotHistoryEntry(row: VdotHistoryRow): VdotHistoryEntry {
  return {
    id: row.id,
    recordedAt: row.recorded_at,
    setBy: row.set_by,
    value: row.value,
    ...(row.source ? { source: row.source } : {}),
    ...(row.detail ? { detail: row.detail } : {}),
    ...(row.effort_date ? { effortDate: row.effort_date } : {}),
    ...(row.run_id ? { runId: row.run_id } : {}),
  };
}

function vdotHistoryEntryToRecord(entry: VdotHistoryEntry | undefined): VdotRecord | null {
  if (!entry || entry.value === null || !entry.source || !entry.effortDate) return null;
  return {
    value: entry.value,
    source: entry.source,
    detail: entry.detail ?? '',
    effortDate: entry.effortDate,
    ...(entry.runId ? { runId: entry.runId } : {}),
    setBy: entry.setBy,
    updatedAt: entry.recordedAt,
  };
}

/** VDOT changes, newest first. */
export function listVdotHistory(limit = 50): VdotHistoryEntry[] {
  const rows = db
    .prepare('SELECT * FROM vdot_history ORDER BY recorded_at DESC, seq DESC LIMIT ?')
    .all(Math.max(1, Math.floor(limit))) as unknown as VdotHistoryRow[];
  return rows.map(rowToVdotHistoryEntry);
}

/** The current VDOT is the latest history entry, unless that entry cleared it. */
export function getCurrentVdot(): VdotRecord | null {
  return vdotHistoryEntryToRecord(listVdotHistory(1)[0]);
}

/**
 * Records a new current VDOT (or with `null`, clears it) as a history entry. `touchContext`
 * marks coaching context as changed so the active review can be amended; reviews and
 * assessments that set VDOT themselves pass false to avoid re-triggering an amendment of what
 * they just wrote.
 */
export function saveCurrentVdot(
  draft: VdotDraft | null,
  options: { setBy: VdotRecord['setBy']; touchContext?: boolean }
): VdotRecord | null {
  if (!draft && !getCurrentVdot()) return null;
  const entry: VdotHistoryEntry = {
    id: crypto.randomUUID(),
    recordedAt: new Date().toISOString(),
    setBy: options.setBy,
    value: draft ? draft.value : null,
    ...(draft
      ? {
          source: draft.source,
          detail: draft.detail,
          effortDate: draft.effortDate,
          ...(draft.runId ? { runId: draft.runId } : {}),
        }
      : {}),
  };
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO vdot_history (id, recorded_at, set_by, value, source, detail, effort_date, run_id, sync_rev)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.id,
    entry.recordedAt,
    entry.setBy,
    entry.value,
    entry.source ?? null,
    entry.detail ?? null,
    entry.effortDate ?? null,
    entry.runId ?? null,
    rev
  );
  clearSyncTombstone('vdot_entry', entry.id);
  if (options.touchContext !== false) touchCoachContextUpdatedAt();
  return vdotHistoryEntryToRecord(entry);
}

/** Each task's model and effort as they will run, so apps never have a "default" to explain. */
function resolveTaskModels(
  provider: AiProviderMode,
  saved: Record<'review' | 'chat' | 'summary', ModelChoice>
): typeof saved {
  const chat = resolveCoachModel(provider, saved.chat);
  return {
    review: resolveCoachModel(provider, saved.review),
    chat,
    summary: pickSummaryModel(
      { generatorMode: provider, model: chat.model },
      saved.summary,
      getKnownModels(provider)
    ),
  };
}

export function getAppSettings(): AppSettings {
  const agyCliPath = getAgyCliPath();
  const codexCliPath = getCodexCliPath();
  const piCliPath = getPiCliPath();
  const claudeCliPath = getClaudeCliPath();

  const agy = resolveTaskModels('antigravity_cli', {
    review: { model: getAgyModel(), effort: getAgyReasoningEffort() },
    chat: { model: getAgyChatModel(), effort: getAgyChatReasoningEffort() },
    summary: { model: getAgySummaryModel(), effort: getAgySummaryReasoningEffort() },
  });
  const codex = resolveTaskModels('codex_cli', {
    review: { model: getCodexModel(), effort: getCodexReasoningEffort() },
    chat: { model: getCodexChatModel(), effort: getCodexChatReasoningEffort() },
    summary: { model: getCodexSummaryModel(), effort: getCodexSummaryReasoningEffort() },
  });
  const pi = resolveTaskModels('pi_cli', {
    review: { model: getPiModel(), effort: getPiThinkingLevel() },
    chat: { model: getPiChatModel(), effort: getPiChatThinkingLevel() },
    summary: { model: getPiSummaryModel(), effort: getPiSummaryThinkingLevel() },
  });
  const claude = resolveTaskModels('claude_cli', {
    review: { model: getClaudeModel(), effort: getClaudeEffort() },
    chat: { model: getClaudeChatModel(), effort: getClaudeChatEffort() },
    summary: { model: getClaudeSummaryModel(), effort: getClaudeSummaryEffort() },
  });

  return {
    dataSource: getDataSource(),
    demoDataAvailable: isDemoDataAvailable(),
    aiProvider: getAiProvider(),
    themeColor: getThemeColor(),
    themeMode: getThemeMode(),
    agyModel: agy.review.model,
    agyChatModel: agy.chat.model,
    agyReasoningEffort: agy.review.effort,
    agyChatReasoningEffort: agy.chat.effort,
    agySummaryModel: agy.summary.model,
    agySummaryReasoningEffort: agy.summary.effort,
    agyCliPath,
    agyCliAvailable: isAgyCliInstalled(agyCliPath),
    codexModel: codex.review.model,
    codexChatModel: codex.chat.model,
    codexReasoningEffort: codex.review.effort,
    codexChatReasoningEffort: codex.chat.effort,
    codexSummaryModel: codex.summary.model,
    codexSummaryReasoningEffort: codex.summary.effort,
    codexCliPath,
    codexCliAvailable: isCodexCliInstalled(codexCliPath),
    piModel: pi.review.model,
    piChatModel: pi.chat.model,
    piThinkingLevel: pi.review.effort,
    piChatThinkingLevel: pi.chat.effort,
    piSummaryModel: pi.summary.model,
    piSummaryThinkingLevel: pi.summary.effort,
    piCliPath,
    piCliAvailable: isPiCliInstalled(piCliPath),
    claudeModel: claude.review.model,
    claudeChatModel: claude.chat.model,
    claudeEffort: claude.review.effort,
    claudeChatEffort: claude.chat.effort,
    claudeSummaryModel: claude.summary.model,
    claudeSummaryEffort: claude.summary.effort,
    claudeCliPath,
    claudeCliAvailable: isClaudeCliInstalled(claudeCliPath),
    athlete: getAthleteProfile(),
    schedule: getScheduleConfig(),
    defaultWorkoutTimes: getDefaultWorkoutTimes(),
    notifications: getPushNotificationConfig(),
    currentVdot: getCurrentVdot(),
    appleHealth: getAppleHealthStatus(),
    garmin: getGarminStatus(),
    onboardingCompleted: isOnboardingCompleted(),
    coachEnabled: isCoachEnabled(),
  };
}

interface ReportRow {
  id: string;
  created_at: string;
  amended_at: string | null;
  assessment_id: string | null;
  week_start_date: string;
  week_end_date: string;
  plan_start_date: string;
  plan_end_date: string;
  data_source: DataSourceMode;
  generator_mode: GeneratorMode;
  model_used: string;
  trigger_type: 'manual' | 'scheduled' | 'webhook';
  runs_count: number;
  total_distance_km: number;
  total_moving_seconds: number;
  total_elevation_meters: number;
  avg_heartrate: number | null;
  runs_snapshot_json: string;
  analysis_json: string;
  plan_vdot_json: string | null;
}

function normalizeStoredWorkout(workout: PlannedWorkout, todayIso: string): PlannedWorkout {
  const normalized: PlannedWorkout = {
    ...workout,
    strengthAddon: normalizeStrengthAddon(workout.strengthAddon),
  };
  const validTime = normalizeScheduledTime(workout.scheduledTime);
  if (hasScheduledWorkoutActivity(normalized) && validTime) {
    normalized.scheduledTime = validTime;
    if (workout.scheduledTimeCustomized) {
      normalized.scheduledTimeCustomized = true;
    } else {
      delete normalized.scheduledTimeCustomized;
    }
  } else {
    delete normalized.scheduledTime;
    delete normalized.scheduledTimeCustomized;
  }
  return withRestDayCompletion(
    workout.secondRun && canHaveSecondRun(workout)
      ? { ...normalized, secondRun: asSecondRun(normalizeStoredWorkout(workout.secondRun, todayIso), normalized) }
      : normalized,
    todayIso
  );
}

function rowToReport(row: ReportRow, todayIso: string): WeeklyReportRecord {
  const analysis = JSON.parse(row.analysis_json) as WeeklyReviewAnalysis;
  if (Array.isArray(analysis.plan)) {
    analysis.plan = analysis.plan.map((workout) => normalizeStoredWorkout(workout, todayIso));
  }
  return {
    id: row.id,
    createdAt: row.created_at,
    amendedAt: row.amended_at ?? undefined,
    assessmentId: row.assessment_id ?? undefined,
    weekStartDate: row.week_start_date,
    weekEndDate: row.week_end_date,
    planStartDate: row.plan_start_date,
    planEndDate: row.plan_end_date,
    dataSource: row.data_source,
    generatorMode: row.generator_mode,
    modelUsed: row.model_used,
    triggerType: row.trigger_type,
    runsCount: row.runs_count,
    totalDistanceKm: row.total_distance_km,
    totalMovingSeconds: row.total_moving_seconds,
    totalElevationMeters: row.total_elevation_meters,
    avgHeartrate: row.avg_heartrate,
    runsSnapshot: JSON.parse(row.runs_snapshot_json),
    analysis,
    ...(row.plan_vdot_json ? { planVdot: JSON.parse(row.plan_vdot_json) as VdotRecord | null } : {}),
  };
}

/** Only source syncs write synced_runs. Editing a report must never restore a deleted run. */
export function saveWeeklyReport(report: WeeklyReportRecord): void {
  withTransaction(() => {
    const rev = nextSyncRev();
    db.prepare(
      `INSERT INTO weekly_reports (
        id, created_at, amended_at, assessment_id, week_start_date, week_end_date, plan_start_date, plan_end_date,
        data_source, generator_mode, model_used, trigger_type,
        runs_count, total_distance_km, total_moving_seconds, total_elevation_meters, avg_heartrate,
        runs_snapshot_json, analysis_json, plan_vdot_json, sync_rev
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        amended_at = excluded.amended_at,
        data_source = excluded.data_source,
        assessment_id = excluded.assessment_id,
        week_start_date = excluded.week_start_date,
        week_end_date = excluded.week_end_date,
        plan_start_date = excluded.plan_start_date,
        plan_end_date = excluded.plan_end_date,
        generator_mode = excluded.generator_mode,
        model_used = excluded.model_used,
        runs_count = excluded.runs_count,
        total_distance_km = excluded.total_distance_km,
        total_moving_seconds = excluded.total_moving_seconds,
        total_elevation_meters = excluded.total_elevation_meters,
        avg_heartrate = excluded.avg_heartrate,
        runs_snapshot_json = excluded.runs_snapshot_json,
        analysis_json = excluded.analysis_json,
        plan_vdot_json = excluded.plan_vdot_json,
        sync_rev = excluded.sync_rev`
    ).run(
      report.id,
      report.createdAt,
      report.amendedAt ?? null,
      report.assessmentId ?? null,
      report.weekStartDate,
      report.weekEndDate,
      report.planStartDate,
      report.planEndDate,
      report.dataSource,
      report.generatorMode,
      report.modelUsed,
      report.triggerType,
      report.runsCount,
      report.totalDistanceKm,
      report.totalMovingSeconds,
      report.totalElevationMeters,
      report.avgHeartrate,
      JSON.stringify(report.runsSnapshot),
      JSON.stringify(report.analysis),
      report.planVdot ? JSON.stringify(report.planVdot) : null,
      rev
    );
    clearSyncTombstone('weekly_review', report.id);
    syncPlannedWorkoutsForReport(report, { syncRev: rev });
  });
}

/** `?, ?` placeholders for the sources sharing `dataSource`'s plan history. */
function historySourcePlaceholders(dataSource: DataSourceMode): string {
  return historySourcesFor(dataSource)
    .map(() => '?')
    .join(', ');
}

function queryByHistorySource<T>(
  table: 'weekly_reports' | 'assessments' | 'roadmaps',
  orderBy: string,
  limit: number,
  dataSource?: DataSourceMode,
  filter = '1 = 1'
): T[] {
  const demoAvailable = isDemoDataAvailable();
  if (dataSource) {
    if (dataSource === 'demo' && !demoAvailable) return [];
    return db
      .prepare(
        `SELECT * FROM ${table} WHERE data_source IN (${historySourcePlaceholders(dataSource)}) AND ${filter} ORDER BY ${orderBy} LIMIT ?`
      )
      .all(...historySourcesFor(dataSource), limit) as unknown as T[];
  }
  if (!demoAvailable) {
    return db
      .prepare(`SELECT * FROM ${table} WHERE data_source != 'demo' AND ${filter} ORDER BY ${orderBy} LIMIT ?`)
      .all(limit) as unknown as T[];
  }
  return db.prepare(`SELECT * FROM ${table} WHERE ${filter} ORDER BY ${orderBy} LIMIT ?`).all(limit) as unknown as T[];
}

/** How many the API lists. */
export const REPORT_LIST_LIMIT = 104;
export const ASSESSMENT_LIST_LIMIT = 100;

export function listWeeklyReports(
  limit = 20,
  dataSource?: DataSourceMode
): WeeklyReportRecord[] {
  const rows = queryByHistorySource<ReportRow>('weekly_reports', 'created_at DESC', limit, dataSource);
  const todayIso = getLocalTodayIso(getScheduleConfig().timezone);
  return rows.map((row) => rowToReport(row, todayIso));
}

/** Reports that the coach wrote, without the weeks the athlete planned by hand. */
export function listCoachReports(limit: number, dataSource?: DataSourceMode): WeeklyReportRecord[] {
  const rows = queryByHistorySource<ReportRow>(
    'weekly_reports',
    'created_at DESC',
    limit,
    dataSource,
    "generator_mode != 'manual'"
  );
  const todayIso = getLocalTodayIso(getScheduleConfig().timezone);
  return rows.map((row) => rowToReport(row, todayIso));
}

/** The review and plan that the coach updates. A week planned by hand may be newer. */
export function getLatestCoachReport(dataSource?: DataSourceMode): WeeklyReportRecord | null {
  return listCoachReports(1, dataSource)[0] ?? null;
}

export function getWeeklyReportById(id: string): WeeklyReportRecord | null {
  const row = db
    .prepare('SELECT * FROM weekly_reports WHERE id = ?')
    .get(id) as unknown as ReportRow | undefined;
  if (!row || (row.data_source === 'demo' && !isDemoDataAvailable())) return null;
  return rowToReport(row, getLocalTodayIso(getScheduleConfig().timezone));
}

type ReadableTable = 'weekly_reports' | 'assessments';

/**
 * Kept out of the records themselves: an amendment is dropped when its report changed meanwhile,
 * and reading the report must not count as a change.
 */
export function markUnread(table: ReadableTable, id: string): void {
  const rev = nextSyncRev();
  db.prepare(`UPDATE ${table} SET unread = 1, sync_rev = ? WHERE id = ?`).run(rev, id);
}

/** Also settles older ones, which the newer one replaces. Returns false when there is no such id. */
export function markRead(table: ReadableTable, id: string): boolean {
  const row = db.prepare(`SELECT created_at FROM ${table} WHERE id = ?`).get(id) as
    | { created_at: string }
    | undefined;
  if (!row) return false;
  const rev = nextSyncRev();
  db.prepare(`UPDATE ${table} SET unread = 0, sync_rev = ? WHERE unread = 1 AND created_at <= ?`).run(
    rev,
    row.created_at
  );
  return true;
}

/** Only what the clients show for the current data source, so nothing out of sight keeps a dot on. */
export function listUnread(): UnreadResponse {
  const source = getDataSource();
  const unreadIds = (table: ReadableTable) =>
    new Set(
      (
        db.prepare(`SELECT id FROM ${table} WHERE unread = 1`).all() as unknown as Array<{ id: string }>
      ).map((row) => row.id)
    );
  const reportIds = unreadIds('weekly_reports');
  const assessmentIds = unreadIds('assessments');
  return {
    reportIds: reportIds.size > 0 ? listShownReviewIds(source).filter((id) => reportIds.has(id)) : [],
    assessmentIds:
      assessmentIds.size > 0
        ? listAssessments(ASSESSMENT_LIST_LIMIT, source)
            .map((a) => a.id)
            .filter((id) => assessmentIds.has(id))
        : [],
  };
}

/** A week shows its latest review, and only if it had a plan. */
function listShownReviewIds(source: DataSourceMode): string[] {
  const { dayOfWeek, timezone } = getScheduleConfig();
  return buildTrainingWeeks({
    reports: listWeeklyReports(REPORT_LIST_LIMIT, source),
    runs: [],
    runsAreAuthoritative: true,
    todayIso: getLocalTodayIso(timezone),
    reviewDayOfWeek: dayOfWeek,
    timezone,
  }).flatMap((week) => (week.reviewReport ? [week.reviewReport.id] : []));
}

export interface WorkoutCompletionPatch {
  completed?: boolean;
  strengthCompleted?: boolean;
  athleteNotes?: string;
  scheduledTime?: string | null;
  /** Parts to skip (`true`) or to plan again (`false`). Others stay as they are. */
  skip?: Partial<Record<WorkoutPart, boolean>>;
}

export function updateWorkoutCompletion(
  reportId: string,
  workoutId: string,
  patch: WorkoutCompletionPatch
): WeeklyReportRecord | null {
  const report = getWeeklyReportById(reportId);
  if (!report) return null;
  if (!findWorkout(report.analysis.plan, workoutId)) return null;

  const runsArrive = receivesRuns({
    dataSource: getDataSource(),
    appleHealth: getAppleHealthStatus(),
    garmin: getGarminStatus(),
  });
  const updatedPlan = mapWorkouts(report.analysis.plan, (item) => {
    if (item.id !== workoutId) return item;

    const next = { ...item };
    // Strength that Apple Health completed stays complete: it shows the recorded workout.
    const strengthLocked = isStrengthCompletionLocked(item);

    if (
      patch.completed !== undefined &&
      canManuallyCompleteWorkout(next, { receivesRuns: runsArrive }) &&
      !strengthLocked
    ) {
      next.completed = patch.completed;
      if (patch.completed) {
        next.completionSource = 'manual';
      } else {
        delete next.completionSource;
      }
    }

    if (patch.strengthCompleted !== undefined && !strengthLocked) {
      if (next.workoutType === 'strength') {
        // Dedicated strength days use `completed` as the single source of truth.
        delete next.strengthCompleted;
        delete next.strengthCompletionSource;
        if (patch.completed === undefined) {
          next.completed = patch.strengthCompleted;
          if (patch.strengthCompleted) {
            next.completionSource = 'manual';
          } else {
            delete next.completionSource;
          }
        }
      } else {
        next.strengthCompleted = patch.strengthCompleted;
        if (patch.strengthCompleted) {
          next.strengthCompletionSource = 'manual';
        } else {
          delete next.strengthCompletionSource;
        }
      }
    } else if (next.workoutType === 'strength') {
      delete next.strengthCompleted;
      delete next.strengthCompletionSource;
    }

    if (patch.athleteNotes !== undefined) {
      next.athleteNotes = patch.athleteNotes;
    }

    if (patch.scheduledTime !== undefined) {
      const defaults = getDefaultWorkoutTimes();
      const day = report.analysis.plan.find((planned) => planned.secondRun?.id === workoutId);
      const defaultForDay = day
        ? secondRunTime(day.scheduledTime)
        : defaults[getWeekdayKeyFromDateIso(next.date)];
      if (!hasScheduledWorkoutActivity(next)) {
        delete next.scheduledTime;
        delete next.scheduledTimeCustomized;
      } else if (patch.scheduledTime === null || patch.scheduledTime.trim() === '') {
        next.scheduledTime = defaultForDay;
        delete next.scheduledTimeCustomized;
      } else {
        const normalizedTime = normalizeScheduledTime(patch.scheduledTime);
        if (!normalizedTime) {
          throw new Error('Scheduled time must be in HH:MM (24-hour) format.');
        }
        next.scheduledTime = normalizedTime;
        if (normalizedTime !== defaultForDay) {
          next.scheduledTimeCustomized = true;
        } else {
          delete next.scheduledTimeCustomized;
        }
      }
    }

    // Checking something off takes back its skip.
    return withSkippedParts(next, {
      ...(next.completed ? { main: false } : {}),
      ...(next.strengthCompleted ? { strength: false } : {}),
      ...patch.skip,
    });
  });

  report.analysis = { ...report.analysis, plan: updatedPlan };
  saveWeeklyReport(report);
  return report;
}

export type FollowUpAnswersResult =
  | { status: 'not_found' }
  | { status: 'unknown_question' }
  | { status: 'ok'; report: WeeklyReportRecord; changed: boolean; newlyAnswered: number };

/** Saves the athlete's answers to the coach's follow-up questions on a weekly review. */
export function saveFollowUpAnswers(
  reportId: string,
  answers: Array<{ questionId: string; answer: string }>,
  nowIso = new Date().toISOString()
): FollowUpAnswersResult {
  return withTransaction(() => {
    const report = getWeeklyReportById(reportId);
    if (!report) return { status: 'not_found' };
    const previous = report.analysis.followUpQuestions ?? [];
    const next = applyFollowUpAnswers({ questions: previous, answers, nowIso });
    if (!next) return { status: 'unknown_question' };
    const changedIdx = next
      .map((q, i) => ((q.answer ?? '') !== (previous[i]?.answer ?? '') ? i : -1))
      .filter((i) => i >= 0);
    if (changedIdx.length === 0) {
      return { status: 'ok', report, changed: false, newlyAnswered: 0 };
    }
    const newlyAnswered = changedIdx.filter((i) => Boolean(next[i].answer)).length;
    report.analysis = { ...report.analysis, followUpQuestions: next };
    saveWeeklyReport(report);
    return { status: 'ok', report, changed: true, newlyAnswered };
  });
}

export function deleteWeeklyReport(id: string): boolean {
  return withTransaction(() => {
    const workoutIds = (
      db.prepare('SELECT id FROM planned_workouts WHERE report_id = ?').all(id) as unknown as Array<{
        id: string;
      }>
    ).map((r) => r.id);
    const res = db.prepare('DELETE FROM weekly_reports WHERE id = ?').run(id);
    if (res.changes > 0) {
      const nowIso = new Date().toISOString();
      for (const wid of workoutIds) {
        db.prepare('DELETE FROM workout_matches WHERE planned_workout_id = ?').run(wid);
        db.prepare('DELETE FROM planned_workouts WHERE id = ?').run(wid);
        recordSyncTombstone('planned_workout', wid, nowIso);
      }
      recordSyncTombstone('weekly_review', id, nowIso);
    }
    return res.changes > 0;
  });
}

interface AssessmentRow {
  id: string;
  created_at: string;
  updated_at: string | null;
  window_start_date: string;
  window_end_date: string;
  lookback_days: number;
  data_source: DataSourceMode;
  generator_mode: GeneratorMode;
  model_used: string;
  trigger_type: AssessmentTriggerType;
  trigger_reason: string | null;
  race_id: string | null;
  race_name: string | null;
  roadmap_id: string | null;
  runs_count: number;
  total_distance_km: number;
  total_moving_seconds: number;
  total_elevation_meters: number;
  avg_heartrate: number | null;
  markdown: string;
}

function rowToAssessment(row: AssessmentRow): AssessmentRecord {
  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? undefined,
    windowStartDate: row.window_start_date,
    windowEndDate: row.window_end_date,
    lookbackDays: row.lookback_days,
    dataSource: row.data_source,
    generatorMode: row.generator_mode,
    modelUsed: row.model_used,
    triggerType: row.trigger_type,
    triggerReason: row.trigger_reason ?? undefined,
    raceId: row.race_id ?? undefined,
    raceName: row.race_name ?? undefined,
    roadmapId: row.roadmap_id ?? undefined,
    runsCount: row.runs_count,
    totalDistanceKm: row.total_distance_km,
    totalMovingSeconds: row.total_moving_seconds,
    totalElevationMeters: row.total_elevation_meters,
    avgHeartrate: row.avg_heartrate,
    markdown: row.markdown,
  };
}

export function saveAssessment(assessment: AssessmentRecord): AssessmentRecord {
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO assessments (
      id, created_at, updated_at, window_start_date, window_end_date, lookback_days,
      data_source, generator_mode, model_used, trigger_type, trigger_reason,
      race_id, race_name, roadmap_id, runs_count, total_distance_km, total_moving_seconds,
      total_elevation_meters, avg_heartrate, markdown, sync_rev
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      updated_at = excluded.updated_at,
      window_start_date = excluded.window_start_date,
      window_end_date = excluded.window_end_date,
      lookback_days = excluded.lookback_days,
      generator_mode = excluded.generator_mode,
      model_used = excluded.model_used,
      trigger_type = excluded.trigger_type,
      trigger_reason = excluded.trigger_reason,
      race_id = excluded.race_id,
      race_name = excluded.race_name,
      roadmap_id = excluded.roadmap_id,
      runs_count = excluded.runs_count,
      total_distance_km = excluded.total_distance_km,
      total_moving_seconds = excluded.total_moving_seconds,
      total_elevation_meters = excluded.total_elevation_meters,
      avg_heartrate = excluded.avg_heartrate,
      markdown = excluded.markdown,
      sync_rev = excluded.sync_rev`
  ).run(
    assessment.id,
    assessment.createdAt,
    assessment.updatedAt ?? null,
    assessment.windowStartDate,
    assessment.windowEndDate,
    assessment.lookbackDays,
    assessment.dataSource,
    assessment.generatorMode,
    assessment.modelUsed,
    assessment.triggerType,
    assessment.triggerReason ?? null,
    assessment.raceId ?? null,
    assessment.raceName ?? null,
    assessment.roadmapId ?? null,
    assessment.runsCount,
    assessment.totalDistanceKm,
    assessment.totalMovingSeconds,
    assessment.totalElevationMeters,
    assessment.avgHeartrate,
    assessment.markdown,
    rev
  );
  clearSyncTombstone('assessment', assessment.id);
  return assessment;
}

export function listAssessments(
  limit = 50,
  dataSource?: DataSourceMode
): AssessmentRecord[] {
  return queryByHistorySource<AssessmentRow>('assessments', 'created_at DESC', limit, dataSource).map(
    rowToAssessment
  );
}

export function getAssessmentById(id: string): AssessmentRecord | null {
  const row = db
    .prepare('SELECT * FROM assessments WHERE id = ?')
    .get(id) as unknown as AssessmentRow | undefined;
  if (!row || (row.data_source === 'demo' && !isDemoDataAvailable())) return null;
  return rowToAssessment(row);
}

export function deleteAssessment(id: string): boolean {
  return withTransaction(() => {
    db.prepare('UPDATE weekly_reports SET assessment_id = NULL WHERE assessment_id = ?').run(id);
    db.prepare('UPDATE roadmaps SET source_assessment_id = NULL WHERE source_assessment_id = ?').run(
      id
    );
    const res = db.prepare('DELETE FROM assessments WHERE id = ?').run(id);
    if (res.changes > 0) recordSyncTombstone('assessment', id);
    return res.changes > 0;
  });
}

interface RoadmapRow {
  id: string;
  created_at: string;
  updated_at: string | null;
  data_source: DataSourceMode;
  generator_mode: GeneratorMode;
  model_used: string;
  title: string;
  summary: string;
  start_date: string;
  end_date: string;
  goal_race_id: string | null;
  goal_race_name: string | null;
  goal_race_date: string | null;
  source_assessment_id: string | null;
  phases_json: string;
}

function rowToRoadmap(row: RoadmapRow): MacrocycleRoadmap {
  let phases: RoadmapPhase[] = [];
  try {
    const parsed = JSON.parse(row.phases_json);
    if (Array.isArray(parsed)) phases = parsed as RoadmapPhase[];
  } catch {
    phases = [];
  }

  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? undefined,
    dataSource: row.data_source,
    generatorMode: row.generator_mode,
    modelUsed: row.model_used,
    title: row.title,
    summary: row.summary,
    startDate: row.start_date,
    endDate: row.end_date,
    goalRaceId: row.goal_race_id ?? undefined,
    goalRaceName: row.goal_race_name ?? undefined,
    goalRaceDate: row.goal_race_date ?? undefined,
    sourceAssessmentId: row.source_assessment_id ?? undefined,
    phases,
  };
}

export function saveRoadmap(roadmap: MacrocycleRoadmap): MacrocycleRoadmap {
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO roadmaps (
      id, created_at, updated_at, data_source, generator_mode, model_used,
      title, summary, start_date, end_date,
      goal_race_id, goal_race_name, goal_race_date, source_assessment_id,
      phases_json, sync_rev
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      updated_at = excluded.updated_at,
      generator_mode = excluded.generator_mode,
      model_used = excluded.model_used,
      title = excluded.title,
      summary = excluded.summary,
      start_date = excluded.start_date,
      end_date = excluded.end_date,
      goal_race_id = excluded.goal_race_id,
      goal_race_name = excluded.goal_race_name,
      goal_race_date = excluded.goal_race_date,
      source_assessment_id = excluded.source_assessment_id,
      phases_json = excluded.phases_json,
      sync_rev = excluded.sync_rev`
  ).run(
    roadmap.id,
    roadmap.createdAt,
    roadmap.updatedAt ?? null,
    roadmap.dataSource,
    roadmap.generatorMode,
    roadmap.modelUsed,
    roadmap.title,
    roadmap.summary,
    roadmap.startDate,
    roadmap.endDate,
    roadmap.goalRaceId ?? null,
    roadmap.goalRaceName ?? null,
    roadmap.goalRaceDate ?? null,
    roadmap.sourceAssessmentId ?? null,
    JSON.stringify(roadmap.phases),
    rev
  );
  clearSyncTombstone('roadmap', roadmap.id);
  return roadmap;
}

export function listRoadmaps(
  limit = 50,
  dataSource?: DataSourceMode
): MacrocycleRoadmap[] {
  return queryByHistorySource<RoadmapRow>(
    'roadmaps',
    'end_date DESC, created_at DESC',
    limit,
    dataSource
  ).map(rowToRoadmap);
}

export function getRoadmapById(id: string): MacrocycleRoadmap | null {
  const row = db
    .prepare('SELECT * FROM roadmaps WHERE id = ?')
    .get(id) as unknown as RoadmapRow | undefined;
  if (!row || (row.data_source === 'demo' && !isDemoDataAvailable())) return null;
  return rowToRoadmap(row);
}

export function getActiveRoadmap(dataSource?: DataSourceMode): MacrocycleRoadmap | null {
  const source = dataSource ?? getDataSource();
  const roadmaps = listRoadmaps(10, source);
  if (roadmaps.length === 0) return null;
  const assessedIds = new Set(
    listAssessments(20, source)
      .map((a) => a.roadmapId)
      .filter((id): id is string => Boolean(id))
  );
  return roadmaps.find((r) => !assessedIds.has(r.id)) ?? null;
}

export function deleteRoadmap(id: string): boolean {
  return withTransaction(() => {
    db.prepare('UPDATE assessments SET roadmap_id = NULL WHERE roadmap_id = ?').run(id);
    const res = db.prepare('DELETE FROM roadmaps WHERE id = ?').run(id);
    if (res.changes > 0) recordSyncTombstone('roadmap', id);
    return res.changes > 0;
  });
}

const MAX_CACHED_DECISIONS = 1000;

export function getCachedDecision<T>(key: string): T | null {
  const row = db.prepare('SELECT answer_json FROM decision_cache WHERE key = ?').get(key) as
    | { answer_json: string }
    | undefined;
  return row ? (JSON.parse(row.answer_json) as T) : null;
}

export function saveCachedDecision(key: string, answer: unknown): void {
  db.prepare(
    'INSERT OR REPLACE INTO decision_cache (key, created_at, answer_json) VALUES (?, ?, ?)'
  ).run(key, new Date().toISOString(), JSON.stringify(answer));
  db.prepare(
    `DELETE FROM decision_cache WHERE key NOT IN (
       SELECT key FROM decision_cache ORDER BY created_at DESC, rowid DESC LIMIT ?
     )`
  ).run(MAX_CACHED_DECISIONS);
}

export function appendSchedulerLog(entry: SchedulerLogEntry): void {
  db.prepare(
    `INSERT INTO scheduler_logs (id, timestamp, trigger_type, status, message, report_id)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    entry.id,
    entry.timestamp,
    entry.triggerType,
    entry.status,
    entry.message,
    entry.reportId ?? null
  );
}

export function listSchedulerLogs(limit = 20): SchedulerLogEntry[] {
  const rows = db
    .prepare('SELECT * FROM scheduler_logs ORDER BY timestamp DESC LIMIT ?')
    .all(limit) as unknown as Array<{
    id: string;
    timestamp: string;
    trigger_type: 'manual' | 'scheduled' | 'webhook';
    status: 'success' | 'error';
    message: string;
    report_id: string | null;
  }>;
  return rows.map((r) => ({
    id: r.id,
    timestamp: r.timestamp,
    triggerType: r.trigger_type,
    status: r.status,
    message: r.message,
    reportId: r.report_id ?? undefined,
  }));
}

/** A coach CLI run, kept to see where the coach fails or wastes time. */
export interface CoachRunRecord {
  id: string;
  startedAt: string;
  finishedAt?: string;
  label: string;
  provider: string;
  model: string;
  /** `interrupted`: the server stopped while the coach was working. `stopped`: the user stopped it. */
  status: 'running' | 'success' | 'error' | 'interrupted' | 'stopped';
  error?: string;
  /** The CLI's own id for the run, for finding its transcript. */
  externalId?: string;
  stats?: CliRunStats;
  steps?: CliRunStep[];
}

const MAX_COACH_RUNS = 200;

export function startCoachRun(
  run: Pick<CoachRunRecord, 'id' | 'label' | 'provider' | 'model'>
): void {
  db.prepare(
    `INSERT INTO coach_runs (id, started_at, label, provider, model, status)
     VALUES (?, ?, ?, ?, ?, 'running')`
  ).run(run.id, new Date().toISOString(), run.label, run.provider, run.model);
  db.prepare(
    `DELETE FROM coach_runs WHERE id NOT IN (
       SELECT id FROM coach_runs ORDER BY started_at DESC, rowid DESC LIMIT ?
     )`
  ).run(MAX_COACH_RUNS);
}

export function finishCoachRun(
  id: string,
  result: Pick<CoachRunRecord, 'error' | 'externalId' | 'stats' | 'steps'> & {
    status: 'success' | 'error' | 'stopped';
  }
): void {
  db.prepare(
    `UPDATE coach_runs
     SET finished_at = ?, status = ?, error = ?, external_id = ?, stats = ?, steps = ?
     WHERE id = ?`
  ).run(
    new Date().toISOString(),
    result.status,
    result.error?.slice(0, 1000) ?? null,
    result.externalId ?? null,
    result.stats ? JSON.stringify(result.stats) : null,
    result.steps ? JSON.stringify(result.steps) : null,
    id
  );
}

/** For a run that ended normally but left output SlopMiles couldn't use. */
export function failCoachRun(id: string, error: string): void {
  db.prepare("UPDATE coach_runs SET status = 'error', error = ? WHERE id = ?").run(
    error.slice(0, 1000),
    id
  );
}

/** Marks runs the last server process never finished. Call once at startup. */
export function markInterruptedCoachRuns(): CoachRunRecord[] {
  const interrupted = listCoachRuns(MAX_COACH_RUNS).filter((run) => run.status === 'running');
  db.prepare("UPDATE coach_runs SET status = 'interrupted' WHERE status = 'running'").run();
  return interrupted;
}

export function listCoachRuns(limit = 20): CoachRunRecord[] {
  const rows = db
    .prepare('SELECT * FROM coach_runs ORDER BY started_at DESC, rowid DESC LIMIT ?')
    .all(limit) as unknown as Array<{
    id: string;
    started_at: string;
    finished_at: string | null;
    label: string;
    provider: string;
    model: string;
    status: CoachRunRecord['status'];
    error: string | null;
    external_id: string | null;
    stats: string | null;
    steps: string | null;
  }>;
  return rows.map((r) => ({
    id: r.id,
    startedAt: r.started_at,
    finishedAt: r.finished_at ?? undefined,
    label: r.label,
    provider: r.provider,
    model: r.model,
    status: r.status,
    error: r.error ?? undefined,
    externalId: r.external_id ?? undefined,
    stats: r.stats ? (JSON.parse(r.stats) as CliRunStats) : undefined,
    steps: r.steps ? (JSON.parse(r.steps) as CliRunStep[]) : undefined,
  }));
}

interface RaceRow {
  id: string;
  name: string;
  date: string;
  distance: string;
  goal_time: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string | null;
  finish_time: string | null;
  finish_run_id: string | null;
}

function rowToRace(row: RaceRow): RaceEvent {
  return {
    id: row.id,
    name: row.name,
    date: row.date,
    distance: row.distance,
    goalTime: row.goal_time || undefined,
    finishTime: row.finish_time || undefined,
    finishRunId: row.finish_run_id || undefined,
    notes: row.notes || undefined,
    createdAt: row.created_at,
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
  };
}

export function listRaces(): RaceEvent[] {
  const rows = db
    .prepare('SELECT * FROM races ORDER BY date ASC, created_at ASC')
    .all() as unknown as RaceRow[];
  return rows.map(rowToRace);
}

export function saveRace(race: RaceEvent): RaceEvent {
  const updatedAt = race.updatedAt || new Date().toISOString();
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO races (id, name, date, distance, goal_time, notes, created_at, updated_at, finish_time, finish_run_id, sync_rev)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       date = excluded.date,
       distance = excluded.distance,
       goal_time = excluded.goal_time,
       notes = excluded.notes,
       updated_at = excluded.updated_at,
       finish_time = excluded.finish_time,
       finish_run_id = excluded.finish_run_id,
       sync_rev = excluded.sync_rev`
  ).run(
    race.id,
    race.name,
    race.date,
    race.distance,
    race.goalTime?.trim() || null,
    race.notes?.trim() || null,
    race.createdAt,
    updatedAt,
    race.finishTime || null,
    // The run only says where a result came from.
    (race.finishTime && race.finishRunId) || null,
    rev
  );
  clearSyncTombstone('race', race.id);
  touchCoachContextUpdatedAt();
  return { ...race, updatedAt };
}

export function getRaceById(id: string): RaceEvent | null {
  const row = db.prepare('SELECT * FROM races WHERE id = ?').get(id) as unknown as
    | RaceRow
    | undefined;
  return row ? rowToRace(row) : null;
}

export function deleteRace(id: string, deletedAt?: string): boolean {
  const res = db.prepare('DELETE FROM races WHERE id = ?').run(id);
  if (res.changes > 0) {
    recordSyncTombstone('race', id, deletedAt);
    touchCoachContextUpdatedAt();
  }
  return res.changes > 0;
}

// Measured courses and tracks
interface CourseRow {
  id: string;
  name: string;
  distance_meters: number;
  start_json: string;
  end_json: string;
  splits_json: string;
  notes: string | null;
  is_track: number;
  created_at: string;
  updated_at: string;
}

function rowToCourse(row: CourseRow): MeasuredCourse {
  return {
    id: row.id,
    name: row.name,
    ...(row.is_track ? { track: true as const } : {}),
    distanceMeters: row.distance_meters,
    start: JSON.parse(row.start_json) as MeasuredCourse['start'],
    end: JSON.parse(row.end_json) as MeasuredCourse['end'],
    splits: JSON.parse(row.splits_json) as MeasuredCourse['splits'],
    notes: row.notes || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listCourses(): MeasuredCourse[] {
  const rows = db
    .prepare('SELECT * FROM courses ORDER BY name COLLATE NOCASE ASC, created_at ASC')
    .all() as unknown as CourseRow[];
  return rows.map(rowToCourse);
}

export function getCourseById(id: string): MeasuredCourse | null {
  const row = db.prepare('SELECT * FROM courses WHERE id = ?').get(id) as unknown as
    | CourseRow
    | undefined;
  return row ? rowToCourse(row) : null;
}

/** Saves a course, and gives workouts still to be run on it the new points and distances. */
export function saveCourse(course: MeasuredCourse): MeasuredCourse {
  return withTransaction(() => {
    const rev = nextSyncRev();
    db.prepare(
      `INSERT INTO courses (id, name, distance_meters, start_json, end_json, splits_json, notes, is_track, created_at, updated_at, sync_rev)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         distance_meters = excluded.distance_meters,
         start_json = excluded.start_json,
         end_json = excluded.end_json,
         splits_json = excluded.splits_json,
         notes = excluded.notes,
         updated_at = excluded.updated_at,
         sync_rev = excluded.sync_rev`
    ).run(
      course.id,
      course.name,
      course.distanceMeters,
      JSON.stringify(course.start),
      JSON.stringify(course.end),
      JSON.stringify(course.splits),
      course.notes?.trim() || null,
      course.track ? 1 : 0,
      course.createdAt,
      course.updatedAt,
      rev
    );
    clearSyncTombstone('course', course.id);
    if (!course.track) {
      const todayIso = getLocalDateIso(new Date(), getScheduleConfig().timezone);
      const rows = db
        .prepare('SELECT id, data_source, generator_mode, created_at, analysis_json FROM weekly_reports WHERE plan_end_date >= ?')
        .all(todayIso) as unknown as Array<{
        id: string;
        data_source: DataSourceMode;
        generator_mode: GeneratorMode;
        created_at: string;
        analysis_json: string;
      }>;
      for (const row of rows) {
        const analysis = JSON.parse(row.analysis_json) as WeeklyReportRecord['analysis'];
        let changed = false;
        const isOnCourse = (workout: PlannedWorkout) =>
          workout.course?.id === course.id && workout.date >= todayIso && !workout.completed;
        for (const workout of allWorkouts(analysis.plan)) {
          if (!isOnCourse(workout)) continue;
          workout.course = toWorkoutCourse(course);
          changed = true;
        }
        if (changed) {
          const reportRev = nextSyncRev();
          db.prepare('UPDATE weekly_reports SET analysis_json = ?, sync_rev = ? WHERE id = ?').run(
            JSON.stringify(analysis),
            reportRev,
            row.id
          );
          const origin: 'manual' | 'coach' = row.generator_mode === 'manual' ? 'manual' : 'coach';
          for (const workout of analysis.plan) {
            if (!dayWorkouts(workout).some(isOnCourse)) continue;
            writePlannedWorkoutRow(workout, {
              reportId: row.id,
              dataSource: row.data_source,
              origin,
              createdAt: row.created_at,
              updatedAt: course.updatedAt,
              syncRev: reportRev,
            });
          }
        }
      }
    }
    touchCoachContextUpdatedAt();
    return course;
  });
}

/** Deletes a course. Workouts already planned on it keep their own copy. */
export function deleteCourse(id: string, deletedAt?: string): boolean {
  const deleted = db.prepare('DELETE FROM courses WHERE id = ?').run(id).changes > 0;
  if (deleted) {
    recordSyncTombstone('course', id, deletedAt);
    touchCoachContextUpdatedAt();
  }
  return deleted;
}

// Saved workouts
interface SavedWorkoutRow {
  id: string;
  workout_json: string;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
}

/** The most recently used or changed first. */
export function listSavedWorkouts(): SavedWorkout[] {
  const rows = db
    .prepare('SELECT * FROM saved_workouts ORDER BY COALESCE(last_used_at, updated_at) DESC, id ASC')
    .all() as unknown as SavedWorkoutRow[];
  return rows.map((row) => ({
    id: row.id,
    workout: JSON.parse(row.workout_json) as WorkoutTemplate,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.last_used_at ? { lastUsedAt: row.last_used_at } : {}),
  }));
}

/**
 * Creates or replaces a saved workout. One that was already there keeps when it was created, and the
 * later time that it was started.
 */
export function saveSavedWorkout(saved: SavedWorkout): void {
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO saved_workouts (id, workout_json, created_at, updated_at, last_used_at, sync_rev)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       workout_json = excluded.workout_json,
       updated_at = excluded.updated_at,
       last_used_at = NULLIF(MAX(COALESCE(excluded.last_used_at, ''), COALESCE(saved_workouts.last_used_at, '')), ''),
       sync_rev = excluded.sync_rev`
  ).run(
    saved.id,
    JSON.stringify(saved.workout),
    saved.createdAt,
    saved.updatedAt,
    saved.lastUsedAt ?? null,
    rev
  );
  clearSyncTombstone('saved_workout', saved.id);
}

export function deleteSavedWorkout(id: string, deletedAt?: string): boolean {
  const deleted = db.prepare('DELETE FROM saved_workouts WHERE id = ?').run(id).changes > 0;
  if (deleted) recordSyncTombstone('saved_workout', id, deletedAt);
  return deleted;
}

// Coach Memories
interface CoachMemoryRow {
  id: string;
  content: string;
  category: CoachMemoryCategory;
  source: 'coach_chat' | 'manual';
  created_at: string;
  updated_at: string;
  retired_at: string | null;
  retired_reason: string | null;
  kept_at: string | null;
}

function rowToCoachMemory(row: CoachMemoryRow): CoachMemory {
  return {
    id: row.id,
    content: row.content,
    category: row.category,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.retired_at ? { retiredAt: row.retired_at } : {}),
    ...(row.retired_at && row.retired_reason ? { retiredReason: row.retired_reason } : {}),
    ...(row.kept_at ? { keptAt: row.kept_at } : {}),
  };
}

/** The notes the coach reads. Retired ones are in listRetiredCoachMemories. */
export function listCoachMemories(): CoachMemory[] {
  const rows = db
    .prepare(
      'SELECT * FROM coach_memories WHERE retired_at IS NULL ORDER BY updated_at DESC, created_at DESC'
    )
    .all() as unknown as CoachMemoryRow[];
  return rows.map(rowToCoachMemory);
}

export function listRetiredCoachMemories(): CoachMemory[] {
  const rows = db
    .prepare(
      'SELECT * FROM coach_memories WHERE retired_at IS NOT NULL ORDER BY retired_at DESC, updated_at DESC'
    )
    .all() as unknown as CoachMemoryRow[];
  return rows.map(rowToCoachMemory);
}

export function getCoachMemoryById(id: string): CoachMemory | null {
  const row = db
    .prepare('SELECT * FROM coach_memories WHERE id = ?')
    .get(id) as unknown as CoachMemoryRow | undefined;
  return row ? rowToCoachMemory(row) : null;
}

export function saveCoachMemory(memory: CoachMemory): CoachMemory {
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO coach_memories (id, content, category, source, created_at, updated_at, sync_rev)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       content = excluded.content,
       category = excluded.category,
       updated_at = excluded.updated_at,
       sync_rev = excluded.sync_rev`
  ).run(
    memory.id,
    memory.content.trim(),
    memory.category,
    memory.source,
    memory.createdAt,
    memory.updatedAt,
    rev
  );
  clearSyncTombstone('coach_memory', memory.id);
  touchCoachContextUpdatedAt();
  return memory;
}

/**
 * Takes a note out of what the coach reads, keeping it so the athlete can restore it. A review
 * passes `touchContext: false` so its own cleanup doesn't count as new information to amend with.
 */
export function retireCoachMemory(
  id: string,
  reason: string,
  options: { touchContext?: boolean; now?: Date } = {}
): boolean {
  const rev = nextSyncRev();
  const res = db
    .prepare(
      'UPDATE coach_memories SET retired_at = ?, retired_reason = ?, sync_rev = ? WHERE id = ? AND retired_at IS NULL'
    )
    .run((options.now ?? new Date()).toISOString(), reason.trim() || null, rev, id);
  if (res.changes > 0 && options.touchContext !== false) touchCoachContextUpdatedAt();
  return res.changes > 0;
}

/** Puts a retired note back. It counts as updated now, and reviews won't retire it again. */
export function restoreCoachMemory(id: string): CoachMemory | null {
  const nowIso = new Date().toISOString();
  const rev = nextSyncRev();
  const res = db
    .prepare(
      `UPDATE coach_memories
       SET retired_at = NULL, retired_reason = NULL, kept_at = ?, updated_at = ?, sync_rev = ?
       WHERE id = ? AND retired_at IS NOT NULL`
    )
    .run(nowIso, nowIso, rev, id);
  if (res.changes > 0) touchCoachContextUpdatedAt();
  return getCoachMemoryById(id);
}

export function deleteCoachMemory(id: string): boolean {
  const res = db.prepare('DELETE FROM coach_memories WHERE id = ?').run(id);
  if (res.changes > 0) {
    recordSyncTombstone('coach_memory', id);
    touchCoachContextUpdatedAt();
  }
  return res.changes > 0;
}

// Synced Run Corrections (non-destructive overlays preserving original synced data)
interface RunCorrectionRow {
  run_id: string;
  reason: string;
  overrides_json: string;
  original_snapshot_json: string | null;
  source: 'coach_chat' | 'manual';
  created_at: string;
  updated_at: string;
}

function rowToRunCorrection(row: RunCorrectionRow): RunCorrection {
  let overrides: RunCorrectionFields = {};
  try {
    overrides = JSON.parse(row.overrides_json) as RunCorrectionFields;
  } catch {
    overrides = {};
  }
  let originalSnapshot: RunCorrectionOriginal | undefined;
  if (row.original_snapshot_json) {
    try {
      originalSnapshot = JSON.parse(row.original_snapshot_json) as RunCorrectionOriginal;
    } catch {
      originalSnapshot = undefined;
    }
  }
  return {
    runId: row.run_id,
    reason: row.reason,
    overrides,
    originalSnapshot,
    source: row.source === 'manual' ? 'manual' : 'coach_chat',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listRunCorrections(): RunCorrection[] {
  const rows = db
    .prepare('SELECT * FROM run_corrections ORDER BY updated_at DESC, created_at DESC')
    .all() as unknown as RunCorrectionRow[];
  return rows.map(rowToRunCorrection);
}

export function getRunCorrectionByRunId(runId: string): RunCorrection | null {
  const row = db
    .prepare('SELECT * FROM run_corrections WHERE run_id = ?')
    .get(runId) as unknown as RunCorrectionRow | undefined;
  return row ? rowToRunCorrection(row) : null;
}

export function saveRunCorrection(correction: RunCorrection): RunCorrection {
  const existing = getRunCorrectionByRunId(correction.runId);
  const originalSnapshot = existing?.originalSnapshot ?? correction.originalSnapshot ?? null;
  const createdAt = existing?.createdAt ?? correction.createdAt;
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO run_corrections (
      run_id, reason, overrides_json, original_snapshot_json, source, created_at, updated_at, sync_rev
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(run_id) DO UPDATE SET
      reason = excluded.reason,
      overrides_json = excluded.overrides_json,
      original_snapshot_json = COALESCE(run_corrections.original_snapshot_json, excluded.original_snapshot_json),
      source = excluded.source,
      updated_at = excluded.updated_at,
      sync_rev = excluded.sync_rev`
  ).run(
    correction.runId,
    correction.reason.trim(),
    JSON.stringify(correction.overrides),
    originalSnapshot ? JSON.stringify(originalSnapshot) : null,
    correction.source,
    createdAt,
    correction.updatedAt,
    rev
  );
  clearSyncTombstone('run_correction', correction.runId);
  return getRunCorrectionByRunId(correction.runId) ?? {
    ...correction,
    createdAt,
    originalSnapshot: originalSnapshot ?? undefined,
  };
}

export function deleteRunCorrection(runId: string, deletedAt?: string): boolean {
  const res = db.prepare('DELETE FROM run_corrections WHERE run_id = ?').run(runId);
  if (res.changes > 0) recordSyncTombstone('run_correction', runId, deletedAt);
  return res.changes > 0;
}

// Run Notes (notes attached to specific synced runs from chat or manually)
interface RunNoteRow {
  id: string;
  run_id: string;
  content: string;
  source: 'coach_chat' | 'manual';
  session_id: string | null;
  created_at: string;
  updated_at: string;
}

function rowToRunNote(row: RunNoteRow): RunNote {
  return {
    id: row.id,
    runId: row.run_id,
    content: row.content,
    source: row.source === 'manual' ? 'manual' : 'coach_chat',
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listRunNotes(runId?: string): RunNote[] {
  const rows = runId
    ? (db
        .prepare('SELECT * FROM run_notes WHERE run_id = ? ORDER BY created_at ASC, id ASC')
        .all(runId) as unknown as RunNoteRow[])
    : (db
        .prepare('SELECT * FROM run_notes ORDER BY created_at ASC, id ASC')
        .all() as unknown as RunNoteRow[]);
  return rows.map(rowToRunNote);
}

export function getRunNoteById(id: string): RunNote | null {
  const row = db
    .prepare('SELECT * FROM run_notes WHERE id = ?')
    .get(id) as unknown as RunNoteRow | undefined;
  return row ? rowToRunNote(row) : null;
}

export function saveRunNote(note: RunNote): RunNote {
  const existing = getRunNoteById(note.id);
  const createdAt = existing?.createdAt ?? note.createdAt;
  const runId = existing?.runId ?? note.runId;
  const source = existing?.source ?? note.source;
  const sessionId = existing?.sessionId ?? note.sessionId ?? null;
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO run_notes (id, run_id, content, source, session_id, created_at, updated_at, sync_rev)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       content = excluded.content,
       updated_at = excluded.updated_at,
       sync_rev = excluded.sync_rev`
  ).run(
    note.id,
    runId,
    note.content.trim(),
    source,
    sessionId,
    createdAt,
    note.updatedAt,
    rev
  );
  clearSyncTombstone('run_note', note.id);
  touchCoachContextUpdatedAt();
  return (
    getRunNoteById(note.id) ?? {
      ...note,
      runId,
      source,
      ...(sessionId ? { sessionId } : {}),
      createdAt,
    }
  );
}

export function deleteRunNote(id: string, deletedAt?: string): boolean {
  const res = db.prepare('DELETE FROM run_notes WHERE id = ?').run(id);
  if (res.changes > 0) {
    recordSyncTombstone('run_note', id, deletedAt);
    touchCoachContextUpdatedAt();
  }
  return res.changes > 0;
}

// ---------------------------------------------------------------------------
// Shoes & Run-to-Shoe Mileage Tracking
// ---------------------------------------------------------------------------

interface ShoeRow {
  id: string;
  name: string;
  brand: string | null;
  initial_distance_meters: number;
  max_distance_meters: number | null;
  is_default: number;
  retired: number;
  retired_at: string | null;
  image_filename: string | null;
  image_mime: string | null;
  image_updated_at: string | null;
  image_hash: string | null;
  notes: string | null;
  accent_color: string | null;
  curated_image_at: string | null;
  curated_json: string | null;
  sort_order: number | null;
  created_at: string;
  updated_at: string;
}

/** Shoes whose photo a small model is reading. Kept in memory: a restart queues them again. */
const pendingShoeCurations = new Set<string>();

export function markShoeCurationPending(shoeId: string, pending: boolean): void {
  if (pending) pendingShoeCurations.add(shoeId);
  else pendingShoeCurations.delete(shoeId);
}

export function clearPendingShoeCurations(): void {
  pendingShoeCurations.clear();
}

function rowToShoe(row: ShoeRow): Shoe {
  const hasImage = Boolean(row.image_filename && resolveShoeImagePath(row.image_filename));
  return {
    id: row.id,
    name: row.name,
    ...(row.brand ? { brand: row.brand } : {}),
    initialDistanceMeters:
      typeof row.initial_distance_meters === 'number' && Number.isFinite(row.initial_distance_meters)
        ? Math.max(0, row.initial_distance_meters)
        : 0,
    ...(typeof row.max_distance_meters === 'number' &&
    Number.isFinite(row.max_distance_meters) &&
    row.max_distance_meters > 0
      ? { maxDistanceMeters: row.max_distance_meters }
      : {}),
    isDefault: false,
    retired: Boolean(row.retired),
    ...(row.retired_at ? { retiredAt: row.retired_at } : {}),
    hasImage,
    ...(hasImage && row.image_updated_at ? { imageUpdatedAt: row.image_updated_at } : {}),
    ...(hasImage && row.image_hash ? { imageHash: row.image_hash } : {}),
    ...(row.notes ? { notes: row.notes } : {}),
    ...(row.accent_color ? { accentColor: row.accent_color } : {}),
    ...(hasImage && pendingShoeCurations.has(row.id) ? { curationPending: true } : {}),
    sortOrder: typeof row.sort_order === 'number' ? row.sort_order : 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listShoes(): Shoe[] {
  const rows = db
    .prepare(
      `SELECT * FROM shoes
       ORDER BY retired ASC,
         CASE WHEN retired = 0 THEN sort_order END ASC,
         CASE WHEN retired = 1 THEN COALESCE(retired_at, updated_at) END DESC,
         created_at ASC`
    )
    .all() as unknown as ShoeRow[];
  return rows.map(rowToShoe);
}

export function getShoeById(id: string): Shoe | null {
  const row = db
    .prepare('SELECT * FROM shoes WHERE id = ?')
    .get(id) as unknown as ShoeRow | undefined;
  return row ? rowToShoe(row) : null;
}

export function getShoeImageMeta(
  id: string
): { filename: string; mime: string; updatedAt: string | null } | null {
  const row = db
    .prepare('SELECT image_filename, image_mime, image_updated_at FROM shoes WHERE id = ?')
    .get(id) as unknown as
    | { image_filename: string | null; image_mime: string | null; image_updated_at: string | null }
    | undefined;
  if (!row?.image_filename || !row.image_mime) return null;
  return {
    filename: row.image_filename,
    mime: row.image_mime,
    updatedAt: row.image_updated_at,
  };
}

export interface SaveShoeInput {
  id?: string;
  /** Optional: stored as an empty string when omitted or blank. */
  name?: string;
  brand?: string | null;
  initialDistanceMeters?: number;
  maxDistanceMeters?: number | null;
  retired?: boolean;
  notes?: string | null;
  /** `#rrggbb`; null or blank clears it. */
  accentColor?: string | null;
}

export function saveShoe(input: SaveShoeInput): Shoe {
  const nowIso = new Date().toISOString();
  const id = input.id?.trim() || crypto.randomUUID();
  const accentColor = input.accentColor?.trim() ? normalizeAccentColor(input.accentColor) : null;
  if (input.accentColor?.trim() && !accentColor) {
    throw new Error('Accent color must look like #1f6fd6.');
  }

  return withTransaction(() => {
    const existingRow = db
      .prepare('SELECT * FROM shoes WHERE id = ?')
      .get(id) as unknown as ShoeRow | undefined;

    const cleanName =
      input.name !== undefined
        ? input.name.replace(/\s+/g, ' ').trim().slice(0, 80)
        : (existingRow?.name ?? '');

    const brand =
      input.brand !== undefined
        ? (input.brand?.replace(/\s+/g, ' ').trim().slice(0, 60) || null)
        : (existingRow?.brand ?? null);

    const rawInitial =
      input.initialDistanceMeters !== undefined
        ? Number(input.initialDistanceMeters)
        : (existingRow?.initial_distance_meters ?? 0);
    const initialDistanceMeters =
      Number.isFinite(rawInitial) && rawInitial >= 0
        ? Math.min(10_000_000, Math.round(rawInitial * 100) / 100)
        : 0;

    let maxDistanceMeters: number | null;
    if (input.maxDistanceMeters !== undefined) {
      if (input.maxDistanceMeters === null || input.maxDistanceMeters === 0) {
        maxDistanceMeters = null;
      } else {
        const rawMax = Number(input.maxDistanceMeters);
        maxDistanceMeters =
          Number.isFinite(rawMax) && rawMax > 0
            ? Math.min(10_000_000, Math.round(rawMax * 100) / 100)
            : null;
      }
    } else {
      maxDistanceMeters = existingRow?.max_distance_meters ?? null;
    }

    const retired =
      input.retired !== undefined ? Boolean(input.retired) : Boolean(existingRow?.retired);
    const retiredAt = retired ? (existingRow?.retired_at ?? nowIso) : null;

    const notes =
      input.notes !== undefined
        ? (input.notes?.trim().slice(0, 500) || null)
        : (existingRow?.notes ?? null);

    // New shoes, and retired shoes put back into the rotation, go to the front of it.
    const joinsRotation = !retired && (!existingRow || Boolean(existingRow.retired));
    const frontSortOrder = joinsRotation
      ? Number(
          (
            db
              .prepare('SELECT COALESCE(MIN(sort_order), 0) - 1 AS v FROM shoes WHERE id != ? AND retired = 0')
              .get(id) as { v: number }
          ).v
        )
      : null;

    const rev = nextSyncRev();
    if (existingRow) {
      db.prepare(
        `UPDATE shoes
         SET name = ?, brand = ?, initial_distance_meters = ?, max_distance_meters = ?,
             is_default = ?, retired = ?, retired_at = ?, notes = ?, accent_color = ?,
             sort_order = COALESCE(?, sort_order), updated_at = ?, sync_rev = ?
         WHERE id = ?`
      ).run(
        cleanName,
        brand,
        initialDistanceMeters,
        maxDistanceMeters,
        0, // is_default: "primary" shoes are gone; the rotation order replaces them
        retired ? 1 : 0,
        retiredAt,
        notes,
        input.accentColor !== undefined ? accentColor : existingRow.accent_color,
        frontSortOrder,
        nowIso,
        rev,
        id
      );
    } else {
      db.prepare(
        `INSERT INTO shoes (
           id, name, brand, initial_distance_meters, max_distance_meters,
           is_default, retired, retired_at, image_filename, image_mime, image_updated_at,
           notes, accent_color, sort_order, created_at, updated_at, sync_rev
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?,
           COALESCE(?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM shoes)), ?, ?, ?)`
      ).run(
        id,
        cleanName,
        brand,
        initialDistanceMeters,
        maxDistanceMeters,
        0, // is_default: "primary" shoes are gone; the rotation order replaces them
        retired ? 1 : 0,
        retiredAt,
        notes,
        accentColor,
        frontSortOrder,
        nowIso,
        nowIso,
        rev
      );
    }
    clearSyncTombstone('shoe', id);

    const saved = getShoeById(id);
    if (!saved) throw new Error('Failed to load saved shoe.');
    return saved;
  });
}

export function setShoeImageMeta(
  id: string,
  meta: { filename: string; mime: string; updatedAt: string; hash?: string } | null
): Shoe | null {
  const existing = db
    .prepare('SELECT id, image_filename FROM shoes WHERE id = ?')
    .get(id) as unknown as { id: string; image_filename: string | null } | undefined;
  if (!existing) return null;

  const nowIso = new Date().toISOString();
  const rev = nextSyncRev();
  if (meta === null) {
    if (existing.image_filename) {
      deleteShoeImageFile(existing.image_filename);
    }
    db.prepare(
      `UPDATE shoes
       SET image_filename = NULL, image_mime = NULL, image_updated_at = NULL, image_hash = NULL, updated_at = ?, sync_rev = ?
       WHERE id = ?`
    ).run(nowIso, rev, id);
  } else {
    const hash = meta.hash ?? hashShoeImageFile(meta.filename);
    db.prepare(
      `UPDATE shoes
       SET image_filename = ?, image_mime = ?, image_updated_at = ?, image_hash = ?, updated_at = ?, sync_rev = ?
       WHERE id = ?`
    ).run(meta.filename, meta.mime, meta.updatedAt, hash, nowIso, rev, id);
  }
  return getShoeById(id);
}

export interface CuratedShoeDetails {
  name: string;
  brand: string;
  notes: string;
  accentColor: string;
}

/** Shoes with a photo no model has read yet, active ones first. */
export function listShoeIdsToCurate(): string[] {
  const rows = db
    .prepare(
      `SELECT id FROM shoes
       WHERE image_filename IS NOT NULL AND image_updated_at IS NOT NULL
         AND curated_image_at IS NOT image_updated_at
       ORDER BY retired ASC, sort_order ASC`
    )
    .all() as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

/** Shoes whose name the athlete typed, not a model: what other photos can safely be compared with. */
export function listAthleteNamedShoes(): Shoe[] {
  const rows = db
    .prepare(
      `SELECT * FROM shoes
       WHERE TRIM(name) != '' AND image_filename IS NOT NULL
         AND name IS NOT json_extract(curated_json, '$.name')
       ORDER BY retired ASC, sort_order ASC`
    )
    .all() as unknown as ShoeRow[];
  return rows.map(rowToShoe);
}

/** The name and brand the athlete entered, leaving out words a model last wrote. */
export function getAthleteShoeHints(id: string): { name?: string; brand?: string } | null {
  const row = db
    .prepare('SELECT name, brand, curated_json FROM shoes WHERE id = ?')
    .get(id) as unknown as { name: string; brand: string | null; curated_json: string | null } | undefined;
  if (!row) return null;
  const curated = JSON.parse(row.curated_json ?? '{}') as Partial<CuratedShoeDetails>;
  const name = row.name && row.name !== curated.name ? row.name : undefined;
  const brand = row.brand && row.brand !== curated.brand ? row.brand : undefined;
  return { ...(name ? { name } : {}), ...(brand ? { brand } : {}) };
}

/**
 * Saves what a model read off a shoe's photo. It only fills blanks and replaces its own earlier
 * words, so nothing the athlete typed or picked is lost. `null` marks the photo as read with nothing
 * to save. Does nothing if the photo was replaced or removed in the meantime.
 */
export function applyShoeCuration(
  id: string,
  imageUpdatedAt: string,
  details: CuratedShoeDetails | null
): void {
  withTransaction(() => {
    const row = db.prepare('SELECT * FROM shoes WHERE id = ?').get(id) as unknown as
      | ShoeRow
      | undefined;
    if (!row || row.image_updated_at !== imageUpdatedAt) return;
    const previous = JSON.parse(row.curated_json ?? '{}') as Partial<CuratedShoeDetails>;
    const own: Partial<CuratedShoeDetails> = {};
    const pick = (current: string | null, field: keyof CuratedShoeDetails): string => {
      const value = current ?? '';
      const isOwn = !value || value === previous[field];
      if (!details) return value;
      if (!isOwn) {
        // Only its own words: a value the athlete typed stays theirs even if the model agrees with it.
        own[field] = '';
        return value;
      }
      const next = details[field] || '';
      own[field] = next;
      return next;
    };
    const rev = nextSyncRev();
    db.prepare(
      `UPDATE shoes
       SET name = ?, brand = ?, notes = ?, accent_color = ?,
           curated_image_at = ?, curated_json = COALESCE(?, curated_json), updated_at = ?, sync_rev = ?
       WHERE id = ?`
    ).run(
      pick(row.name, 'name'),
      pick(row.brand, 'brand') || null,
      pick(row.notes, 'notes') || null,
      pick(row.accent_color, 'accentColor') || null,
      imageUpdatedAt,
      details ? JSON.stringify(own) : null,
      new Date().toISOString(),
      rev,
      id
    );
  });
}

/**
 * Sets the rotation order: listed shoes take positions in the order given, and any shoe left out
 * keeps its relative place after them. Unknown IDs are ignored.
 */
export function reorderShoes(shoeIds: ReadonlyArray<string>): void {
  withTransaction(() => {
    const existing = (
      db
        .prepare('SELECT id FROM shoes ORDER BY sort_order ASC, created_at ASC')
        .all() as unknown as Array<{ id: string }>
    ).map((r) => r.id);
    const known = new Set(existing);
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const raw of shoeIds) {
      const id = typeof raw === 'string' ? raw.trim() : '';
      if (!known.has(id) || seen.has(id)) continue;
      seen.add(id);
      ordered.push(id);
    }
    for (const id of existing) {
      if (!seen.has(id)) ordered.push(id);
    }
    const rev = nextSyncRev();
    const nowIso = new Date().toISOString();
    const update = db.prepare('UPDATE shoes SET sort_order = ?, updated_at = ?, sync_rev = ? WHERE id = ?');
    ordered.forEach((id, index) => update.run(index, nowIso, rev, id));
  });
}

/** With `keepsPhotoFile`, the caller removes the photo once the change is certain. */
export function deleteShoe(
  id: string,
  { keepsPhotoFile = false, deletedAt }: { keepsPhotoFile?: boolean; deletedAt?: string } = {}
): boolean {
  const meta = getShoeImageMeta(id);
  const deleted = withTransaction(() => {
    const affectedRunIds = (
      db.prepare('SELECT run_id FROM run_shoes WHERE shoe_id = ?').all(id) as unknown as Array<{
        run_id: string;
      }>
    ).map((r) => r.run_id);
    db.prepare('DELETE FROM run_shoes WHERE shoe_id = ?').run(id);
    const res = db.prepare('DELETE FROM shoes WHERE id = ?').run(id);
    if (Number(res.changes) > 0) {
      const tombAt = deletedAt ?? new Date().toISOString();
      for (const runId of affectedRunIds) {
        recordSyncTombstone('run_shoe', runId, tombAt);
      }
      recordSyncTombstone('shoe', id, tombAt);
    }
    return Number(res.changes) > 0;
  });
  if (deleted && meta?.filename && !keepsPhotoFile) {
    deleteShoeImageFile(meta.filename);
  }
  return deleted;
}

export function listRunShoeAssignments(): RunShoeAssignment[] {
  const rows = db
    .prepare('SELECT run_id, shoe_id, assigned_at FROM run_shoes')
    .all() as unknown as Array<{ run_id: string; shoe_id: string; assigned_at: string }>;
  return rows.map((r) => ({
    runId: r.run_id,
    shoeId: r.shoe_id,
    assignedAt: r.assigned_at,
  }));
}

export function getRunShoeAssignment(runId: string): RunShoeAssignment | null {
  const row = db.prepare('SELECT shoe_id, assigned_at FROM run_shoes WHERE run_id = ?').get(runId) as unknown as
    | { shoe_id: string; assigned_at: string }
    | undefined;
  return row ? { runId, shoeId: row.shoe_id, assignedAt: row.assigned_at } : null;
}

/** When a shoe was last changed or put on a run. */
export function getShoeLastTouchedAt(id: string): string | null {
  const row = db
    .prepare(
      `SELECT MAX(shoes.updated_at, COALESCE((SELECT MAX(assigned_at) FROM run_shoes WHERE shoe_id = shoes.id), '')) AS at
       FROM shoes WHERE id = ?`
    )
    .get(id) as { at: string } | undefined;
  return row?.at ?? null;
}

export function getRunShoeId(runId: string): string | null {
  const row = db
    .prepare('SELECT shoe_id FROM run_shoes WHERE run_id = ?')
    .get(runId) as unknown as { shoe_id: string } | undefined;
  return row?.shoe_id ?? null;
}

export function setRunShoe(runId: string, shoeId: string | null, deletedAt?: string): void {
  const cleanRunId = runId.trim();
  if (!cleanRunId) {
    throw new Error('Run ID is required.');
  }
  if (shoeId === null || shoeId.trim() === '') {
    const res = db.prepare('DELETE FROM run_shoes WHERE run_id = ?').run(cleanRunId);
    if (res.changes > 0) recordSyncTombstone('run_shoe', cleanRunId, deletedAt);
    return;
  }
  const cleanShoeId = shoeId.trim();
  const shoe = db
    .prepare('SELECT id FROM shoes WHERE id = ?')
    .get(cleanShoeId) as { id: string } | undefined;
  if (!shoe) {
    throw new Error('Shoe not found.');
  }
  const nowIso = new Date().toISOString();
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO run_shoes (run_id, shoe_id, assigned_at, sync_rev)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(run_id) DO UPDATE SET
       shoe_id = excluded.shoe_id,
       assigned_at = excluded.assigned_at,
       sync_rev = excluded.sync_rev`
  ).run(cleanRunId, cleanShoeId, nowIso, rev);
  clearSyncTombstone('run_shoe', cleanRunId);
}

export function listShoesWithStats(options?: {
  source?: DataSourceMode;
  runs?: SyncedRun[];
}): ShoeWithStats[] {
  const shoes = sortShoesForDisplay(listShoes());
  if (shoes.length === 0) return [];
  const source = options?.source ?? getDataSource();
  let runs = options?.runs;
  if (!runs) {
    const persisted = listSyncedRuns({ source, applyCorrections: true });
    const cached = getLiveRunsCache();
    if (cached && cached.source === source && cached.runs.length > 0) {
      const liveWithOverlays = applyRunShoes(
        applyRunNotes(applyRunCorrections(cached.runs, listRunCorrections()), listRunNotes()),
        listRunShoeAssignments()
      );
      runs = mergeRunsById(liveWithOverlays, persisted);
    } else {
      runs = persisted;
    }
  }
  return computeShoesWithStats(shoes, runs, getScheduleConfig().timezone);
}

// Coach Chat Sessions & Messages
interface CoachChatSessionRow {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  unread: number;
  message_count: number;
  last_message: string | null;
  last_message_summary: string | null;
}

/**
 * Chats with a title or reply summary still being written, counted per chat. Kept in memory:
 * after a restart nothing is being written any more.
 */
const pendingChatSummaries = new Map<string, number>();

export function markChatSummaryPending(sessionId: string, pending: boolean): void {
  const next = (pendingChatSummaries.get(sessionId) ?? 0) + (pending ? 1 : -1);
  if (next > 0) pendingChatSummaries.set(sessionId, next);
  else pendingChatSummaries.delete(sessionId);
}

export function saveCoachChatMessageSummary(messageId: string, summary: string): void {
  const rev = nextSyncRev();
  db.prepare('UPDATE coach_chat_messages SET summary = ?, sync_rev = ? WHERE id = ?').run(
    summary,
    rev,
    messageId
  );
  const row = db
    .prepare('SELECT session_id FROM coach_chat_messages WHERE id = ?')
    .get(messageId) as { session_id: string | null } | undefined;
  if (row?.session_id) {
    db.prepare('UPDATE coach_chat_sessions SET sync_rev = ? WHERE id = ?').run(rev, row.session_id);
  }
}

/** Plain text for a one-line chat preview: drops Markdown markers the clients would show raw. */
export function stripMarkdownForPreview(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_](?=[^\w*]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function rowToCoachChatSession(row: CoachChatSessionRow): CoachChatSession {
  const cleanedPreview =
    row.last_message_summary?.trim() ||
    (row.last_message ? stripMarkdownForPreview(row.last_message) : undefined);
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at ?? undefined,
    messageCount: Number(row.message_count) || 0,
    lastMessagePreview: cleanedPreview ? cutChatPreview(cleanedPreview) : undefined,
    ...(pendingChatSummaries.has(row.id) ? { summaryPending: true } : {}),
    ...(row.unread ? { unread: true } : {}),
  };
}

const COACH_CHAT_SESSION_SELECT = `SELECT
   s.id,
   s.title,
   s.created_at,
   s.updated_at,
   s.archived_at,
   s.unread,
   (SELECT COUNT(*) FROM coach_chat_messages m WHERE m.session_id = s.id) AS message_count,
   (SELECT m.content FROM coach_chat_messages m WHERE m.session_id = s.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
   (SELECT m.summary FROM coach_chat_messages m WHERE m.session_id = s.id ORDER BY m.created_at DESC LIMIT 1) AS last_message_summary
 FROM coach_chat_sessions s`;

export function listCoachChatSessions(): CoachChatSession[] {
  const rows = db
    .prepare(`${COACH_CHAT_SESSION_SELECT} ORDER BY s.updated_at DESC, s.created_at DESC`)
    .all() as unknown as CoachChatSessionRow[];
  return rows.map(rowToCoachChatSession);
}

export function getCoachChatSessionById(id: string): CoachChatSession | null {
  const row = db
    .prepare(`${COACH_CHAT_SESSION_SELECT} WHERE s.id = ?`)
    .get(id) as unknown as CoachChatSessionRow | undefined;
  return row ? rowToCoachChatSession(row) : null;
}

export function createCoachChatSession(title = 'New Chat'): CoachChatSession {
  const nowIso = new Date().toISOString();
  const id = crypto.randomUUID();
  const cleanTitle = title.replace(/\s+/g, ' ').trim() || 'New Chat';
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO coach_chat_sessions (id, title, created_at, updated_at, sync_rev)
     VALUES (?, ?, ?, ?, ?)`
  ).run(id, cleanTitle, nowIso, nowIso, rev);
  clearSyncTombstone('coach_chat_session', id);
  return {
    id,
    title: cleanTitle,
    createdAt: nowIso,
    updatedAt: nowIso,
    messageCount: 0,
  };
}

export function updateCoachChatSession(
  id: string,
  patch: { title?: string; updatedAt?: string; archivedAt?: string | null }
): CoachChatSession | null {
  const existing = getCoachChatSessionById(id);
  if (!existing) return null;
  const nextTitle =
    patch.title !== undefined
      ? patch.title.replace(/\s+/g, ' ').trim() || existing.title
      : existing.title;
  const nextUpdatedAt = patch.updatedAt ?? new Date().toISOString();
  const nextArchivedAt =
    patch.archivedAt !== undefined ? patch.archivedAt : (existing.archivedAt ?? null);
  const rev = nextSyncRev();
  db.prepare(
    'UPDATE coach_chat_sessions SET title = ?, updated_at = ?, archived_at = ?, sync_rev = ? WHERE id = ?'
  ).run(nextTitle, nextUpdatedAt, nextArchivedAt, rev, id);
  // Putting a chat away settles it: nothing would lead to its unread reply any more.
  if (patch.archivedAt) setCoachChatSessionUnread(id, false);
  return getCoachChatSessionById(id);
}

/** Leaves `updated_at` alone: reading a chat doesn't move it in the list. */
export function setCoachChatSessionUnread(id: string, unread: boolean): void {
  const rev = nextSyncRev();
  db.prepare('UPDATE coach_chat_sessions SET unread = ?, sync_rev = ? WHERE id = ?').run(
    unread ? 1 : 0,
    rev,
    id
  );
}

export function deleteCoachChatSession(id: string): boolean {
  return withTransaction(() => {
    const messageIds = (
      db
        .prepare('SELECT id FROM coach_chat_messages WHERE session_id = ?')
        .all(id) as unknown as Array<{ id: string }>
    ).map((r) => r.id);
    db.prepare('UPDATE run_notes SET session_id = NULL WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM coach_chat_messages WHERE session_id = ?').run(id);
    const res = db.prepare('DELETE FROM coach_chat_sessions WHERE id = ?').run(id);
    if (res.changes > 0) {
      const nowIso = new Date().toISOString();
      for (const msgId of messageIds) recordSyncTombstone('coach_chat_message', msgId, nowIso);
      recordSyncTombstone('coach_chat_session', id, nowIso);
    }
    return res.changes > 0;
  });
}

interface CoachChatMessageRow {
  id: string;
  session_id: string | null;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
  model_used: string | null;
  generator_mode: GeneratorMode | null;
  report_id: string | null;
  actions_json: string | null;
}

function rowToCoachChatMessage(row: CoachChatMessageRow): CoachChatMessage {
  let actions: CoachChatMessage['actions'];
  if (row.actions_json) {
    try {
      actions = JSON.parse(row.actions_json) as CoachChatMessage['actions'];
    } catch {
      actions = undefined;
    }
  }
  return {
    id: row.id,
    sessionId: row.session_id ?? undefined,
    role: row.role,
    content: row.content,
    createdAt: row.created_at,
    modelUsed: row.model_used ?? undefined,
    generatorMode: row.generator_mode ?? undefined,
    reportId: row.report_id ?? undefined,
    actions,
  };
}

export function listCoachChatMessages(sessionId: string): CoachChatMessage[] {
  const rows = db
    .prepare(
      `SELECT * FROM coach_chat_messages
       WHERE session_id = ?
       ORDER BY created_at ASC`
    )
    .all(sessionId) as unknown as CoachChatMessageRow[];
  return rows.map(rowToCoachChatMessage);
}

export function appendCoachChatMessage(message: CoachChatMessage): CoachChatMessage {
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO coach_chat_messages (
      id, session_id, role, content, created_at, model_used, generator_mode, report_id, actions_json, sync_rev
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    message.id,
    message.sessionId ?? null,
    message.role,
    message.content,
    message.createdAt,
    message.modelUsed ?? null,
    message.generatorMode ?? null,
    message.reportId ?? null,
    message.actions ? JSON.stringify(message.actions) : null,
    rev
  );
  clearSyncTombstone('coach_chat_message', message.id);
  if (message.sessionId) {
    db.prepare(
      'UPDATE coach_chat_sessions SET updated_at = ?, archived_at = NULL, sync_rev = ? WHERE id = ?'
    ).run(message.createdAt, rev, message.sessionId);
  }
  return message;
}

export function getCoachChatMessageById(id: string): CoachChatMessage | null {
  const row = db
    .prepare('SELECT * FROM coach_chat_messages WHERE id = ?')
    .get(id) as unknown as CoachChatMessageRow | undefined;
  return row ? rowToCoachChatMessage(row) : null;
}

export function updateCoachChatMessageActions(
  id: string,
  actions: CoachChatActions | undefined
): CoachChatMessage | null {
  const rev = nextSyncRev();
  const res = db
    .prepare('UPDATE coach_chat_messages SET actions_json = ?, sync_rev = ? WHERE id = ?')
    .run(actions ? JSON.stringify(actions) : null, rev, id);
  if (res.changes === 0) return null;
  return getCoachChatMessageById(id);
}

// Authentication: one-time magic login codes & persistent sessions
function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

interface AuthSessionRow {
  id: string;
  token_hash: string;
  label: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
}

function rowToAuthSession(row: AuthSessionRow, currentSessionId?: string): AuthSessionSummary {
  return {
    id: row.id,
    label: row.label,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
    current: currentSessionId ? row.id === currentSessionId : undefined,
  };
}

export function purgeExpiredAuthRecords(): void {
  const nowIso = new Date().toISOString();
  // Retain used codes until expires_at so active QR pairing dialogs can poll completion status.
  db.prepare('DELETE FROM auth_login_codes WHERE expires_at <= ?').run(nowIso);
  db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(nowIso);
}

export function createAuthLoginCode(options?: {
  ttlMinutes?: number;
  label?: string;
}): { id: string; code: string; expiresAt: string; label: string } {
  const ttlMinutes = Math.max(1, Math.min(24 * 60, Math.round(options?.ttlMinutes ?? 15)));
  const label = (options?.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + ttlMinutes * 60_000).toISOString();
  const id = crypto.randomUUID();
  const code = crypto.randomBytes(24).toString('base64url');
  const codeHash = sha256Hex(code);

  // Clean out expired codes opportunistically
  db.prepare('DELETE FROM auth_login_codes WHERE expires_at <= ?').run(createdAt);

  db.prepare(
    `INSERT INTO auth_login_codes (code_hash, id, label, created_at, expires_at, used_at, session_id)
     VALUES (?, ?, ?, ?, ?, NULL, NULL)`
  ).run(codeHash, id, label, createdAt, expiresAt);

  return { id, code, expiresAt, label };
}

export const NEVER_EXPIRES_ISO = '9999-12-31T23:59:59.000Z';

export function isNeverExpiringSession(expiresAt: string): boolean {
  return expiresAt.startsWith('9999-');
}

export function consumeAuthLoginCode(
  rawCode: string,
  fallbackSessionLabel: string,
  sessionTtlDays: number | null = null
): { sessionToken: string; session: AuthSessionSummary } | null {
  const trimmed = rawCode.trim();
  if (!trimmed || trimmed.length > 256) return null;

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const codeHash = sha256Hex(trimmed);

  // Atomic single-use redemption: only succeeds if unused and unexpired
  const updateRes = db
    .prepare(
      `UPDATE auth_login_codes
       SET used_at = ?
       WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?`
    )
    .run(nowIso, codeHash, nowIso);

  if (updateRes.changes !== 1) {
    return null;
  }

  const codeRow = db
    .prepare('SELECT label FROM auth_login_codes WHERE code_hash = ?')
    .get(codeHash) as unknown as { label: string } | undefined;

  const sessionId = crypto.randomUUID();
  const sessionToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(sessionToken);
  const label = (codeRow?.label?.trim() || fallbackSessionLabel || 'Web Browser').slice(0, 80);
  const expiresAt =
    sessionTtlDays === null
      ? NEVER_EXPIRES_ISO
      : new Date(now + sessionTtlDays * 86400_000).toISOString();

  db.prepare(
    `INSERT INTO auth_sessions (id, token_hash, label, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(sessionId, tokenHash, label, nowIso, nowIso, expiresAt);

  db.prepare('UPDATE auth_login_codes SET session_id = ? WHERE code_hash = ?').run(
    sessionId,
    codeHash
  );

  return {
    sessionToken,
    session: {
      id: sessionId,
      label,
      createdAt: nowIso,
      lastSeenAt: nowIso,
      expiresAt,
      current: true,
    },
  };
}

export function getAuthLoginCodeStatusById(id: string): {
  id: string;
  status: 'pending' | 'paired' | 'expired';
  expiresAt: string;
  session: AuthSessionSummary | null;
} | null {
  const trimmed = id.trim();
  if (!trimmed) return null;
  const row = db
    .prepare(
      'SELECT id, expires_at, used_at, session_id FROM auth_login_codes WHERE id = ?'
    )
    .get(trimmed) as unknown as
    | {
        id: string;
        expires_at: string;
        used_at: string | null;
        session_id: string | null;
      }
    | undefined;
  if (!row) return null;

  if (row.used_at) {
    let session: AuthSessionSummary | null = null;
    if (row.session_id) {
      const sessionRow = db
        .prepare('SELECT * FROM auth_sessions WHERE id = ?')
        .get(row.session_id) as unknown as AuthSessionRow | undefined;
      if (sessionRow) {
        session = rowToAuthSession(sessionRow);
      }
    }
    return { id: row.id, status: 'paired', expiresAt: row.expires_at, session };
  }

  const nowIso = new Date().toISOString();
  if (row.expires_at <= nowIso) {
    return { id: row.id, status: 'expired', expiresAt: row.expires_at, session: null };
  }
  return { id: row.id, status: 'pending', expiresAt: row.expires_at, session: null };
}

export function revokeAuthLoginCodeById(id: string): boolean {
  const trimmed = id.trim();
  if (!trimmed) return false;
  const res = db
    .prepare('DELETE FROM auth_login_codes WHERE id = ? AND used_at IS NULL')
    .run(trimmed);
  return Number(res.changes) > 0;
}

export function getAuthSessionByToken(
  rawToken: string,
  slidingTtlDays?: number | null
): AuthSessionSummary | null {
  const trimmed = rawToken.trim();
  if (!trimmed || trimmed.length > 256) return null;

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const tokenHash = sha256Hex(trimmed);

  const row = db
    .prepare('SELECT * FROM auth_sessions WHERE token_hash = ? AND expires_at > ?')
    .get(tokenHash, nowIso) as unknown as AuthSessionRow | undefined;

  if (!row) return null;

  // Throttle last_seen_at writes to once every 5 minutes, and keep expires_at sliding
  const lastSeenMs = new Date(row.last_seen_at).getTime();
  const shouldUpdateLastSeen = !Number.isFinite(lastSeenMs) || now - lastSeenMs > 5 * 60_000;

  let nextExpiresAt = row.expires_at;
  if (slidingTtlDays === null && !isNeverExpiringSession(row.expires_at)) {
    nextExpiresAt = NEVER_EXPIRES_ISO;
  } else if (typeof slidingTtlDays === 'number' && slidingTtlDays > 0) {
    const targetExpiresMs = now + slidingTtlDays * 86400_000;
    const currentExpiresMs = new Date(row.expires_at).getTime();
    if (!Number.isFinite(currentExpiresMs) || targetExpiresMs - currentExpiresMs > 86400_000) {
      nextExpiresAt = new Date(targetExpiresMs).toISOString();
    }
  }

  if (shouldUpdateLastSeen || nextExpiresAt !== row.expires_at) {
    const nextLastSeen = shouldUpdateLastSeen ? nowIso : row.last_seen_at;
    db.prepare('UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').run(
      nextLastSeen,
      nextExpiresAt,
      row.id
    );
    row.last_seen_at = nextLastSeen;
    row.expires_at = nextExpiresAt;
  }

  return rowToAuthSession(row, row.id);
}

export function listAuthSessions(currentSessionId?: string): AuthSessionSummary[] {
  const nowIso = new Date().toISOString();
  db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(nowIso);
  const rows = db
    .prepare('SELECT * FROM auth_sessions ORDER BY last_seen_at DESC, created_at DESC')
    .all() as unknown as AuthSessionRow[];
  return rows.map((r) => rowToAuthSession(r, currentSessionId));
}

export function deleteAuthSessionById(id: string): boolean {
  const res = db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(id);
  return res.changes > 0;
}

export function deleteAuthSessionByToken(rawToken: string): boolean {
  const trimmed = rawToken.trim();
  if (!trimmed) return false;
  const res = db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(sha256Hex(trimmed));
  return res.changes > 0;
}

export function revokeOtherAuthSessions(currentSessionId: string): number {
  const res = db.prepare('DELETE FROM auth_sessions WHERE id != ?').run(currentSessionId);
  return Number(res.changes) || 0;
}

export function revokeAllAuthSessions(): number {
  const res = db.prepare('DELETE FROM auth_sessions').run();
  return Number(res.changes) || 0;
}

interface PushSubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  user_agent: string | null;
  created_at: string;
  updated_at: string;
  last_sent_at: string | null;
  last_error: string | null;
}

function rowToStoredPushSubscription(row: PushSubscriptionRow): StoredPushSubscription {
  return {
    id: row.id,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    label: row.label,
    userAgent: row.user_agent,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.last_sent_at ? { lastSentAt: row.last_sent_at } : {}),
    ...(row.last_error ? { lastError: row.last_error } : {}),
  };
}

function getEndpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return 'push service';
  }
}

function toPushSubscriptionSummary(sub: StoredPushSubscription): PushSubscriptionSummary {
  return {
    id: sub.id,
    endpoint: sub.endpoint,
    endpointHost: getEndpointHost(sub.endpoint),
    label: sub.label,
    createdAt: sub.createdAt,
    updatedAt: sub.updatedAt,
    ...(sub.lastSentAt ? { lastSentAt: sub.lastSentAt } : {}),
    ...(sub.lastError ? { lastError: sub.lastError } : {}),
    kind: 'web',
  };
}

export function upsertPushSubscription(input: {
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  userAgent?: string | null;
}): PushSubscriptionSummary {
  const nowIso = new Date().toISOString();
  const existing = db
    .prepare('SELECT id FROM push_subscriptions WHERE endpoint = ?')
    .get(input.endpoint) as { id: string } | undefined;

  const id = existing?.id ?? crypto.randomUUID();
  const cleanLabel = (input.label || 'PWA Device').replace(/\s+/g, ' ').trim().slice(0, 80);

  db.prepare(
    `INSERT INTO push_subscriptions (
      id, endpoint, p256dh, auth, label, user_agent, created_at, updated_at, last_sent_at, last_error
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
    ON CONFLICT(endpoint) DO UPDATE SET
      p256dh = excluded.p256dh,
      auth = excluded.auth,
      label = excluded.label,
      user_agent = excluded.user_agent,
      updated_at = excluded.updated_at,
      last_error = NULL`
  ).run(
    id,
    input.endpoint,
    input.p256dh,
    input.auth,
    cleanLabel,
    input.userAgent ?? null,
    nowIso,
    nowIso
  );

  const row = db
    .prepare('SELECT * FROM push_subscriptions WHERE id = ?')
    .get(id) as unknown as PushSubscriptionRow;
  return toPushSubscriptionSummary(rowToStoredPushSubscription(row));
}

export function listPushSubscriptions(): StoredPushSubscription[] {
  const rows = db
    .prepare('SELECT * FROM push_subscriptions ORDER BY updated_at DESC, created_at DESC')
    .all() as unknown as PushSubscriptionRow[];
  return rows.map(rowToStoredPushSubscription);
}

/** Web Push subscriptions and native (APNs) devices, most recently updated first. */
export function listPushSubscriptionSummaries(): PushSubscriptionSummary[] {
  return [
    ...listPushSubscriptions().map(toPushSubscriptionSummary),
    ...listApnsDevices().map(toApnsDeviceSummary),
  ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt));
}

/** True when at least one browser or native device can receive push notifications. */
export function hasPushTargets(): boolean {
  return listPushSubscriptions().length > 0 || listApnsDevices().length > 0;
}

export function deletePushSubscriptionById(id: string): boolean {
  const res = db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id);
  return res.changes > 0;
}

export function deletePushSubscriptionByEndpoint(endpoint: string): boolean {
  const res = db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  return res.changes > 0;
}

export function recordPushDeliveryResult(
  id: string,
  result: { ok: boolean; error?: string }
): void {
  const nowIso = new Date().toISOString();
  if (result.ok) {
    db.prepare(
      'UPDATE push_subscriptions SET last_sent_at = ?, last_error = NULL WHERE id = ?'
    ).run(nowIso, id);
  } else {
    db.prepare('UPDATE push_subscriptions SET last_error = ? WHERE id = ?').run(
      (result.error || 'Delivery failed').slice(0, 300),
      id
    );
  }
}

// ---------------------------------------------------------------------------
// Native push (APNs) devices registered by the iOS app
// ---------------------------------------------------------------------------

export interface StoredApnsDevice {
  id: string;
  deviceToken: string;
  bundleId: string;
  environment: ApnsEnvironment;
  label: string;
  /** The bearer session that registered the device; revoking it unregisters the device. */
  authSessionId: string | null;
  /** Set when notifications go through the push relay instead of straight to APNs. */
  relay?: PushRelayRegistration;
  createdAt: string;
  updatedAt: string;
  lastSentAt?: string;
  lastError?: string;
}

interface ApnsDeviceRow {
  id: string;
  device_token: string;
  bundle_id: string;
  environment: string;
  label: string;
  auth_session_id: string | null;
  created_at: string;
  updated_at: string;
  last_sent_at: string | null;
  last_error: string | null;
  relay_url: string | null;
  relay_credential: string | null;
  relay_encryption_key: string | null;
}

function rowToStoredApnsDevice(row: ApnsDeviceRow): StoredApnsDevice {
  return {
    id: row.id,
    deviceToken: row.device_token,
    bundleId: row.bundle_id,
    environment: row.environment === 'development' ? 'development' : 'production',
    label: row.label,
    authSessionId: row.auth_session_id,
    ...(row.relay_url && row.relay_credential && row.relay_encryption_key
      ? {
          relay: {
            url: row.relay_url,
            credential: row.relay_credential,
            encryptionKey: row.relay_encryption_key,
          },
        }
      : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.last_sent_at ? { lastSentAt: row.last_sent_at } : {}),
    ...(row.last_error ? { lastError: row.last_error } : {}),
  };
}

/** The pseudo-endpoint a native device is listed under, so the raw device token never leaves the server. */
export function apnsDeviceEndpoint(id: string): string {
  return `apns:${id}`;
}

function toApnsDeviceSummary(device: StoredApnsDevice): PushSubscriptionSummary {
  return {
    id: device.id,
    endpoint: apnsDeviceEndpoint(device.id),
    endpointHost: `${device.environment === 'development' ? 'APNs (sandbox)' : 'APNs'}${
      device.relay ? ` via ${new URL(device.relay.url).host}` : ''
    }`,
    label: device.label,
    createdAt: device.createdAt,
    updatedAt: device.updatedAt,
    ...(device.lastSentAt ? { lastSentAt: device.lastSentAt } : {}),
    ...(device.lastError ? { lastError: device.lastError } : {}),
    kind: 'apns',
  };
}

/** Removes devices whose registering bearer session was revoked (signed out or revoked elsewhere). */
function pruneOrphanedApnsDevices(): void {
  db.prepare(
    `DELETE FROM apns_devices
     WHERE auth_session_id IS NOT NULL
       AND auth_session_id NOT IN (SELECT id FROM auth_sessions)`
  ).run();
}

export function upsertApnsDevice(input: {
  deviceToken: string;
  bundleId: string;
  environment: ApnsEnvironment;
  label: string;
  authSessionId?: string | null;
  relay?: PushRelayRegistration;
}): PushSubscriptionSummary {
  const nowIso = new Date().toISOString();
  const existing = db
    .prepare('SELECT id FROM apns_devices WHERE device_token = ?')
    .get(input.deviceToken) as { id: string } | undefined;
  const id = existing?.id ?? crypto.randomUUID();
  const cleanLabel = (input.label || 'iOS app').replace(/\s+/g, ' ').trim().slice(0, 80);

  db.prepare(
    `INSERT INTO apns_devices (
      id, device_token, bundle_id, environment, label, auth_session_id,
      created_at, updated_at, last_sent_at, last_error,
      relay_url, relay_credential, relay_encryption_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)
    ON CONFLICT(device_token) DO UPDATE SET
      bundle_id = excluded.bundle_id,
      environment = excluded.environment,
      label = excluded.label,
      auth_session_id = excluded.auth_session_id,
      updated_at = excluded.updated_at,
      last_error = NULL,
      relay_url = excluded.relay_url,
      relay_credential = excluded.relay_credential,
      relay_encryption_key = excluded.relay_encryption_key`
  ).run(
    id,
    input.deviceToken,
    input.bundleId,
    input.environment,
    cleanLabel,
    input.authSessionId ?? null,
    nowIso,
    nowIso,
    input.relay?.url ?? null,
    input.relay?.credential ?? null,
    input.relay?.encryptionKey ?? null
  );

  const row = db.prepare('SELECT * FROM apns_devices WHERE id = ?').get(id) as unknown as ApnsDeviceRow;
  return toApnsDeviceSummary(rowToStoredApnsDevice(row));
}

export function listApnsDevices(): StoredApnsDevice[] {
  pruneOrphanedApnsDevices();
  const rows = db
    .prepare('SELECT * FROM apns_devices ORDER BY updated_at DESC, created_at DESC')
    .all() as unknown as ApnsDeviceRow[];
  return rows.map(rowToStoredApnsDevice);
}

export function deleteApnsDeviceById(id: string): boolean {
  return db.prepare('DELETE FROM apns_devices WHERE id = ?').run(id).changes > 0;
}

export function deleteApnsDeviceByToken(deviceToken: string): boolean {
  return db.prepare('DELETE FROM apns_devices WHERE device_token = ?').run(deviceToken).changes > 0;
}

/** Records the APNs environment a device token turned out to belong to. */
export function updateApnsDeviceEnvironment(id: string, environment: ApnsEnvironment): void {
  db.prepare('UPDATE apns_devices SET environment = ? WHERE id = ?').run(environment, id);
}

export function recordApnsDeliveryResult(id: string, result: { ok: boolean; error?: string }): void {
  if (result.ok) {
    db.prepare('UPDATE apns_devices SET last_sent_at = ?, last_error = NULL WHERE id = ?').run(
      new Date().toISOString(),
      id
    );
  } else {
    db.prepare('UPDATE apns_devices SET last_error = ? WHERE id = ?').run(
      (result.error || 'Delivery failed').slice(0, 300),
      id
    );
  }
}

/**
 * Permanently deletes all user training data (synced runs & corrections, weekly plans & reviews,
 * roadmaps & assessments, coach notes/memories, chat sessions & messages, races, courses, saved workouts,
 * live runs cache, and scheduler run logs) while preserving connections, settings, and auth sessions.
 */
export function deleteAllUserData(): DeletedDataCounts {
  return withTransaction(() => {
    const syncedRuns = Number(db.prepare('DELETE FROM synced_runs').run().changes) || 0;
    const runCorrections = Number(db.prepare('DELETE FROM run_corrections').run().changes) || 0;
    const runNotes = Number(db.prepare('DELETE FROM run_notes').run().changes) || 0;
    const weeklyReports = Number(db.prepare('DELETE FROM weekly_reports').run().changes) || 0;
    const assessments = Number(db.prepare('DELETE FROM assessments').run().changes) || 0;
    const roadmaps = Number(db.prepare('DELETE FROM roadmaps').run().changes) || 0;
    const coachMemories = Number(db.prepare('DELETE FROM coach_memories').run().changes) || 0;
    const chatMessages = Number(db.prepare('DELETE FROM coach_chat_messages').run().changes) || 0;
    const chatSessions = Number(db.prepare('DELETE FROM coach_chat_sessions').run().changes) || 0;
    const races = Number(db.prepare('DELETE FROM races').run().changes) || 0;
    const schedulerLogs = Number(db.prepare('DELETE FROM scheduler_logs').run().changes) || 0;
    const healthWorkouts = Number(db.prepare('DELETE FROM health_workouts').run().changes) || 0;
    const healthDailyMetrics =
      Number(db.prepare('DELETE FROM health_daily_metrics').run().changes) || 0;
    const runShoes = Number(db.prepare('DELETE FROM run_shoes').run().changes) || 0;
    const shoes = Number(db.prepare('DELETE FROM shoes').run().changes) || 0;
    const courses = Number(db.prepare('DELETE FROM courses').run().changes) || 0;
    const savedWorkouts = Number(db.prepare('DELETE FROM saved_workouts').run().changes) || 0;

    deleteAllShoeImageFiles();

    db.prepare('DELETE FROM planned_workouts').run();
    db.prepare('DELETE FROM workout_matches').run();
    db.prepare('DELETE FROM blobs').run();
    db.prepare('DELETE FROM sync_tombstones').run();
    db.prepare('DELETE FROM vdot_history').run();
    db.prepare('DELETE FROM coach_runs').run();
    db.prepare('DELETE FROM decision_cache').run();
    db.prepare('DELETE FROM kv_store WHERE key IN (?, ?, ?)').run(
      'apple_health_meta',
      'live_runs_cache',
      'coach_context_updated_at'
    );
    forgetGarminSyncState();
    // Reset workout reminder dedup markers so fresh plans can notify again
    db.prepare("DELETE FROM kv_store WHERE key LIKE 'push_workout_sent:%'").run();
    // Mark a sync reset epoch so paired local-first clients wipe and resync cleanly.
    const resetRev = nextSyncRev();
    setSyncMeta('sync_reset_epoch', String(getSyncResetEpoch() + 1));
    setSyncMeta('sync_reset_rev', String(resetRev));

    return {
      syncedRuns,
      runCorrections,
      runNotes,
      weeklyReports,
      assessments,
      roadmaps,
      coachMemories,
      chatSessions,
      chatMessages,
      races,
      schedulerLogs,
      healthWorkouts,
      healthDailyMetrics,
      shoes,
      runShoes,
      courses,
      savedWorkouts,
    };
  });
}

// ---------------------------------------------------------------------------
// Normalized Planned Workouts, Content-Addressed Blobs & Delta Sync Helpers
// ---------------------------------------------------------------------------

interface PlannedWorkoutRow {
  id: string;
  date: string;
  report_id: string | null;
  data_source: DataSourceMode;
  origin: 'manual' | 'coach';
  workout_json: string;
  created_at: string;
  updated_at: string;
  sync_rev: number;
}

function rowToSyncPlannedWorkout(row: PlannedWorkoutRow, todayIso: string): SyncPlannedWorkout {
  const parsed = JSON.parse(row.workout_json) as PlannedWorkout;
  return {
    id: row.id,
    date: row.date,
    reportId: row.report_id,
    dataSource: row.data_source,
    origin: row.origin === 'coach' ? 'coach' : 'manual',
    workout: normalizeStoredWorkout(parsed, todayIso),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    syncRev: row.sync_rev,
  };
}

export function listPlannedWorkouts(options?: {
  dataSource?: DataSourceMode;
  sinceRev?: number;
}): SyncPlannedWorkout[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (options?.dataSource) {
    clauses.push(`data_source IN (${historySourcePlaceholders(options.dataSource)})`);
    params.push(...historySourcesFor(options.dataSource));
  } else if (!isDemoDataAvailable()) {
    clauses.push("data_source != 'demo'");
  }
  if (typeof options?.sinceRev === 'number') {
    clauses.push('sync_rev > ?');
    params.push(options.sinceRev);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM planned_workouts ${where} ORDER BY date ASC, id ASC`)
    .all(...params) as unknown as PlannedWorkoutRow[];
  const todayIso = getLocalTodayIso(getScheduleConfig().timezone);
  return rows.map((row) => rowToSyncPlannedWorkout(row, todayIso));
}

export function getPlannedWorkoutById(id: string): SyncPlannedWorkout | null {
  const row = db
    .prepare('SELECT * FROM planned_workouts WHERE id = ?')
    .get(id) as unknown as PlannedWorkoutRow | undefined;
  if (!row) return null;
  return rowToSyncPlannedWorkout(row, getLocalTodayIso(getScheduleConfig().timezone));
}

export function upsertPlannedWorkoutDirect(item: SyncPlannedWorkout): SyncPlannedWorkout {
  const rev = nextSyncRev();
  const updatedAt = item.updatedAt || new Date().toISOString();
  const createdAt = item.createdAt || updatedAt;
  writePlannedWorkoutRow(item.workout, {
    // Swift leaves out what is nil.
    reportId: item.reportId ?? null,
    dataSource: item.dataSource,
    origin: item.origin,
    createdAt,
    updatedAt,
    syncRev: rev,
  });
  return { ...item, createdAt, updatedAt, syncRev: rev };
}

export function deletePlannedWorkoutDirect(id: string, deletedAt = new Date().toISOString()): boolean {
  return withTransaction(() => {
    db.prepare('DELETE FROM workout_matches WHERE planned_workout_id = ?').run(id);
    const res = db.prepare('DELETE FROM planned_workouts WHERE id = ?').run(id);
    if (res.changes > 0) {
      recordSyncTombstone('planned_workout', id, deletedAt);
      return true;
    }
    return false;
  });
}

export interface StoredBlobRecord {
  hash: string;
  mime: string;
  sizeBytes: number;
  filename: string;
  createdAt: string;
}

export function upsertBlobRecord(record: StoredBlobRecord): void {
  db.prepare(
    `INSERT INTO blobs (hash, mime, size_bytes, filename, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(hash) DO UPDATE SET
       mime = excluded.mime,
       size_bytes = excluded.size_bytes,
       filename = excluded.filename`
  ).run(record.hash, record.mime, record.sizeBytes, record.filename, record.createdAt);
}

export function getBlobRecord(hash: string): StoredBlobRecord | null {
  const row = db.prepare('SELECT * FROM blobs WHERE hash = ?').get(hash) as unknown as
    | { hash: string; mime: string; size_bytes: number; filename: string; created_at: string }
    | undefined;
  if (!row) return null;
  return {
    hash: row.hash,
    mime: row.mime,
    sizeBytes: row.size_bytes,
    filename: row.filename,
    createdAt: row.created_at,
  };
}

export function listShoesByImageHash(hash: string): Array<{ id: string; imageFilename: string | null }> {
  const rows = db
    .prepare('SELECT id, image_filename FROM shoes WHERE image_hash = ?')
    .all(hash) as unknown as Array<{ id: string; image_filename: string | null }>;
  return rows.map((r) => ({ id: r.id, imageFilename: r.image_filename }));
}

export function linkShoeToBlobHash(
  shoeId: string,
  meta: { hash: string; filename: string; mime: string; updatedAt: string }
): void {
  const rev = nextSyncRev();
  db.prepare(
    `UPDATE shoes
     SET image_filename = ?, image_mime = ?, image_updated_at = ?, image_hash = ?, sync_rev = ?
     WHERE id = ?`
  ).run(meta.filename, meta.mime, meta.updatedAt, meta.hash, rev, shoeId);
}

export function listSyncTombstonesSince(cursor: number): SyncTombstone[] {
  const rows = db
    .prepare('SELECT entity_type, entity_id, deleted_at, sync_rev FROM sync_tombstones WHERE sync_rev > ? ORDER BY sync_rev ASC')
    .all(cursor) as unknown as Array<{
    entity_type: SyncEntityType;
    entity_id: string;
    deleted_at: string;
    sync_rev: number;
  }>;
  return rows.map((r) => ({
    entityType: r.entity_type,
    entityId: r.entity_id,
    deletedAt: r.deleted_at,
    syncRev: r.sync_rev,
  }));
}

export function listSavedWorkoutsSince(cursor: number): SavedWorkout[] {
  const rows = db
    .prepare('SELECT * FROM saved_workouts WHERE sync_rev > ? ORDER BY COALESCE(last_used_at, updated_at) DESC, id ASC')
    .all(cursor) as unknown as SavedWorkoutRow[];
  return rows.map((row) => ({
    id: row.id,
    workout: JSON.parse(row.workout_json) as WorkoutTemplate,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.last_used_at ? { lastUsedAt: row.last_used_at } : {}),
  }));
}

export function listShoesSince(cursor: number): Shoe[] {
  const rows = db
    .prepare('SELECT * FROM shoes WHERE sync_rev > ? ORDER BY sort_order ASC, created_at ASC')
    .all(cursor) as unknown as ShoeRow[];
  return rows.map(rowToShoe);
}

export function listCoursesSince(cursor: number): MeasuredCourse[] {
  const rows = db
    .prepare('SELECT * FROM courses WHERE sync_rev > ? ORDER BY name COLLATE NOCASE ASC')
    .all(cursor) as unknown as CourseRow[];
  return rows.map(rowToCourse);
}

export function listRacesSince(cursor: number): RaceEvent[] {
  const rows = db
    .prepare('SELECT * FROM races WHERE sync_rev > ? ORDER BY date ASC')
    .all(cursor) as unknown as RaceRow[];
  return rows.map(rowToRace);
}

export function listVdotHistorySince(cursor: number): VdotHistoryEntry[] {
  const rows = db
    .prepare('SELECT * FROM vdot_history WHERE sync_rev > ? ORDER BY recorded_at DESC, seq DESC')
    .all(cursor) as unknown as VdotHistoryRow[];
  return rows.map(rowToVdotHistoryEntry);
}

export function listRunShoeAssignmentsSince(cursor: number): RunShoeAssignment[] {
  const rows = db
    .prepare('SELECT run_id, shoe_id, assigned_at FROM run_shoes WHERE sync_rev > ?')
    .all(cursor) as unknown as Array<{ run_id: string; shoe_id: string; assigned_at: string }>;
  return rows.map((r) => ({ runId: r.run_id, shoeId: r.shoe_id, assignedAt: r.assigned_at }));
}

export function listRunNotesSince(cursor: number): RunNote[] {
  const rows = db
    .prepare('SELECT * FROM run_notes WHERE sync_rev > ? ORDER BY created_at ASC')
    .all(cursor) as unknown as RunNoteRow[];
  return rows.map(rowToRunNote);
}

export function listRunCorrectionsSince(cursor: number): RunCorrection[] {
  const rows = db
    .prepare('SELECT * FROM run_corrections WHERE sync_rev > ? ORDER BY updated_at DESC')
    .all(cursor) as unknown as RunCorrectionRow[];
  return rows.map(rowToRunCorrection);
}

export function listSyncWeeklyReviewsSince(cursor: number): SyncWeeklyReview[] {
  const demoFilter = isDemoDataAvailable() ? '' : "AND data_source != 'demo'";
  const rows = db
    .prepare(
      `SELECT *, COALESCE(unread, 0) AS unread_flag FROM weekly_reports
       WHERE sync_rev > ? AND generator_mode != 'manual' ${demoFilter}
       ORDER BY created_at DESC`
    )
    .all(cursor) as unknown as Array<ReportRow & { unread_flag: number; sync_rev: number }>;
  return rows.map((row) => {
    const analysis = JSON.parse(row.analysis_json) as WeeklyReviewAnalysis;
    return {
      id: row.id,
      createdAt: row.created_at,
      ...(row.amended_at ? { amendedAt: row.amended_at } : {}),
      ...(row.assessment_id ? { assessmentId: row.assessment_id } : {}),
      weekStartDate: row.week_start_date,
      weekEndDate: row.week_end_date,
      planStartDate: row.plan_start_date,
      planEndDate: row.plan_end_date,
      dataSource: row.data_source,
      generatorMode: row.generator_mode,
      modelUsed: row.model_used,
      triggerType: row.trigger_type,
      runsCount: row.runs_count,
      totalDistanceKm: row.total_distance_km,
      totalMovingSeconds: row.total_moving_seconds,
      totalElevationMeters: row.total_elevation_meters,
      avgHeartrate: row.avg_heartrate,
      reviewMarkdown: analysis.reviewMarkdown ?? '',
      ...(analysis.nextWeekTargetDistanceKm !== undefined
        ? { nextWeekTargetDistanceKm: analysis.nextWeekTargetDistanceKm }
        : {}),
      ...(analysis.nextWeekTargetMinutes !== undefined
        ? { nextWeekTargetMinutes: analysis.nextWeekTargetMinutes }
        : {}),
      ...(analysis.followUpQuestions ? { followUpQuestions: analysis.followUpQuestions } : {}),
      ...(row.plan_vdot_json ? { planVdot: JSON.parse(row.plan_vdot_json) as VdotRecord | null } : {}),
      unread: Boolean(row.unread_flag),
      syncRev: row.sync_rev,
    };
  });
}

export function listAssessmentsSince(cursor: number): Array<AssessmentRecord & { unread?: boolean }> {
  const demoFilter = isDemoDataAvailable() ? '' : "AND data_source != 'demo'";
  const rows = db
    .prepare(
      `SELECT *, COALESCE(unread, 0) AS unread_flag FROM assessments
       WHERE sync_rev > ? ${demoFilter} ORDER BY created_at DESC`
    )
    .all(cursor) as unknown as Array<AssessmentRow & { unread_flag: number }>;
  return rows.map((row) => ({
    ...rowToAssessment(row),
    unread: Boolean(row.unread_flag),
  }));
}

export function listRoadmapsSince(cursor: number): MacrocycleRoadmap[] {
  const demoFilter = isDemoDataAvailable() ? '' : "AND data_source != 'demo'";
  const rows = db
    .prepare(`SELECT * FROM roadmaps WHERE sync_rev > ? ${demoFilter} ORDER BY end_date DESC, created_at DESC`)
    .all(cursor) as unknown as RoadmapRow[];
  return rows.map(rowToRoadmap);
}

export function listCoachMemoriesSince(cursor: number): CoachMemory[] {
  const rows = db
    .prepare('SELECT * FROM coach_memories WHERE sync_rev > ? ORDER BY updated_at DESC')
    .all(cursor) as unknown as CoachMemoryRow[];
  return rows.map(rowToCoachMemory);
}

export function listCoachChatSessionsSince(cursor: number): CoachChatSession[] {
  const rows = db
    .prepare(`${COACH_CHAT_SESSION_SELECT} WHERE s.sync_rev > ? ORDER BY s.updated_at DESC`)
    .all(cursor) as unknown as CoachChatSessionRow[];
  return rows.map(rowToCoachChatSession);
}

export function listCoachChatMessagesSince(cursor: number): CoachChatMessage[] {
  const rows = db
    .prepare('SELECT * FROM coach_chat_messages WHERE sync_rev > ? ORDER BY created_at ASC')
    .all(cursor) as unknown as CoachChatMessageRow[];
  return rows.map(rowToCoachChatMessage);
}

export function listSyncedRunsSince(cursor: number): SyncedRun[] {
  const demoFilter = isDemoDataAvailable() ? '' : "AND source != 'demo'";
  const rows = db
    .prepare(`SELECT * FROM synced_runs WHERE sync_rev > ? ${demoFilter} ORDER BY start_date DESC`)
    .all(cursor) as unknown as SyncedRunRow[];
  const runs: SyncedRun[] = [];
  for (const row of rows) {
    try {
      runs.push(JSON.parse(row.run_json) as SyncedRun);
    } catch {
      // skip malformed
    }
  }
  return runs;
}

/** Lightweight non-run health workouts (strips raw 1 Hz time series for compact sync). */
export function listOtherHealthWorkoutsSince(
  cursor: number
): Array<{ source: 'apple_health' | 'garmin'; workout: HealthWorkoutUpload; updatedAt: string }> {
  const rows = db
    .prepare('SELECT source, workout_json, updated_at FROM health_workouts WHERE is_run = 0 AND sync_rev > ? ORDER BY start_date DESC')
    .all(cursor) as unknown as Array<{ source: 'apple_health' | 'garmin'; workout_json: string; updated_at: string }>;
  const out: Array<{ source: 'apple_health' | 'garmin'; workout: HealthWorkoutUpload; updatedAt: string }> = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.workout_json) as HealthWorkoutUpload;
      const { series: _series, ...summary } = parsed;
      out.push({ source: row.source, workout: summary, updatedAt: row.updated_at });
    } catch {
      // skip malformed
    }
  }
  return out;
}

export function listDailyMetricsSince(
  cursor: number
): Array<{ source: 'apple_health' | 'garmin'; metrics: HealthDailyMetrics; updatedAt: string }> {
  const rows = db
    .prepare('SELECT source, metrics_json, updated_at FROM health_daily_metrics WHERE sync_rev > ? ORDER BY date ASC')
    .all(cursor) as unknown as Array<{ source: 'apple_health' | 'garmin'; metrics_json: string; updated_at: string }>;
  const out: Array<{ source: 'apple_health' | 'garmin'; metrics: HealthDailyMetrics; updatedAt: string }> = [];
  for (const row of rows) {
    try {
      out.push({
        source: row.source,
        metrics: JSON.parse(row.metrics_json) as HealthDailyMetrics,
        updatedAt: row.updated_at,
      });
    } catch {
      // skip malformed
    }
  }
  return out;
}

export function upsertVdotEntryFromSync(entry: VdotHistoryEntry): boolean {
  const existing = db
    .prepare('SELECT id FROM vdot_history WHERE id = ?')
    .get(entry.id) as { id: string } | undefined;
  if (existing) return false;
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO vdot_history (id, recorded_at, set_by, value, source, detail, effort_date, run_id, sync_rev)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.id,
    entry.recordedAt,
    entry.setBy,
    entry.value ?? null,
    entry.source ?? null,
    entry.detail ?? null,
    entry.effortDate ?? null,
    entry.runId ?? null,
    rev
  );
  clearSyncTombstone('vdot_entry', entry.id);
  return true;
}

export function upsertShoeFromSync(shoe: Shoe): boolean {
  const existing = db.prepare('SELECT * FROM shoes WHERE id = ?').get(shoe.id) as unknown as
    | ShoeRow
    | undefined;
  if (existing && existing.updated_at >= shoe.updatedAt) {
    return false;
  }
  const rev = nextSyncRev();
  if (existing) {
    // A phone that removed the photo says when. One that just hasn't seen this photo doesn't.
    const removedAt = shoe.hasImage === false && !shoe.imageHash ? shoe.imageUpdatedAt : undefined;
    if (removedAt && removedAt > (existing.image_updated_at ?? '')) {
      db.prepare(
        'UPDATE shoes SET image_filename = NULL, image_mime = NULL, image_updated_at = NULL, image_hash = NULL WHERE id = ?'
      ).run(shoe.id);
    }
    db.prepare(
      `UPDATE shoes
       SET name = ?, brand = ?, initial_distance_meters = ?, max_distance_meters = ?,
           is_default = 0, retired = ?, retired_at = ?, notes = ?, accent_color = ?,
           sort_order = ?, image_hash = COALESCE(?, image_hash), updated_at = ?, sync_rev = ?
       WHERE id = ?`
    ).run(
      shoe.name.slice(0, 80),
      shoe.brand?.slice(0, 60) ?? null,
      Math.max(0, shoe.initialDistanceMeters ?? 0),
      shoe.maxDistanceMeters ?? null,
      shoe.retired ? 1 : 0,
      shoe.retired ? (shoe.retiredAt ?? shoe.updatedAt) : null,
      shoe.notes?.slice(0, 500) ?? null,
      shoe.accentColor ?? null,
      shoe.sortOrder ?? existing.sort_order ?? 0,
      shoe.imageHash ?? null,
      shoe.updatedAt,
      rev,
      shoe.id
    );
  } else {
    db.prepare(
      `INSERT INTO shoes (
         id, name, brand, initial_distance_meters, max_distance_meters,
         is_default, retired, retired_at, image_filename, image_mime, image_updated_at, image_hash,
         notes, accent_color, sort_order, created_at, updated_at, sync_rev
       ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      shoe.id,
      shoe.name.slice(0, 80),
      shoe.brand?.slice(0, 60) ?? null,
      Math.max(0, shoe.initialDistanceMeters ?? 0),
      shoe.maxDistanceMeters ?? null,
      shoe.retired ? 1 : 0,
      shoe.retired ? (shoe.retiredAt ?? shoe.updatedAt) : null,
      shoe.imageHash ?? null,
      shoe.notes?.slice(0, 500) ?? null,
      shoe.accentColor ?? null,
      shoe.sortOrder ?? 0,
      shoe.createdAt || shoe.updatedAt,
      shoe.updatedAt,
      rev
    );
  }
  clearSyncTombstone('shoe', shoe.id);
  return true;
}

export function upsertRunShoeFromSync(assignment: RunShoeAssignment): boolean {
  const existing = db
    .prepare('SELECT assigned_at FROM run_shoes WHERE run_id = ?')
    .get(assignment.runId) as { assigned_at: string } | undefined;
  if (existing && existing.assigned_at >= assignment.assignedAt) return false;
  const rev = nextSyncRev();
  db.prepare(
    `INSERT INTO run_shoes (run_id, shoe_id, assigned_at, sync_rev)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(run_id) DO UPDATE SET
       shoe_id = excluded.shoe_id,
       assigned_at = excluded.assigned_at,
       sync_rev = excluded.sync_rev`
  ).run(assignment.runId, assignment.shoeId, assignment.assignedAt, rev);
  clearSyncTombstone('run_shoe', assignment.runId);
  return true;
}
