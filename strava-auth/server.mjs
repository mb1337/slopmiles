// SlopMiles Strava sign-in service.
//
// Strava wants the app's client secret for every token request, and a secret can't be kept in an
// app that people install. So the iOS app asks this service, which adds the secret and passes the
// answer on. It stores nothing, logs no codes or tokens, and never sees a workout: the app uploads
// those to Strava itself.

import http from 'node:http';
import { pathToFileURL } from 'node:url';

const STRAVA = 'https://www.strava.com';
const MAX_BODY_BYTES = 4 * 1024;
const MAX_TOKEN_LENGTH = 512;

class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'too_large');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    // Answered below.
  }
  throw new HttpError(400, 'invalid_request');
}

function isToken(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TOKEN_LENGTH;
}

/** The app's own credentials were refused, rather than the athlete's code or token. */
function blamesApplication(body) {
  return Array.isArray(body?.errors) && body.errors.some((error) => error?.resource === 'Application');
}

export function createStravaAuth({ clientId, clientSecret, fetchImpl = fetch, logger = console, timeoutMs = 15_000 }) {
  async function callStrava(path, form, headers = {}) {
    let response;
    try {
      response = await fetchImpl(`${STRAVA}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', ...headers },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      logger.error(`[strava-auth] Couldn't reach Strava: ${error?.name ?? 'Error'}`);
      throw new HttpError(502, 'strava_unavailable');
    }
    const body = await response.json().catch(() => null);
    if (response.ok) return body;
    if (response.status === 429) throw new HttpError(429, 'rate_limited');
    if (blamesApplication(body)) {
      // The app must not take this for an athlete who signed out, so it isn't a 401.
      logger.error('[strava-auth] Strava refused STRAVA_CLIENT_ID or STRAVA_CLIENT_SECRET.');
      throw new HttpError(502, 'misconfigured');
    }
    return { refusedWith: response.status };
  }

  /** Takes `{ code }` after signing in, or `{ refreshToken }` later. */
  async function token(body) {
    const isSignIn = isToken(body.code);
    if (isSignIn === isToken(body.refreshToken)) throw new HttpError(400, 'invalid_request');
    const answer = await callStrava('/oauth/token', {
      client_id: clientId,
      client_secret: clientSecret,
      ...(isSignIn
        ? { grant_type: 'authorization_code', code: body.code }
        : { grant_type: 'refresh_token', refresh_token: body.refreshToken }),
    });
    if (answer?.refusedWith) {
      if (answer.refusedWith === 400 || answer.refusedWith === 401) throw new HttpError(401, 'invalid_grant');
      logger.error(`[strava-auth] Strava answered a token request with ${answer.refusedWith}.`);
      throw new HttpError(502, 'strava_unavailable');
    }
    if (!isToken(answer?.access_token) || !isToken(answer?.refresh_token) || !Number.isFinite(answer?.expires_at)) {
      logger.error('[strava-auth] Strava sent a token answer without tokens.');
      throw new HttpError(502, 'strava_unavailable');
    }
    const { athlete } = answer;
    return {
      accessToken: answer.access_token,
      refreshToken: answer.refresh_token,
      expiresAt: answer.expires_at,
      // Who signed in, to show in Settings. Nothing else of the profile is passed on.
      ...(athlete?.id
        ? { athlete: { id: String(athlete.id), name: [athlete.firstname, athlete.lastname].filter(Boolean).join(' ') } }
        : {}),
    };
  }

  async function revoke(body) {
    if (!isToken(body.token)) throw new HttpError(400, 'invalid_request');
    const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const answer = await callStrava('/oauth/revoke', { token: body.token }, { Authorization: `Basic ${credentials}` });
    if (answer?.refusedWith) {
      logger.error(`[strava-auth] Strava answered a revocation with ${answer.refusedWith}.`);
      throw new HttpError(502, 'strava_unavailable');
    }
    return { ok: true };
  }

  async function route(req) {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    switch (`${req.method} ${path}`) {
      case 'GET /healthz':
        return { ok: true };
      // The app needs the client ID, which isn't secret, to open Strava's sign-in page.
      case 'GET /config':
        return { clientId };
      case 'POST /token':
        return token(await readJson(req));
      case 'POST /revoke':
        return revoke(await readJson(req));
      default:
        throw new HttpError(404, 'not_found');
    }
  }

  const server = http.createServer(async (req, res) => {
    let status = 200;
    let body;
    try {
      body = await route(req);
    } catch (error) {
      if (!(error instanceof HttpError)) logger.error(`[strava-auth] Unexpected error: ${error?.name ?? 'Error'}`);
      status = error instanceof HttpError ? error.status : 500;
      body = { error: error instanceof HttpError ? error.code : 'internal' };
    }
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      // The rest of a body that was too large isn't read.
      ...(status === 413 ? { Connection: 'close' } : {}),
    });
    res.end(JSON.stringify(body));
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  return server;
}

function main() {
  const clientId = process.env.STRAVA_CLIENT_ID?.trim();
  const clientSecret = process.env.STRAVA_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    console.error('[strava-auth] Set STRAVA_CLIENT_ID and STRAVA_CLIENT_SECRET, from https://www.strava.com/settings/api');
    process.exit(1);
  }
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '0.0.0.0';
  const server = createStravaAuth({ clientId, clientSecret });
  server.listen(port, host, () => console.log(`[strava-auth] Listening on http://${host}:${port}`));
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3_000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
