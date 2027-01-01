import crypto from 'node:crypto';
import fs from 'node:fs';
import http2 from 'node:http2';
import path from 'node:path';
import type { ApnsEnvironment, ApnsStatus } from '../../shared/types.js';

/**
 * Native push for the iOS app through the Apple Push Notification service (APNs), using
 * token-based authentication (an ES256 JWT signed with an APNs auth key, `AuthKey_<KEYID>.p8`).
 *
 * Configuration (see DEPLOY.md → Native iOS push):
 * - `APNS_KEY_ID`: the key's 10-character Key ID.
 * - `APNS_TEAM_ID`: the 10-character Apple Developer Team ID.
 * - The key itself, first match wins: `APNS_KEY` (PEM contents; `\n` escapes allowed),
 *   `APNS_KEY_PATH`, or `AuthKey_<APNS_KEY_ID>.p8` in the data directory.
 *
 * The APNs topic is the bundle identifier each device registers with, so a renamed bundle
 * identifier needs no server change.
 */

const APNS_ORIGINS: Record<ApnsEnvironment, string> = {
  production: 'https://api.push.apple.com',
  development: 'https://api.sandbox.push.apple.com',
};

/** Apple rejects provider tokens older than an hour and throttles refreshes under 20 minutes. */
const PROVIDER_TOKEN_LIFETIME_SECONDS = 45 * 60;
const APNS_REQUEST_TIMEOUT_MS = 15_000;
const APNS_IDLE_SESSION_MS = 60_000;
const MAX_ALERT_BODY_CHARS = 1_000;
const MAX_COLLAPSE_ID_BYTES = 64;

export interface ApnsCredentials {
  keyId: string;
  teamId: string;
  privateKey: crypto.KeyObject;
}

type ApnsConfigResult =
  | { configured: true; credentials: ApnsCredentials }
  | { configured: false; error?: string };

let cachedConfig: ApnsConfigResult | null = null;
let cachedProviderToken: { token: string; keyId: string; teamId: string; issuedAt: number } | null =
  null;

/** Clears cached credentials and provider tokens (tests, or after changing env vars). */
export function resetApnsConfigCache(): void {
  cachedConfig = null;
  cachedProviderToken = null;
}

function dataDir(): string {
  return path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
}

function readKeyPem(keyId: string): { pem: string } | { error: string } | null {
  const inline = process.env.APNS_KEY?.trim();
  if (inline) return { pem: inline.replace(/\\n/g, '\n') };

  const explicitPath = process.env.APNS_KEY_PATH?.trim();
  const candidate = explicitPath || path.join(dataDir(), `AuthKey_${keyId}.p8`);
  try {
    return { pem: fs.readFileSync(candidate, 'utf8') };
  } catch (err) {
    if (!explicitPath && (err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return {
      error: `Couldn't read the APNs key at ${candidate}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function loadApnsConfig(): ApnsConfigResult {
  const keyId = process.env.APNS_KEY_ID?.trim() ?? '';
  const teamId = process.env.APNS_TEAM_ID?.trim() ?? '';
  const anyKeySource = Boolean(process.env.APNS_KEY?.trim() || process.env.APNS_KEY_PATH?.trim());

  if (!keyId && !teamId && !anyKeySource) {
    return { configured: false };
  }
  if (!/^[A-Z0-9]{10}$/.test(keyId)) {
    return { configured: false, error: 'APNS_KEY_ID must be the 10-character Key ID of your APNs key.' };
  }
  if (!/^[A-Z0-9]{10}$/.test(teamId)) {
    return { configured: false, error: 'APNS_TEAM_ID must be your 10-character Apple Developer Team ID.' };
  }

  const key = readKeyPem(keyId);
  if (!key) {
    return {
      configured: false,
      error: `No APNs key found. Put AuthKey_${keyId}.p8 in the data directory, or set APNS_KEY_PATH or APNS_KEY.`,
    };
  }
  if ('error' in key) return { configured: false, error: key.error };

  try {
    const privateKey = crypto.createPrivateKey({ key: key.pem, format: 'pem' });
    if (privateKey.asymmetricKeyType !== 'ec') {
      return { configured: false, error: 'The APNs key must be an EC P-256 (.p8) key.' };
    }
    return { configured: true, credentials: { keyId, teamId, privateKey } };
  } catch (err) {
    return {
      configured: false,
      error: `The APNs key is not a valid .p8 private key: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Caches a working configuration; a missing one is re-checked so a newly added key is picked up. */
function getApnsConfig(): ApnsConfigResult {
  if (cachedConfig?.configured) return cachedConfig;
  cachedConfig = loadApnsConfig();
  return cachedConfig;
}

export function getApnsStatus(): ApnsStatus {
  const config = getApnsConfig();
  if (config.configured) return { configured: true, relay: true };
  return { configured: false, ...(config.error ? { error: config.error } : {}), relay: true };
}

/** The provider JWT APNs expects in `authorization: bearer <token>` (ES256, `kid` + `iss` + `iat`). */
export function buildApnsProviderToken(params: {
  credentials: ApnsCredentials;
  nowSeconds?: number;
}): string {
  const { keyId, teamId, privateKey } = params.credentials;
  const iat = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  const unsigned = `${encode({ alg: 'ES256', kid: keyId })}.${encode({ iss: teamId, iat })}`;
  const signature = crypto.sign('sha256', Buffer.from(unsigned, 'utf8'), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${unsigned}.${signature.toString('base64url')}`;
}

function currentProviderToken(credentials: ApnsCredentials, nowSeconds: number): string {
  const cached = cachedProviderToken;
  if (
    cached &&
    cached.keyId === credentials.keyId &&
    cached.teamId === credentials.teamId &&
    nowSeconds - cached.issuedAt < PROVIDER_TOKEN_LIFETIME_SECONDS
  ) {
    return cached.token;
  }
  const token = buildApnsProviderToken({ credentials, nowSeconds });
  cachedProviderToken = { token, keyId: credentials.keyId, teamId: credentials.teamId, issuedAt: nowSeconds };
  return token;
}

/** Device tokens are hex strings (32 bytes today; Apple says not to hard-code the length). */
export function normalizeApnsDeviceToken(raw: unknown): string {
  const token = typeof raw === 'string' ? raw.replace(/[\s<>]/g, '').toLowerCase() : '';
  if (!/^[0-9a-f]{32,400}$/.test(token) || token.length % 2 !== 0) {
    throw new Error('A valid hex APNs device token is required.');
  }
  return token;
}

export function normalizeApnsBundleId(raw: unknown): string {
  const bundleId = typeof raw === 'string' ? raw.trim() : '';
  if (!/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(bundleId) || bundleId.length > 155) {
    throw new Error('A valid app bundle identifier is required.');
  }
  return bundleId;
}

export function normalizeApnsEnvironment(raw: unknown): ApnsEnvironment {
  if (raw === 'development' || raw === 'sandbox') return 'development';
  if (raw === 'production' || raw === undefined || raw === null || raw === '') return 'production';
  throw new Error('environment must be "development" or "production".');
}

export interface ApnsAlertPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  category: string;
}

/** The JSON body APNs delivers to the app: a standard alert plus the web route to open on tap. */
export function buildApnsPayload(payload: ApnsAlertPayload): Record<string, unknown> {
  const body =
    payload.body.length > MAX_ALERT_BODY_CHARS
      ? `${payload.body.slice(0, MAX_ALERT_BODY_CHARS - 1)}…`
      : payload.body;
  return {
    aps: {
      alert: { title: payload.title, body },
      sound: 'default',
      'thread-id': payload.category,
    },
    url: payload.url,
    category: payload.category,
    tag: payload.tag,
  };
}

function truncateUtf8(value: string, maxBytes: number): string {
  let out = value;
  while (Buffer.byteLength(out, 'utf8') > maxBytes) out = out.slice(0, -1);
  return out;
}

// ---------------------------------------------------------------------------
// Transport (HTTP/2, injectable for tests)
// ---------------------------------------------------------------------------

export interface ApnsHttpRequest {
  origin: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

export interface ApnsHttpResponse {
  status: number;
  body: string;
}

export type ApnsTransport = (request: ApnsHttpRequest) => Promise<ApnsHttpResponse>;

const http2Sessions = new Map<string, http2.ClientHttp2Session>();

function getHttp2Session(origin: string): http2.ClientHttp2Session {
  const existing = http2Sessions.get(origin);
  if (existing && !existing.closed && !existing.destroyed) return existing;

  const session = http2.connect(origin);
  const forget = () => {
    if (http2Sessions.get(origin) === session) http2Sessions.delete(origin);
  };
  session.on('error', forget);
  session.on('close', forget);
  session.on('goaway', forget);
  // Close idle connections; a single-user server sends a handful of pushes a day.
  session.setTimeout(APNS_IDLE_SESSION_MS, () => session.close());
  session.unref();
  http2Sessions.set(origin, session);
  return session;
}

export const http2ApnsTransport: ApnsTransport = (request) =>
  new Promise((resolve, reject) => {
    let session: http2.ClientHttp2Session;
    try {
      session = getHttp2Session(request.origin);
    } catch (err) {
      reject(err);
      return;
    }

    const stream = session.request({
      ':method': 'POST',
      ':path': request.path,
      ...request.headers,
    });
    let status = 0;
    let body = '';
    stream.setEncoding('utf8');
    stream.setTimeout(APNS_REQUEST_TIMEOUT_MS, () => {
      stream.close(http2.constants.NGHTTP2_CANCEL);
      reject(new Error('APNs request timed out.'));
    });
    stream.on('response', (headers) => {
      status = Number(headers[':status']) || 0;
    });
    stream.on('data', (chunk: string) => {
      body += chunk;
    });
    stream.on('end', () => resolve({ status, body }));
    stream.on('error', reject);
    stream.end(request.body);
  });

/** Closes pooled HTTP/2 connections (tests and shutdown). */
export function closeApnsConnections(): void {
  for (const session of http2Sessions.values()) session.close();
  http2Sessions.clear();
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export interface ApnsSendResult {
  ok: boolean;
  statusCode: number;
  /** The device token is gone (app deleted, notifications reset): remove the device. */
  expired: boolean;
  /** Set when the token turned out to belong to the other APNs environment. */
  environment?: ApnsEnvironment;
  reason?: string;
  error?: string;
}

/**
 * The auth key is limited to the other APNs environment (keys can be Sandbox, Production or both).
 * Apple documents `BadEnvironmentKeyIdInToken` but also sends `BadEnvironmentKeyInToken`.
 */
function isKeyEnvironmentMismatch(reason: string | undefined): boolean {
  return reason === 'BadEnvironmentKeyInToken' || reason === 'BadEnvironmentKeyIdInToken';
}

function describeApnsFailure(
  status: number,
  reason: string | undefined,
  environment: ApnsEnvironment
): string {
  if (isKeyEnvironmentMismatch(reason)) {
    const [missing, builds] =
      environment === 'production'
        ? ['Production', 'TestFlight and App Store']
        : ['Sandbox', 'Xcode'];
    return `APNs: the server's key doesn't cover ${missing}, which ${builds} builds of the app use. Create an APNs key for both Sandbox and Production in your Apple Developer account, then update the .p8 file and APNS_KEY_ID on the server and restart it.`;
  }
  switch (reason) {
    case 'DeviceTokenNotForTopic':
      return 'APNs: the device token does not match the app bundle identifier. Is APNS_TEAM_ID the team that signs the app?';
    case 'InvalidProviderToken':
      return 'APNs rejected the provider token. Check APNS_KEY_ID, APNS_TEAM_ID and the .p8 key.';
    case 'TopicDisallowed':
      return 'APNs: this key may not send to the app. Enable Push Notifications for its App ID.';
    case 'BadDeviceToken':
      return 'APNs: unknown device token.';
    case 'Unregistered':
      return 'APNs: the app is no longer registered for notifications on this device.';
    default:
      return reason ? `APNs HTTP ${status}: ${reason}` : `APNs returned HTTP ${status}`;
  }
}

async function postToApns(
  device: { deviceToken: string; bundleId: string },
  environment: ApnsEnvironment,
  headers: Record<string, string>,
  body: string,
  transport: ApnsTransport
): Promise<{ status: number; reason?: string } | { error: string }> {
  try {
    const response = await transport({
      origin: APNS_ORIGINS[environment],
      path: `/3/device/${device.deviceToken}`,
      headers: { ...headers, 'apns-topic': device.bundleId },
      body,
    });
    let reason: string | undefined;
    if (response.body) {
      try {
        const parsed = JSON.parse(response.body) as { reason?: unknown };
        if (typeof parsed.reason === 'string') reason = parsed.reason;
      } catch {
        reason = response.body.slice(0, 120);
      }
    }
    return { status: response.status, reason };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export async function sendApnsNotification(
  device: { deviceToken: string; bundleId: string; environment: ApnsEnvironment },
  payload: ApnsAlertPayload,
  options?: {
    ttlSeconds?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    credentials?: ApnsCredentials;
    transport?: ApnsTransport;
    nowSeconds?: number;
  }
): Promise<ApnsSendResult> {
  let credentials = options?.credentials;
  if (!credentials) {
    const config = getApnsConfig();
    if (!config.configured) {
      return {
        ok: false,
        statusCode: 0,
        expired: false,
        error:
          config.error ??
          'Native push is not set up on the server. Set APNS_KEY_ID and APNS_TEAM_ID and add the .p8 key (DEPLOY.md).',
      };
    }
    credentials = config.credentials;
  }

  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttlSeconds = Math.max(0, Math.round(options?.ttlSeconds ?? 86_400));
  const urgency = options?.urgency ?? 'normal';
  // Explicit credentials (tests) are signed fresh; the configured key reuses a cached token.
  const providerToken = options?.credentials
    ? buildApnsProviderToken({ credentials, nowSeconds })
    : currentProviderToken(credentials, nowSeconds);
  const headers: Record<string, string> = {
    authorization: `bearer ${providerToken}`,
    'apns-push-type': 'alert',
    'apns-priority': urgency === 'low' || urgency === 'very-low' ? '5' : '10',
    'apns-expiration': String(ttlSeconds === 0 ? 0 : nowSeconds + ttlSeconds),
    'content-type': 'application/json',
  };
  const collapseId = truncateUtf8(payload.tag, MAX_COLLAPSE_ID_BYTES);
  if (collapseId) headers['apns-collapse-id'] = collapseId;
  const body = JSON.stringify(buildApnsPayload(payload));
  const transport = options?.transport ?? http2ApnsTransport;

  const attempt = (environment: ApnsEnvironment) =>
    postToApns(device, environment, headers, body, transport);

  let environment = device.environment;
  let response = await attempt(environment);

  // A token from an Xcode build belongs to the sandbox and one from TestFlight/App Store to
  // production. If the app guessed wrong, try the other environment once and remember it.
  if (!('error' in response) && response.status === 400 && response.reason === 'BadDeviceToken') {
    const other: ApnsEnvironment = environment === 'production' ? 'development' : 'production';
    const retry = await attempt(other);
    if (!('error' in retry) && (retry.status === 200 || retry.reason !== 'BadDeviceToken')) {
      environment = other;
      response = retry;
    }
  } else if (!('error' in response) && isKeyEnvironmentMismatch(response.reason)) {
    // Apple rejects the key before looking at the device token, so a wrong guess can also end up
    // here. Switch only if the other environment knows the token; otherwise the key is at fault.
    const other: ApnsEnvironment = environment === 'production' ? 'development' : 'production';
    const retry = await attempt(other);
    if (!('error' in retry) && (retry.status === 200 || retry.status === 410)) {
      environment = other;
      response = retry;
    }
  }

  if ('error' in response) {
    return { ok: false, statusCode: 0, expired: false, error: `APNs: ${response.error}` };
  }

  const switched = environment !== device.environment ? { environment } : {};
  if (response.status === 200) {
    return { ok: true, statusCode: 200, expired: false, ...switched };
  }

  const expired =
    response.status === 410 ||
    (response.status === 400 && response.reason === 'BadDeviceToken');
  return {
    ok: false,
    statusCode: response.status,
    expired,
    ...switched,
    ...(response.reason ? { reason: response.reason } : {}),
    error: describeApnsFailure(response.status, response.reason, environment),
  };
}
