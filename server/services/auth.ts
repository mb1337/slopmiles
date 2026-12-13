import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import type express from 'express';
import { isLoopbackServerUrl, normalizeServerBaseUrl } from '../../shared/pairing.js';
import type { AuthSessionSummary } from '../../shared/types.js';
import { getAuthSessionByToken } from '../db.js';

export const SESSION_COOKIE_NAME = 'slopmiles_session';
// RFC 6265bis caps browser cookie Max-Age at 400 days.
export const MAX_COOKIE_DAYS = 400;
export const COOKIE_REFRESH_INTERVAL_MS = 12 * 60 * 60_000; // Re-issue cookie at most once per 12h

export interface SessionTtlConfig {
  /** null means sessions never expire in SQLite (sliding 400-day browser cookie) */
  sessionTtlDays: number | null;
  /** Max-Age in days sent on Set-Cookie (capped at 400 days per browser spec) */
  cookieMaxAgeDays: number;
}

export function parseSessionTtlConfig(raw?: string): SessionTtlConfig {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (!normalized || normalized === '0' || normalized === 'never' || normalized === 'none' || normalized === 'infinite') {
    return { sessionTtlDays: null, cookieMaxAgeDays: MAX_COOKIE_DAYS };
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return { sessionTtlDays: null, cookieMaxAgeDays: MAX_COOKIE_DAYS };
  }
  const clamped = Math.max(1, Math.min(MAX_COOKIE_DAYS, Math.round(parsed)));
  return { sessionTtlDays: clamped, cookieMaxAgeDays: clamped };
}

const sessionTtlConfig = parseSessionTtlConfig(process.env.AUTH_SESSION_DAYS);
export const SESSION_TTL_DAYS: number | null = sessionTtlConfig.sessionTtlDays;
export const SESSION_COOKIE_MAX_AGE_DAYS: number = sessionTtlConfig.cookieMaxAgeDays;

const lastCookieRefreshMsBySessionId = new Map<string, number>();

export function clearSessionRefreshTracker(sessionId?: string): void {
  if (sessionId) {
    lastCookieRefreshMsBySessionId.delete(sessionId);
  } else {
    lastCookieRefreshMsBySessionId.clear();
  }
}

export function isAuthDisabled(): boolean {
  return ['true', '1'].includes((process.env.AUTH_DISABLED || '').trim().toLowerCase());
}

/**
 * Resolves Express's `trust proxy` setting so `req.ip` and `req.protocol` only trust
 * local proxies (e.g. Tailscale Serve on loopback or the Docker bridge) instead of letting
 * arbitrary LAN clients spoof `X-Forwarded-For` to bypass login rate limiting.
 */
export function resolveTrustProxySetting(options?: {
  raw?: string;
  isDocker?: boolean;
}): boolean | number | string | string[] {
  const raw = (options && 'raw' in options ? options.raw : process.env.TRUST_PROXY)?.trim();
  if (raw) {
    const lower = raw.toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
    if (/^\d+$/.test(raw)) return Number(raw);
    const parts = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return parts.length === 1 ? parts[0] : parts;
  }
  const isDocker = options?.isDocker ?? fs.existsSync('/.dockerenv');
  return isDocker ? ['loopback', '172.16.0.0/12'] : 'loopback';
}

export function parseCookies(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

/** Returns the token from an `Authorization: Bearer <token>` header, if any. */
export function getBearerToken(req: express.Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  return token ? token : null;
}

export type SessionCredentialSource = 'cookie' | 'bearer';

/**
 * Finds the session credential on a request. Native clients (the mobile companion app)
 * send `Authorization: Bearer <token>`; the web app relies on the HttpOnly session cookie.
 * A bearer header takes precedence so a native client is never confused by a stray cookie.
 */
export function getSessionCredential(
  req: express.Request
): { token: string; source: SessionCredentialSource } | null {
  const bearer = getBearerToken(req);
  if (bearer) return { token: bearer, source: 'bearer' };
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME]?.trim();
  return cookieToken ? { token: cookieToken, source: 'cookie' } : null;
}

export function getAuthenticatedSession(
  req: express.Request,
  res?: express.Response
): AuthSessionSummary | null {
  const credential = getSessionCredential(req);
  if (!credential) return null;
  const session = getAuthSessionByToken(credential.token, SESSION_TTL_DAYS);
  // Bearer clients store their token themselves; only cookie sessions get a refreshed cookie.
  if (session && res && credential.source === 'cookie') {
    maybeRefreshSessionCookie(req, res, session.id, credential.token);
  }
  return session;
}

/**
 * Bearer tokens are never attached by browsers automatically, so bearer-authenticated
 * requests are not exposed to CSRF and skip the same-origin mutation check.
 */
export function isBearerAuthenticatedRequest(req: express.Request): boolean {
  return getSessionCredential(req)?.source === 'bearer';
}

/** Session label for a native client: its reported device name, else a generic label. */
export function normalizeDeviceName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

/** Picks a non-internal IPv4 address for LAN pairing (preferring 192.168.x and 10.x over Docker bridges). */
export function detectLanIpv4(): string | null {
  const nets = os.networkInterfaces();
  const candidates: string[] = [];
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (net.family !== 'IPv4' || net.internal) continue;
      candidates.push(net.address);
    }
  }
  return (
    candidates.find((ip) => ip.startsWith('192.168.')) ??
    candidates.find((ip) => ip.startsWith('10.')) ??
    candidates[0] ??
    null
  );
}

/**
 * Determines the best server base URL to embed in a mobile pairing QR code.
 * Prefers the incoming request's non-loopback origin (LAN IP, .local, or Tailscale HTTPS),
 * falling back to APP_URL, then the host's detected LAN IPv4 address.
 */
export function resolveMobilePairingServerUrl(
  req: express.Request,
  options?: {
    appUrl?: string;
    port?: number;
    isDocker?: boolean;
    lanIp?: string | null;
  }
): { serverUrl: string; isLoopback: boolean } {
  const host = req.get?.('host')?.trim() ?? '';
  if (host) {
    const scheme = isSecureRequest(req) ? 'https' : 'http';
    const requestUrl = normalizeServerBaseUrl(`${scheme}://${host}`);
    if (requestUrl && !isLoopbackServerUrl(requestUrl)) {
      return { serverUrl: requestUrl, isLoopback: false };
    }
  }

  const configuredRaw = options?.appUrl ?? process.env.APP_URL;
  if (configuredRaw) {
    const configured = normalizeServerBaseUrl(configuredRaw);
    if (configured && !isLoopbackServerUrl(configured)) {
      return { serverUrl: configured, isLoopback: false };
    }
  }

  const port = options?.port ?? Number(process.env.HOST_PORT || process.env.PORT || 3001);
  const portSuffix = port === 80 ? '' : `:${port}`;
  const isDocker = options?.isDocker ?? fs.existsSync('/.dockerenv');
  const lanIp = options && 'lanIp' in options ? options.lanIp : !isDocker ? detectLanIpv4() : null;
  if (lanIp) {
    return { serverUrl: `http://${lanIp}${portSuffix}`, isLoopback: false };
  }

  const fallback =
    (host && normalizeServerBaseUrl(`${isSecureRequest(req) ? 'https' : 'http'}://${host}`)) ||
    `http://localhost${portSuffix}`;
  return { serverUrl: fallback, isLoopback: isLoopbackServerUrl(fallback) };
}

export function isSecureRequest(req: express.Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }
  return false;
}

export function setSessionCookie(req: express.Request, res: express.Response, token: string): void {
  const maxAgeSec = SESSION_COOKIE_MAX_AGE_DAYS * 86400;
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function maybeRefreshSessionCookie(
  req: express.Request,
  res: express.Response,
  sessionId: string,
  token: string,
  nowMs = Date.now()
): boolean {
  const lastRefresh = lastCookieRefreshMsBySessionId.get(sessionId);
  if (lastRefresh !== undefined && nowMs - lastRefresh < COOKIE_REFRESH_INTERVAL_MS) {
    return false;
  }
  setSessionCookie(req, res, token);
  lastCookieRefreshMsBySessionId.set(sessionId, nowMs);
  if (lastCookieRefreshMsBySessionId.size > 200) {
    for (const [id, ts] of lastCookieRefreshMsBySessionId.entries()) {
      if (nowMs - ts >= COOKIE_REFRESH_INTERVAL_MS) {
        lastCookieRefreshMsBySessionId.delete(id);
      }
    }
  }
  return true;
}

export function clearSessionCookie(req: express.Request, res: express.Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function parseUserAgent(ua?: string | null): { browser: string; os: string } {
  const raw = ua || '';
  const os = /iPhone/i.test(raw)
    ? 'iPhone'
    : /iPad/i.test(raw)
      ? 'iPad'
      : /Android/i.test(raw)
        ? 'Android'
        : /Macintosh|Mac OS X/i.test(raw)
          ? 'macOS'
          : /Windows/i.test(raw)
            ? 'Windows'
            : /Linux/i.test(raw)
              ? 'Linux'
              : '';

  const browser = /Edg\//i.test(raw)
    ? 'Edge'
    : /Firefox\//i.test(raw)
      ? 'Firefox'
      : /Chrome\/|CriOS/i.test(raw)
        ? 'Chrome'
        : /Safari\//i.test(raw) || os === 'iPhone' || os === 'iPad'
          ? 'Safari'
          : 'Browser';

  return { browser, os };
}

export function describeUserAgent(ua?: string): string {
  if (!ua || !ua.trim()) return 'Web Browser';
  const { browser, os } = parseUserAgent(ua);
  return os ? `${browser} on ${os}` : browser;
}

export function safeSecretEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

// Simple per-IP sliding-window rate limiter for login code redemption
const AUTH_RATE_WINDOW_MS = 5 * 60_000;
const AUTH_RATE_MAX_ATTEMPTS = 15;
const authAttemptsByIp = new Map<string, number[]>();

export function checkAuthRateLimit(ip: string): { allowed: boolean; retryAfterSeconds?: number } {
  const key = ip || 'unknown';
  const now = Date.now();
  const recent = (authAttemptsByIp.get(key) ?? []).filter((t) => now - t < AUTH_RATE_WINDOW_MS);
  if (recent.length >= AUTH_RATE_MAX_ATTEMPTS) {
    const oldest = recent[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + AUTH_RATE_WINDOW_MS - now) / 1000));
    authAttemptsByIp.set(key, recent);
    return { allowed: false, retryAfterSeconds };
  }
  recent.push(now);
  authAttemptsByIp.set(key, recent);
  if (authAttemptsByIp.size > 500) {
    for (const [k, times] of authAttemptsByIp.entries()) {
      if (times.every((t) => now - t >= AUTH_RATE_WINDOW_MS)) {
        authAttemptsByIp.delete(k);
      }
    }
  }
  return { allowed: true };
}

// Short-lived Strava OAuth state tokens to protect /api/strava/callback against login CSRF
interface StravaStateEntry {
  sessionId: string | null;
  expiresAt: number;
}
const stravaOAuthStates = new Map<string, StravaStateEntry>();

export function createStravaOAuthState(sessionId: string | null): string {
  const now = Date.now();
  for (const [k, v] of stravaOAuthStates.entries()) {
    if (v.expiresAt <= now) stravaOAuthStates.delete(k);
  }
  const state = crypto.randomBytes(18).toString('base64url');
  stravaOAuthStates.set(state, { sessionId, expiresAt: now + 15 * 60_000 });
  return state;
}

export function consumeStravaOAuthState(state: string | null, sessionId: string | null): boolean {
  if (!state) return false;
  const entry = stravaOAuthStates.get(state);
  if (!entry) return false;
  stravaOAuthStates.delete(state);
  if (entry.expiresAt <= Date.now()) return false;
  if (entry.sessionId && sessionId && entry.sessionId !== sessionId) return false;
  return true;
}

// Same-origin check for state-changing cookie-authenticated API calls
export function isAllowedMutationOrigin(req: express.Request): boolean {
  const secFetchSite = req.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return false;
  }

  const originHeader = req.get('origin');
  if (!originHeader) {
    return true;
  }
  let originUrl: URL;
  try {
    originUrl = new URL(originHeader);
  } catch {
    return false;
  }

  const requestHost = (req.get('host') || '').toLowerCase();
  if (requestHost && originUrl.host.toLowerCase() === requestHost) {
    return true;
  }

  const configuredUrls = [process.env.APP_URL, process.env.API_URL].filter(
    (u): u is string => Boolean(u && u.trim())
  );
  for (const raw of configuredUrls) {
    try {
      const parsed = new URL(raw);
      if (parsed.origin.toLowerCase() === originUrl.origin.toLowerCase()) {
        return true;
      }
    } catch {
      // ignore invalid env URL
    }
  }

  // Allow Vite local dev server origin -> API proxy when developing locally
  if (
    process.env.NODE_ENV !== 'production' &&
    ['localhost', '127.0.0.1'].includes(originUrl.hostname)
  ) {
    return true;
  }

  return false;
}
