import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiProviderMode,
  AuthSessionSummary,
  AuthTokenResponse,
  CoachChatTurnResponse,
  CoachMemoriesResponse,
  CoachMemory,
  CoachMemoryCategory,
  DataSourceMode,
  MobilePairingCodeResponse,
  MobilePairingStatusResponse,
  RaceEvent,
  RunNote,
  ServerMetaResponse,
  ThemeColorId,
  ThemeMode,
  WeeklyReportRecord,
  SavedWorkoutsResponse,
} from '../shared/types.js';
import {
  closeDb,
  consumeAuthLoginCode,
  createAuthLoginCode,
  deleteAllAppleHealthData,
  getAppleHealthStatus,
  getGarminStatus,
  saveAppleHealthUploader,
  getAuthLoginCodeStatusById,
  createCoachChatSession,
  deleteAllUserData,
  deleteAssessment,
  deleteAuthSessionById,
  deleteAuthSessionByToken,
  deleteCoachChatSession,
  deleteCoachMemory,
  deleteApnsDeviceById,
  deleteApnsDeviceByToken,
  deletePushSubscriptionByEndpoint,
  deletePushSubscriptionById,
  deleteRace,
  deleteRoadmap,
  deleteRunCorrection,
  deleteRunNote,
  deleteShoe,
  deleteWeeklyReport,
  getAgyCliPath,
  getAppSettings,
  getAssessmentById,
  getAthleteProfile,
  getCoachChatSessionById,
  getCoachMemoryById,
  getCodexCliPath,
  getDataSource,
  getDefaultWorkoutTimes,
  getLiveRunsCache,
  getPiCliPath,
  getClaudeCliPath,
  saveClaudeModel,
  saveClaudeChatModel,
  saveClaudeEffort,
  saveClaudeChatEffort,
  saveClaudeSummaryModel,
  saveClaudeSummaryEffort,
  saveClaudeCliPath,
  getPushNotificationConfig,
  getRaceById,
  getRoadmapById,
  getRunCorrectionByRunId,
  getRunNoteById,
  getScheduleConfig,
  getShoeById,
  getShoeImageMeta,
  getSyncedRunById,
  getThemeColor,
  getThemeMode,
  getWeeklyReportById,
  saveFollowUpAnswers,
  listAssessments,
  listAuthSessions,
  listCoachChatMessages,
  listCoachChatSessions,
  listCoachMemories,
  listRetiredCoachMemories,
  restoreCoachMemory,
  listPushSubscriptionSummaries,
  listRaces,
  listRoadmaps,
  listRunCorrections,
  listRunNotes,
  listShoesWithStats,
  reorderShoes,
  listSyncedRuns,
  ASSESSMENT_LIST_LIMIT,
  REPORT_LIST_LIMIT,
  listUnread,
  listWeeklyReports,
  markRead,
  markInterruptedCoachRuns,
  purgeExpiredAuthRecords,
  revokeAuthLoginCodeById,
  revokeOtherAuthSessions,
  saveAgyChatModel,
  saveAgyChatReasoningEffort,
  saveAgyCliPath,
  saveAgyModel,
  saveAgyReasoningEffort,
  saveAiProvider,
  saveAthleteProfile,
  saveOnboardingCompleted,
  saveCoachMemory,
  saveCurrentVdot,
  getCurrentVdot,
  listVdotHistory,
  saveCodexChatModel,
  saveAgySummaryModel,
  saveAgySummaryReasoningEffort,
  saveCodexSummaryModel,
  saveCodexSummaryReasoningEffort,
  savePiSummaryModel,
  savePiSummaryThinkingLevel,
  saveCodexChatReasoningEffort,
  saveCodexCliPath,
  saveCodexModel,
  saveCodexReasoningEffort,
  saveDataSource,
  saveDefaultWorkoutTimes,
  saveLiveRunsCache,
  savePiChatModel,
  savePiChatThinkingLevel,
  savePiCliPath,
  savePiModel,
  savePiThinkingLevel,
  savePushNotificationConfig,
  saveRace,
  listCourses,
  getCourseById,
  saveCourse,
  deleteCourse,
  deleteSavedWorkout,
  listSavedWorkouts,
  saveSavedWorkout,
  saveRunCorrection,
  saveRunNote,
  saveScheduleConfig,
  saveShoe,
  saveThemeColor,
  saveThemeMode,
  setRunShoe,
  setShoeImageMeta,
  SUPPORTED_AI_PROVIDERS,
  setCoachChatSessionUnread,
  updateCoachChatSession,
  updateWorkoutCompletion,
  upsertApnsDevice,
  upsertPushSubscription,
} from './db.js';
import { resolveDefaultChatSession } from '../shared/chatSessions.js';
import { API_VERSION, MIN_SUPPORTED_API_VERSION } from '../shared/apiVersion.js';
import { isDataSourceMode } from '../shared/dataSources.js';
import {
  buildManualRunCorrection,
  getBaseRunValues,
  stripRunCorrection,
} from '../shared/runCorrections.js';
import {
  buildMobilePairingUri,
  isLoopbackServerUrl,
  normalizeServerBaseUrl,
} from '../shared/pairing.js';
import {
  AppleHealthValidationError,
  ingestAppleHealthSync,
  parseAppleHealthSyncRequest,
  AppleHealthOtherDeviceError,
  otherHealthUploader,
  listAdHocStrength,
} from './services/appleHealth.js';
import {
  GarminApiError,
  GarminAuthError,
  GarminRateLimitError,
} from './services/garminClient.js';
import {
  cancelGarminSync,
  connectGarmin,
  deleteGarminLocalData,
  disconnectGarmin,
  syncGarminInbound,
} from './services/garminSync.js';
import {
  buildWebAppManifest,
  getPwaIconFileName,
  isThemeColorId,
  type PwaIconVariant,
} from '../shared/pwaIcons.js';
import { buildIcsForReport } from './services/icsExport.js';
import { splitLegacyAgyModelId } from './services/agyCli.js';
import {
  getHarnessesStatus,
  isSupportedHarnessProvider,
  startHarnessJob,
  uninstallManagedHarness,
} from './services/harnessManager.js';
import { listProviderModels, startModelRefresh, stopModelRefresh } from './services/modelRefresh.js';
import {
  checkAuthRateLimit,
  clearSessionCookie,
  clearSessionRefreshTracker,
  describeUserAgent,
  getAuthenticatedSession,
  getBearerToken,
  getSessionCredential,
  isAllowedMutationOrigin,
  isAuthDisabled,
  isBearerAuthenticatedRequest,
  isSecureRequest,
  normalizeDeviceName,
  resolveMobilePairingServerUrl,
  resolveTrustProxySetting,
  safeSecretEqual,
  SESSION_TTL_DAYS,
  setSessionCookie,
} from './services/auth.js';
import {
  applyCoachChatProposal,
  discardCoachChatProposal,
  runCoachChatTurn,
} from './services/coachChat.js';
import {
  beginChatTurn,
  type ChatTurn,
  endChatTurn,
  getChatTurn,
  isValidChatTurnId,
} from './services/chatTurns.js';
import { cleanupStaleWorkspaces, isValidIsoDate } from './services/coachWorkspace.js';
import {
  DEMO_UNAVAILABLE_IN_PRODUCTION_MESSAGE,
  isDemoDataAvailable,
} from './services/demoData.js';
import { getLocalDateIso } from './services/weeklyCoach.js';
import { parseFinishTime } from '../shared/races.js';
import { parseCourseFields } from '../shared/courses.js';
import { isHealthDataSource } from '../shared/dataSources.js';
import { adHocPlannedWorkout, MAX_SAVED_WORKOUTS, parseWorkoutTemplate } from '../shared/workoutTemplates.js';
import { parseVdotDraft } from '../shared/vdot.js';
import { buildFitness } from './services/fitness.js';
import {
  getLiveRunsWithCorrections,
  syncLiveRuns,
  syncMatchedRunsToReports,
} from './services/reviewEngine.js';
import {
  getSchedulerStatus,
  maybeTriggerAutoAmendmentForPreviousWeek,
  refreshGarminSyncScheduler,
  refreshWeeklyScheduler,
  refreshWorkoutReminderScheduler,
  resetSchedulerRunState,
  runManualOrWebhookReview,
  startFollowUpAnswersAmendment,
  stopWeeklyScheduler,
} from './services/scheduler.js';
import { scoreWorkoutEffort } from './services/runDecisions.js';
import type { WorkoutEffortResponse } from '../shared/workoutEffort.js';
import { compareWorkout } from './services/workoutComparison.js';
import type { WorkoutComparisonResponse } from '../shared/workoutComparison.js';
import {
  describePushDeviceLabel,
  sendTestPushNotification,
} from './services/pushNotifications.js';
import {
  closeApnsConnections,
  getApnsStatus,
  normalizeApnsBundleId,
  normalizeApnsDeviceToken,
  normalizeApnsEnvironment,
} from './services/apns.js';
import { CoachRunStoppedError, killAllCliProcesses } from './services/cliRuntime.js';
import {
  getOrCreateVapidKeys,
  validatePushSubscriptionInput,
} from './services/webPush.js';
import {
  MAX_SHOE_IMAGE_BYTES,
  parseShoeImageDataUrl,
  resolveShoeImagePath,
  saveShoeImageBuffer,
} from './services/shoeImages.js';
import {
  cancelShoeCuration,
  clearShoeCurationQueue,
  queueShoeCuration,
  startShoeCuration,
  stopShoeCuration,
} from './services/shoeCuration.js';

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';

interface AuthenticatedRequest extends express.Request {
  authSession?: AuthSessionSummary | null;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', resolveTrustProxySetting());
const APPLE_HEALTH_SYNC_PATH = '/api/apple-health/sync';
const SHOE_IMAGE_PATH_RE = /^\/api\/shoes\/[^/]+\/image$/;
const SHOE_UPSERT_PATH_RE = /^\/api\/shoes(?:\/[^/]+)?$/;
const defaultJsonParser = express.json({ limit: '2mb' });
const shoeJsonParser = express.json({ limit: '7mb' });
// Apple Health uploads and shoe (image) uploads parse their own larger bodies after authentication.
app.use((req, res, next) => {
  if (
    req.path === APPLE_HEALTH_SYNC_PATH ||
    SHOE_IMAGE_PATH_RE.test(req.path) ||
    ((req.method === 'POST' || req.method === 'PUT') && SHOE_UPSERT_PATH_RE.test(req.path))
  ) {
    next();
    return;
  }
  defaultJsonParser(req, res, next);
});

const clientDist = path.resolve(process.cwd(), 'dist/client');
const clientIndexPath = path.join(clientDist, 'index.html');

function computeInlineScriptHashes(htmlPath: string): string[] {
  try {
    if (!fs.existsSync(htmlPath)) return [];
    const html = fs.readFileSync(htmlPath, 'utf8');
    const hashes: string[] = [];
    const re = /<script(?![^>]*\bsrc\b)[^>]*>([\s\S]*?)<\/script>/gi;
    let match: RegExpExecArray | null;
    while ((match = re.exec(html)) !== null) {
      const body = match[1];
      if (!body) continue;
      const digest = crypto.createHash('sha256').update(body, 'utf8').digest('base64');
      hashes.push(`'sha256-${digest}'`);
    }
    return hashes;
  } catch {
    return [];
  }
}

const inlineScriptHashes = computeInlineScriptHashes(clientIndexPath);
const cspHeader = [
  "default-src 'self'",
  `script-src 'self'${inlineScriptHashes.length ? ` ${inlineScriptHashes.join(' ')}` : ''}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  // The service worker (served with this policy) fetches and caches Google Fonts itself.
  "connect-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', cspHeader);
  if (isSecureRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Health check (always public for Docker HEALTHCHECK)
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

// Public handshake for native clients: confirms this is a SlopMiles server and which API
// contract it speaks, before the user pairs the app (see MOBILE_API.md).
app.get('/api/meta', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const meta: ServerMetaResponse = {
    app: 'slopmiles',
    apiVersion: API_VERSION,
    minSupportedApiVersion: MIN_SUPPORTED_API_VERSION,
    authRequired: !isAuthDisabled(),
    authMethods: ['cookie', 'bearer'],
    serverTime: new Date().toISOString(),
  };
  res.json(meta);
});

// One-time magic login link endpoint (auto-authenticates browser and redirects to /)
app.get('/auth/login', (req, res) => {
  // Never consume a one-time code on HEAD link-preview probes
  if (req.method === 'HEAD') {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).end();
    return;
  }

  res.setHeader('Cache-Control', 'no-store');
  if (isAuthDisabled()) {
    res.redirect(302, '/');
    return;
  }

  const rate = checkAuthRateLimit(req.ip || '');
  if (!rate.allowed) {
    res.redirect(302, '/?auth_error=rate_limited');
    return;
  }

  const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
  if (!code) {
    res.redirect(302, '/?auth_error=missing_code');
    return;
  }

  const consumed = consumeAuthLoginCode(
    code,
    describeUserAgent(req.get('user-agent')),
    SESSION_TTL_DAYS
  );
  if (!consumed) {
    res.redirect(302, '/?auth_error=invalid_or_expired');
    return;
  }

  setSessionCookie(req, res, consumed.sessionToken);
  console.log(`[auth] New session authenticated via magic link (${consumed.session.label})`);
  res.redirect(302, '/');
});

// Public auth status & manual code redemption
app.get('/api/auth/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (isAuthDisabled()) {
    res.json({ authRequired: false, authenticated: true, session: null });
    return;
  }
  const session = getAuthenticatedSession(req, res);
  res.json({
    authRequired: true,
    authenticated: Boolean(session),
    session,
  });
});

function redeemLoginCodeRequest(
  req: express.Request,
  res: express.Response,
  buildLabel: () => string
): ReturnType<typeof consumeAuthLoginCode> | null {
  if (!isAllowedMutationOrigin(req)) {
    res.status(403).json({ error: 'Cross-origin request blocked.' });
    return null;
  }
  const rate = checkAuthRateLimit(req.ip || '');
  if (!rate.allowed) {
    res.status(429).json({
      error: `Too many login attempts. Try again in ${rate.retryAfterSeconds ?? 60} seconds.`,
    });
    return null;
  }
  const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  if (!rawCode) {
    res.status(400).json({ error: 'Login code is required.' });
    return null;
  }
  const consumed = consumeAuthLoginCode(rawCode, buildLabel(), SESSION_TTL_DAYS);
  if (!consumed) {
    res.status(401).json({ error: 'Invalid, expired, or already-used login code.' });
    return null;
  }
  return consumed;
}

app.post('/api/auth/redeem', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (isAuthDisabled()) {
    res.json({ ok: true, session: null });
    return;
  }
  const consumed = redeemLoginCodeRequest(req, res, () =>
    describeUserAgent(req.get('user-agent'))
  );
  if (!consumed) return;
  setSessionCookie(req, res, consumed.sessionToken);
  console.log(`[auth] New session authenticated via manual code (${consumed.session.label})`);
  res.json({ ok: true, session: consumed.session });
});

// Native client pairing: redeem a one-time login code for a bearer token returned in the body.
// No cookie is set; the client stores the token (e.g. in the iOS Keychain) and sends
// `Authorization: Bearer <token>` on every /api request.
app.post('/api/auth/token', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (isAuthDisabled()) {
    const body: AuthTokenResponse = { ok: true, token: null, session: null };
    res.json(body);
    return;
  }
  const consumed = redeemLoginCodeRequest(req, res, () => {
    const deviceName = normalizeDeviceName(req.body?.deviceName);
    return deviceName || `SlopMiles app (${describeUserAgent(req.get('user-agent'))})`;
  });
  if (!consumed) return;
  console.log(`[auth] New bearer-token session issued via login code (${consumed.session.label})`);
  const body: AuthTokenResponse = {
    ok: true,
    token: consumed.sessionToken,
    session: consumed.session,
  };
  res.json(body);
});

// External cron webhook (accepts CRON_SECRET bearer token or authenticated browser session)
app.post('/api/cron/weekly-review', async (req, res) => {
  if (!isAuthDisabled()) {
    const expectedSecret = process.env.CRON_SECRET?.trim();
    const bearerToken = getBearerToken(req);
    const hasValidCronSecret = Boolean(
      expectedSecret && bearerToken && safeSecretEqual(bearerToken, expectedSecret)
    );
    const hasValidSession =
      Boolean(getAuthenticatedSession(req, res)) && isAllowedMutationOrigin(req);

    if (!hasValidCronSecret && !hasValidSession) {
      res.status(401).json({
        error: expectedSecret
          ? 'Unauthorized cron webhook token'
          : 'Authentication required (set CRON_SECRET for external webhook access)',
      });
      return;
    }
  }

  try {
    const { report, assessment, roadmap } = await runManualOrWebhookReview(
      'webhook',
      {
        allowDemoFallback: false,
      }
    );
    res.json({
      ok: true,
      reportId: report.id,
      assessmentId: assessment?.id ?? null,
      roadmapId: roadmap?.id ?? null,
      createdAt: report.createdAt,
      amendedAt: report.amendedAt ?? null,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Protect all remaining /api/* routes behind a session (browser cookie or native bearer token)
app.use('/api', (req: AuthenticatedRequest, res, next) => {
  if (isAuthDisabled()) {
    req.authSession = null;
    next();
    return;
  }
  const isLogoutRoute = req.method === 'POST' && req.path === '/auth/logout';
  const session = getAuthenticatedSession(req, isLogoutRoute ? undefined : res);
  if (!session) {
    res.status(401).json({ error: 'Authentication required', code: 'AUTH_REQUIRED' });
    return;
  }
  if (
    !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
    !isBearerAuthenticatedRequest(req) &&
    !isAllowedMutationOrigin(req)
  ) {
    res.status(403).json({ error: 'Cross-origin request blocked.' });
    return;
  }
  req.authSession = session;
  next();
});

// Session management endpoints (authenticated)
app.post('/api/auth/logout', (req: AuthenticatedRequest, res) => {
  const credential = getSessionCredential(req);
  if (credential) {
    deleteAuthSessionByToken(credential.token);
  }
  clearSessionRefreshTracker(req.authSession?.id);
  if (credential?.source === 'bearer') {
    res.json({ ok: true });
    return;
  }
  clearSessionCookie(req, res);
  if (isSecureRequest(req)) {
    res.setHeader('Clear-Site-Data', '"cookies", "storage", "cache"');
  }
  res.json({ ok: true });
});

app.get('/api/auth/sessions', (req: AuthenticatedRequest, res) => {
  res.json({ sessions: listAuthSessions(req.authSession?.id) });
});

app.delete('/api/auth/sessions/:id', (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  const deleted = deleteAuthSessionById(id);
  if (!deleted) {
    res.status(404).json({ error: 'Session not found' });
    return;
  }
  clearSessionRefreshTracker(id);
  if (req.authSession?.id === id) {
    clearSessionCookie(req, res);
  }
  res.json({ ok: true, sessions: listAuthSessions(req.authSession?.id) });
});

app.post('/api/auth/sessions/revoke-others', (req: AuthenticatedRequest, res) => {
  if (!req.authSession?.id) {
    res.json({ ok: true, revoked: 0, sessions: listAuthSessions() });
    return;
  }
  const revoked = revokeOtherAuthSessions(req.authSession.id);
  clearSessionRefreshTracker();
  res.json({ ok: true, revoked, sessions: listAuthSessions(req.authSession.id) });
});

// Mobile QR pairing: mint a short-lived one-time code and pairing URI (`slopmiles://pair?...`).
app.post('/api/auth/pairing-code', (req: AuthenticatedRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const rawServerUrl = typeof req.body?.serverUrl === 'string' ? req.body.serverUrl.trim() : '';
  let serverUrl: string;
  let serverUrlIsLoopback: boolean;
  if (rawServerUrl) {
    const normalized = normalizeServerBaseUrl(rawServerUrl);
    if (!normalized) {
      res.status(400).json({ error: 'Invalid server URL.' });
      return;
    }
    serverUrl = normalized;
    serverUrlIsLoopback = isLoopbackServerUrl(normalized);
  } else {
    const resolved = resolveMobilePairingServerUrl(req);
    serverUrl = resolved.serverUrl;
    serverUrlIsLoopback = resolved.isLoopback;
  }

  if (isAuthDisabled()) {
    const body: MobilePairingCodeResponse = {
      id: null,
      authRequired: false,
      code: null,
      expiresAt: null,
      serverUrl,
      serverUrlIsLoopback,
      pairingUrl: buildMobilePairingUri({ serverUrl }),
    };
    res.json(body);
    return;
  }

  const label = normalizeDeviceName(req.body?.label);
  const requestedTtl = Number(req.body?.ttlMinutes);
  const ttlMinutes =
    Number.isFinite(requestedTtl) && requestedTtl > 0
      ? Math.max(1, Math.min(30, Math.round(requestedTtl)))
      : 5;

  const created = createAuthLoginCode({ ttlMinutes, label: label || undefined });
  const body: MobilePairingCodeResponse = {
    id: created.id,
    authRequired: true,
    code: created.code,
    expiresAt: created.expiresAt,
    serverUrl,
    serverUrlIsLoopback,
    pairingUrl: buildMobilePairingUri({ serverUrl, code: created.code }),
  };
  res.json(body);
});

app.get('/api/auth/pairing-code/:id', (req: AuthenticatedRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const status = getAuthLoginCodeStatusById(String(req.params.id));
  if (!status) {
    res.status(404).json({ error: 'Pairing code not found.' });
    return;
  }
  const body: MobilePairingStatusResponse = status;
  res.json(body);
});

app.delete('/api/auth/pairing-code/:id', (req: AuthenticatedRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const revoked = revokeAuthLoginCodeById(String(req.params.id));
  res.json({ ok: true, revoked });
});

// App settings (never returns raw API keys)
app.get('/api/settings', (_req, res) => {
  res.json(getAppSettings());
});

app.put('/api/settings', (req, res) => {
  try {
    const body = req.body ?? {};
    if (body.schedule && typeof body.schedule === 'object') {
      saveScheduleConfig(body.schedule);
      refreshWeeklyScheduler();
    }
    if (isDataSourceMode(body.dataSource)) {
      if (body.dataSource === 'demo' && !isDemoDataAvailable()) {
        throw new Error(DEMO_UNAVAILABLE_IN_PRODUCTION_MESSAGE);
      }
      if (body.dataSource !== getDataSource()) {
        if (body.dataSource === 'apple_health' && !getAppleHealthStatus().hasData) {
          throw new Error('Sync Apple Health from the SlopMiles iOS app first.');
        }
        if (body.dataSource === 'garmin') {
          const garmin = getGarminStatus();
          if (!garmin.connected && !garmin.hasData) {
            throw new Error('Connect your Garmin account in Settings → Connection first.');
          }
        }
        saveLiveRunsCache(null);
        saveDataSource(body.dataSource as DataSourceMode);
        refreshGarminSyncScheduler();
      }
    }
    if (
      typeof body.aiProvider === 'string' &&
      (SUPPORTED_AI_PROVIDERS as readonly string[]).includes(body.aiProvider)
    ) {
      saveAiProvider(body.aiProvider as AiProviderMode);
    }
    if (isThemeColorId(body.themeColor)) {
      saveThemeColor(body.themeColor);
    }
    if (
      body.themeMode &&
      ['system', 'light', 'dark'].includes(body.themeMode)
    ) {
      saveThemeMode(body.themeMode as ThemeMode);
    }
    const agyModelSplit =
      typeof body.agyModel === 'string' ? splitLegacyAgyModelId(body.agyModel) : null;
    const agyChatModelSplit =
      typeof body.agyChatModel === 'string' ? splitLegacyAgyModelId(body.agyChatModel) : null;
    const normalizedBody: Record<string, unknown> = {
      ...body,
      ...(agyModelSplit ? { agyModel: agyModelSplit.model } : {}),
      ...(agyModelSplit?.effort && typeof body.agyReasoningEffort !== 'string'
        ? { agyReasoningEffort: agyModelSplit.effort }
        : {}),
      ...(agyChatModelSplit ? { agyChatModel: agyChatModelSplit.model } : {}),
      ...(agyChatModelSplit?.effort && typeof body.agyChatReasoningEffort !== 'string'
        ? { agyChatReasoningEffort: agyChatModelSplit.effort }
        : {}),
    };
    const providerStringFields: Array<[string, (v: string) => void, boolean?]> = [
      ['agyModel', saveAgyModel],
      ['agyChatModel', saveAgyChatModel],
      ['agyReasoningEffort', saveAgyReasoningEffort],
      ['agyChatReasoningEffort', saveAgyChatReasoningEffort],
      ['agySummaryModel', saveAgySummaryModel],
      ['agySummaryReasoningEffort', saveAgySummaryReasoningEffort],
      ['agyCliPath', saveAgyCliPath, true],
      ['codexModel', saveCodexModel],
      ['codexChatModel', saveCodexChatModel],
      ['codexReasoningEffort', saveCodexReasoningEffort],
      ['codexChatReasoningEffort', saveCodexChatReasoningEffort],
      ['codexSummaryModel', saveCodexSummaryModel],
      ['codexSummaryReasoningEffort', saveCodexSummaryReasoningEffort],
      ['codexCliPath', saveCodexCliPath, true],
      ['piModel', savePiModel],
      ['piChatModel', savePiChatModel],
      ['piThinkingLevel', savePiThinkingLevel],
      ['piChatThinkingLevel', savePiChatThinkingLevel],
      ['piSummaryModel', savePiSummaryModel],
      ['piSummaryThinkingLevel', savePiSummaryThinkingLevel],
      ['piCliPath', savePiCliPath, true],
      ['claudeModel', saveClaudeModel],
      ['claudeChatModel', saveClaudeChatModel],
      ['claudeEffort', saveClaudeEffort],
      ['claudeChatEffort', saveClaudeChatEffort],
      ['claudeSummaryModel', saveClaudeSummaryModel],
      ['claudeSummaryEffort', saveClaudeSummaryEffort],
      ['claudeCliPath', saveClaudeCliPath, true],
    ];
    for (const [field, setter, requireNonEmpty] of providerStringFields) {
      const val = normalizedBody[field];
      if (typeof val === 'string' && (!requireNonEmpty || val.trim())) {
        setter(requireNonEmpty ? val.trim() : val);
      }
    }
    if (body.athlete && typeof body.athlete === 'object') {
      saveAthleteProfile(body.athlete);
    }
    if (typeof body.onboardingCompleted === 'boolean') {
      saveOnboardingCompleted(body.onboardingCompleted);
    }
    let updatedReports: WeeklyReportRecord[] = [];
    if (body.defaultWorkoutTimes && typeof body.defaultWorkoutTimes === 'object') {
      const savedTimes = saveDefaultWorkoutTimes(body.defaultWorkoutTimes);
      updatedReports = savedTimes.updatedReports;
    }
    if (body.notifications && typeof body.notifications === 'object') {
      savePushNotificationConfig(body.notifications);
      refreshWorkoutReminderScheduler();
    }
    res.json({
      settings: getAppSettings(),
      scheduler: getSchedulerStatus(),
      ...(updatedReports.length > 0 ? { updatedReports } : {}),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// List available Antigravity CLI models from Google AI Pro account
app.get('/api/agy/models', async (_req, res) => {
  res.json(await listProviderModels('antigravity_cli'));
});

// List available OpenAI Codex CLI models
app.get('/api/codex/models', async (_req, res) => {
  res.json(await listProviderModels('codex_cli'));
});

// List models pi can use (only providers it has credentials for)
app.get('/api/pi/models', async (_req, res) => {
  res.json(await listProviderModels('pi_cli'));
});

// List Claude models and whether Claude Code is signed in
app.get('/api/claude/models', async (_req, res) => {
  res.json(await listProviderModels('claude_cli'));
});

// Detect, install, update, and remove AI agent harnesses on the server
app.get('/api/harnesses', async (req, res) => {
  try {
    const checkUpdates = req.query.checkUpdates === 'true' || req.query.checkUpdates === '1';
    const status = await getHarnessesStatus({ checkUpdates });
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/harnesses/:provider/install', async (req, res) => {
  try {
    const provider = String(req.params.provider ?? '');
    if (!isSupportedHarnessProvider(provider)) {
      return res.status(400).json({ error: `Unsupported AI harness: ${provider}` });
    }
    const body = (req.body ?? {}) as { select?: unknown };
    const { started, harness } = await startHarnessJob(provider, 'install', {
      selectAfterInstall: body.select === true,
    });
    const status = await getHarnessesStatus();
    return res.status(202).json({
      ok: true,
      started,
      harness,
      harnesses: status.harnesses,
      settings: getAppSettings(),
    });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/harnesses/:provider/update', async (req, res) => {
  try {
    const provider = String(req.params.provider ?? '');
    if (!isSupportedHarnessProvider(provider)) {
      return res.status(400).json({ error: `Unsupported AI harness: ${provider}` });
    }
    const { started, harness } = await startHarnessJob(provider, 'update');
    const status = await getHarnessesStatus();
    return res.status(202).json({
      ok: true,
      started,
      harness,
      harnesses: status.harnesses,
      settings: getAppSettings(),
    });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/harnesses/:provider', async (req, res) => {
  try {
    const provider = String(req.params.provider ?? '');
    if (!isSupportedHarnessProvider(provider)) {
      return res.status(400).json({ error: `Unsupported AI harness: ${provider}` });
    }
    const harness = await uninstallManagedHarness(provider);
    const status = await getHarnessesStatus();
    return res.json({
      ok: true,
      started: false,
      harness,
      harnesses: status.harnesses,
      settings: getAppSettings(),
    });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Synced runs from cache (re-read from the data source only when there's no cache yet, or with force=true)
app.get('/api/runs/live', async (req, res) => {
  try {
    const force = req.query.force === 'true' || req.query.force === '1';
    const lookbackDaysOverride = req.query.days ? Number(req.query.days) : undefined;
    const state = await syncLiveRuns({ force, lookbackDaysOverride });
    const autoAmend = !state.fromCache
      ? await maybeTriggerAutoAmendmentForPreviousWeek({
          dataSource: state.source,
          rawRecentRuns: state.runs,
        })
      : { triggered: false };
    res.json({
      ...state,
      ...(autoAmend.triggered ? { autoAmendmentStarted: true } : {}),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Persisted run history (all synced runs across past weeks)
app.get('/api/runs', (req, res) => {
  if (req.query.source === 'demo' && !isDemoDataAvailable()) {
    res.status(400).json({ error: DEMO_UNAVAILABLE_IN_PRODUCTION_MESSAGE });
    return;
  }
  const sourceParam = isDataSourceMode(req.query.source) ? req.query.source : getDataSource();
  const startDate =
    typeof req.query.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.startDate)
      ? req.query.startDate
      : undefined;
  const endDate =
    typeof req.query.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.endDate)
      ? req.query.endDate
      : undefined;
  const limitParam = req.query.limit ? Number(req.query.limit) : undefined;
  const limit =
    typeof limitParam === 'number' && Number.isFinite(limitParam) && limitParam > 0
      ? Math.min(2000, Math.floor(limitParam))
      : undefined;

  const runs = listSyncedRuns({
    source: sourceParam,
    startDate,
    endDate,
    limit,
    applyCorrections: true,
  });
  // Include the cached sync state so the sync indicator is accurate on any page
  const cachedLiveSync = getLiveRunsWithCorrections();
  const liveSync = cachedLiveSync?.source === sourceParam ? cachedLiveSync : null;
  // Strength started as a workout of its own is on no plan, so the days it was done on need it here.
  const adHocStrength = isHealthDataSource(sourceParam)
    ? listAdHocStrength(sourceParam, { startDate, endDate })
    : [];
  res.json({ source: sourceParam, runs, totalCount: runs.length, liveSync, adHocStrength });
});

// The steps of a workout started by itself next to what was run for each
app.get('/api/runs/:runId/comparison', (req, res) => {
  // The watch app records to Apple Health, whichever source is chosen now.
  const run = getSyncedRunById(req.params.runId, 'apple_health');
  const workout = run && adHocPlannedWorkout(run, run.startDate.slice(0, 10));
  if (!run || !workout) {
    res.status(404).json({ error: 'Run not found, or it was not started as a workout of its own' });
    return;
  }
  const body: WorkoutComparisonResponse = { comparison: compareWorkout(workout, run.source, [run]) };
  res.json(body);
});

// Apple Health (pushed by the iOS app; see MOBILE_API.md)
app.get('/api/apple-health/status', (_req, res) => {
  res.json({ status: getAppleHealthStatus() });
});

app.post(
  APPLE_HEALTH_SYNC_PATH,
  express.json({ limit: '25mb' }),
  async (req: AuthenticatedRequest, res) => {
    try {
      const parsed = parseAppleHealthSyncRequest(req.body);
      const result = ingestAppleHealthSync(parsed, req.authSession?.id);
      if (parsed.enable && getDataSource() !== 'apple_health') {
        saveDataSource('apple_health');
        saveLiveRunsCache(null);
      }
      const updatedReports = new Map(result.updatedReports.map((report) => [report.id, report]));
      let autoAmendmentStarted = false;
      if (parsed.final && getDataSource() === 'apple_health') {
        // Rebuild the synced-runs cache from what was uploaded, match runs to plans, and amend
        // last week's review if its runs changed.
        const state = await syncLiveRuns({ force: true });
        for (const report of state.updatedReports ?? []) updatedReports.set(report.id, report);
        const autoAmend = await maybeTriggerAutoAmendmentForPreviousWeek({
          dataSource: state.source,
          rawRecentRuns: state.runs,
        });
        autoAmendmentStarted = autoAmend.triggered;
      }
      res.json({
        ok: true,
        status: getAppleHealthStatus(),
        settings: getAppSettings(),
        upserted: result.upserted,
        deleted: result.deleted,
        ...(result.rejectedWorkouts > 0 ? { rejectedWorkouts: result.rejectedWorkouts } : {}),
        ...(updatedReports.size ? { updatedReports: [...updatedReports.values()] } : {}),
        ...(autoAmendmentStarted ? { autoAmendmentStarted: true } : {}),
      });
    } catch (err) {
      if (err instanceof AppleHealthOtherDeviceError) {
        res.status(409).json({ error: err.message, code: err.code });
        return;
      }
      const status = err instanceof AppleHealthValidationError ? 400 : 500;
      if (status === 500) console.error('[apple-health] Sync failed:', err);
      res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }
);

/**
 * Stops using Apple Health by switching to Garmin (if connected/synced) or demo data.
 */
function disableAppleHealthSource(): void {
  if (getDataSource() !== 'apple_health') return;
  const garmin = getGarminStatus();
  if (garmin.connected || garmin.hasData) {
    saveDataSource('garmin');
    saveLiveRunsCache(null);
    refreshGarminSyncScheduler();
    return;
  }
  if (!isDemoDataAvailable()) return;
  saveDataSource('demo');
  saveLiveRunsCache(null);
}

/**
 * Stops using Garmin by switching to demo data, or in production to Apple Health, where a new
 * server starts. Staying on Garmin would sync deleted data straight back.
 */
function disableGarminSource(): void {
  if (getDataSource() !== 'garmin') return;
  saveDataSource(
    getAppleHealthStatus().hasData || !isDemoDataAvailable() ? 'apple_health' : 'demo'
  );
  saveLiveRunsCache(null);
  refreshGarminSyncScheduler();
}

/** Garmin's own failures keep their status (rate limit, unreachable); a rejected API key gets `auth`. */
function sendGarminError(
  res: express.Response,
  err: unknown,
  options: { action: string; auth: 400 | 401; withStatus?: boolean }
): void {
  const httpStatus =
    err instanceof GarminRateLimitError
      ? 429
      : err instanceof GarminAuthError
        ? options.auth
        : err instanceof GarminApiError
          ? 502
          : 500;
  if (httpStatus >= 500) console.error(`[garmin] ${options.action} failed:`, err);
  res.status(httpStatus).json({
    error: err instanceof Error ? err.message : String(err),
    ...(err instanceof GarminAuthError ? { code: err.code } : {}),
    ...(options.withStatus
      ? { status: getGarminStatus() }
      : {}),
  });
}

app.post('/api/apple-health/disable', (req: AuthenticatedRequest, res) => {
  const deviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : undefined;
  const sessionId = req.authSession?.id;
  // A device that lost its place to another one has nothing to turn off.
  if (!(deviceId || sessionId) || !otherHealthUploader({ deviceId, sessionId })) {
    disableAppleHealthSource();
    saveAppleHealthUploader(null);
  }
  res.json({ ok: true, status: getAppleHealthStatus(), settings: getAppSettings() });
});

app.delete('/api/apple-health/data', (_req, res) => {
  disableAppleHealthSource();
  const deleted = deleteAllAppleHealthData();
  res.json({ ok: true, deleted, status: getAppleHealthStatus(), settings: getAppSettings() });
});

// Garmin Connect (Personal API key, server-side activity and health sync)
app.get('/api/garmin/status', (_req, res) => {
  res.json({ status: getGarminStatus() });
});

app.post('/api/garmin/connect', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (typeof body.apiKey !== 'string' || !body.apiKey.trim()) {
    res.status(400).json({ error: 'Paste your Garmin Connect API key.' });
    return;
  }
  try {
    const status = await connectGarmin({ apiKey: body.apiKey, enable: body.enable !== false });
    refreshGarminSyncScheduler();
    res.json({ ok: true, status, settings: getAppSettings() });
  } catch (err) {
    sendGarminError(res, err, { action: 'Connecting', auth: 400 });
  }
});

app.post('/api/garmin/disconnect', (_req, res) => {
  const status = disconnectGarmin();
  if (!status.hasData) {
    disableGarminSource();
  } else {
    refreshGarminSyncScheduler();
  }
  res.json({
    ok: true,
    status: getGarminStatus(),
    settings: getAppSettings(),
  });
});

app.post('/api/garmin/sync', async (req, res) => {
  try {
    const fullHistory = req.body?.fullHistory === true || req.query.fullHistory === 'true';
    const synced = await syncGarminInbound({ fullHistory });
    let updatedReports = synced.updatedReports;
    let autoAmendmentStarted = false;
    if (getDataSource() === 'garmin') {
      const state = await syncLiveRuns({ force: false });
      // Matching starts from the reports the sync changed, so its version is the newer one.
      const matched = state.updatedReports ?? [];
      const matchedIds = new Set(matched.map((report) => report.id));
      updatedReports = [...updatedReports.filter((r) => !matchedIds.has(r.id)), ...matched];
      const autoAmend = await maybeTriggerAutoAmendmentForPreviousWeek({
        dataSource: 'garmin',
        rawRecentRuns: state.runs,
      });
      autoAmendmentStarted = autoAmend.triggered;
    }
    res.json({
      ok: true,
      synced: {
        workoutsUpserted: synced.workoutsUpserted,
        runsUpserted: synced.runsUpserted,
        dailyMetricsUpserted: synced.dailyMetricsUpserted,
      },
      status: getGarminStatus(),
      settings: getAppSettings(),
      ...(updatedReports.length ? { updatedReports } : {}),
      ...(autoAmendmentStarted ? { autoAmendmentStarted: true } : {}),
    });
  } catch (err) {
    sendGarminError(res, err, { action: 'Sync', auth: 401, withStatus: true });
  }
});

app.delete('/api/garmin/data', (_req, res) => {
  disableGarminSource();
  const { deleted, status } = deleteGarminLocalData();
  res.json({ ok: true, deleted, status, settings: getAppSettings() });
});

// Synced Run Corrections (non-destructive overlays keeping the original Health data)
app.get('/api/run-corrections', (_req, res) => {
  res.json({ corrections: listRunCorrections() });
});

function findRawRunForCorrection(runId: string) {
  const currentSource = getDataSource();
  const sources: DataSourceMode[] = [
    currentSource,
    ...(['apple_health', 'garmin', 'demo'] as DataSourceMode[]).filter(
      (s) => s !== currentSource
    ),
  ];
  for (const source of sources) {
    const found = getSyncedRunById(runId, source, false);
    if (found) return stripRunCorrection(found);
  }
  const live = getLiveRunsCache();
  const cached = live?.runs.find((r) => r.id === runId);
  return cached ? stripRunCorrection(cached) : null;
}

app.put('/api/run-corrections/:runId', async (req, res) => {
  const runId = String(req.params.runId || '').trim();
  if (!runId) {
    res.status(400).json({ error: 'Run ID is required.' });
    return;
  }
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : null;
  if (!body) {
    res.status(400).json({ error: 'Request body must be a JSON object.' });
    return;
  }

  const existing = getRunCorrectionByRunId(runId);
  const rawRun = findRawRunForCorrection(runId);
  const original = rawRun ? getBaseRunValues(rawRun) : existing?.originalSnapshot;
  if (!original) {
    res.status(404).json({ error: 'Run not found' });
    return;
  }

  const built = buildManualRunCorrection({
    runId,
    body,
    original,
    existing,
    nowIso: new Date().toISOString(),
  });
  if (!built.ok) {
    res.status(400).json({ error: built.error });
    return;
  }

  const correction = saveRunCorrection(built.correction);

  const liveSync = getLiveRunsWithCorrections();
  const persistedRuns = listSyncedRuns({ applyCorrections: true });
  const updatedReports = syncMatchedRunsToReports({
    dataSource: liveSync?.source ?? getDataSource(),
    runs: persistedRuns.length > 0 ? persistedRuns : liveSync?.runs,
  });
  const autoAmend = await maybeTriggerAutoAmendmentForPreviousWeek();
  res.json({
    ok: true,
    correction,
    corrections: listRunCorrections(),
    liveSync,
    runs: persistedRuns,
    ...(updatedReports.length > 0 ? { updatedReports } : {}),
    ...(autoAmend.triggered ? { autoAmendmentStarted: true } : {}),
  });
});

app.delete('/api/run-corrections/:runId', async (req, res) => {
  const deleted = deleteRunCorrection(req.params.runId);
  if (!deleted) {
    res.status(404).json({ error: 'Run correction not found' });
    return;
  }
  const liveSync = getLiveRunsWithCorrections();
  const persistedRuns = listSyncedRuns({ applyCorrections: true });
  const updatedReports = syncMatchedRunsToReports({
    dataSource: liveSync?.source ?? getDataSource(),
    runs: persistedRuns.length > 0 ? persistedRuns : liveSync?.runs,
  });
  const autoAmend = await maybeTriggerAutoAmendmentForPreviousWeek();
  res.json({
    ok: true,
    corrections: listRunCorrections(),
    liveSync,
    runs: persistedRuns,
    ...(updatedReports.length > 0 ? { updatedReports } : {}),
    ...(autoAmend.triggered ? { autoAmendmentStarted: true } : {}),
  });
});

// Run Notes (notes attached to specific synced runs)
app.get('/api/run-notes', (req, res) => {
  const runId =
    typeof req.query.runId === 'string' && req.query.runId.trim()
      ? req.query.runId.trim()
      : undefined;
  res.json({ notes: listRunNotes(runId) });
});

app.post('/api/runs/:runId/notes', (req, res) => {
  const runId = String(req.params.runId || '').trim();
  const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
  if (!runId) {
    res.status(400).json({ error: 'Run ID is required.' });
    return;
  }
  if (!content) {
    res.status(400).json({ error: 'Note content is required.' });
    return;
  }
  const nowIso = new Date().toISOString();
  const note: RunNote = saveRunNote({
    id: crypto.randomUUID(),
    runId,
    content,
    source: 'manual',
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  const liveSync = getLiveRunsWithCorrections();
  const persistedRuns = listSyncedRuns({ applyCorrections: true });
  res.status(201).json({
    note,
    notes: listRunNotes(runId),
    liveSync,
    runs: persistedRuns,
  });
});

app.put('/api/run-notes/:id', (req, res) => {
  const existing = getRunNoteById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Run note not found' });
    return;
  }
  const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
  if (!content) {
    res.status(400).json({ error: 'Note content is required.' });
    return;
  }
  const updated = saveRunNote({
    ...existing,
    content,
    updatedAt: new Date().toISOString(),
  });
  const liveSync = getLiveRunsWithCorrections();
  const persistedRuns = listSyncedRuns({ applyCorrections: true });
  res.json({
    note: updated,
    notes: listRunNotes(updated.runId),
    liveSync,
    runs: persistedRuns,
  });
});

app.delete('/api/run-notes/:id', (req, res) => {
  const existing = getRunNoteById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Run note not found' });
    return;
  }
  deleteRunNote(existing.id);
  const liveSync = getLiveRunsWithCorrections();
  const persistedRuns = listSyncedRuns({ applyCorrections: true });
  res.json({
    ok: true,
    notes: listRunNotes(existing.runId),
    liveSync,
    runs: persistedRuns,
  });
});

// Shoes & Run-to-Shoe Mileage Tracking
app.get('/api/shoes', (_req, res) => {
  res.json({ shoes: listShoesWithStats() });
});

app.post('/api/shoes', shoeJsonParser, (req, res) => {
  try {
    const body = req.body ?? {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';

    let pendingImageBuffer: Buffer | null = null;
    if (typeof body.imageDataUrl === 'string' && body.imageDataUrl.trim()) {
      pendingImageBuffer = parseShoeImageDataUrl(body.imageDataUrl);
    }

    const created = saveShoe({
      name,
      brand: typeof body.brand === 'string' ? body.brand : undefined,
      initialDistanceMeters:
        body.initialDistanceMeters !== undefined ? Number(body.initialDistanceMeters) : 0,
      maxDistanceMeters:
        body.maxDistanceMeters !== undefined
          ? body.maxDistanceMeters === null || body.maxDistanceMeters === ''
            ? null
            : Number(body.maxDistanceMeters)
          : undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
      accentColor: typeof body.accentColor === 'string' ? body.accentColor : undefined,
    });

    if (pendingImageBuffer) {
      try {
        const savedMeta = saveShoeImageBuffer(created.id, pendingImageBuffer);
        setShoeImageMeta(created.id, savedMeta);
        queueShoeCuration(created.id);
      } catch (imgErr) {
        deleteShoe(created.id);
        throw imgErr;
      }
    }

    const shoes = listShoesWithStats();
    const shoe = shoes.find((s) => s.id === created.id) ?? created;
    res.status(201).json({ shoe, shoes });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Registered before PUT /api/shoes/:id so "order" isn't taken for a shoe ID.
app.put('/api/shoes/order', shoeJsonParser, (req, res) => {
  const shoeIds = (req.body ?? {}).shoeIds;
  if (!Array.isArray(shoeIds) || shoeIds.some((id) => typeof id !== 'string')) {
    res.status(400).json({ error: 'shoeIds must be an array of shoe IDs.' });
    return;
  }
  reorderShoes(shoeIds as string[]);
  res.json({ shoes: listShoesWithStats() });
});

app.put('/api/shoes/:id', shoeJsonParser, (req, res) => {
  const id = String(req.params.id || '').trim();
  const existing = getShoeById(id);
  if (!existing) {
    res.status(404).json({ error: 'Shoe not found' });
    return;
  }

  try {
    const body = req.body ?? {};
    const name = typeof body.name === 'string' ? body.name.trim() : undefined;

    let pendingImageBuffer: Buffer | null = null;
    if (typeof body.imageDataUrl === 'string' && body.imageDataUrl.trim()) {
      pendingImageBuffer = parseShoeImageDataUrl(body.imageDataUrl);
    }

    saveShoe({
      id: existing.id,
      name,
      brand: body.brand !== undefined ? (body.brand === null ? null : String(body.brand)) : undefined,
      initialDistanceMeters:
        body.initialDistanceMeters !== undefined ? Number(body.initialDistanceMeters) : undefined,
      maxDistanceMeters:
        body.maxDistanceMeters !== undefined
          ? body.maxDistanceMeters === null || body.maxDistanceMeters === ''
            ? null
            : Number(body.maxDistanceMeters)
          : undefined,
      retired: typeof body.retired === 'boolean' ? body.retired : undefined,
      notes: body.notes !== undefined ? (body.notes === null ? null : String(body.notes)) : undefined,
      accentColor:
        body.accentColor !== undefined
          ? body.accentColor === null
            ? null
            : String(body.accentColor)
          : undefined,
    });

    if (pendingImageBuffer) {
      const prevMeta = getShoeImageMeta(existing.id);
      const savedMeta = saveShoeImageBuffer(existing.id, pendingImageBuffer, prevMeta?.filename);
      setShoeImageMeta(existing.id, savedMeta);
      queueShoeCuration(existing.id);
    } else if (body.removeImage === true) {
      cancelShoeCuration(existing.id);
      setShoeImageMeta(existing.id, null);
    }

    const shoes = listShoesWithStats();
    const shoe = shoes.find((s) => s.id === existing.id) ?? getShoeById(existing.id);
    res.json({ shoe, shoes });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/shoes/:id', (req, res) => {
  const id = String(req.params.id || '').trim();
  const deleted = deleteShoe(id);
  if (!deleted) {
    res.status(404).json({ error: 'Shoe not found' });
    return;
  }
  cancelShoeCuration(id);
  const liveSync = getLiveRunsWithCorrections();
  const persistedRuns = listSyncedRuns({ applyCorrections: true });
  res.json({
    ok: true,
    shoes: listShoesWithStats(),
    liveSync,
    runs: persistedRuns,
  });
});

app.get('/api/shoes/:id/image', (req, res) => {
  const id = String(req.params.id || '').trim();
  const meta = getShoeImageMeta(id);
  if (!meta) {
    res.status(404).json({ error: 'Shoe image not found' });
    return;
  }
  const filePath = resolveShoeImagePath(meta.filename);
  if (!filePath) {
    res.status(404).json({ error: 'Shoe image not found' });
    return;
  }
  res.setHeader('Content-Type', meta.mime);
  res.setHeader(
    'Cache-Control',
    req.query.v ? 'private, max-age=31536000, immutable' : 'private, no-cache'
  );
  res.sendFile(filePath);
});

app.put(
  '/api/shoes/:id/image',
  express.raw({ type: 'image/*', limit: MAX_SHOE_IMAGE_BYTES }),
  shoeJsonParser,
  (req, res) => {
    const id = String(req.params.id || '').trim();
    const existing = getShoeById(id);
    if (!existing) {
      res.status(404).json({ error: 'Shoe not found' });
      return;
    }
    try {
      let buffer: Buffer;
      if (Buffer.isBuffer(req.body) && req.body.length > 0) {
        buffer = req.body;
      } else if (
        req.body &&
        typeof req.body === 'object' &&
        typeof (req.body as { imageDataUrl?: unknown }).imageDataUrl === 'string'
      ) {
        buffer = parseShoeImageDataUrl((req.body as { imageDataUrl: string }).imageDataUrl);
      } else {
        res.status(400).json({ error: 'Provide an image body or imageDataUrl.' });
        return;
      }
      const prevMeta = getShoeImageMeta(existing.id);
      const savedMeta = saveShoeImageBuffer(existing.id, buffer, prevMeta?.filename);
      setShoeImageMeta(existing.id, savedMeta);
      queueShoeCuration(existing.id);
      const shoes = listShoesWithStats();
      const shoe = shoes.find((s) => s.id === existing.id) ?? getShoeById(existing.id);
      res.json({ shoe, shoes });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }
);

app.delete('/api/shoes/:id/image', (req, res) => {
  const id = String(req.params.id || '').trim();
  const existing = getShoeById(id);
  if (!existing) {
    res.status(404).json({ error: 'Shoe not found' });
    return;
  }
  cancelShoeCuration(existing.id);
  setShoeImageMeta(existing.id, null);
  const shoes = listShoesWithStats();
  const shoe = shoes.find((s) => s.id === existing.id) ?? getShoeById(existing.id);
  res.json({ ok: true, shoe, shoes });
});

// Assign or clear the shoe worn on a specific run
app.put('/api/runs/:runId/shoe', (req, res) => {
  const runId = String(req.params.runId || '').trim();
  if (!runId) {
    res.status(400).json({ error: 'Run ID is required.' });
    return;
  }
  const rawShoeId = req.body?.shoeId;
  const shoeId =
    rawShoeId === null || rawShoeId === undefined || rawShoeId === ''
      ? null
      : typeof rawShoeId === 'string'
        ? rawShoeId.trim()
        : null;
  try {
    setRunShoe(runId, shoeId);
    const liveSync = getLiveRunsWithCorrections();
    const persistedRuns = listSyncedRuns({ applyCorrections: true });
    res.json({
      ok: true,
      runId,
      shoeId,
      shoes: listShoesWithStats(),
      liveSync,
      runs: persistedRuns,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(msg === 'Shoe not found.' ? 404 : 400).json({ error: msg });
  }
});

app.delete('/api/runs/:runId/shoe', (req, res) => {
  const runId = String(req.params.runId || '').trim();
  if (!runId) {
    res.status(400).json({ error: 'Run ID is required.' });
    return;
  }
  setRunShoe(runId, null);
  const liveSync = getLiveRunsWithCorrections();
  const persistedRuns = listSyncedRuns({ applyCorrections: true });
  res.json({
    ok: true,
    runId,
    shoeId: null,
    shoes: listShoesWithStats(),
    liveSync,
    runs: persistedRuns,
  });
});

/**
 * Reads the result fields of a race body onto `race`. A client that leaves them out (older
 * native apps) keeps the stored result; `null` or `""` clears it. Returns an error message.
 */
function applyRaceResult(race: RaceEvent, body: Record<string, unknown>): string | null {
  if (body.finishTime !== undefined) {
    const raw = typeof body.finishTime === 'string' ? body.finishTime.trim() : '';
    race.finishTime = undefined;
    race.finishRunId = undefined;
    if (raw) {
      const parsed = parseFinishTime(raw, race.distance);
      if (!parsed.ok) return parsed.error;
      race.finishTime = parsed.finishTime;
      race.finishRunId =
        typeof body.finishRunId === 'string' ? body.finishRunId.trim() || undefined : undefined;
    }
  } else if (race.finishTime) {
    const parsed = parseFinishTime(race.finishTime, race.distance);
    if (!parsed.ok) return parsed.error;
  }
  const todayIso = getLocalDateIso(new Date(), getScheduleConfig().timezone);
  if (race.finishTime && race.date > todayIso) {
    return "A race that hasn't been run yet can't have a finish time.";
  }
  return null;
}

// Fitness trends, predicted race times, and what they say about each race
app.get('/api/fitness', (_req, res) => {
  res.json(buildFitness());
});

// Race Calendar CRUD
app.get('/api/races', (_req, res) => {
  res.json({ races: listRaces() });
});

app.post('/api/races', (req, res) => {
  const body = req.body ?? {};
  const date = typeof body.date === 'string' ? body.date.trim() : '';
  const distance = typeof body.distance === 'string' ? body.distance.trim() : '';
  if (!isValidIsoDate(date)) {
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
  const resultError = applyRaceResult(race, body);
  if (resultError) {
    res.status(400).json({ error: resultError });
    return;
  }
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
  if (!isValidIsoDate(date)) {
    res.status(400).json({ error: 'Valid race date (YYYY-MM-DD) is required.' });
    return;
  }
  if (!distance) {
    res.status(400).json({ error: 'Race distance is required.' });
    return;
  }

  const updated: RaceEvent = {
    ...existing,
    name:
      body.name !== undefined
        ? (typeof body.name === 'string' && body.name.trim()) || distance
        : existing.name,
    date,
    distance,
    goalTime:
      body.goalTime !== undefined
        ? body.goalTime === null
          ? undefined
          : String(body.goalTime).trim() || undefined
        : existing.goalTime,
    notes:
      body.notes !== undefined
        ? body.notes === null
          ? undefined
          : String(body.notes).trim() || undefined
        : existing.notes,
  };
  const resultError = applyRaceResult(updated, body);
  if (resultError) {
    res.status(400).json({ error: resultError });
    return;
  }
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

// Measured courses the coach can plan workouts on
app.get('/api/courses', (_req, res) => {
  res.json({ courses: listCourses() });
});

app.post('/api/courses', (req, res) => {
  const parsed = parseCourseFields(req.body ?? {});
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const nowIso = new Date().toISOString();
  const course = saveCourse({
    id: crypto.randomUUID(),
    ...parsed.course,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  res.status(201).json({ course, courses: listCourses() });
});

app.put('/api/courses/:id', (req, res) => {
  const existing = getCourseById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Course not found' });
    return;
  }
  if (typeof req.body?.track === 'boolean' && req.body.track !== Boolean(existing.track)) {
    res.status(400).json({
      error: existing.track
        ? 'A track cannot be changed into a course.'
        : 'A course cannot be changed into a track.',
    });
    return;
  }
  // Fields left out keep their value. A course doesn't turn into a track, or a track into a course.
  const parsed = parseCourseFields({ ...existing, ...(req.body ?? {}), track: existing.track });
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const course = saveCourse({
    id: existing.id,
    ...parsed.course,
    createdAt: existing.createdAt,
    updatedAt: new Date().toISOString(),
  });
  res.json({ course, courses: listCourses() });
});

app.delete('/api/courses/:id', (req, res) => {
  if (!deleteCourse(req.params.id)) {
    res.status(404).json({ error: 'Course not found' });
    return;
  }
  res.json({ ok: true, courses: listCourses() });
});

// Workouts the athlete saved to start again
app.get('/api/saved-workouts', (_req, res) => {
  const body: SavedWorkoutsResponse = { workouts: listSavedWorkouts() };
  res.json(body);
});

// The client makes the ID, so sending the same workout twice saves it once.
app.put('/api/saved-workouts/:id', (req, res) => {
  const { id } = req.params;
  if (id.length > 100) {
    res.status(400).json({ error: 'The workout ID is too long.' });
    return;
  }
  const parsed = parseWorkoutTemplate(req.body?.workout);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const existing = listSavedWorkouts();
  if (existing.length >= MAX_SAVED_WORKOUTS && !existing.some((saved) => saved.id === id)) {
    res.status(400).json({ error: `You can save up to ${MAX_SAVED_WORKOUTS} workouts.` });
    return;
  }
  const nowIso = new Date().toISOString();
  const lastUsed = typeof req.body.lastUsedAt === 'string' ? Date.parse(req.body.lastUsedAt) : NaN;
  saveSavedWorkout({
    id,
    workout: parsed.workout,
    createdAt: nowIso,
    updatedAt: nowIso,
    ...(Number.isFinite(lastUsed) ? { lastUsedAt: new Date(lastUsed).toISOString() } : {}),
  });
  const body: SavedWorkoutsResponse = { workouts: listSavedWorkouts() };
  res.json(body);
});

// Deleting one that is already gone is fine, so a client can retry.
app.delete('/api/saved-workouts/:id', (req, res) => {
  deleteSavedWorkout(req.params.id);
  const body: SavedWorkoutsResponse = { workouts: listSavedWorkouts() };
  res.json(body);
});

// Reports & Coaching Plans
// What the coach wrote that hasn't been seen yet, for the clients' dots.
app.get('/api/unread', (_req, res) => {
  res.json(listUnread());
});

app.post('/api/reports/:id/read', (req, res) => {
  if (!markRead('weekly_reports', req.params.id)) {
    res.status(404).json({ error: 'Report not found' });
    return;
  }
  res.json(listUnread());
});

app.post('/api/assessments/:id/read', (req, res) => {
  if (!markRead('assessments', req.params.id)) {
    res.status(404).json({ error: 'Assessment not found' });
    return;
  }
  res.json(listUnread());
});

app.get('/api/reports', (_req, res) => {
  res.json({ reports: listWeeklyReports(REPORT_LIST_LIMIT) });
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

// Athlete answers to the coach's follow-up questions on a weekly review. By default the
// coach then amends the current review and plan in the background to reflect the answers.
app.post('/api/reports/:id/follow-up-answers', (req, res) => {
  const rawAnswers: unknown = req.body?.answers;
  if (
    !Array.isArray(rawAnswers) ||
    rawAnswers.length === 0 ||
    !rawAnswers.every(
      (a) =>
        a &&
        typeof a === 'object' &&
        typeof (a as { questionId?: unknown }).questionId === 'string' &&
        typeof (a as { answer?: unknown }).answer === 'string'
    )
  ) {
    res.status(400).json({ error: 'Provide answers as [{ questionId, answer }].' });
    return;
  }
  if (getSchedulerStatus().isRunningNow) {
    res.status(409).json({
      error: 'Your coach is busy with another review right now. Try sending your answers again in a moment.',
    });
    return;
  }

  const answers = rawAnswers as Array<{ questionId: string; answer: string }>;
  const result = saveFollowUpAnswers(req.params.id, answers);
  if (result.status === 'not_found') {
    res.status(404).json({ error: 'Report not found' });
    return;
  }
  if (result.status === 'unknown_question') {
    res.status(400).json({ error: 'One of these questions is no longer on this review. Reload and try again.' });
    return;
  }

  const { report } = result;
  const todayIso = getLocalDateIso(new Date(), getScheduleConfig().timezone);
  const isLatestReport = listWeeklyReports(1, report.dataSource)[0]?.id === report.id;
  const canUpdatePlan =
    req.body?.updatePlan !== false &&
    result.newlyAnswered > 0 &&
    isLatestReport &&
    Boolean(report.analysis.reviewMarkdown?.trim()) &&
    report.planEndDate >= todayIso;
  const amendmentStarted = canUpdatePlan
    ? startFollowUpAnswersAmendment({
        reportId: report.id,
        allowDemoFallback: false,
      })
    : false;

  res.json({ report, amendmentStarted, scheduler: getSchedulerStatus() });
});

// Trigger a weekly review (or Initial Assessment + first plan when no plans exist yet)
app.post('/api/reviews/generate', async (req, res) => {
  try {
    const lookbackDaysOverride =
      typeof req.body?.lookbackDays === 'number' ? req.body.lookbackDays : undefined;
    const { report, assessment, roadmap } = await runManualOrWebhookReview(
      'manual',
      {
        allowDemoFallback: false,
        lookbackDaysOverride,
      }
    );
    res.json({
      report,
      ...(assessment ? { assessment } : {}),
      ...(roadmap ? { roadmap } : {}),
      scheduler: getSchedulerStatus(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Multi-Week Assessments & Macrocycle Roadmaps
const handleListAssessmentsAndRoadmaps = (_req: express.Request, res: express.Response) => {
  res.json({
    assessments: listAssessments(ASSESSMENT_LIST_LIMIT),
    roadmaps: listRoadmaps(100),
  });
};
app.get('/api/assessments', handleListAssessmentsAndRoadmaps);

app.get('/api/assessments/:id', (req, res) => {
  const assessment = getAssessmentById(req.params.id);
  if (!assessment) {
    res.status(404).json({ error: 'Assessment not found' });
    return;
  }
  res.json({ assessment });
});

app.delete('/api/assessments/:id', (req, res) => {
  const deleted = deleteAssessment(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Assessment not found' });
    return;
  }
  res.json({ ok: true });
});

app.get('/api/roadmaps', handleListAssessmentsAndRoadmaps);

app.get('/api/roadmaps/:id', (req, res) => {
  const roadmap = getRoadmapById(req.params.id);
  if (!roadmap) {
    res.status(404).json({ error: 'Roadmap not found' });
    return;
  }
  res.json({ roadmap });
});

app.delete('/api/roadmaps/:id', (req, res) => {
  const deleted = deleteRoadmap(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Roadmap not found' });
    return;
  }
  res.json({ ok: true });
});

// Toggle workout / strength completion / notes / scheduled time
app.patch('/api/reports/:reportId/workouts/:workoutId', (req, res) => {
  const { reportId, workoutId } = req.params;
  const hasCompleted = typeof req.body?.completed === 'boolean';
  const hasStrengthCompleted = typeof req.body?.strengthCompleted === 'boolean';
  const hasAthleteNotes = typeof req.body?.athleteNotes === 'string';
  const hasScheduledTime =
    req.body?.scheduledTime === null || typeof req.body?.scheduledTime === 'string';

  if (!hasCompleted && !hasStrengthCompleted && !hasAthleteNotes && !hasScheduledTime) {
    res
      .status(400)
      .json({ error: 'Provide completed, strengthCompleted, athleteNotes, or scheduledTime.' });
    return;
  }

  try {
    const updated = updateWorkoutCompletion(reportId, workoutId, {
      ...(hasCompleted ? { completed: req.body.completed } : {}),
      ...(hasStrengthCompleted ? { strengthCompleted: req.body.strengthCompleted } : {}),
      ...(hasAthleteNotes ? { athleteNotes: req.body.athleteNotes } : {}),
      ...(hasScheduledTime ? { scheduledTime: req.body.scheduledTime } : {}),
    });
    if (!updated) {
      res.status(404).json({ error: 'Report or workout not found' });
      return;
    }
    res.json({ report: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// How hard a workout's matched runs were compared with its plan
app.get('/api/reports/:reportId/workouts/:workoutId/effort', async (req, res) => {
  const report = getWeeklyReportById(req.params.reportId);
  const workout = report?.analysis.plan.find((w) => w.id === req.params.workoutId);
  if (!report || !workout) {
    res.status(404).json({ error: 'Report or workout not found' });
    return;
  }
  try {
    const body: WorkoutEffortResponse = { effort: await scoreWorkoutEffort(report, workout) };
    res.json(body);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn('[decisions] Could not score workout effort:', message);
    res.status(502).json({ error: message });
  }
});

// A structured workout's planned steps next to what was run for each
app.get('/api/reports/:reportId/workouts/:workoutId/comparison', (req, res) => {
  const report = getWeeklyReportById(req.params.reportId);
  const workout = report?.analysis.plan.find((w) => w.id === req.params.workoutId);
  if (!report || !workout) {
    res.status(404).json({ error: 'Report or workout not found' });
    return;
  }
  const body: WorkoutComparisonResponse = { comparison: compareWorkout(workout, report.dataSource) };
  res.json(body);
});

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
  res.send(
    buildIcsForReport(
      report,
      getDefaultWorkoutTimes(),
      getAthleteProfile().units,
      getScheduleConfig().timezone || 'UTC'
    )
  );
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
    (requestedId ? sessions.find((s) => s.id === requestedId) : null) ??
    resolveDefaultChatSession(sessions);

  res.json({
    sessions,
    activeSessionId: activeSession?.id ?? null,
    messages: activeSession ? listCoachChatMessages(activeSession.id) : [],
    memories: listCoachMemories(),
    races: listRaces(),
  });
});

// The list alone, for showing whether a reply is waiting without opening a chat.
app.get('/api/coach/sessions', (_req, res) => {
  res.json({ sessions: listCoachChatSessions() });
});

app.post('/api/coach/sessions/:id/read', (req, res) => {
  if (!getCoachChatSessionById(req.params.id)) {
    res.status(404).json({ error: 'Chat session not found' });
    return;
  }
  setCoachChatSessionUnread(req.params.id, false);
  res.json({ sessions: listCoachChatSessions() });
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
  const hasTitle = req.body?.title !== undefined;
  const hasArchived = typeof req.body?.archived === 'boolean';
  if (!hasTitle && !hasArchived) {
    res.status(400).json({ error: 'Provide title or archived state to update.' });
    return;
  }
  let nextTitle: string | undefined;
  if (hasTitle) {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title) {
      res.status(400).json({ error: 'Session title is required.' });
      return;
    }
    nextTitle = title;
  }
  const nextArchivedAt = hasArchived
    ? req.body.archived
      ? (existing.archivedAt ?? new Date().toISOString())
      : null
    : undefined;

  const session = updateCoachChatSession(existing.id, {
    title: nextTitle,
    archivedAt: nextArchivedAt,
    updatedAt: existing.updatedAt,
  });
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
    // Clients that show progress and a Stop button pick the turn's id; older ones send none.
    let turn: ChatTurn | null = null;
    if (body.turnId !== undefined) {
      if (!isValidChatTurnId(body.turnId)) {
        res.status(400).json({ error: 'turnId must be 8 to 64 letters, digits or hyphens.' });
        return;
      }
      turn = beginChatTurn(body.turnId);
      if (!turn) {
        res.status(400).json({ error: 'A turn with this turnId is already running.' });
        return;
      }
    }
    // Older apps also send `reportId`, the plan covering today. Chat always works on the newest
    // plan instead, so it's ignored.
    try {
      const result = await runCoachChatTurn({
        message,
        sessionId,
        allowDemoFallback: false,
        turn: turn ?? undefined,
        tracksUnread: body.tracksUnread === true,
      });
      res.json(result);
    } finally {
      if (turn) endChatTurn(turn);
    }
  } catch (err) {
    if (err instanceof CoachRunStoppedError) {
      res.status(409).json({ error: err.message, code: 'TURN_STOPPED' });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/coach/chat/turns/:turnId', (req, res) => {
  const response: CoachChatTurnResponse = { turn: getChatTurn(req.params.turnId)?.progress ?? null };
  res.set('Cache-Control', 'no-store').json(response);
});

app.post('/api/coach/chat/turns/:turnId/stop', (req, res) => {
  res.json({ stopped: getChatTurn(req.params.turnId)?.stop() ?? false });
});

app.post('/api/coach/chat/messages/:id/apply', async (req, res) => {
  try {
    const result = await applyCoachChatProposal(req.params.id);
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

const coachMemoryLists = (): CoachMemoriesResponse => ({
  memories: listCoachMemories(),
  retired: listRetiredCoachMemories(),
});

app.get('/api/coach/memories', (_req, res) => {
  res.json(coachMemoryLists());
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
  res.status(201).json({ memory, ...coachMemoryLists() });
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
  res.json({ memory: updated, ...coachMemoryLists() });
});

app.post('/api/coach/memories/:id/restore', (req, res) => {
  const memory = restoreCoachMemory(req.params.id);
  if (!memory) {
    res.status(404).json({ error: 'Memory not found' });
    return;
  }
  res.json({ memory, ...coachMemoryLists() });
});

app.delete('/api/coach/memories/:id', (req, res) => {
  const deleted = deleteCoachMemory(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Memory not found' });
    return;
  }
  res.json({ ok: true, ...coachMemoryLists() });
});

// Current VDOT (the coach can also set this on its own from chat, reviews, and assessments)
app.get('/api/vdot', (_req, res) => {
  res.json({ currentVdot: getCurrentVdot(), history: listVdotHistory() });
});

app.put('/api/vdot', (req, res) => {
  const body = req.body ?? {};
  const todayIso = getLocalDateIso(new Date(), getScheduleConfig().timezone);
  const parsed = parseVdotDraft(
    {
      value: typeof body.value === 'number' ? body.value : Number(body.value),
      source: body.source ?? 'manual',
      detail: typeof body.detail === 'string' && body.detail.trim() ? body.detail : 'Entered by hand',
      effortDate:
        typeof body.effortDate === 'string' && body.effortDate.trim() ? body.effortDate : todayIso,
      ...(typeof body.runId === 'string' ? { runId: body.runId } : {}),
    },
    { todayIso }
  );
  if (!parsed.ok || !parsed.draft) {
    res.status(400).json({ error: parsed.ok ? 'VDOT value is required.' : `Invalid VDOT: ${parsed.error}` });
    return;
  }
  const currentVdot = saveCurrentVdot(parsed.draft, { setBy: 'athlete' });
  res.json({ currentVdot, history: listVdotHistory() });
});

app.delete('/api/vdot', (_req, res) => {
  saveCurrentVdot(null, { setBy: 'athlete' });
  res.json({ currentVdot: null, history: listVdotHistory() });
});

// Scheduler status
app.get('/api/scheduler/status', (_req, res) => {
  res.json(getSchedulerStatus());
});

// PWA Web Push notifications
app.get('/api/push/status', (_req, res) => {
  try {
    const vapid = getOrCreateVapidKeys();
    res.json({
      vapidPublicKey: vapid.publicKey,
      config: getPushNotificationConfig(),
      subscriptions: listPushSubscriptionSummaries(),
      apns: getApnsStatus(),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.put('/api/push/config', (req, res) => {
  try {
    const body = req.body ?? {};
    const config = savePushNotificationConfig({
      ...(typeof body.workoutsEnabled === 'boolean'
        ? { workoutsEnabled: body.workoutsEnabled }
        : {}),
      ...(body.workoutLeadMinutes !== undefined
        ? { workoutLeadMinutes: Number(body.workoutLeadMinutes) }
        : {}),
      ...(typeof body.weeklyReviewsEnabled === 'boolean'
        ? { weeklyReviewsEnabled: body.weeklyReviewsEnabled }
        : {}),
      ...(typeof body.assessmentsEnabled === 'boolean'
        ? { assessmentsEnabled: body.assessmentsEnabled }
        : {}),
      ...(typeof body.chatRepliesEnabled === 'boolean'
        ? { chatRepliesEnabled: body.chatRepliesEnabled }
        : {}),
    });
    refreshWorkoutReminderScheduler();
    res.json({
      config,
      settings: getAppSettings(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/push/subscribe', (req, res) => {
  try {
    const body = req.body ?? {};
    const validated = validatePushSubscriptionInput({
      endpoint: body.endpoint,
      keys: body.keys,
    });
    const userAgent = req.get('user-agent') || null;
    const isStandalone = Boolean(body.isStandalone);
    const customLabel =
      typeof body.label === 'string' && body.label.trim() ? body.label.trim() : null;
    const label = customLabel || describePushDeviceLabel(userAgent, isStandalone);

    const subscription = upsertPushSubscription({
      ...validated,
      label,
      userAgent,
    });
    refreshWorkoutReminderScheduler();
    console.log(`[push] Subscribed device "${subscription.label}" (${subscription.endpointHost})`);
    res.status(201).json({
      subscription,
      subscriptions: listPushSubscriptionSummaries(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Native iOS push (APNs). The app registers its device token with its bearer token; see
// MOBILE_API.md → Push notifications. Devices registered by a bearer session are removed when
// that session is revoked.
app.post('/api/push/apns/register', (req: AuthenticatedRequest, res) => {
  try {
    const body = req.body ?? {};
    const deviceToken = normalizeApnsDeviceToken(body.deviceToken);
    const bundleId = normalizeApnsBundleId(body.bundleId);
    const environment = normalizeApnsEnvironment(body.environment);
    const customLabel =
      typeof body.label === 'string' && body.label.trim() ? body.label.trim() : null;
    const label = customLabel || req.authSession?.label || 'SlopMiles for iOS';

    const device = upsertApnsDevice({
      deviceToken,
      bundleId,
      environment,
      label,
      authSessionId: req.authSession?.id ?? null,
    });
    refreshWorkoutReminderScheduler();
    console.log(`[push] Registered iOS device "${device.label}" (${environment}).`);
    res.status(201).json({
      device,
      subscriptions: listPushSubscriptionSummaries(),
      apns: getApnsStatus(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/push/apns/unregister', (req, res) => {
  let removed = false;
  try {
    if (typeof req.body?.deviceToken === 'string' && req.body.deviceToken.trim()) {
      removed = deleteApnsDeviceByToken(normalizeApnsDeviceToken(req.body.deviceToken));
    } else if (typeof req.body?.id === 'string' && req.body.id.trim()) {
      removed = deleteApnsDeviceById(req.body.id.trim());
    } else {
      res.status(400).json({ error: 'Provide deviceToken or id to unregister.' });
      return;
    }
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }
  refreshWorkoutReminderScheduler();
  res.json({ ok: true, removed, subscriptions: listPushSubscriptionSummaries() });
});

app.post('/api/push/unsubscribe', (req, res) => {
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
  const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
  if (!endpoint && !id) {
    res.status(400).json({ error: 'Provide endpoint or id to unsubscribe.' });
    return;
  }
  const removed = endpoint
    ? deletePushSubscriptionByEndpoint(endpoint)
    : deletePushSubscriptionById(id) || deleteApnsDeviceById(id);
  refreshWorkoutReminderScheduler();
  res.json({
    ok: true,
    removed,
    subscriptions: listPushSubscriptionSummaries(),
  });
});

app.delete('/api/push/subscriptions/:id', (req, res) => {
  const id = String(req.params.id || '').trim();
  const deleted = deletePushSubscriptionById(id) || deleteApnsDeviceById(id);
  if (!deleted) {
    res.status(404).json({ error: 'Push subscription not found.' });
    return;
  }
  refreshWorkoutReminderScheduler();
  res.json({
    ok: true,
    subscriptions: listPushSubscriptionSummaries(),
  });
});

app.post('/api/push/test', async (req, res) => {
  try {
    const endpoint =
      typeof req.body?.endpoint === 'string' && req.body.endpoint.trim()
        ? req.body.endpoint.trim()
        : undefined;
    const id =
      typeof req.body?.id === 'string' && req.body.id.trim() ? req.body.id.trim() : undefined;
    const result = await sendTestPushNotification({ endpoint, id });
    res.json({
      ...result,
      subscriptions: listPushSubscriptionSummaries(),
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      sent: 0,
      failed: 1,
      removed: 0,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

// Permanently delete all user training data while preserving connections, settings, and auth
app.delete('/api/data', (_req, res) => {
  if (getSchedulerStatus().isRunningNow) {
    res.status(409).json({
      error:
        'Cannot delete data while a review or assessment is in progress. Please wait for it to finish.',
    });
    return;
  }
  clearShoeCurationQueue();
  cancelGarminSync();
  const deleted = deleteAllUserData();
  resetSchedulerRunState();
  console.log('[data] Deleted all user training data (connections and settings preserved):', deleted);
  res.json({
    ok: true,
    deleted,
    scheduler: getSchedulerStatus(),
    settings: getAppSettings(),
  });
});

// Return JSON 404 for any unmatched /api/* route instead of falling through to the SPA HTML.
app.all('/api/{*splat}', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Dynamic PWA manifest and themed fallback icons (always reflects active theme)
const publicDir = path.resolve(process.cwd(), 'public');

function resolveRequestedThemeColor(req: express.Request): ThemeColorId {
  const queryTheme = typeof req.query.theme === 'string' ? req.query.theme.trim() : '';
  return isThemeColorId(queryTheme) ? queryTheme : getThemeColor();
}

function resolvePwaIconAssetPath(themeColor: ThemeColorId, variant: PwaIconVariant): string | null {
  const fileName = getPwaIconFileName(themeColor, variant);
  const candidates = [
    path.join(clientDist, 'pwa-icons', fileName),
    path.join(publicDir, 'pwa-icons', fileName),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

app.get('/manifest.webmanifest', (req, res) => {
  const themeColor = resolveRequestedThemeColor(req);
  const themeMode = getThemeMode();
  const manifest = buildWebAppManifest(themeColor, themeMode);
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(JSON.stringify(manifest, null, 2));
});

const dynamicPwaIconRoutes: Array<{ route: string; variant: PwaIconVariant }> = [
  { route: '/apple-touch-icon.png', variant: 'apple-touch-icon' },
  { route: '/pwa-192.png', variant: '192' },
  { route: '/pwa-512.png', variant: '512' },
  { route: '/pwa-maskable-512.png', variant: 'maskable-512' },
];

for (const { route, variant } of dynamicPwaIconRoutes) {
  app.get(route, (req, res, next) => {
    const themeColor = resolveRequestedThemeColor(req);
    const iconPath = resolvePwaIconAssetPath(themeColor, variant);
    if (!iconPath) {
      next();
      return;
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(iconPath);
  });
}

// Serve built frontend in production
app.get('/favicon.ico', (_req, res) => {
  res.status(204).end();
});

if (fs.existsSync(clientDist)) {
  const swPath = path.join(clientDist, 'sw.js');
  app.get('/sw.js', (_req, res, next) => {
    if (!fs.existsSync(swPath)) {
      next();
      return;
    }
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(swPath);
  });
  const assetsDir = path.join(clientDist, 'assets');
  if (fs.existsSync(assetsDir)) {
    app.use('/assets', express.static(assetsDir, { maxAge: '1y', immutable: true }));
  }
  // A script from an older build is gone. Say so, rather than sending the page below in its place.
  app.use('/assets', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).end();
  });
  app.use(express.static(clientDist, { index: false }));
  app.get('/{*splat}', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(clientIndexPath);
  });
}

app.use('/api', (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const rawStatus =
    typeof err === 'object' && err !== null
      ? ((err as { status?: unknown; statusCode?: unknown }).status ??
          (err as { statusCode?: unknown }).statusCode)
      : undefined;
  const status =
    typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500;
  res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
});

// Clean up any leftover scratch workspaces & expired auth tokens on startup
cleanupStaleWorkspaces();
for (const run of markInterruptedCoachRuns()) {
  console.warn(`[coach] The server stopped during "${run.label}" (started ${run.startedAt}); nothing from it was saved.`);
}
purgeExpiredAuthRecords();
// Plans saved by older versions know only one run per workout; add the rest of that day's runs.
syncMatchedRunsToReports({ reportLimit: -1 });

// Start cron scheduler & HTTP server
refreshWeeklyScheduler();

const server = app.listen(PORT, HOST, () => {
  console.log(`[api] SlopMiles server listening on http://${HOST}:${PORT}`);
  if (isAuthDisabled()) {
    console.warn('[auth] AUTH_DISABLED=true — website authentication is disabled.');
  } else {
    console.log('[auth] Website auth enabled. Generate a one-time login link with: npm run auth:link');
  }
  startShoeCuration();
  startModelRefresh();
});

let shuttingDown = false;
function gracefulShutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[api] Received ${signal}, shutting down cleanly...`);
  stopWeeklyScheduler();
  stopShoeCuration();
  stopModelRefresh();
  closeApnsConnections();
  killAllCliProcesses();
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
