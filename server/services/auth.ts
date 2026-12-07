import crypto from 'node:crypto';
import type express from 'express';
import type { AuthSessionSummary } from '../../shared/types.js';
import { getAuthSessionByToken } from '../db.js';

export const SESSION_COOKIE_NAME = 'slopmiles_session';
export const SESSION_TTL_DAYS = Math.max(
  1,
  Math.min(365, Math.round(Number(process.env.AUTH_SESSION_DAYS) || 90))
);

export function isAuthDisabled(): boolean {
  return ['true', '1'].includes((process.env.AUTH_DISABLED || '').trim().toLowerCase());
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

export function getSessionTokenFromRequest(req: express.Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  return token && token.trim() ? token.trim() : null;
}

export function getAuthenticatedSession(req: express.Request): AuthSessionSummary | null {
  const token = getSessionTokenFromRequest(req);
  if (!token) return null;
  return getAuthSessionByToken(token);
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
  const maxAgeSec = SESSION_TTL_DAYS * 86400;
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

export function describeUserAgent(ua?: string): string {
  if (!ua || !ua.trim()) return 'Web Browser';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\/|CriOS\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';

  const device = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Macintosh|Mac OS X/.test(ua)
          ? 'macOS'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Linux/.test(ua)
              ? 'Linux'
              : '';

  return device ? `${browser} on ${device}` : browser;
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
