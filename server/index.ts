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
  MobilePairingCodeResponse,
  MobilePairingStatusResponse,
  ServerMetaResponse,
  ThemeColorId,
} from '../shared/types.js';
import {
  closeDb,
  consumeAuthLoginCode,
  createAuthLoginCode,
  getAppleHealthStatus,
  getGarminStatus,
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
  deleteRoadmap,
  getAppSettings,
  getAssessmentById,
  getCoachChatSessionById,
  getCoachMemoryById,
  getDataSource,
  saveClaudeModel,
  saveClaudeChatModel,
  saveClaudeEffort,
  saveClaudeChatEffort,
  saveClaudeSummaryModel,
  saveClaudeSummaryEffort,
  saveClaudeCliPath,
  getPushNotificationConfig,
  getRoadmapById,
  getScheduleConfig,
  getShoeById,
  getShoeImageMeta,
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
  listShoesWithStats,
  ASSESSMENT_LIST_LIMIT,
  listUnread,
  getLatestCoachReport,
  isCoachEnabled,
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
  saveCoachMemory,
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
  saveLiveRunsCache,
  savePiChatModel,
  savePiChatThinkingLevel,
  savePiCliPath,
  savePiModel,
  savePiThinkingLevel,
  savePushNotificationConfig,
  setShoeImageMeta,
  SUPPORTED_AI_PROVIDERS,
  setCoachChatSessionUnread,
  updateCoachChatSession,
  upsertApnsDevice,
  upsertPushSubscription,
  saveCoachEnabled,
  withTransaction,
} from './db.js';
import { saveHandBuiltWorkouts } from './services/coachTakeover.js';
import { assertCoachEnabled, CoachOffError } from './services/coachSwitch.js';
import { findWorkout } from '../shared/doubles.js';
import { resolveDefaultChatSession } from '../shared/chatSessions.js';
import { API_VERSION, MIN_SUPPORTED_API_VERSION } from '../shared/apiVersion.js';
import {
  buildMobilePairingUri,
  isLoopbackServerUrl,
  normalizeServerBaseUrl,
} from '../shared/pairing.js';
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
  endChatTurn,
  getChatTurn,
  hasActiveChatTurn,
  isValidChatTurnId,
} from './services/chatTurns.js';
import { cleanupStaleWorkspaces } from './services/coachWorkspace.js';
import { isDemoDataAvailable } from './services/demoData.js';
import { getLocalDateIso } from './services/weeklyCoach.js';
import {
  applyTrainingSettings,
  type TrainingHost,
  TrainingRequestError,
  trainingRoutes,
} from './trainingRoutes.js';
import { processDeltaSync, readSyncBlob, storeSyncBlob, SyncRequestError } from './services/sync.js';
import { syncLiveRuns, syncMatchedRunsToReports } from './services/runSync.js';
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
import { normalizePushRelay } from './services/pushRelay.js';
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
const DELTA_SYNC_PATH = '/api/sync';
const BLOB_PATH_RE = /^\/api\/blobs\/[a-fA-F0-9]{64}$/;
const SHOE_IMAGE_PATH_RE = /^\/api\/shoes\/[^/]+\/image$/;
const SHOE_UPSERT_PATH_RE = /^\/api\/shoes(?:\/[^/]+)?$/;
const defaultJsonParser = express.json({ limit: '2mb' });
const shoeJsonParser = express.json({ limit: '7mb' });
const syncJsonParser = express.json({ limit: '50mb' });
// Apple Health, delta sync, blob, and shoe (image) uploads parse their own larger/raw bodies after authentication.
app.use((req, res, next) => {
  if (
    req.path === APPLE_HEALTH_SYNC_PATH ||
    req.path === DELTA_SYNC_PATH ||
    BLOB_PATH_RE.test(req.path) ||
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
    sendCoachError(res, err, 500);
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

/** Turns the coach on or off, and what runs on its own with it. */
function switchCoach(enabled: boolean, keepPlannedWorkouts: boolean): void {
  if (enabled === isCoachEnabled()) return;
  if (!enabled && (getSchedulerStatus().isRunningNow || hasActiveChatTurn())) {
    throw new CoachBusyError();
  }
  withTransaction(() => {
    if (enabled && keepPlannedWorkouts) saveHandBuiltWorkouts(() => crypto.randomUUID());
    saveCoachEnabled(enabled);
  });
  refreshWeeklyScheduler();
  if (enabled) {
    startShoeCuration();
    startModelRefresh();
  } else {
    clearShoeCurationQueue();
  }
}

class CoachBusyError extends Error {
  constructor() {
    super('The coach is working right now. Turn it off when it has finished.');
  }
}

/** Answers for a route that needs the coach. `COACH_OFF` tells the clients to offer turning it on. */
function sendCoachError(res: express.Response, err: unknown, status = 400): void {
  if (err instanceof CoachOffError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  res
    .status(err instanceof CoachBusyError ? 409 : status)
    .json({ error: err instanceof Error ? err.message : String(err) });
}

app.put('/api/settings', (req, res) => {
  try {
    const body = req.body ?? {};
    if (
      body.coachEnabled === false &&
      isCoachEnabled() &&
      (getSchedulerStatus().isRunningNow || hasActiveChatTurn())
    ) {
      throw new CoachBusyError();
    }
    const updatedReports = applyTrainingSettings(body, trainingHost);
    if (typeof body.coachEnabled === 'boolean') {
      switchCoach(body.coachEnabled, body.keepPlannedWorkouts === true);
    }
    if (
      typeof body.aiProvider === 'string' &&
      (SUPPORTED_AI_PROVIDERS as readonly string[]).includes(body.aiProvider)
    ) {
      saveAiProvider(body.aiProvider as AiProviderMode);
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
    res.json({
      settings: getAppSettings(),
      scheduler: getSchedulerStatus(),
      ...(updatedReports.length > 0 ? { updatedReports } : {}),
    });
  } catch (err) {
    sendCoachError(res, err);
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

// Runs, plans, races, shoes, courses, saved workouts and VDOT: the part of the API that the iPhone
// app also answers by itself, without a server.
const trainingHost: TrainingHost = {
  newId: () => crypto.randomUUID(),
  runsChanged: (input) => maybeTriggerAutoAmendmentForPreviousWeek(input),
  scheduleChanged: refreshWeeklyScheduler,
  dataSourceChanged: refreshGarminSyncScheduler,
  remindersChanged: refreshWorkoutReminderScheduler,
  shoePhotos: {
    read: parseShoeImageDataUrl,
    save: (shoeId, photo) => storeShoePhoto(shoeId, photo as Buffer),
  },
  shoePhotoRemoved: cancelShoeCuration,
};

function storeShoePhoto(shoeId: string, photo: Buffer): void {
  setShoeImageMeta(shoeId, saveShoeImageBuffer(shoeId, photo, getShoeImageMeta(shoeId)?.filename));
  queueShoeCuration(shoeId);
}

for (const route of trainingRoutes(trainingHost)) {
  const handler = async (req: AuthenticatedRequest, res: express.Response) => {
    try {
      const result = await route.handle({
        params: req.params as Record<string, string>,
        query: req.query,
        body: req.body,
        sessionId: req.authSession?.id,
      });
      res.status(result.status ?? 200).set(result.headers ?? {});
      if (result.contentType) res.type(result.contentType).send(result.body);
      else res.json(result.body);
    } catch (err) {
      const known = err instanceof TrainingRequestError ? err : null;
      res.status(known?.status ?? 500).json({
        error: err instanceof Error ? err.message : String(err),
        ...(known?.code ? { code: known.code } : {}),
      });
    }
  };
  const bodyParser =
    route.path === APPLE_HEALTH_SYNC_PATH
      ? [express.json({ limit: '25mb' })]
      : route.path.startsWith('/api/shoes')
        ? [shoeJsonParser]
        : [];
  app[route.method](route.path, ...bodyParser, handler);
}

// Unified local-first delta sync (`/api/sync`) and content-addressed blobs (`/api/blobs/:hash`).
app.post(DELTA_SYNC_PATH, syncJsonParser, (req, res) => {
  try {
    const result = processDeltaSync(req.body);
    if (!req.body?.check) {
      refreshGarminSyncScheduler();
      refreshWeeklyScheduler();
      refreshWorkoutReminderScheduler();
    }
    res.json(result);
  } catch (err) {
    if (err instanceof SyncRequestError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/blobs/:hash', (req, res) => {
  const hash = String(req.params.hash || '').trim().toLowerCase();
  const blob = readSyncBlob(hash);
  if (!blob) {
    res.status(404).json({ error: 'Blob not found' });
    return;
  }
  res.setHeader('Content-Type', blob.mime);
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.send(blob.buffer);
});

app.put(
  '/api/blobs/:hash',
  express.raw({ type: ['image/*', 'application/octet-stream'], limit: MAX_SHOE_IMAGE_BYTES }),
  (req, res) => {
    const hash = String(req.params.hash || '').trim().toLowerCase();
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: 'Binary image body is required.' });
      return;
    }
    try {
      const saved = storeSyncBlob(hash, req.body, {
        onShoeImageLinked: (shoeId) => queueShoeCuration(shoeId),
      });
      res.json({ ok: true, ...saved });
    } catch (err) {
      if (err instanceof SyncRequestError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }
);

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

// Shoe photos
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
      storeShoePhoto(existing.id, buffer);
      const shoes = listShoesWithStats();
      const shoe = shoes.find((s) => s.id === existing.id) ?? getShoeById(existing.id);
      res.json({ shoe, shoes });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }
);

app.post('/api/assessments/:id/read', (req, res) => {
  if (!markRead('assessments', req.params.id)) {
    res.status(404).json({ error: 'Assessment not found' });
    return;
  }
  res.json(listUnread());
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
  const isLatestReport = getLatestCoachReport(report.dataSource)?.id === report.id;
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
    sendCoachError(res, err);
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

// How hard a workout's matched runs were compared with its plan
app.get('/api/reports/:reportId/workouts/:workoutId/effort', async (req, res) => {
  const report = getWeeklyReportById(req.params.reportId);
  const workout = report && findWorkout(report.analysis.plan, req.params.workoutId);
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
    assertCoachEnabled();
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
    const turnId: unknown = body.turnId ?? crypto.randomUUID();
    if (!isValidChatTurnId(turnId)) {
      res.status(400).json({ error: 'turnId must be 8 to 64 letters, digits or hyphens.' });
      return;
    }
    const turn = beginChatTurn(turnId);
    if (!turn) {
      res.status(400).json({ error: 'A turn with this turnId is already running.' });
      return;
    }
    // Older apps also send `reportId`, the plan covering today. Chat always works on the newest
    // plan instead, so it's ignored.
    try {
      const result = await runCoachChatTurn({
        message,
        sessionId,
        allowDemoFallback: false,
        turn,
        tracksUnread: body.tracksUnread === true,
      });
      res.json(result);
    } finally {
      endChatTurn(turn);
    }
  } catch (err) {
    if (err instanceof CoachRunStoppedError) {
      res.status(409).json({ error: err.message, code: 'TURN_STOPPED' });
      return;
    }
    sendCoachError(res, err);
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
    sendCoachError(res, err);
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
    const relay = normalizePushRelay(body.relay);
    const customLabel =
      typeof body.label === 'string' && body.label.trim() ? body.label.trim() : null;
    const label = customLabel || req.authSession?.label || 'SlopMiles for iOS';

    const device = upsertApnsDevice({
      deviceToken,
      bundleId,
      environment,
      label,
      authSessionId: req.authSession?.id ?? null,
      relay,
    });
    refreshWorkoutReminderScheduler();
    console.log(`[push] Registered iOS device "${device.label}" (${device.endpointHost}).`);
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
