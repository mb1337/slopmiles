import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiProviderMode,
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
  GeneratorMode,
  LiveRunsSyncState,
  MacrocycleRoadmap,
  PlannedWorkout,
  ProposedRoadmapDraft,
  ProposedWorkoutPatch,
  PushNotificationConfig,
  PushSubscriptionSummary,
  RaceEvent,
  RoadmapPhase,
  RunCorrection,
  RunCorrectionFields,
  RunCorrectionOriginal,
  RunNote,
  ScheduleConfig,
  SchedulerLogEntry,
  StravaWebhookState,
  StravaRun,
  ThemeColorId,
  ThemeMode,
  WeeklyReportRecord,
  WeeklyReviewAnalysis,
  VdotHistoryEntry,
  VdotRecord,
} from '../shared/types.js';
import type { VdotDraft } from '../shared/vdot.js';
import { normalizeRoadmapPhaseDetails } from '../shared/macrocycles.js';
import { applyRunCorrections, stripRunCorrection } from '../shared/runCorrections.js';
import { applyRunNotes, stripRunNotes } from '../shared/runNotes.js';
import { applyFollowUpAnswers } from '../shared/followUpQuestions.js';
import {
  getRunLocalDateIso,
  getWeekdayKeyFromDateIso,
  hasScheduledWorkoutActivity,
  canManuallyCompleteWorkout,
  withRestDayCompletion,
  normalizeDefaultWorkoutTimes,
  normalizeScheduledTime,
  normalizeStrengthAddon,
  normalizeWorkoutDetails,
  type LegacyWorkoutSections,
} from '../shared/workoutUtils.js';
import { isAgyCliInstalled, resolveAgyCliPath } from './services/agyCli.js';
import { isCodexCliInstalled, resolveCodexCliPath } from './services/codexCli.js';
import { isPiCliInstalled, resolvePiCliPath } from './services/piCli.js';

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'slopmiles.db');
const db = new DatabaseSync(DB_PATH);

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
    analysis_json TEXT NOT NULL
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

  CREATE TABLE IF NOT EXISTS races (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    date TEXT NOT NULL,
    distance TEXT NOT NULL,
    goal_time TEXT,
    notes TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS coach_memories (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    category TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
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
    label TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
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

  CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions (expires_at);
  CREATE INDEX IF NOT EXISTS idx_run_notes_run_id ON run_notes (run_id, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_synced_runs_source_start ON synced_runs (source, start_date DESC);
  CREATE INDEX IF NOT EXISTS idx_synced_runs_source_local ON synced_runs (source, local_date DESC);
  CREATE INDEX IF NOT EXISTS idx_assessments_source_created ON assessments (data_source, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_roadmaps_source_end ON roadmaps (data_source, end_date DESC, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_push_subscriptions_updated ON push_subscriptions (updated_at DESC);
`);

// Migrate existing coach_chat_sessions & coach_chat_messages tables cleanly
function migrateCoachChatSessions(): void {
  const sessionColumns = db
    .prepare('PRAGMA table_info(coach_chat_sessions)')
    .all() as unknown as Array<{ name: string }>;
  if (!sessionColumns.some((c) => c.name === 'archived_at')) {
    db.exec('ALTER TABLE coach_chat_sessions ADD COLUMN archived_at TEXT;');
  }

  const columns = db
    .prepare('PRAGMA table_info(coach_chat_messages)')
    .all() as unknown as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'session_id')) {
    db.exec('ALTER TABLE coach_chat_messages ADD COLUMN session_id TEXT;');
  }
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_coach_chat_messages_session ON coach_chat_messages (session_id, created_at);'
  );

  const orphanSummary = db
    .prepare(
      `SELECT COUNT(*) AS cnt, MIN(created_at) AS first_at, MAX(created_at) AS last_at
       FROM coach_chat_messages
       WHERE session_id IS NULL`
    )
    .get() as unknown as { cnt: number; first_at: string | null; last_at: string | null };

  if (orphanSummary && orphanSummary.cnt > 0) {
    const firstUser = db
      .prepare(
        `SELECT content FROM coach_chat_messages
         WHERE session_id IS NULL AND role = 'user'
         ORDER BY created_at ASC LIMIT 1`
      )
      .get() as unknown as { content: string } | undefined;

    const nowIso = new Date().toISOString();
    const sessionId = crypto.randomUUID();
    const rawTitle = firstUser?.content?.replace(/\s+/g, ' ').trim() || 'Previous Chat';
    const title = rawTitle.length > 52 ? `${rawTitle.slice(0, 49).trimEnd()}...` : rawTitle;

    db.prepare(
      `INSERT INTO coach_chat_sessions (id, title, created_at, updated_at)
       VALUES (?, ?, ?, ?)`
    ).run(sessionId, title, orphanSummary.first_at || nowIso, orphanSummary.last_at || nowIso);

    db.prepare('UPDATE coach_chat_messages SET session_id = ? WHERE session_id IS NULL').run(
      sessionId
    );
  }
}

migrateCoachChatSessions();

function migrateWeeklyReports(): void {
  const columns = db
    .prepare('PRAGMA table_info(weekly_reports)')
    .all() as unknown as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'amended_at')) {
    db.exec('ALTER TABLE weekly_reports ADD COLUMN amended_at TEXT;');
  }
  if (!columns.some((c) => c.name === 'assessment_id')) {
    db.exec('ALTER TABLE weekly_reports ADD COLUMN assessment_id TEXT;');
  }
  if (!columns.some((c) => c.name === 'plan_vdot_json')) {
    db.exec('ALTER TABLE weekly_reports ADD COLUMN plan_vdot_json TEXT;');
  }
}

migrateWeeklyReports();

function migrateAssessments(): void {
  const columns = db
    .prepare('PRAGMA table_info(assessments)')
    .all() as unknown as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'roadmap_id')) {
    db.exec('ALTER TABLE assessments ADD COLUMN roadmap_id TEXT;');
  }
}

migrateAssessments();

export interface StravaTokenRecord {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // unix seconds
  athleteName: string | null;
  athleteId: number | null;
  scope?: string;
}

export interface StoredSecrets {
  stravaClientId?: string;
  stravaClientSecret?: string;
}

const DEFAULT_ATHLETE: AthleteProfile = {
  name: 'Runner',
  goalEvent: '',
  runDaysPerWeek: null,
  preferredLongRunDay: '',
  units: 'mi',
  injuriesOrConstraints: '',
  coachingPhilosophy:
    'Time-on-feet volume progression with strict 80/20 polarization: keep easy days genuinely easy, protect tissue durability, and build consistency over hero workouts.',
  strengthDaysPerWeek: 2,
  strengthEquipment: 'Dumbbells, resistance bands, bodyweight, foam roller',
  strengthNotes:
    'Focus on single-leg stability, hip/glute strength, eccentric calf/soleus durability, and core anti-rotation. Keep sessions 20-30 min.',
};

const DEFAULT_SCHEDULE: ScheduleConfig = {
  enabled: true,
  dayOfWeek: 0, // Sunday
  hour: 19,
  minute: 0,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago',
  lookbackDays: 7,
  assessmentLookbackDays: 84, // 12 weeks default for multi-week & initial assessments
  initialLookbackDays: 84,
};

const DEFAULT_PUSH_NOTIFICATION_CONFIG: PushNotificationConfig = {
  workoutsEnabled: true,
  workoutLeadMinutes: 30,
  weeklyReviewsEnabled: true,
  assessmentsEnabled: true,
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
}

export function getKvUpdatedAt(key: string): string | null {
  const row = db.prepare('SELECT updated_at FROM kv_store WHERE key = ?').get(key) as
    | { updated_at: string }
    | undefined;
  return row?.updated_at ?? null;
}

function touchCoachContextUpdatedAt(): void {
  setKv('coach_context_updated_at', new Date().toISOString());
}

export function getSecrets(): StoredSecrets {
  return getKv<StoredSecrets>('secrets') ?? {};
}

export function saveSecrets(patch: Partial<StoredSecrets>): void {
  const current = getSecrets();
  const next: StoredSecrets = { ...current };
  if (patch.stravaClientId !== undefined) {
    next.stravaClientId = patch.stravaClientId.trim() || undefined;
  }
  if (patch.stravaClientSecret !== undefined) {
    next.stravaClientSecret = patch.stravaClientSecret.trim() || undefined;
  }
  setKv('secrets', next);
}

export function getEffectiveStravaClient(): { clientId: string | null; clientSecret: string | null } {
  const secrets = getSecrets();
  return {
    clientId: secrets.stravaClientId || process.env.STRAVA_CLIENT_ID || null,
    clientSecret: secrets.stravaClientSecret || process.env.STRAVA_CLIENT_SECRET || null,
  };
}

export function getStravaTokens(): StravaTokenRecord | null {
  const stored = getKv<StravaTokenRecord>('strava_tokens');
  if (stored) return stored;
  if (process.env.STRAVA_REFRESH_TOKEN) {
    return {
      accessToken: '',
      refreshToken: process.env.STRAVA_REFRESH_TOKEN,
      expiresAt: 0,
      athleteName: null,
      athleteId: null,
    };
  }
  return null;
}

export function saveStravaTokens(tokens: StravaTokenRecord | null): void {
  if (!tokens) {
    db.prepare('DELETE FROM kv_store WHERE key = ?').run('strava_tokens');
    return;
  }
  setKv('strava_tokens', tokens);
}

export function getStravaWebhookState(): StravaWebhookState {
  return getKv<StravaWebhookState>('strava_webhook') ?? {};
}

/** Merges a patch into the stored webhook state; `null` clears it entirely. */
export function saveStravaWebhookState(patch: Partial<StravaWebhookState> | null): StravaWebhookState {
  if (patch === null) {
    db.prepare('DELETE FROM kv_store WHERE key = ?').run('strava_webhook');
    return {};
  }
  const next: StravaWebhookState = { ...getStravaWebhookState(), ...patch };
  for (const key of Object.keys(next) as (keyof StravaWebhookState)[]) {
    if (next[key] === undefined) delete next[key];
  }
  setKv('strava_webhook', next);
  return next;
}

export function getAthleteProfile(): AthleteProfile {
  return { ...DEFAULT_ATHLETE, ...(getKv<Partial<AthleteProfile>>('athlete_profile') ?? {}) };
}

export function saveAthleteProfile(patch: Partial<AthleteProfile>): AthleteProfile {
  const next = { ...getAthleteProfile(), ...patch };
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
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_SCHEDULE.enabled,
    dayOfWeek: isScheduleInteger(raw.dayOfWeek, 6) ? raw.dayOfWeek : DEFAULT_SCHEDULE.dayOfWeek,
    hour: isScheduleInteger(raw.hour, 23) ? raw.hour : DEFAULT_SCHEDULE.hour,
    minute: isScheduleInteger(raw.minute, 59) ? raw.minute : DEFAULT_SCHEDULE.minute,
    timezone: isScheduleTimezone(raw.timezone) ? raw.timezone.trim() : DEFAULT_SCHEDULE.timezone,
    lookbackDays: normalizePositiveInt(raw.lookbackDays, DEFAULT_SCHEDULE.lookbackDays, 1, 90),
    assessmentLookbackDays,
    initialLookbackDays: assessmentLookbackDays,
  };
}

export function saveScheduleConfig(patch: Partial<ScheduleConfig>): ScheduleConfig {
  const merged = { ...getScheduleConfig(), ...patch };
  if (!isScheduleTimezone(merged.timezone)) {
    throw new Error('Enter a valid timezone, such as America/Chicago.');
  }
  if (
    typeof merged.enabled !== 'boolean' ||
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
    initialLookbackDays: assessmentLookbackDays,
  };
  setKv('schedule_config', next);
  return next;
}

export function getDefaultWorkoutTimes(): DefaultWorkoutTimes {
  const stored = getKv<Partial<DefaultWorkoutTimes>>('default_workout_times');
  return normalizeDefaultWorkoutTimes(stored);
}

function getLocalTodayIso(timezone?: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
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
    const reports = listWeeklyReports(12);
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

function mergePersistedRunDetails(existing: StravaRun | null, incoming: StravaRun): StravaRun {
  const cleanIncoming = stripRunNotes(stripRunCorrection(incoming));
  if (!existing) return cleanIncoming;
  const cleanExisting = stripRunNotes(stripRunCorrection(existing));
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
    sufferScore:
      cleanIncoming.sufferScore !== undefined
        ? cleanIncoming.sufferScore
        : cleanExisting.sufferScore,
    description:
      cleanIncoming.description !== undefined
        ? cleanIncoming.description
        : cleanExisting.description,
    perceivedExertion:
      cleanIncoming.perceivedExertion !== undefined
        ? cleanIncoming.perceivedExertion
        : cleanExisting.perceivedExertion,
    splits: cleanIncoming.splits?.length ? cleanIncoming.splits : cleanExisting.splits,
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
  runs: StravaRun[],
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
      id, source, start_date, start_date_local, local_date, run_json, first_synced_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id, source) DO UPDATE SET
      start_date = excluded.start_date,
      start_date_local = excluded.start_date_local,
      local_date = excluded.local_date,
      run_json = excluded.run_json,
      updated_at = excluded.updated_at`
  );

  let upserted = 0;
  for (const run of runs) {
    if (!run || !run.id) continue;
    const source: DataSourceMode = options?.sourceOverride ?? run.source ?? 'strava_api';
    const existingRow = selectStmt.get(run.id, source) as { run_json: string } | undefined;
    let existingRun: StravaRun | null = null;
    if (existingRow) {
      try {
        existingRun = JSON.parse(existingRow.run_json) as StravaRun;
      } catch {
        existingRun = null;
      }
    }
    const merged: StravaRun = {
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
      nowIso
    );
    upserted++;
  }
  return upserted;
}

export function upsertSyncedRuns(
  runs: StravaRun[],
  options?: { timezone?: string; sourceOverride?: DataSourceMode }
): number {
  if (!runs || runs.length === 0) return 0;
  return withTransaction(() => upsertSyncedRunsInternal(runs, options));
}

export function reconcileSyncedRunsInWindow(
  runs: StravaRun[],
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
}): StravaRun[] {
  const source = options?.source ?? getDataSource();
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
  const runs: StravaRun[] = [];
  for (const row of rows) {
    try {
      runs.push(JSON.parse(row.run_json) as StravaRun);
    } catch {
      // skip malformed row
    }
  }

  if (options?.applyCorrections === false) {
    return runs;
  }
  return applyRunNotes(applyRunCorrections(runs, listRunCorrections()), listRunNotes());
}

export function getSyncedRunById(
  id: string,
  source?: DataSourceMode,
  shouldApplyCorrections = true
): StravaRun | null {
  const targetSource = source ?? getDataSource();
  const row = db
    .prepare('SELECT * FROM synced_runs WHERE id = ? AND source = ?')
    .get(id, targetSource) as unknown as SyncedRunRow | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.run_json) as StravaRun;
    if (!shouldApplyCorrections) return parsed;
    const withCorrection = applyRunCorrections([parsed], listRunCorrections())[0] ?? parsed;
    return applyRunNotes([withCorrection], listRunNotes(parsed.id))[0] ?? withCorrection;
  } catch {
    return null;
  }
}

export function countSyncedRuns(source?: DataSourceMode): number {
  const targetSource = source ?? getDataSource();
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM synced_runs WHERE source = ?')
    .get(targetSource) as { cnt: number } | undefined;
  return Number(row?.cnt) || 0;
}

function backfillSyncedRunsFromExistingData(): void {
  if (getKv<boolean>('synced_runs_backfilled_v1')) return;
  const timezone = getScheduleConfig().timezone;

  withTransaction(() => {
    const reportRows = db
      .prepare('SELECT data_source, runs_snapshot_json FROM weekly_reports ORDER BY created_at ASC')
      .all() as unknown as Array<{ data_source: DataSourceMode; runs_snapshot_json: string }>;

    for (const row of reportRows) {
      try {
        const snapshot = JSON.parse(row.runs_snapshot_json) as StravaRun[];
        if (Array.isArray(snapshot) && snapshot.length > 0) {
          upsertSyncedRunsInternal(snapshot, { timezone, sourceOverride: row.data_source });
        }
      } catch {
        // ignore malformed snapshot
      }
    }

    const cached = getLiveRunsCache();
    if (cached?.runs?.length) {
      upsertSyncedRunsInternal(cached.runs, { timezone, sourceOverride: cached.source });
    }

    setKv('synced_runs_backfilled_v1', true);
  });
}

backfillSyncedRunsFromExistingData();

export function getDataSource(): DataSourceMode {
  const stored = getKv<string>('data_source');
  if (stored === 'demo' || stored === 'strava_api') return stored;
  return getStravaTokens() ? 'strava_api' : 'demo';
}

export function saveDataSource(mode: DataSourceMode): void {
  setKv('data_source', mode);
}

export function getThemeColor(): ThemeColorId {
  return getKv<ThemeColorId>('theme_color') || 'tangerine';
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
  return 'antigravity_cli';
}

export function saveAiProvider(mode: AiProviderMode): void {
  setKv('ai_provider', mode);
}

export function getAgyModel(): string {
  return getKv<string>('agy_model') || process.env.AGY_MODEL || 'gemini-4-neon-high';
}

export function saveAgyModel(model: string): void {
  if (getKv<string>('agy_chat_model') === null) {
    setKv('agy_chat_model', getAgyModel());
  }
  setKv('agy_model', model);
}

export function getAgyChatModel(): string {
  return getKv<string>('agy_chat_model') || process.env.AGY_CHAT_MODEL || getAgyModel();
}

export function saveAgyChatModel(model: string): void {
  setKv('agy_chat_model', model);
}

export function getAgyCliPath(): string {
  if (process.env.AGY_CLI_PATH?.trim() && fs.existsSync(process.env.AGY_CLI_PATH.trim())) {
    return process.env.AGY_CLI_PATH.trim();
  }
  const stored = getKv<string>('agy_cli_path');
  if (stored && fs.existsSync(stored)) {
    return stored;
  }
  return resolveAgyCliPath(stored) || 'agy';
}

export function saveAgyCliPath(cliPath: string): void {
  setKv('agy_cli_path', cliPath.trim());
}

export function getCodexModel(): string {
  const stored = getKv<string>('codex_model');
  if (stored !== null) return stored;
  return process.env.CODEX_MODEL?.trim() || '';
}

export function saveCodexModel(model: string): void {
  if (getKv<string>('codex_chat_model') === null) {
    setKv('codex_chat_model', getCodexModel());
  }
  setKv('codex_model', model.trim());
}

export function getCodexChatModel(): string {
  const stored = getKv<string>('codex_chat_model');
  if (stored !== null) return stored;
  if (process.env.CODEX_CHAT_MODEL !== undefined) {
    return process.env.CODEX_CHAT_MODEL.trim();
  }
  return getCodexModel();
}

export function saveCodexChatModel(model: string): void {
  setKv('codex_chat_model', model.trim());
}

export function getCodexReasoningEffort(): string {
  const stored = getKv<string>('codex_reasoning_effort');
  if (stored !== null) return stored;
  return process.env.CODEX_REASONING_EFFORT?.trim().toLowerCase() || '';
}

export function saveCodexReasoningEffort(effort: string): void {
  if (getKv<string>('codex_chat_reasoning_effort') === null) {
    setKv('codex_chat_reasoning_effort', getCodexReasoningEffort());
  }
  setKv('codex_reasoning_effort', effort.trim().toLowerCase());
}

export function getCodexChatReasoningEffort(): string {
  const stored = getKv<string>('codex_chat_reasoning_effort');
  if (stored !== null) return stored;
  if (process.env.CODEX_CHAT_REASONING_EFFORT !== undefined) {
    return process.env.CODEX_CHAT_REASONING_EFFORT.trim().toLowerCase();
  }
  return getCodexReasoningEffort();
}

export function saveCodexChatReasoningEffort(effort: string): void {
  setKv('codex_chat_reasoning_effort', effort.trim().toLowerCase());
}

export function getCodexCliPath(): string {
  if (process.env.CODEX_CLI_PATH?.trim() && fs.existsSync(process.env.CODEX_CLI_PATH.trim())) {
    return process.env.CODEX_CLI_PATH.trim();
  }
  const stored = getKv<string>('codex_cli_path');
  if (stored && fs.existsSync(stored)) {
    return stored;
  }
  return resolveCodexCliPath(stored) || 'codex';
}

export function saveCodexCliPath(cliPath: string): void {
  setKv('codex_cli_path', cliPath.trim());
}

// pi models are "provider/model" ids; blank means pi's own default model.
export function getPiModel(): string {
  const stored = getKv<string>('pi_model');
  if (stored !== null) return stored;
  return process.env.PI_MODEL?.trim() || '';
}

export function savePiModel(model: string): void {
  if (getKv<string>('pi_chat_model') === null) {
    setKv('pi_chat_model', getPiModel());
  }
  setKv('pi_model', model.trim());
}

export function getPiChatModel(): string {
  const stored = getKv<string>('pi_chat_model');
  if (stored !== null) return stored;
  if (process.env.PI_CHAT_MODEL !== undefined) {
    return process.env.PI_CHAT_MODEL.trim();
  }
  return getPiModel();
}

export function savePiChatModel(model: string): void {
  setKv('pi_chat_model', model.trim());
}

// Blank means pi's own default thinking level.
export function getPiThinkingLevel(): string {
  const stored = getKv<string>('pi_thinking_level');
  if (stored !== null) return stored;
  return process.env.PI_THINKING_LEVEL?.trim().toLowerCase() || '';
}

export function savePiThinkingLevel(level: string): void {
  if (getKv<string>('pi_chat_thinking_level') === null) {
    setKv('pi_chat_thinking_level', getPiThinkingLevel());
  }
  setKv('pi_thinking_level', level.trim().toLowerCase());
}

export function getPiChatThinkingLevel(): string {
  const stored = getKv<string>('pi_chat_thinking_level');
  if (stored !== null) return stored;
  if (process.env.PI_CHAT_THINKING_LEVEL !== undefined) {
    return process.env.PI_CHAT_THINKING_LEVEL.trim().toLowerCase();
  }
  return getPiThinkingLevel();
}

export function savePiChatThinkingLevel(level: string): void {
  setKv('pi_chat_thinking_level', level.trim().toLowerCase());
}

export function getPiCliPath(): string {
  if (process.env.PI_CLI_PATH?.trim() && fs.existsSync(process.env.PI_CLI_PATH.trim())) {
    return process.env.PI_CLI_PATH.trim();
  }
  const stored = getKv<string>('pi_cli_path');
  if (stored && fs.existsSync(stored)) {
    return stored;
  }
  return resolvePiCliPath(stored) || 'pi';
}

export function savePiCliPath(cliPath: string): void {
  setKv('pi_cli_path', cliPath.trim());
}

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
    .prepare('SELECT * FROM vdot_history ORDER BY seq DESC LIMIT ?')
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
  db.prepare(
    `INSERT INTO vdot_history (id, recorded_at, set_by, value, source, detail, effort_date, run_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.id,
    entry.recordedAt,
    entry.setBy,
    entry.value,
    entry.source ?? null,
    entry.detail ?? null,
    entry.effortDate ?? null,
    entry.runId ?? null
  );
  if (options.touchContext !== false) touchCoachContextUpdatedAt();
  return vdotHistoryEntryToRecord(entry);
}

export function getAppSettings(): AppSettings {
  const stravaClient = getEffectiveStravaClient();
  const stravaTokens = getStravaTokens();
  const agyCliPath = getAgyCliPath();
  const codexCliPath = getCodexCliPath();
  const piCliPath = getPiCliPath();

  return {
    dataSource: getDataSource(),
    aiProvider: getAiProvider(),
    themeColor: getThemeColor(),
    themeMode: getThemeMode(),
    agyModel: getAgyModel(),
    agyChatModel: getAgyChatModel(),
    agyCliPath,
    agyCliAvailable: isAgyCliInstalled(agyCliPath),
    codexModel: getCodexModel(),
    codexChatModel: getCodexChatModel(),
    codexReasoningEffort: getCodexReasoningEffort(),
    codexChatReasoningEffort: getCodexChatReasoningEffort(),
    codexCliPath,
    codexCliAvailable: isCodexCliInstalled(codexCliPath),
    piModel: getPiModel(),
    piChatModel: getPiChatModel(),
    piThinkingLevel: getPiThinkingLevel(),
    piChatThinkingLevel: getPiChatThinkingLevel(),
    piCliPath,
    piCliAvailable: isPiCliInstalled(piCliPath),
    stravaConnected: Boolean(stravaTokens?.refreshToken),
    stravaAthleteName: stravaTokens?.athleteName ?? null,
    stravaClientIdConfigured: Boolean(stravaClient.clientId && stravaClient.clientSecret),
    stravaTokenExpiresAt: stravaTokens?.expiresAt ?? null,
    athlete: getAthleteProfile(),
    schedule: getScheduleConfig(),
    defaultWorkoutTimes: getDefaultWorkoutTimes(),
    notifications: getPushNotificationConfig(),
    currentVdot: getCurrentVdot(),
  };
}

interface ReportRow {
  id: string;
  created_at: string;
  amended_at?: string | null;
  assessment_id?: string | null;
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
  plan_vdot_json?: string | null;
}

function normalizeStoredWorkout(
  workout: PlannedWorkout & LegacyWorkoutSections & { dismissedMatchedRunIds?: unknown },
  todayIso: string
): PlannedWorkout {
  const {
    warmup: _w,
    mainSet: _m,
    cooldown: _c,
    dismissedMatchedRunIds: _d,
    ...rest
  } = workout;
  const normalized: PlannedWorkout = {
    ...rest,
    details: normalizeWorkoutDetails(workout),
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
  return withRestDayCompletion(normalized, todayIso);
}

function normalizeStoredWorkoutPatch(
  patch: ProposedWorkoutPatch & LegacyWorkoutSections
): ProposedWorkoutPatch {
  const { warmup: _w, mainSet: _m, cooldown: _c, ...rest } = patch;
  return {
    ...rest,
    details: normalizeWorkoutDetails(patch),
    strengthAddon: normalizeStrengthAddon(patch.strengthAddon),
  };
}

function rowToReport(row: ReportRow, todayIso: string): WeeklyReportRecord {
  const analysis = JSON.parse(row.analysis_json) as WeeklyReviewAnalysis;
  if (Array.isArray(analysis.plan)) {
    analysis.plan = analysis.plan.map((workout) =>
      normalizeStoredWorkout(workout as PlannedWorkout & LegacyWorkoutSections, todayIso)
    );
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

export function saveWeeklyReport(report: WeeklyReportRecord): void {
  db.prepare(
    `INSERT INTO weekly_reports (
      id, created_at, amended_at, assessment_id, week_start_date, week_end_date, plan_start_date, plan_end_date,
      data_source, generator_mode, model_used, trigger_type,
      runs_count, total_distance_km, total_moving_seconds, total_elevation_meters, avg_heartrate,
      runs_snapshot_json, analysis_json, plan_vdot_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      amended_at = excluded.amended_at,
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
      plan_vdot_json = excluded.plan_vdot_json`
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
    report.planVdot ? JSON.stringify(report.planVdot) : null
  );
  if (report.runsSnapshot?.length) {
    upsertSyncedRuns(report.runsSnapshot, { sourceOverride: report.dataSource });
  }
}

export function listWeeklyReports(
  limit = 20,
  dataSource?: DataSourceMode
): WeeklyReportRecord[] {
  const rows = dataSource
    ? (db
        .prepare('SELECT * FROM weekly_reports WHERE data_source = ? ORDER BY created_at DESC LIMIT ?')
        .all(dataSource, limit) as unknown as ReportRow[])
    : (db
        .prepare('SELECT * FROM weekly_reports ORDER BY created_at DESC LIMIT ?')
        .all(limit) as unknown as ReportRow[]);
  const todayIso = getLocalTodayIso(getScheduleConfig().timezone);
  return rows.map((row) => rowToReport(row, todayIso));
}

export function getWeeklyReportById(id: string): WeeklyReportRecord | null {
  const row = db
    .prepare('SELECT * FROM weekly_reports WHERE id = ?')
    .get(id) as unknown as ReportRow | undefined;
  return row ? rowToReport(row, getLocalTodayIso(getScheduleConfig().timezone)) : null;
}

export interface WorkoutCompletionPatch {
  completed?: boolean;
  strengthCompleted?: boolean;
  athleteNotes?: string;
  scheduledTime?: string | null;
}

export function updateWorkoutCompletion(
  reportId: string,
  workoutId: string,
  patch: WorkoutCompletionPatch
): WeeklyReportRecord | null {
  const report = getWeeklyReportById(reportId);
  if (!report) return null;
  if (!report.analysis.plan.some((item) => item.id === workoutId)) return null;

  const updatedPlan = report.analysis.plan.map((item) => {
    if (item.id !== workoutId) return item;

    const next = { ...item };

    if (patch.completed !== undefined && canManuallyCompleteWorkout(next)) {
      next.completed = patch.completed;
      if (patch.completed) {
        next.completionSource = 'manual';
      } else {
        delete next.completionSource;
      }
    }

    if (patch.strengthCompleted !== undefined) {
      if (next.workoutType === 'strength') {
        // Dedicated strength days use `completed` as the single source of truth.
        delete next.strengthCompleted;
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
      }
    } else if (next.workoutType === 'strength') {
      delete next.strengthCompleted;
    }

    if (patch.athleteNotes !== undefined) {
      next.athleteNotes = patch.athleteNotes;
    }

    if (patch.scheduledTime !== undefined) {
      const defaults = getDefaultWorkoutTimes();
      const defaultForDay = defaults[getWeekdayKeyFromDateIso(next.date)];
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

    return next;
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
  const res = db.prepare('DELETE FROM weekly_reports WHERE id = ?').run(id);
  return res.changes > 0;
}

interface AssessmentRow {
  id: string;
  created_at: string;
  updated_at?: string | null;
  window_start_date: string;
  window_end_date: string;
  lookback_days: number;
  data_source: DataSourceMode;
  generator_mode: GeneratorMode;
  model_used: string;
  trigger_type: AssessmentTriggerType;
  trigger_reason?: string | null;
  race_id?: string | null;
  race_name?: string | null;
  roadmap_id?: string | null;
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
  db.prepare(
    `INSERT INTO assessments (
      id, created_at, updated_at, window_start_date, window_end_date, lookback_days,
      data_source, generator_mode, model_used, trigger_type, trigger_reason,
      race_id, race_name, roadmap_id, runs_count, total_distance_km, total_moving_seconds,
      total_elevation_meters, avg_heartrate, markdown
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      markdown = excluded.markdown`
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
    assessment.markdown
  );
  return assessment;
}

export function listAssessments(
  limit = 50,
  dataSource?: DataSourceMode
): AssessmentRecord[] {
  const rows = dataSource
    ? (db
        .prepare('SELECT * FROM assessments WHERE data_source = ? ORDER BY created_at DESC LIMIT ?')
        .all(dataSource, limit) as unknown as AssessmentRow[])
    : (db
        .prepare('SELECT * FROM assessments ORDER BY created_at DESC LIMIT ?')
        .all(limit) as unknown as AssessmentRow[]);
  return rows.map(rowToAssessment);
}

export function getAssessmentById(id: string): AssessmentRecord | null {
  const row = db
    .prepare('SELECT * FROM assessments WHERE id = ?')
    .get(id) as unknown as AssessmentRow | undefined;
  return row ? rowToAssessment(row) : null;
}

export function deleteAssessment(id: string): boolean {
  return withTransaction(() => {
    db.prepare('UPDATE weekly_reports SET assessment_id = NULL WHERE assessment_id = ?').run(id);
    db.prepare('UPDATE roadmaps SET source_assessment_id = NULL WHERE source_assessment_id = ?').run(
      id
    );
    const res = db.prepare('DELETE FROM assessments WHERE id = ?').run(id);
    return res.changes > 0;
  });
}

interface RoadmapRow {
  id: string;
  created_at: string;
  updated_at?: string | null;
  data_source: DataSourceMode;
  generator_mode: GeneratorMode;
  model_used: string;
  title: string;
  summary: string;
  start_date: string;
  end_date: string;
  goal_race_id?: string | null;
  goal_race_name?: string | null;
  goal_race_date?: string | null;
  source_assessment_id?: string | null;
  phases_json: string;
}

type StoredRoadmapPhase = RoadmapPhase & { focus?: unknown; keyWorkouts?: unknown };

function normalizeStoredRoadmapPhases(phases: StoredRoadmapPhase[]): RoadmapPhase[] {
  return phases.map(({ focus, keyWorkouts, ...phase }) => ({
    ...phase,
    details: normalizeRoadmapPhaseDetails({ focus, keyWorkouts, details: phase.details }),
  }));
}

function rowToRoadmap(row: RoadmapRow): MacrocycleRoadmap {
  let phases: RoadmapPhase[] = [];
  try {
    const parsed = JSON.parse(row.phases_json);
    if (Array.isArray(parsed)) phases = normalizeStoredRoadmapPhases(parsed);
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
  db.prepare(
    `INSERT INTO roadmaps (
      id, created_at, updated_at, data_source, generator_mode, model_used,
      title, summary, start_date, end_date,
      goal_race_id, goal_race_name, goal_race_date, source_assessment_id,
      phases_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      phases_json = excluded.phases_json`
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
    JSON.stringify(roadmap.phases)
  );
  return roadmap;
}

export function listRoadmaps(
  limit = 50,
  dataSource?: DataSourceMode
): MacrocycleRoadmap[] {
  const rows = dataSource
    ? (db
        .prepare(
          'SELECT * FROM roadmaps WHERE data_source = ? ORDER BY end_date DESC, created_at DESC LIMIT ?'
        )
        .all(dataSource, limit) as unknown as RoadmapRow[])
    : (db
        .prepare('SELECT * FROM roadmaps ORDER BY end_date DESC, created_at DESC LIMIT ?')
        .all(limit) as unknown as RoadmapRow[]);
  return rows.map(rowToRoadmap);
}

export function getRoadmapById(id: string): MacrocycleRoadmap | null {
  const row = db
    .prepare('SELECT * FROM roadmaps WHERE id = ?')
    .get(id) as unknown as RoadmapRow | undefined;
  return row ? rowToRoadmap(row) : null;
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
    return res.changes > 0;
  });
}

function migrateInitialBaselineReportsToAssessments(): void {
  if (getKv<boolean>('assessments_migrated_v1')) return;
  withTransaction(() => {
    const existingCountRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM assessments')
      .get() as { cnt: number } | undefined;
    if ((existingCountRow?.cnt ?? 0) === 0) {
      const reportRows = db
        .prepare('SELECT * FROM weekly_reports ORDER BY created_at ASC')
        .all() as unknown as ReportRow[];

      const seenSources = new Set<string>();
      for (const row of reportRows) {
        if (seenSources.has(row.data_source)) continue;
        seenSources.add(row.data_source);
        const startMs = new Date(`${row.week_start_date}T12:00:00Z`).getTime();
        const endMs = new Date(`${row.week_end_date}T12:00:00Z`).getTime();
        const spanDays =
          Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
            ? Math.round((endMs - startMs) / 86400_000) + 1
            : 0;
        let reviewMarkdown = '';
        try {
          const parsed = JSON.parse(row.analysis_json) as WeeklyReviewAnalysis;
          reviewMarkdown = typeof parsed.reviewMarkdown === 'string' ? parsed.reviewMarkdown.trim() : '';
        } catch {
          reviewMarkdown = '';
        }
        if (spanDays >= 13 && reviewMarkdown) {
          const assessmentId = crypto.randomUUID();
          saveAssessment({
            id: assessmentId,
            createdAt: row.created_at,
            updatedAt: row.amended_at ?? undefined,
            windowStartDate: row.week_start_date,
            windowEndDate: row.week_end_date,
            lookbackDays: spanDays,
            dataSource: row.data_source,
            generatorMode: row.generator_mode,
            modelUsed: row.model_used,
            triggerType: 'initial',
            triggerReason: 'Initial baseline assessment',
            runsCount: row.runs_count,
            totalDistanceKm: row.total_distance_km,
            totalMovingSeconds: row.total_moving_seconds,
            totalElevationMeters: row.total_elevation_meters,
            avgHeartrate: row.avg_heartrate,
            markdown: reviewMarkdown,
          });
          db.prepare('UPDATE weekly_reports SET assessment_id = ? WHERE id = ?').run(
            assessmentId,
            row.id
          );
        }
      }
    }
    setKv('assessments_migrated_v1', true);
  });
}

migrateInitialBaselineReportsToAssessments();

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

interface RaceRow {
  id: string;
  name: string;
  date: string;
  distance: string;
  goal_time: string | null;
  notes: string | null;
  created_at: string;
}

function rowToRace(row: RaceRow): RaceEvent {
  return {
    id: row.id,
    name: row.name,
    date: row.date,
    distance: row.distance,
    goalTime: row.goal_time || undefined,
    notes: row.notes || undefined,
    createdAt: row.created_at,
  };
}

export function listRaces(): RaceEvent[] {
  const rows = db
    .prepare('SELECT * FROM races ORDER BY date ASC, created_at ASC')
    .all() as unknown as RaceRow[];
  return rows.map(rowToRace);
}

export function saveRace(race: RaceEvent): RaceEvent {
  db.prepare(
    `INSERT INTO races (id, name, date, distance, goal_time, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       date = excluded.date,
       distance = excluded.distance,
       goal_time = excluded.goal_time,
       notes = excluded.notes`
  ).run(
    race.id,
    race.name,
    race.date,
    race.distance,
    race.goalTime?.trim() || null,
    race.notes?.trim() || null,
    race.createdAt
  );
  touchCoachContextUpdatedAt();
  return race;
}

export function getRaceById(id: string): RaceEvent | null {
  const row = db.prepare('SELECT * FROM races WHERE id = ?').get(id) as unknown as
    | RaceRow
    | undefined;
  return row ? rowToRace(row) : null;
}

export function deleteRace(id: string): boolean {
  const res = db.prepare('DELETE FROM races WHERE id = ?').run(id);
  if (res.changes > 0) {
    touchCoachContextUpdatedAt();
  }
  return res.changes > 0;
}

// Coach Memories
interface CoachMemoryRow {
  id: string;
  content: string;
  category: CoachMemoryCategory;
  source: 'coach_chat' | 'manual';
  created_at: string;
  updated_at: string;
}

function rowToCoachMemory(row: CoachMemoryRow): CoachMemory {
  return {
    id: row.id,
    content: row.content,
    category: row.category,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listCoachMemories(): CoachMemory[] {
  const rows = db
    .prepare('SELECT * FROM coach_memories ORDER BY updated_at DESC, created_at DESC')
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
  db.prepare(
    `INSERT INTO coach_memories (id, content, category, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       content = excluded.content,
       category = excluded.category,
       updated_at = excluded.updated_at`
  ).run(
    memory.id,
    memory.content.trim(),
    memory.category,
    memory.source,
    memory.createdAt,
    memory.updatedAt
  );
  touchCoachContextUpdatedAt();
  return memory;
}

export function deleteCoachMemory(id: string): boolean {
  const res = db.prepare('DELETE FROM coach_memories WHERE id = ?').run(id);
  if (res.changes > 0) {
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
  db.prepare(
    `INSERT INTO run_corrections (
      run_id, reason, overrides_json, original_snapshot_json, source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(run_id) DO UPDATE SET
      reason = excluded.reason,
      overrides_json = excluded.overrides_json,
      original_snapshot_json = COALESCE(run_corrections.original_snapshot_json, excluded.original_snapshot_json),
      source = excluded.source,
      updated_at = excluded.updated_at`
  ).run(
    correction.runId,
    correction.reason.trim(),
    JSON.stringify(correction.overrides),
    originalSnapshot ? JSON.stringify(originalSnapshot) : null,
    correction.source,
    createdAt,
    correction.updatedAt
  );
  return getRunCorrectionByRunId(correction.runId) ?? {
    ...correction,
    createdAt,
    originalSnapshot: originalSnapshot ?? undefined,
  };
}

export function deleteRunCorrection(runId: string): boolean {
  const res = db.prepare('DELETE FROM run_corrections WHERE run_id = ?').run(runId);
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
  db.prepare(
    `INSERT INTO run_notes (id, run_id, content, source, session_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       content = excluded.content,
       updated_at = excluded.updated_at`
  ).run(
    note.id,
    runId,
    note.content.trim(),
    source,
    sessionId,
    createdAt,
    note.updatedAt
  );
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

export function deleteRunNote(id: string): boolean {
  const res = db.prepare('DELETE FROM run_notes WHERE id = ?').run(id);
  if (res.changes > 0) {
    touchCoachContextUpdatedAt();
  }
  return res.changes > 0;
}

// Coach Chat Sessions & Messages
interface CoachChatSessionRow {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  message_count: number;
  last_message: string | null;
}

function rowToCoachChatSession(row: CoachChatSessionRow): CoachChatSession {
  const cleanedPreview = row.last_message?.replace(/\s+/g, ' ').trim();
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at ?? undefined,
    messageCount: Number(row.message_count) || 0,
    lastMessagePreview: cleanedPreview
      ? cleanedPreview.length > 90
        ? `${cleanedPreview.slice(0, 87).trimEnd()}...`
        : cleanedPreview
      : undefined,
  };
}

export function listCoachChatSessions(): CoachChatSession[] {
  const rows = db
    .prepare(
      `SELECT
         s.id,
         s.title,
         s.created_at,
         s.updated_at,
         s.archived_at,
         (SELECT COUNT(*) FROM coach_chat_messages m WHERE m.session_id = s.id) AS message_count,
         (SELECT m.content FROM coach_chat_messages m WHERE m.session_id = s.id ORDER BY m.created_at DESC LIMIT 1) AS last_message
       FROM coach_chat_sessions s
       ORDER BY s.updated_at DESC, s.created_at DESC`
    )
    .all() as unknown as CoachChatSessionRow[];
  return rows.map(rowToCoachChatSession);
}

export function getCoachChatSessionById(id: string): CoachChatSession | null {
  const row = db
    .prepare(
      `SELECT
         s.id,
         s.title,
         s.created_at,
         s.updated_at,
         s.archived_at,
         (SELECT COUNT(*) FROM coach_chat_messages m WHERE m.session_id = s.id) AS message_count,
         (SELECT m.content FROM coach_chat_messages m WHERE m.session_id = s.id ORDER BY m.created_at DESC LIMIT 1) AS last_message
       FROM coach_chat_sessions s
       WHERE s.id = ?`
    )
    .get(id) as unknown as CoachChatSessionRow | undefined;
  return row ? rowToCoachChatSession(row) : null;
}

export function createCoachChatSession(title = 'New Chat'): CoachChatSession {
  const nowIso = new Date().toISOString();
  const id = crypto.randomUUID();
  const cleanTitle = title.replace(/\s+/g, ' ').trim() || 'New Chat';
  db.prepare(
    `INSERT INTO coach_chat_sessions (id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?)`
  ).run(id, cleanTitle, nowIso, nowIso);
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
  db.prepare(
    'UPDATE coach_chat_sessions SET title = ?, updated_at = ?, archived_at = ? WHERE id = ?'
  ).run(nextTitle, nextUpdatedAt, nextArchivedAt, id);
  return getCoachChatSessionById(id);
}

export function deleteCoachChatSession(id: string): boolean {
  db.prepare('UPDATE run_notes SET session_id = NULL WHERE session_id = ?').run(id);
  db.prepare('DELETE FROM coach_chat_messages WHERE session_id = ?').run(id);
  const res = db.prepare('DELETE FROM coach_chat_sessions WHERE id = ?').run(id);
  return res.changes > 0;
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
      if (actions?.proposal?.workouts && Array.isArray(actions.proposal.workouts)) {
        actions.proposal.workouts = actions.proposal.workouts.map((w) => ({
          ...w,
          patch: normalizeStoredWorkoutPatch(w.patch as ProposedWorkoutPatch & LegacyWorkoutSections),
          ...(w.expectedPrevious
            ? {
                expectedPrevious: normalizeStoredWorkoutPatch(
                  w.expectedPrevious as ProposedWorkoutPatch & LegacyWorkoutSections
                ),
              }
            : {}),
        }));
      }
      const roadmap = actions?.proposal?.roadmap;
      if (roadmap && Array.isArray(roadmap.draft?.phases)) {
        const { milestones, guardrails, ...draft } = roadmap.draft as ProposedRoadmapDraft & {
          milestones?: unknown;
          guardrails?: unknown;
        };
        roadmap.draft = { ...draft, phases: normalizeStoredRoadmapPhases(draft.phases) };
      }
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
  db.prepare(
    `INSERT INTO coach_chat_messages (
      id, session_id, role, content, created_at, model_used, generator_mode, report_id, actions_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    message.id,
    message.sessionId ?? null,
    message.role,
    message.content,
    message.createdAt,
    message.modelUsed ?? null,
    message.generatorMode ?? null,
    message.reportId ?? null,
    message.actions ? JSON.stringify(message.actions) : null
  );
  if (message.sessionId) {
    db.prepare(
      'UPDATE coach_chat_sessions SET updated_at = ?, archived_at = NULL WHERE id = ?'
    ).run(message.createdAt, message.sessionId);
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
  const res = db
    .prepare('UPDATE coach_chat_messages SET actions_json = ? WHERE id = ?')
    .run(actions ? JSON.stringify(actions) : null, id);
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
  db.prepare('DELETE FROM auth_login_codes WHERE expires_at <= ? OR used_at IS NOT NULL').run(
    nowIso
  );
  db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(nowIso);
}

export function createAuthLoginCode(options?: {
  ttlMinutes?: number;
  label?: string;
}): { code: string; expiresAt: string; label: string } {
  const ttlMinutes = Math.max(1, Math.min(24 * 60, Math.round(options?.ttlMinutes ?? 15)));
  const label = (options?.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + ttlMinutes * 60_000).toISOString();
  const code = crypto.randomBytes(24).toString('base64url');
  const codeHash = sha256Hex(code);

  // Clean out expired codes opportunistically
  db.prepare('DELETE FROM auth_login_codes WHERE expires_at <= ?').run(createdAt);

  db.prepare(
    `INSERT INTO auth_login_codes (code_hash, label, created_at, expires_at, used_at)
     VALUES (?, ?, ?, ?, NULL)`
  ).run(codeHash, label, createdAt, expiresAt);

  return { code, expiresAt, label };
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

export function toPushSubscriptionSummary(sub: StoredPushSubscription): PushSubscriptionSummary {
  return {
    id: sub.id,
    endpoint: sub.endpoint,
    endpointHost: getEndpointHost(sub.endpoint),
    label: sub.label,
    createdAt: sub.createdAt,
    updatedAt: sub.updatedAt,
    ...(sub.lastSentAt ? { lastSentAt: sub.lastSentAt } : {}),
    ...(sub.lastError ? { lastError: sub.lastError } : {}),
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

export function listPushSubscriptionSummaries(): PushSubscriptionSummary[] {
  return listPushSubscriptions().map(toPushSubscriptionSummary);
}

export function getPushSubscriptionByEndpoint(endpoint: string): StoredPushSubscription | null {
  const row = db
    .prepare('SELECT * FROM push_subscriptions WHERE endpoint = ?')
    .get(endpoint) as unknown as PushSubscriptionRow | undefined;
  return row ? rowToStoredPushSubscription(row) : null;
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

/**
 * Permanently deletes all user training data (synced runs & corrections, weekly plans & reviews,
 * roadmaps & assessments, coach notes/memories, chat sessions & messages, races,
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

    db.prepare('DELETE FROM vdot_history').run();
    db.prepare('DELETE FROM kv_store WHERE key IN (?, ?)').run(
      'live_runs_cache',
      'coach_context_updated_at'
    );
    // Clean up any legacy scheduled_assessment:* keys from older versions
    db.prepare("DELETE FROM kv_store WHERE key LIKE 'scheduled_assessment:%'").run();
    // Reset workout reminder dedup markers so fresh plans can notify again
    db.prepare("DELETE FROM kv_store WHERE key LIKE 'push_workout_sent:%'").run();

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
    };
  });
}
