import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiProviderMode,
  CoachMemory,
  CoachMemoryCategory,
  DataSourceMode,
  RaceEvent,
  ThemeColorId,
  WeeklyReportRecord,
} from '../shared/types.js';
import {
  clearCoachChatMessages,
  closeDb,
  createCoachChatSession,
  deleteCoachChatSession,
  deleteCoachMemory,
  deleteRace,
  deleteWeeklyReport,
  getAgyCliPath,
  getAppSettings,
  getCoachChatSessionById,
  getCoachMemoryById,
  getDataSource,
  getRaceById,
  getWeeklyReportById,
  listCoachChatMessages,
  listCoachChatSessions,
  listCoachMemories,
  listRaces,
  listWeeklyReports,
  saveAgyChatModel,
  saveAgyCliPath,
  saveAgyModel,
  saveAiProvider,
  saveAthleteProfile,
  saveCoachMemory,
  saveDataSource,
  saveLiveRunsCache,
  saveRace,
  saveScheduleConfig,
  saveSecrets,
  saveStravaTokens,
  saveThemeColor,
  SUPPORTED_AI_PROVIDERS,
  updateCoachChatSession,
  updateWorkoutCompletion,
} from './db.js';
import { normalizeStrengthAddon } from '../shared/workoutUtils.js';
import { listAgyModels } from './services/agyCli.js';
import {
  applyCoachChatProposal,
  discardCoachChatProposal,
  runCoachChatTurn,
} from './services/coachChat.js';
import {
  buildStravaAuthUrl,
  exchangeStravaCode,
  testStravaConnection,
} from './services/strava.js';
import { syncLiveRuns } from './services/reviewEngine.js';
import {
  getSchedulerStatus,
  refreshWeeklyScheduler,
  runManualOrWebhookReview,
  stopWeeklyScheduler,
} from './services/scheduler.js';

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';
const isProduction = process.env.NODE_ENV === 'production';
const DEFAULT_APP_URL = process.env.APP_URL || (isProduction ? `http://localhost:${PORT}` : 'http://localhost:5173');
const DEFAULT_API_URL = process.env.API_URL || `http://localhost:${PORT}`;

function getRequestOrigin(req: express.Request): string {
  const host = req.get('host');
  if (host) {
    return `${req.protocol}://${host}`;
  }
  return DEFAULT_API_URL;
}

const app = express();
app.set('trust proxy', true);
app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

// App settings (never returns raw API keys)
app.get('/api/settings', (_req, res) => {
  res.json(getAppSettings());
});

app.put('/api/settings', (req, res) => {
  try {
    const body = req.body ?? {};
    if (body.dataSource && ['demo', 'strava_api'].includes(body.dataSource)) {
      if (body.dataSource !== getDataSource()) {
        saveLiveRunsCache(null);
      }
      saveDataSource(body.dataSource as DataSourceMode);
    }
    if (
      typeof body.aiProvider === 'string' &&
      (SUPPORTED_AI_PROVIDERS as readonly string[]).includes(body.aiProvider)
    ) {
      saveAiProvider(body.aiProvider as AiProviderMode);
    }
    if (
      body.themeColor &&
      ['tangerine', 'cobalt', 'matcha', 'berry', 'grape', 'slate'].includes(body.themeColor)
    ) {
      saveThemeColor(body.themeColor as ThemeColorId);
    }
    if (typeof body.agyModel === 'string' && body.agyModel.trim()) {
      saveAgyModel(body.agyModel.trim());
    }
    if (typeof body.agyChatModel === 'string' && body.agyChatModel.trim()) {
      saveAgyChatModel(body.agyChatModel.trim());
    }
    if (typeof body.agyCliPath === 'string' && body.agyCliPath.trim()) {
      saveAgyCliPath(body.agyCliPath.trim());
    }
    if (body.athlete && typeof body.athlete === 'object') {
      saveAthleteProfile(body.athlete);
    }
    if (body.schedule && typeof body.schedule === 'object') {
      saveScheduleConfig(body.schedule);
      refreshWeeklyScheduler();
    }
    if (body.secrets && typeof body.secrets === 'object') {
      saveSecrets(body.secrets);
      if (typeof body.secrets.stravaRefreshToken === 'string' && body.secrets.stravaRefreshToken.trim()) {
        saveStravaTokens({
          accessToken: '',
          refreshToken: body.secrets.stravaRefreshToken.trim(),
          expiresAt: 0,
          athleteName: 'Personal Strava',
          athleteId: null,
          scope: 'read,activity:read_all',
        });
      }
    }
    res.json({
      settings: getAppSettings(),
      scheduler: getSchedulerStatus(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Strava OAuth
app.get('/api/strava/auth-url', (req, res) => {
  try {
    const callbackUrl = `${process.env.API_URL || getRequestOrigin(req)}/api/strava/callback`;
    const url = buildStravaAuthUrl(callbackUrl);
    res.json({ url, callbackUrl });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/strava/callback', async (req, res) => {
  const code = typeof req.query.code === 'string' ? req.query.code : null;
  const error = typeof req.query.error === 'string' ? req.query.error : null;
  const redirectBase =
    process.env.APP_URL ||
    (fs.existsSync(path.resolve(process.cwd(), 'dist/client/index.html'))
      ? getRequestOrigin(req)
      : DEFAULT_APP_URL);

  if (error || !code) {
    res.redirect(`${redirectBase}/?strava=error&reason=${encodeURIComponent(error || 'missing_code')}`);
    return;
  }

  try {
    const record = await exchangeStravaCode(code);
    saveDataSource('strava_api');
    saveLiveRunsCache(null);
    console.log(`[strava] OAuth connected cleanly for ${record.athleteName || 'athlete'}`);
    res.redirect(`${redirectBase}/?strava=connected`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[strava] OAuth callback failed:', msg);
    res.redirect(`${redirectBase}/?strava=error&reason=${encodeURIComponent(msg)}`);
  }
});

app.post('/api/strava/test', async (_req, res) => {
  try {
    const result = await testStravaConnection();
    res.json({ ok: true, ...result, settings: getAppSettings() });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

app.post('/api/strava/disconnect', (_req, res) => {
  saveStravaTokens(null);
  if (getDataSource() === 'strava_api') {
    saveDataSource('demo');
  }
  res.json({ settings: getAppSettings() });
});

// List available Antigravity CLI models from Google AI Pro account
app.get('/api/agy/models', async (_req, res) => {
  const result = await listAgyModels(getAgyCliPath());
  res.json(result);
});

// Live Strava sync with 15-minute cache (or force=true for on-demand refresh)
app.get('/api/runs/live', async (req, res) => {
  try {
    const force = req.query.force === 'true' || req.query.force === '1';
    const lookbackDaysOverride = req.query.days ? Number(req.query.days) : undefined;
    const state = await syncLiveRuns({ force, lookbackDaysOverride });
    res.json(state);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Race Calendar CRUD
app.get('/api/races', (_req, res) => {
  res.json({ races: listRaces() });
});

app.post('/api/races', (req, res) => {
  const body = req.body ?? {};
  const date = typeof body.date === 'string' ? body.date.trim() : '';
  const distance = typeof body.distance === 'string' ? body.distance.trim() : '';
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.status(400).json({ error: 'Valid race date (YYYY-MM-DD) is required.' });
    return;
  }
  if (!distance) {
    res.status(400).json({ error: 'Race distance is required.' });
    return;
  }

  const race: RaceEvent = {
    id: crypto.randomUUID(),
    name: (typeof body.name === 'string' && body.name.trim()) || distance,
    date,
    distance,
    goalTime: typeof body.goalTime === 'string' ? body.goalTime.trim() || undefined : undefined,
    notes: typeof body.notes === 'string' ? body.notes.trim() || undefined : undefined,
    createdAt: new Date().toISOString(),
  };
  saveRace(race);
  res.status(201).json({ race, races: listRaces() });
});

app.put('/api/races/:id', (req, res) => {
  const existing = getRaceById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Race not found' });
    return;
  }
  const body = req.body ?? {};
  const date = typeof body.date === 'string' ? body.date.trim() : existing.date;
  const distance = typeof body.distance === 'string' ? body.distance.trim() : existing.distance;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.status(400).json({ error: 'Valid race date (YYYY-MM-DD) is required.' });
    return;
  }
  if (!distance) {
    res.status(400).json({ error: 'Race distance is required.' });
    return;
  }

  const updated: RaceEvent = {
    ...existing,
    name: (typeof body.name === 'string' && body.name.trim()) || distance,
    date,
    distance,
    goalTime:
      body.goalTime !== undefined
        ? String(body.goalTime).trim() || undefined
        : existing.goalTime,
    notes: body.notes !== undefined ? String(body.notes).trim() || undefined : existing.notes,
  };
  saveRace(updated);
  res.json({ race: updated, races: listRaces() });
});

app.delete('/api/races/:id', (req, res) => {
  const deleted = deleteRace(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Race not found' });
    return;
  }
  res.json({ ok: true, races: listRaces() });
});

// Reports & Coaching Plans
app.get('/api/reports', (_req, res) => {
  res.json({ reports: listWeeklyReports(30) });
});

app.get('/api/reports/:id', (req, res) => {
  const report = getWeeklyReportById(req.params.id);
  if (!report) {
    res.status(404).json({ error: 'Report not found' });
    return;
  }
  res.json({ report });
});

app.delete('/api/reports/:id', (req, res) => {
  const deleted = deleteWeeklyReport(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Report not found' });
    return;
  }
  res.json({ ok: true });
});

// Trigger a weekly review now
app.post('/api/reviews/generate', async (req, res) => {
  try {
    const allowDemoFallback = req.body?.allowDemoFallback !== false;
    const lookbackDaysOverride =
      typeof req.body?.lookbackDays === 'number' ? req.body.lookbackDays : undefined;
    const report = await runManualOrWebhookReview('manual', {
      allowDemoFallback,
      lookbackDaysOverride,
    });
    res.json({ report, scheduler: getSchedulerStatus() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// External cron webhook (optional CRON_SECRET bearer token)
app.post('/api/cron/weekly-review', async (req, res) => {
  const expectedSecret = process.env.CRON_SECRET;
  if (expectedSecret) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (token !== expectedSecret) {
      res.status(401).json({ error: 'Unauthorized cron webhook token' });
      return;
    }
  }

  try {
    const report = await runManualOrWebhookReview('webhook', { allowDemoFallback: false });
    res.json({ ok: true, reportId: report.id, createdAt: report.createdAt });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Toggle workout completion / notes
app.patch('/api/reports/:reportId/workouts/:workoutId', (req, res) => {
  const { reportId, workoutId } = req.params;
  const completed = Boolean(req.body?.completed);
  const athleteNotes =
    typeof req.body?.athleteNotes === 'string' ? req.body.athleteNotes : undefined;
  const updated = updateWorkoutCompletion(reportId, workoutId, completed, athleteNotes);
  if (!updated) {
    res.status(404).json({ error: 'Report or workout not found' });
    return;
  }
  res.json({ report: updated });
});

// Export training plan as iCalendar (.ics)
function buildIcsForReport(report: WeeklyReportRecord): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SlopMiles//Unserious AI Running Coach//EN',
    'CALSCALE:GREGORIAN',
  ];

  for (const w of report.analysis.plan) {
    const dateCompact = w.date.replace(/-/g, '');
    const nextDay = new Date(`${w.date}T00:00:00Z`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const nextCompact = nextDay.toISOString().slice(0, 10).replace(/-/g, '');
    const desc = [
      `Type: ${w.workoutType.toUpperCase()}`,
      w.targetDurationMinutes > 0
        ? `Duration: ${w.targetDurationMinutes} min${w.targetDistanceKm > 0 ? ` (~${(w.targetDistanceKm / 1.609344).toFixed(1)} mi)` : ''}`
        : 'Rest Day',
      `Target Pace / Effort: ${w.targetPaceDescription}`,
      `HR / Zone: ${w.targetHrZone}`,
      `Warmup: ${w.warmup}`,
      `Main Set: ${w.mainSet}`,
      `Cooldown: ${w.cooldown}`,
      normalizeStrengthAddon(w.strengthAddon)
        ? `Strength / Stability: ${normalizeStrengthAddon(w.strengthAddon)}`
        : '',
      `Coach Rationale: ${w.rationale}`,
    ]
      .filter(Boolean)
      .join('\n')
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,');

    lines.push(
      'BEGIN:VEVENT',
      `UID:${w.id}@slopmiles.local`,
      `DTSTART;VALUE=DATE:${dateCompact}`,
      `DTEND;VALUE=DATE:${nextCompact}`,
      `SUMMARY:${w.title.replace(/,/g, '\\,')}`,
      `DESCRIPTION:${desc}`,
      'END:VEVENT'
    );
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

app.get('/api/reports/:id/export.ics', (req, res) => {
  const report = getWeeklyReportById(req.params.id);
  if (!report) {
    res.status(404).send('Report not found');
    return;
  }
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="slopmiles-plan-${report.planStartDate}.ics"`
  );
  res.send(buildIcsForReport(report));
});

// Coach Chat & Memories
const VALID_MEMORY_CATEGORIES: CoachMemoryCategory[] = [
  'injury',
  'schedule',
  'preference',
  'goal',
  'general',
];

app.get('/api/coach/chat', (req, res) => {
  const sessions = listCoachChatSessions();
  const requestedId =
    typeof req.query.sessionId === 'string' && req.query.sessionId.trim()
      ? req.query.sessionId.trim()
      : null;
  const activeSession =
    (requestedId ? sessions.find((s) => s.id === requestedId) : null) ?? sessions[0] ?? null;

  res.json({
    sessions,
    activeSessionId: activeSession?.id ?? null,
    messages: activeSession ? listCoachChatMessages(activeSession.id) : [],
    memories: listCoachMemories(),
    races: listRaces(),
  });
});

app.post('/api/coach/sessions', (req, res) => {
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : undefined;
  const session = createCoachChatSession(title);
  res.status(201).json({ session, sessions: listCoachChatSessions() });
});

app.patch('/api/coach/sessions/:id', (req, res) => {
  const existing = getCoachChatSessionById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Chat session not found' });
    return;
  }
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  if (!title) {
    res.status(400).json({ error: 'Session title is required.' });
    return;
  }
  const session = updateCoachChatSession(existing.id, { title, updatedAt: existing.updatedAt });
  res.json({ session, sessions: listCoachChatSessions() });
});

app.delete('/api/coach/sessions/:id', (req, res) => {
  const deleted = deleteCoachChatSession(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Chat session not found' });
    return;
  }
  res.json({ ok: true, sessions: listCoachChatSessions() });
});

app.post('/api/coach/chat', async (req, res) => {
  try {
    const body = req.body ?? {};
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      res.status(400).json({ error: 'Message is required.' });
      return;
    }
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : undefined;
    const reportId =
      typeof body.reportId === 'string' && body.reportId.trim() ? body.reportId.trim() : undefined;
    const allowDemoFallback = body.allowDemoFallback !== false;

    const result = await runCoachChatTurn({
      message,
      sessionId,
      reportId,
      allowDemoFallback,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/coach/chat/messages/:id/apply', (req, res) => {
  try {
    const result = applyCoachChatProposal(req.params.id);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/coach/chat/messages/:id/discard', (req, res) => {
  try {
    const result = discardCoachChatProposal(req.params.id);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/coach/chat', (req, res) => {
  const sessionId =
    typeof req.query.sessionId === 'string' && req.query.sessionId.trim()
      ? req.query.sessionId.trim()
      : undefined;
  clearCoachChatMessages(sessionId);
  res.json({ ok: true, sessions: listCoachChatSessions() });
});

app.get('/api/coach/memories', (_req, res) => {
  res.json({ memories: listCoachMemories() });
});

app.post('/api/coach/memories', (req, res) => {
  const body = req.body ?? {};
  const content = typeof body.content === 'string' ? body.content.trim() : '';
  if (!content) {
    res.status(400).json({ error: 'Memory note content is required.' });
    return;
  }
  const category: CoachMemoryCategory = VALID_MEMORY_CATEGORIES.includes(body.category)
    ? body.category
    : 'general';
  const nowIso = new Date().toISOString();
  const memory: CoachMemory = {
    id: crypto.randomUUID(),
    content,
    category,
    source: 'manual',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  saveCoachMemory(memory);
  res.status(201).json({ memory, memories: listCoachMemories() });
});

app.put('/api/coach/memories/:id', (req, res) => {
  const existing = getCoachMemoryById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Memory not found' });
    return;
  }
  const body = req.body ?? {};
  const content =
    typeof body.content === 'string' ? body.content.trim() : existing.content;
  if (!content) {
    res.status(400).json({ error: 'Memory note content is required.' });
    return;
  }
  const category: CoachMemoryCategory = VALID_MEMORY_CATEGORIES.includes(body.category)
    ? body.category
    : existing.category;

  const updated: CoachMemory = {
    ...existing,
    content,
    category,
    updatedAt: new Date().toISOString(),
  };
  saveCoachMemory(updated);
  res.json({ memory: updated, memories: listCoachMemories() });
});

app.delete('/api/coach/memories/:id', (req, res) => {
  const deleted = deleteCoachMemory(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Memory not found' });
    return;
  }
  res.json({ ok: true, memories: listCoachMemories() });
});

// Scheduler status
app.get('/api/scheduler/status', (_req, res) => {
  res.json(getSchedulerStatus());
});

// Serve built frontend in production
app.get('/favicon.ico', (_req, res) => {
  res.status(204).end();
});

const clientDist = path.resolve(process.cwd(), 'dist/client');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// Start cron scheduler & HTTP server
refreshWeeklyScheduler();

const server = app.listen(PORT, HOST, () => {
  console.log(`[api] SlopMiles server listening on http://${HOST}:${PORT}`);
});

let shuttingDown = false;
function gracefulShutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[api] Received ${signal}, shutting down cleanly...`);
  stopWeeklyScheduler();
  server.close(() => {
    closeDb();
    console.log('[api] Clean shutdown complete.');
    process.exit(0);
  });
  setTimeout(() => {
    closeDb();
    process.exit(1);
  }, 5000).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
