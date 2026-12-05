import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiProviderMode,
  AppSettings,
  AthleteProfile,
  CoachChatActions,
  CoachChatMessage,
  CoachChatSession,
  CoachMemory,
  CoachMemoryCategory,
  DataSourceMode,
  GeneratorMode,
  LiveRunsSyncState,
  RaceEvent,
  ScheduleConfig,
  SchedulerLogEntry,
  ThemeColorId,
  WeeklyReportRecord,
  WeeklyReviewAnalysis,
} from '../shared/types.js';
import { normalizeStrengthAddon } from '../shared/workoutUtils.js';
import { isAgyCliInstalled, resolveAgyCliPath } from './services/agyCli.js';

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
    updated_at TEXT NOT NULL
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
`);

// Migrate existing coach_chat_messages table to support sessions cleanly
function migrateCoachChatSessions(): void {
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
  initialLookbackDays: 21, // 3 weeks when there are no previous reviews
};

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

export function getScheduleConfig(): ScheduleConfig {
  const raw = { ...DEFAULT_SCHEDULE, ...(getKv<Partial<ScheduleConfig>>('schedule_config') ?? {}) };
  return {
    ...raw,
    lookbackDays: normalizePositiveInt(raw.lookbackDays, DEFAULT_SCHEDULE.lookbackDays, 1, 90),
    initialLookbackDays: normalizePositiveInt(
      raw.initialLookbackDays,
      DEFAULT_SCHEDULE.initialLookbackDays,
      1,
      180
    ),
  };
}

export function saveScheduleConfig(patch: Partial<ScheduleConfig>): ScheduleConfig {
  const merged = { ...getScheduleConfig(), ...patch };
  const next: ScheduleConfig = {
    ...merged,
    lookbackDays: normalizePositiveInt(merged.lookbackDays, DEFAULT_SCHEDULE.lookbackDays, 1, 90),
    initialLookbackDays: normalizePositiveInt(
      merged.initialLookbackDays,
      DEFAULT_SCHEDULE.initialLookbackDays,
      1,
      180
    ),
  };
  setKv('schedule_config', next);
  return next;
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

export const SUPPORTED_AI_PROVIDERS: readonly AiProviderMode[] = ['antigravity_cli'];

export function getAiProvider(): AiProviderMode {
  const stored = getKv<string>('ai_provider');
  if (stored && (SUPPORTED_AI_PROVIDERS as readonly string[]).includes(stored)) {
    return stored as AiProviderMode;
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

export function getAppSettings(): AppSettings {
  const stravaClient = getEffectiveStravaClient();
  const stravaTokens = getStravaTokens();
  const agyCliPath = getAgyCliPath();

  return {
    dataSource: getDataSource(),
    aiProvider: getAiProvider(),
    themeColor: getThemeColor(),
    agyModel: getAgyModel(),
    agyChatModel: getAgyChatModel(),
    agyCliPath,
    agyCliAvailable: isAgyCliInstalled(agyCliPath),
    stravaConnected: Boolean(stravaTokens?.refreshToken),
    stravaAthleteName: stravaTokens?.athleteName ?? null,
    stravaClientIdConfigured: Boolean(stravaClient.clientId && stravaClient.clientSecret),
    stravaTokenExpiresAt: stravaTokens?.expiresAt ?? null,
    athlete: getAthleteProfile(),
    schedule: getScheduleConfig(),
  };
}

interface ReportRow {
  id: string;
  created_at: string;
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
}

function rowToReport(row: ReportRow): WeeklyReportRecord {
  const analysis = JSON.parse(row.analysis_json) as WeeklyReviewAnalysis;
  if (Array.isArray(analysis.plan)) {
    analysis.plan = analysis.plan.map((workout) => ({
      ...workout,
      strengthAddon: normalizeStrengthAddon(workout.strengthAddon),
    }));
  }
  return {
    id: row.id,
    createdAt: row.created_at,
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
  };
}

export function saveWeeklyReport(report: WeeklyReportRecord): void {
  db.prepare(
    `INSERT INTO weekly_reports (
      id, created_at, week_start_date, week_end_date, plan_start_date, plan_end_date,
      data_source, generator_mode, model_used, trigger_type,
      runs_count, total_distance_km, total_moving_seconds, total_elevation_meters, avg_heartrate,
      runs_snapshot_json, analysis_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      analysis_json = excluded.analysis_json,
      runs_snapshot_json = excluded.runs_snapshot_json`
  ).run(
    report.id,
    report.createdAt,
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
    JSON.stringify(report.analysis)
  );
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
  return rows.map(rowToReport);
}

export function getWeeklyReportById(id: string): WeeklyReportRecord | null {
  const row = db
    .prepare('SELECT * FROM weekly_reports WHERE id = ?')
    .get(id) as unknown as ReportRow | undefined;
  return row ? rowToReport(row) : null;
}

export function updateWorkoutCompletion(
  reportId: string,
  workoutId: string,
  completed: boolean,
  athleteNotes?: string
): WeeklyReportRecord | null {
  const report = getWeeklyReportById(reportId);
  if (!report) return null;
  const updatedPlan = report.analysis.plan.map((item) =>
    item.id === workoutId
      ? {
          ...item,
          completed,
          athleteNotes: athleteNotes !== undefined ? athleteNotes : item.athleteNotes,
        }
      : item
  );
  report.analysis = { ...report.analysis, plan: updatedPlan };
  saveWeeklyReport(report);
  return report;
}

export function deleteWeeklyReport(id: string): boolean {
  const res = db.prepare('DELETE FROM weekly_reports WHERE id = ?').run(id);
  return res.changes > 0;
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
  return memory;
}

export function deleteCoachMemory(id: string): boolean {
  const res = db.prepare('DELETE FROM coach_memories WHERE id = ?').run(id);
  return res.changes > 0;
}

// Coach Chat Sessions & Messages
interface CoachChatSessionRow {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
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
  patch: { title?: string; updatedAt?: string }
): CoachChatSession | null {
  const existing = getCoachChatSessionById(id);
  if (!existing) return null;
  const nextTitle =
    patch.title !== undefined
      ? patch.title.replace(/\s+/g, ' ').trim() || existing.title
      : existing.title;
  const nextUpdatedAt = patch.updatedAt ?? new Date().toISOString();
  db.prepare('UPDATE coach_chat_sessions SET title = ?, updated_at = ? WHERE id = ?').run(
    nextTitle,
    nextUpdatedAt,
    id
  );
  return getCoachChatSessionById(id);
}

export function deleteCoachChatSession(id: string): boolean {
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
      actions = JSON.parse(row.actions_json);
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
    db.prepare('UPDATE coach_chat_sessions SET updated_at = ? WHERE id = ?').run(
      message.createdAt,
      message.sessionId
    );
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

export function clearCoachChatMessages(sessionId?: string): void {
  if (sessionId) {
    db.prepare('DELETE FROM coach_chat_messages WHERE session_id = ?').run(sessionId);
    db.prepare('UPDATE coach_chat_sessions SET updated_at = ? WHERE id = ?').run(
      new Date().toISOString(),
      sessionId
    );
    return;
  }
  db.prepare('DELETE FROM coach_chat_messages').run();
  db.prepare('DELETE FROM coach_chat_sessions').run();
}
