/**
 * Pure TypeScript Garmin Connect client (SSO + MFA + DI OAuth2 token exchange/refresh + API).
 *
 * Passwords are never persisted — only the OAuth2 access/refresh tokens (and rotated refresh
 * tokens) are stored via the provided token store callbacks.
 */
import crypto from 'node:crypto';
import type { GarminDomain } from '../../shared/types.js';
import type { GarminTokens } from '../db.js';
import { getGarminTokens, saveGarminTokens } from '../db.js';

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

const MOBILE_USER_AGENT = 'GCM-Android-5.12.1';
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

const DI_CLIENT_IDS = [
  'GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2',
  'GARMIN_CONNECT_MOBILE_ANDROID_DI',
] as const;

const MFA_SESSION_TTL_MS = 10 * 60 * 1000;
const TOKEN_REFRESH_BUFFER_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 30 * 1000;

export class GarminAuthError extends Error {
  readonly code: string;
  constructor(message: string, code = 'garmin_auth_error') {
    super(message);
    this.name = 'GarminAuthError';
    this.code = code;
  }
}

export class GarminRateLimitError extends Error {
  readonly retryAfterSeconds?: number;
  constructor(message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'GarminRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class GarminApiError extends Error {
  readonly status: number;
  readonly body?: string;
  constructor(status: number, message: string, body?: string) {
    super(message);
    this.name = 'GarminApiError';
    this.status = status;
    this.body = body;
  }
}

export interface GarminLoginMfaRequired {
  status: 'mfa_required';
  mfaSessionId: string;
  message: string;
}

export interface GarminLoginConnected {
  status: 'connected';
  tokens: GarminTokens;
}

export type GarminLoginResult = GarminLoginMfaRequired | GarminLoginConnected;

interface PendingMfaSession {
  id: string;
  domain: GarminDomain;
  email: string;
  cookies: Map<string, string>;
  csrfToken: string;
  mfaActionUrl: string;
  createdAt: number;
}

const pendingMfaSessions = new Map<string, PendingMfaSession>();

function pruneExpiredMfaSessions(now = Date.now()): void {
  for (const [id, session] of pendingMfaSessions.entries()) {
    if (now - session.createdAt > MFA_SESSION_TTL_MS) {
      pendingMfaSessions.delete(id);
    }
  }
}

export function hasPendingGarminMfa(): boolean {
  pruneExpiredMfaSessions();
  return pendingMfaSessions.size > 0;
}

export function clearPendingGarminMfa(sessionId?: string): void {
  if (sessionId) pendingMfaSessions.delete(sessionId);
  else pendingMfaSessions.clear();
}

export function normalizeGarminDomain(raw: unknown): GarminDomain {
  return raw === 'garmin.cn' ? 'garmin.cn' : 'garmin.com';
}

// ---------------------------------------------------------------------------
// Cookie jar & HTML parsing helpers for SSO + MFA
// ---------------------------------------------------------------------------

function mergeSetCookies(jar: Map<string, string>, headers: Headers): void {
  const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const rawCookies: string[] =
    typeof getSetCookie === 'function'
      ? getSetCookie.call(headers)
      : headers.get('set-cookie')
        ? [headers.get('set-cookie') as string]
        : [];
  for (const raw of rawCookies) {
    const firstPart = raw.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstPart.slice(0, eqIdx).trim();
    const value = firstPart.slice(eqIdx + 1).trim();
    if (!name) continue;
    if (value === '' || value === 'deleted') {
      jar.delete(name);
    } else {
      jar.set(name, value);
    }
  }
}

function serializeCookies(jar: Map<string, string>): string {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function extractCsrfToken(html: string): string | null {
  const match =
    /name=["']_csrf["'][^>]*value=["']([^"']+)["']/i.exec(html) ||
    /value=["']([^"']+)["'][^>]*name=["']_csrf["']/i.exec(html);
  return match?.[1] ?? null;
}

function extractHtmlTitle(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match ? match[1].replace(/\s+/g, ' ').trim() : '';
}

function extractServiceTicket(text: string): string | null {
  const match =
    /[?&]ticket=(ST-[A-Za-z0-9._-]+)/.exec(text) ||
    /["']serviceTicketId["']\s*:\s*["'](ST-[A-Za-z0-9._-]+)["']/.exec(text) ||
    /\b(ST-\d+-[A-Za-z0-9._-]+)\b/.exec(text);
  return match?.[1] ?? null;
}

function isMfaPage(html: string, url: string): boolean {
  const title = extractHtmlTitle(html).toLowerCase();
  return (
    /verifyMFA|enter-mfa|mfa-code|mfaVerification/i.test(url) ||
    /mfa/i.test(title) ||
    /name=["']mfa-code["']/i.test(html) ||
    /id=["']mfa-code["']/i.test(html)
  );
}

function isCaptchaOrBotChallenge(html: string, status: number): boolean {
  if (status === 403 && /cloudflare|cf-challenge|attention required|just a moment/i.test(html)) {
    return true;
  }
  return /g-recaptcha|h-captcha|cf-turnstile|verify you are human|captcha-container/i.test(html);
}

function extractErrorSnippet(html: string): string | null {
  const alertMatch =
    /class=["'][^"']*(?:alert-error|error-message|status-error|login-error)[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(
      html
    );
  if (alertMatch?.[1]) {
    const cleaned = alertMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleaned) return cleaned;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Token store interface & GarminClient
// ---------------------------------------------------------------------------

export interface GarminTokenStore {
  getTokens(): GarminTokens | null;
  saveTokens(tokens: GarminTokens | null): void;
}

/**
 * Refreshes in progress, by token store. A sync and a calendar push each make their own client, but
 * Garmin accepts a refresh token only once, so they have to share one refresh.
 */
const refreshesInFlight = new WeakMap<GarminTokenStore, Promise<GarminTokens>>();

const defaultTokenStore: GarminTokenStore = {
  getTokens: () => getGarminTokens(),
  saveTokens: (tokens) => saveGarminTokens(tokens),
};

export interface GarminClientOptions {
  fetchImpl?: FetchLike;
  tokenStore?: GarminTokenStore;
  now?: () => number;
}

interface DiTokenResponse {
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  error?: string;
  error_description?: string;
}

export class GarminClient {
  private readonly fetchImpl: FetchLike;
  private readonly tokenStore: GarminTokenStore;
  private readonly now: () => number;

  constructor(options?: GarminClientOptions) {
    this.fetchImpl = options?.fetchImpl ?? ((input, init) => fetch(input, init));
    this.tokenStore = options?.tokenStore ?? defaultTokenStore;
    this.now = options?.now ?? (() => Date.now());
  }

  /** The timeout also covers reading the body. */
  private async fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      throw new GarminApiError(
        503,
        timedOut
          ? 'Garmin Connect took too long to answer. Try again in a few minutes.'
          : "Couldn't reach Garmin Connect. Check your server's internet connection and try again.",
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  // -------------------------------------------------------------------------
  // Authentication (Email/Password + MFA + Service Ticket -> DI OAuth2)
  // -------------------------------------------------------------------------

  async login(options: {
    email: string;
    password: string;
    domain?: GarminDomain;
  }): Promise<GarminLoginResult> {
    const email = options.email.trim();
    const password = options.password;
    const domain = normalizeGarminDomain(options.domain);
    if (!email || !password) {
      throw new GarminAuthError('Garmin Connect email and password are required.');
    }

    const ssoBase = `https://sso.${domain}/sso`;
    const embedUrl = `${ssoBase}/embed`;
    const commonParams = new URLSearchParams({
      id: 'gauth-widget',
      embedWidget: 'true',
      gauthHost: ssoBase,
      service: embedUrl,
      source: embedUrl,
      redirectAfterAccountLoginUrl: embedUrl,
      redirectAfterAccountCreationUrl: embedUrl,
    });
    const cookies = new Map<string, string>();

    // Step 1: Prime SSO cookies on /sso/embed
    const embedRes = await this.fetchWithTimeout(
      `${embedUrl}?${new URLSearchParams({
        id: 'gauth-widget',
        embedWidget: 'true',
        gauthHost: ssoBase,
      }).toString()}`,
      {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
        },
        redirect: 'manual',
      }
    );
    mergeSetCookies(cookies, embedRes.headers);
    if (embedRes.status === 429) {
      throw new GarminRateLimitError(
        'Garmin Connect temporarily rate-limited sign-in attempts. Wait a few minutes or sign in with a Garmin service ticket.'
      );
    }

    // Step 2: Load /sso/signin to obtain CSRF token
    const signinUrl = `${ssoBase}/signin?${commonParams.toString()}`;
    const signinGet = await this.fetchWithTimeout(signinUrl, {
      method: 'GET',
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml',
        Referer: embedUrl,
        ...(cookies.size ? { Cookie: serializeCookies(cookies) } : {}),
      },
      redirect: 'manual',
    });
    mergeSetCookies(cookies, signinGet.headers);
    const signinHtml = await signinGet.text();
    if (signinGet.status === 429) {
      throw new GarminRateLimitError(
        'Garmin Connect temporarily rate-limited sign-in attempts. Wait a few minutes or sign in with a Garmin service ticket.'
      );
    }
    if (isCaptchaOrBotChallenge(signinHtml, signinGet.status)) {
      throw new GarminAuthError(
        'Garmin Connect requested a bot/CAPTCHA check for direct server sign-in. Use the "Sign in with a Garmin ticket" option instead.',
        'garmin_challenge_blocked'
      );
    }
    const csrfToken = extractCsrfToken(signinHtml);
    if (!csrfToken) {
      throw new GarminAuthError(
        'Could not start Garmin Connect sign-in (missing CSRF token). Garmin may be blocking direct sign-in from this network; try "Sign in with a Garmin ticket".'
      );
    }

    // Step 3: Submit credentials
    const form = new URLSearchParams({
      username: email,
      password,
      embed: 'true',
      _csrf: csrfToken,
    });
    const signinPost = await this.fetchWithTimeout(signinUrl, {
      method: 'POST',
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/html,application/xhtml+xml',
        Referer: signinUrl,
        Origin: `https://sso.${domain}`,
        ...(cookies.size ? { Cookie: serializeCookies(cookies) } : {}),
      },
      body: form.toString(),
      redirect: 'manual',
    });
    mergeSetCookies(cookies, signinPost.headers);
    const location = signinPost.headers.get('location') ?? '';
    const postHtml = await signinPost.text();

    if (signinPost.status === 429) {
      throw new GarminRateLimitError(
        'Garmin Connect rate-limited sign-in attempts. Wait a few minutes before trying again.'
      );
    }
    if (isCaptchaOrBotChallenge(postHtml, signinPost.status)) {
      throw new GarminAuthError(
        'Garmin Connect requires a human verification/CAPTCHA check on this sign-in. Use "Sign in with a Garmin ticket" instead.',
        'garmin_challenge_blocked'
      );
    }

    // Check if ticket is immediately present in redirect Location or HTML body
    const ticket = extractServiceTicket(location) ?? extractServiceTicket(postHtml);
    if (ticket) {
      const tokens = await this.exchangeServiceTicket(ticket, domain, embedUrl);
      return { status: 'connected', tokens };
    }

    // Check if MFA is required (either directly in body or via redirect to verifyMFA)
    let mfaHtml = postHtml;
    let mfaUrl = location
      ? location.startsWith('http')
        ? location
        : `https://sso.${domain}${location}`
      : `${ssoBase}/verifyMFA/loginEnterMfaCode?${commonParams.toString()}`;

    if (signinPost.status >= 300 && signinPost.status < 400 && location) {
      const mfaGet = await this.fetchWithTimeout(mfaUrl, {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
          Referer: signinUrl,
          ...(cookies.size ? { Cookie: serializeCookies(cookies) } : {}),
        },
        redirect: 'manual',
      });
      mergeSetCookies(cookies, mfaGet.headers);
      const redirectedLoc = mfaGet.headers.get('location') ?? '';
      mfaHtml = await mfaGet.text();
      const redirectedTicket = extractServiceTicket(redirectedLoc) ?? extractServiceTicket(mfaHtml);
      if (redirectedTicket) {
        const tokens = await this.exchangeServiceTicket(redirectedTicket, domain, embedUrl);
        return { status: 'connected', tokens };
      }
    }

    if (isMfaPage(mfaHtml, mfaUrl)) {
      const mfaCsrf = extractCsrfToken(mfaHtml) ?? csrfToken;
      const mfaSessionId = crypto.randomUUID();
      pruneExpiredMfaSessions(this.now());
      pendingMfaSessions.set(mfaSessionId, {
        id: mfaSessionId,
        domain,
        email,
        cookies,
        csrfToken: mfaCsrf,
        mfaActionUrl: `${ssoBase}/verifyMFA/loginEnterMfaCode?${commonParams.toString()}`,
        createdAt: this.now(),
      });
      return {
        status: 'mfa_required',
        mfaSessionId,
        message: 'Enter the verification code Garmin sent to your email, phone, or authenticator app.',
      };
    }

    const snippet = extractErrorSnippet(postHtml);
    throw new GarminAuthError(
      snippet || 'Garmin Connect rejected those credentials. Check your email and password and try again.'
    );
  }

  async completeMfa(options: { mfaSessionId: string; code: string }): Promise<GarminLoginConnected> {
    pruneExpiredMfaSessions(this.now());
    const session = pendingMfaSessions.get(options.mfaSessionId);
    if (!session) {
      throw new GarminAuthError(
        'Your Garmin verification step expired. Sign in with your email and password again.',
        'garmin_mfa_expired'
      );
    }
    const code = options.code.trim().replace(/\s+/g, '');
    if (!code) {
      throw new GarminAuthError('Enter the verification code from Garmin.');
    }

    const form = new URLSearchParams({
      'mfa-code': code,
      embed: 'true',
      _csrf: session.csrfToken,
      fromPage: 'setupEnterMfaCode',
    });
    const res = await this.fetchWithTimeout(session.mfaActionUrl, {
      method: 'POST',
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/html,application/xhtml+xml',
        Referer: session.mfaActionUrl,
        Origin: `https://sso.${session.domain}`,
        Cookie: serializeCookies(session.cookies),
      },
      body: form.toString(),
      redirect: 'manual',
    });
    mergeSetCookies(session.cookies, res.headers);
    const location = res.headers.get('location') ?? '';
    const html = await res.text();

    if (res.status === 429) {
      throw new GarminRateLimitError('Garmin Connect rate-limited verification attempts. Try again shortly.');
    }

    const ticket = extractServiceTicket(location) ?? extractServiceTicket(html);
    if (!ticket) {
      const nextCsrf = extractCsrfToken(html);
      if (nextCsrf) session.csrfToken = nextCsrf;
      const snippet = extractErrorSnippet(html);
      throw new GarminAuthError(
        snippet || 'That verification code was not accepted by Garmin. Check the code and try again.'
      );
    }

    pendingMfaSessions.delete(session.id);
    const embedUrl = `https://sso.${session.domain}/sso/embed`;
    const tokens = await this.exchangeServiceTicket(ticket, session.domain, embedUrl);
    return { status: 'connected', tokens };
  }

  async loginWithServiceTicket(options: {
    serviceTicket: string;
    domain?: GarminDomain;
  }): Promise<GarminLoginConnected> {
    const domain = normalizeGarminDomain(options.domain);
    const raw = options.serviceTicket.trim();
    const ticket = extractServiceTicket(raw) ?? (raw.startsWith('ST-') ? raw : null);
    if (!ticket) {
      throw new GarminAuthError('Enter a valid Garmin service ticket (starts with "ST-").');
    }
    const tokens = await this.exchangeServiceTicket(ticket, domain);
    return { status: 'connected', tokens };
  }

  async exchangeServiceTicket(
    serviceTicket: string,
    domain: GarminDomain = 'garmin.com',
    preferredServiceUrl?: string
  ): Promise<GarminTokens> {
    const tokenUrl = `https://diauth.${domain}/di-oauth2-service/oauth/token`;
    const serviceUrls = Array.from(
      new Set(
        [
          preferredServiceUrl,
          `https://sso.${domain}/sso/embed`,
          `https://mobile.integration.${domain}/gcm/android`,
        ].filter((u): u is string => Boolean(u))
      )
    );

    let lastError = 'Could not exchange Garmin service ticket for OAuth tokens.';
    for (const clientId of DI_CLIENT_IDS) {
      for (const serviceUrl of serviceUrls) {
        const body = new URLSearchParams({
          grant_type: `https://connectapi.${domain}/di-oauth2-service/oauth/grant/service_ticket`,
          client_id: clientId,
          service_ticket: serviceTicket,
          service_url: serviceUrl,
        });
        const res = await this.fetchWithTimeout(tokenUrl, {
          method: 'POST',
          headers: {
            'User-Agent': MOBILE_USER_AGENT,
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
            Authorization: `Basic ${Buffer.from(`${clientId}:`).toString('base64')}`,
          },
          body: body.toString(),
        });
        if (res.status === 429) {
          throw new GarminRateLimitError('Garmin Connect rate-limited token exchange. Try again shortly.');
        }
        const text = await res.text();
        let data: DiTokenResponse | null = null;
        try {
          data = JSON.parse(text) as DiTokenResponse;
        } catch {
          data = null;
        }
        if (res.ok && data?.access_token && data?.refresh_token) {
          const nowMs = this.now();
          const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600;
          const refreshExpiresIn =
            typeof data.refresh_token_expires_in === 'number'
              ? data.refresh_token_expires_in
              : undefined;
          const tokens: GarminTokens = {
            accessToken: data.access_token,
            refreshToken: data.refresh_token,
            tokenType: data.token_type || 'Bearer',
            expiresAt: nowMs + expiresIn * 1000,
            ...(refreshExpiresIn !== undefined
              ? { refreshExpiresAt: nowMs + refreshExpiresIn * 1000 }
              : {}),
            clientId,
            domain,
            updatedAt: new Date(nowMs).toISOString(),
          };
          this.tokenStore.saveTokens(tokens);
          return tokens;
        }
        lastError =
          data?.error_description ||
          data?.error ||
          `Garmin token exchange failed (HTTP ${res.status}).`;
      }
    }
    throw new GarminAuthError(lastError);
  }

  /** Renews the sign-in. `rejected` is the token Garmin just refused, if any. */
  async refreshTokens(rejected?: GarminTokens): Promise<GarminTokens> {
    const running = refreshesInFlight.get(this.tokenStore);
    if (running) return running;
    const run = async (): Promise<GarminTokens> => {
      const tokens = this.tokenStore.getTokens();
      if (!tokens?.refreshToken) {
        throw new GarminAuthError('Not signed in to Garmin Connect.');
      }
      // Another request already replaced the token this one was refused with.
      if (rejected && rejected.accessToken !== tokens.accessToken) return tokens;
      const domain = normalizeGarminDomain(tokens.domain);
      const clientId = tokens.clientId || DI_CLIENT_IDS[0];
      const tokenUrl = `https://diauth.${domain}/di-oauth2-service/oauth/token`;
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: tokens.refreshToken,
      });
      const res = await this.fetchWithTimeout(tokenUrl, {
        method: 'POST',
        headers: {
          'User-Agent': MOBILE_USER_AGENT,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          Authorization: `Basic ${Buffer.from(`${clientId}:`).toString('base64')}`,
        },
        body: body.toString(),
      });
      const text = await res.text();
      let data: DiTokenResponse | null = null;
      try {
        data = JSON.parse(text) as DiTokenResponse;
      } catch {
        data = null;
      }
      // Signed out, or signed in again, while Garmin was answering: that decision stands.
      const latest = this.tokenStore.getTokens();
      if (latest?.refreshToken !== tokens.refreshToken) {
        if (latest?.accessToken) return latest;
        throw new GarminAuthError('Not signed in to Garmin Connect.');
      }
      if (res.status === 429) {
        throw new GarminRateLimitError('Garmin Connect rate-limited token refresh. Try again shortly.');
      }
      if (res.status === 400 || res.status === 401) {
        // The refresh token is dead for good. Dropping it brings the sign-in form back.
        this.tokenStore.saveTokens(null);
        throw new GarminAuthError(
          'Your Garmin Connect session expired. Sign in again in Settings → Connection.',
          'garmin_session_expired'
        );
      }
      if (!res.ok || !data?.access_token) {
        throw new GarminApiError(
          res.status,
          `Garmin Connect couldn't renew the sign-in (HTTP ${res.status}). Try again in a few minutes.`
        );
      }
      const nowMs = this.now();
      const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600;
      const refreshExpiresIn =
        typeof data.refresh_token_expires_in === 'number'
          ? data.refresh_token_expires_in
          : undefined;
      const rotated: GarminTokens = {
        ...tokens,
        accessToken: data.access_token,
        // Garmin rotates refresh tokens on refresh; always persist the new one immediately.
        refreshToken: data.refresh_token || tokens.refreshToken,
        tokenType: data.token_type || tokens.tokenType || 'Bearer',
        expiresAt: nowMs + expiresIn * 1000,
        ...(refreshExpiresIn !== undefined
          ? { refreshExpiresAt: nowMs + refreshExpiresIn * 1000 }
          : {}),
        updatedAt: new Date(nowMs).toISOString(),
      };
      this.tokenStore.saveTokens(rotated);
      return rotated;
    };

    const refresh = run().finally(() => {
      refreshesInFlight.delete(this.tokenStore);
    });
    refreshesInFlight.set(this.tokenStore, refresh);
    return refresh;
  }

  private async ensureAccessToken(): Promise<GarminTokens> {
    const tokens = this.tokenStore.getTokens();
    if (!tokens?.accessToken || !tokens?.refreshToken) {
      throw new GarminAuthError('Not signed in to Garmin Connect.');
    }
    if (this.now() >= tokens.expiresAt - TOKEN_REFRESH_BUFFER_MS) {
      return this.refreshTokens(tokens);
    }
    return tokens;
  }

  // -------------------------------------------------------------------------
  // Authenticated Connect API requests
  // -------------------------------------------------------------------------

  async requestJson<T>(
    apiPath: string,
    options?: { method?: string; body?: unknown; allowNotFound?: boolean }
  ): Promise<T | null> {
    let tokens = await this.ensureAccessToken();
    const method = options?.method ?? 'GET';
    const domain = normalizeGarminDomain(tokens.domain);
    const url = apiPath.startsWith('http')
      ? apiPath
      : `https://connectapi.${domain}${apiPath.startsWith('/') ? apiPath : `/${apiPath}`}`;

    const send = async (accessToken: string) =>
      this.fetchWithTimeout(url, {
        method,
        headers: {
          'User-Agent': MOBILE_USER_AGENT,
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
          'DI-Backend': `connectapi.${domain}`,
          ...(options?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      });

    let res = await send(tokens.accessToken);
    if (res.status === 401) {
      tokens = await this.refreshTokens(tokens);
      res = await send(tokens.accessToken);
    }
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get('retry-after'));
      throw new GarminRateLimitError(
        'Garmin Connect rate-limited requests. Try again in a few minutes.',
        Number.isFinite(retryAfter) ? retryAfter : undefined
      );
    }
    if (res.status === 404 && options?.allowNotFound) {
      return null;
    }
    if (res.status === 204) {
      return null;
    }
    const text = await res.text();
    if (!res.ok) {
      if (res.status === 401) {
        throw new GarminAuthError(
          'Garmin Connect authorization failed. Sign in again in Settings → Connection.',
          'garmin_session_expired'
        );
      }
      throw new GarminApiError(
        res.status,
        `Garmin Connect API error (${res.status}) on ${method} ${apiPath}`,
        text.slice(0, 500)
      );
    }
    if (!text.trim()) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new GarminApiError(502, `Garmin Connect sent an unreadable answer on ${method} ${apiPath}`);
    }
  }

  // -------------------------------------------------------------------------
  // Profile, Activities, and Daily Wellness endpoints
  // -------------------------------------------------------------------------

  async getSocialProfile(): Promise<GarminSocialProfile | null> {
    return this.requestJson<GarminSocialProfile>('/userprofile-service/socialProfile', {
      allowNotFound: true,
    });
  }

  async getUserSettings(): Promise<GarminUserSettings | null> {
    return this.requestJson<GarminUserSettings>('/userprofile-service/userprofile/user-settings', {
      allowNotFound: true,
    });
  }

  async getActivities(start = 0, limit = 50): Promise<GarminActivitySummary[]> {
    const data = await this.requestJson<GarminActivitySummary[]>(
      `/activitylist-service/activities/search/activities?start=${Math.max(0, start)}&limit=${Math.max(1, limit)}`
    );
    if (data !== null && !Array.isArray(data)) {
      throw new GarminApiError(502, 'Garmin Connect sent an unexpected activity list.');
    }
    return data ?? [];
  }

  async getActivityDetails(activityId: string | number): Promise<GarminActivityDetails | null> {
    return this.requestJson<GarminActivityDetails>(
      `/activity-service/activity/${encodeURIComponent(String(activityId))}/details?maxChartSize=2000&maxPolylineSize=0`,
      { allowNotFound: true }
    );
  }

  async getActivitySplits(activityId: string | number): Promise<GarminActivitySplits | null> {
    return this.requestJson<GarminActivitySplits>(
      `/activity-service/activity/${encodeURIComponent(String(activityId))}/splits`,
      { allowNotFound: true }
    );
  }

  async getActivityWeather(activityId: string | number): Promise<GarminActivityWeather | null> {
    return this.requestJson<GarminActivityWeather>(
      `/activity-service/activity/${encodeURIComponent(String(activityId))}/weather`,
      { allowNotFound: true }
    );
  }

  async getDailySummary(displayName: string, dateIso: string): Promise<GarminDailySummary | null> {
    return this.requestJson<GarminDailySummary>(
      `/usersummary-service/usersummary/daily/${encodeURIComponent(displayName)}?calendarDate=${encodeURIComponent(dateIso)}`,
      { allowNotFound: true }
    );
  }

  async getDailySleep(displayName: string, dateIso: string): Promise<GarminDailySleep | null> {
    return this.requestJson<GarminDailySleep>(
      `/wellness-service/wellness/dailySleepData/${encodeURIComponent(displayName)}?date=${encodeURIComponent(dateIso)}&nonSleepBufferMinutes=60`,
      { allowNotFound: true }
    );
  }

  async getDailyHrvRange(startDate: string, endDate: string): Promise<GarminHrvRangeResponse | null> {
    return this.requestJson<GarminHrvRangeResponse>(
      `/hrv-service/hrv/daily/${encodeURIComponent(startDate)}/${encodeURIComponent(endDate)}`,
      { allowNotFound: true }
    );
  }

  async getVo2MaxRange(startDate: string, endDate: string): Promise<GarminMaxMetEntry[] | null> {
    const data = await this.requestJson<GarminMaxMetEntry[]>(
      `/metrics-service/metrics/maxmet/daily/${encodeURIComponent(startDate)}/${encodeURIComponent(endDate)}`,
      { allowNotFound: true }
    );
    return Array.isArray(data) ? data : null;
  }

  async getWeightRange(startDate: string, endDate: string): Promise<GarminWeightRangeResponse | null> {
    return this.requestJson<GarminWeightRangeResponse>(
      `/weight-service/weight/range/${encodeURIComponent(startDate)}/${encodeURIComponent(endDate)}?includeAll=true`,
      { allowNotFound: true }
    );
  }

  async getTrainingReadiness(dateIso: string): Promise<GarminTrainingReadinessEntry[] | null> {
    const data = await this.requestJson<GarminTrainingReadinessEntry[] | GarminTrainingReadinessEntry>(
      `/metrics-service/metrics/trainingreadiness/${encodeURIComponent(dateIso)}`,
      { allowNotFound: true }
    );
    if (!data) return null;
    return Array.isArray(data) ? data : [data];
  }

  // -------------------------------------------------------------------------
  // Structured Workouts & Calendar Scheduling
  // -------------------------------------------------------------------------

  async createWorkout(payload: Record<string, unknown>): Promise<{ workoutId: string }> {
    const data = await this.requestJson<{ workoutId?: number | string }>(
      '/workout-service/workout',
      { method: 'POST', body: payload }
    );
    const id = data?.workoutId;
    if (id === undefined || id === null || String(id).trim() === '') {
      throw new GarminApiError(500, 'Garmin Connect did not return a workoutId.');
    }
    return { workoutId: String(id) };
  }

  async deleteWorkout(workoutId: string): Promise<void> {
    await this.requestJson(`/workout-service/workout/${encodeURIComponent(workoutId)}`, {
      method: 'DELETE',
      allowNotFound: true,
    });
  }

  async scheduleWorkout(
    workoutId: string,
    dateIso: string
  ): Promise<{ workoutScheduleId?: string }> {
    const data = await this.requestJson<{ workoutScheduleId?: number | string }>(
      `/workout-service/schedule/${encodeURIComponent(workoutId)}`,
      { method: 'POST', body: { date: dateIso } }
    );
    const scheduleId = data?.workoutScheduleId;
    return scheduleId !== undefined && scheduleId !== null
      ? { workoutScheduleId: String(scheduleId) }
      : {};
  }

  async unscheduleWorkout(scheduleId: string): Promise<void> {
    await this.requestJson(`/workout-service/schedule/${encodeURIComponent(scheduleId)}`, {
      method: 'DELETE',
      allowNotFound: true,
    });
  }
}

// ---------------------------------------------------------------------------
// Garmin Connect API response shapes (partial, defensive)
// ---------------------------------------------------------------------------

export interface GarminSocialProfile {
  displayName?: string;
  fullName?: string;
  userName?: string;
  profileId?: number;
}

export interface GarminUserSettings {
  userData?: {
    gender?: string;
    birthDate?: string;
    height?: number; // cm
    weight?: number; // grams
  };
}

export interface GarminActivitySummary {
  activityId: number;
  activityName?: string;
  startTimeLocal?: string; // "2026-10-12 07:15:00"
  startTimeGMT?: string; // "2026-10-12 12:15:00"
  activityType?: {
    typeKey?: string;
    parentTypeId?: number;
  };
  distance?: number; // meters
  duration?: number; // seconds
  elapsedDuration?: number; // seconds
  movingDuration?: number; // seconds
  elevationGain?: number; // meters
  elevationLoss?: number; // meters
  averageSpeed?: number; // m/s
  maxSpeed?: number; // m/s
  calories?: number;
  averageHR?: number;
  maxHR?: number;
  averageRunningCadenceInStepsPerMinute?: number;
  maxRunningCadenceInStepsPerMinute?: number;
  avgStrideLength?: number; // centimeters on Garmin
  avgVerticalOscillation?: number; // centimeters on Garmin
  avgGroundContactTime?: number; // milliseconds
  avgPower?: number;
  maxPower?: number;
  steps?: number;
  averageBikingCadenceInRevPerMinute?: number;
  vO2MaxValue?: number;
  workoutFeel?: number;
  workoutRpe?: number;
  deviceId?: number;
  deviceName?: string;
  timeZoneId?: number;
}

export interface GarminActivityDetails {
  activityId?: number;
  metricDescriptors?: Array<{
    metricsIndex: number;
    key: string;
    unit?: { key?: string; factor?: number };
  }>;
  activityDetailMetrics?: Array<{
    metrics: Array<number | null>;
  }>;
}

export interface GarminActivitySplits {
  activityId?: number;
  lapDTOs?: Array<{
    startTimeGMT?: string;
    distance?: number;
    duration?: number;
    movingDuration?: number;
    elevationGain?: number;
    elevationLoss?: number;
    averageSpeed?: number;
    averageHR?: number;
    maxHR?: number;
    averageRunCadence?: number;
    averagePower?: number;
    lapIndex?: number;
  }>;
}

export interface GarminActivityWeather {
  temp?: number; // Fahrenheit on Garmin Connect weather endpoint!
  relativeHumidity?: number;
}

export interface GarminDailySummary {
  calendarDate?: string;
  restingHeartRate?: number;
  totalSteps?: number;
  activeKilocalories?: number;
  moderateIntensityMinutes?: number;
  vigorousIntensityMinutes?: number;
  averageStressLevel?: number;
  bodyBatteryHighestValue?: number;
  bodyBatteryLowestValue?: number;
  averageSpo2?: number;
  avgWakingRespirationValue?: number;
}

export interface GarminDailySleep {
  dailySleepDTO?: {
    calendarDate?: string;
    sleepTimeSeconds?: number;
    deepSleepSeconds?: number;
    lightSleepSeconds?: number;
    remSleepSeconds?: number;
    awakeSleepSeconds?: number;
    sleepStartTimestampGMT?: number;
    sleepEndTimestampGMT?: number;
    averageRespirationValue?: number;
    averageSpO2Value?: number;
    avgSkinTempDeviationC?: number;
  };
}

export interface GarminHrvRangeResponse {
  hrvSummaries?: Array<{
    calendarDate?: string;
    lastNightAvg?: number;
    weeklyAvg?: number;
    status?: string;
  }>;
}

export interface GarminMaxMetEntry {
  calendarDate?: string;
  generic?: {
    vo2MaxPreciseValue?: number;
    vo2MaxValue?: number;
  };
  cycling?: {
    vo2MaxPreciseValue?: number;
    vo2MaxValue?: number;
  };
}

export interface GarminWeightRangeResponse {
  dailyWeightSummaries?: Array<{
    summaryDate?: string;
    latestWeight?: {
      weight?: number; // grams
      bodyFat?: number;
    };
  }>;
}

export interface GarminTrainingReadinessEntry {
  calendarDate?: string;
  score?: number;
  level?: string;
}
