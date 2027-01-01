// SlopMiles push relay.
//
// Only the team that signs an iOS app can send it notifications, and the key for that can't be handed
// to everyone who hosts a SlopMiles server. So their servers send here, and this adds the signature and
// passes the notification on to Apple (APNs).
//
// - It stores nothing. A phone's credential is its device token, sealed with RELAY_SECRET.
// - The credential reaches the phone in a notification, never in the answer to a request, so only the
//   phone itself gets one. Knowing its device token isn't enough.
// - The text is encrypted between the server and the phone. This service can't read it, and logs no
//   tokens or credentials.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';

const APNS_ORIGINS = {
  production: 'https://api.push.apple.com',
  development: 'https://api.sandbox.push.apple.com',
};
const MAX_BODY_BYTES = 8 * 1024;
/** APNs takes 4096 bytes; this leaves room for the rest of the notification. */
const MAX_MESSAGE_CHARS = 3_800;
const MAX_TTL_SECONDS = 7 * 86_400;
/** Apple rejects provider tokens older than an hour and throttles refreshes under 20 minutes. */
const PROVIDER_TOKEN_LIFETIME_SECONDS = 45 * 60;
const HOUR_MS = 3_600_000;
const DEFAULT_LIMITS = {
  pushesPerHour: 30,
  pushesPerDay: 150,
  registrationsPerHour: 5,
  registrationsPerAddressPerHour: 30,
};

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

/** Counts events per key in fixed windows, in memory: a restart only forgives what came before it. */
function createRateLimiter(now) {
  const windows = new Map();
  let nextSweep = 0;
  return (key, limit, windowMs) => {
    const time = now();
    if (time >= nextSweep) {
      for (const [other, window] of windows) if (window.endsAt <= time) windows.delete(other);
      nextSweep = time + 60_000;
    }
    let window = windows.get(key);
    if (!window || window.endsAt <= time) {
      window = { count: 0, endsAt: time + windowMs };
      windows.set(key, window);
    }
    window.count += 1;
    if (window.count > limit) throw new HttpError(429, 'rate_limited');
  };
}

/** Seals `{ deviceToken, bundleId, environment }` so that only this relay can make or read one. */
export function createCredentials(secret) {
  const key = crypto.createHash('sha256').update(`slopmiles-push-relay:${secret}`).digest();
  return {
    seal(device) {
      const nonce = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
      const sealed = Buffer.concat([cipher.update(JSON.stringify(device), 'utf8'), cipher.final()]);
      return `v1.${Buffer.concat([nonce, sealed, cipher.getAuthTag()]).toString('base64url')}`;
    },
    open(credential) {
      try {
        if (!/^v1\.[\w-]{40,1000}$/.test(credential)) return null;
        const data = Buffer.from(credential.slice(3), 'base64url');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 });
        decipher.setAuthTag(data.subarray(-16));
        const opened = Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]);
        return JSON.parse(opened.toString('utf8'));
      } catch {
        return null;
      }
    },
  };
}

/** Sends requests to APNs over pooled HTTP/2 connections. */
function createApnsTransport({ timeoutMs = 15_000 } = {}) {
  const sessions = new Map();
  function session(origin) {
    const existing = sessions.get(origin);
    if (existing && !existing.closed && !existing.destroyed) return existing;
    const opened = http2.connect(origin);
    const forget = () => {
      if (sessions.get(origin) === opened) sessions.delete(origin);
    };
    opened.on('error', forget);
    opened.on('close', forget);
    opened.on('goaway', forget);
    opened.setTimeout(10 * 60_000, () => opened.close());
    sessions.set(origin, opened);
    return opened;
  }
  const send = ({ origin, path, headers, body }) =>
    new Promise((resolve, reject) => {
      const stream = session(origin).request({ ':method': 'POST', ':path': path, ...headers });
      let status = 0;
      let answer = '';
      stream.setEncoding('utf8');
      stream.setTimeout(timeoutMs, () => {
        stream.close(http2.constants.NGHTTP2_CANCEL);
        reject(new Error('timeout'));
      });
      stream.on('response', (received) => {
        status = Number(received[':status']) || 0;
      });
      stream.on('data', (chunk) => {
        answer += chunk;
      });
      stream.on('end', () => (status ? resolve({ status, body: answer }) : reject(new Error('no answer'))));
      stream.on('error', reject);
      stream.end(body);
    });
  send.close = () => {
    for (const open of sessions.values()) open.close();
    sessions.clear();
  };
  return send;
}

/** The address a request came from, as the reverse proxy saw it. Null without a proxy that says. */
function forwardedAddress(req) {
  const last = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim() ?? '';
  if (!isIP(last)) return null;
  // One IPv6 customer has a whole /64 of addresses.
  return isIP(last) === 6 && !last.includes('.') ? last.split(':').slice(0, 4).join(':') : last;
}

export function createPushRelay({
  keyId,
  teamId,
  privateKey,
  secret,
  bundleId,
  environments = ['production'],
  limits: limitOverrides = {},
  transport = createApnsTransport(),
  logger = console,
  now = Date.now,
}) {
  const limits = { ...DEFAULT_LIMITS, ...limitOverrides };
  const credentials = createCredentials(secret);
  const limit = createRateLimiter(now);
  let providerToken = null;

  function authorization() {
    const issuedAt = Math.floor(now() / 1000);
    if (!providerToken || issuedAt - providerToken.issuedAt >= PROVIDER_TOKEN_LIFETIME_SECONDS) {
      const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const unsigned = `${encode({ alg: 'ES256', kid: keyId })}.${encode({ iss: teamId, iat: issuedAt })}`;
      const signature = crypto.sign('sha256', Buffer.from(unsigned), { key: privateKey, dsaEncoding: 'ieee-p1363' });
      providerToken = { issuedAt, value: `${unsigned}.${signature.toString('base64url')}` };
    }
    return `bearer ${providerToken.value}`;
  }

  async function sendToApple(device, payload, { priority, ttlSeconds, collapseId }) {
    let answer;
    try {
      answer = await transport({
        origin: APNS_ORIGINS[device.environment],
        path: `/3/device/${device.deviceToken}`,
        headers: {
          authorization: authorization(),
          'apns-topic': device.bundleId,
          'apns-push-type': 'alert',
          'apns-priority': String(priority),
          'apns-expiration': String(ttlSeconds === 0 ? 0 : Math.floor(now() / 1000) + ttlSeconds),
          'content-type': 'application/json',
          ...(collapseId ? { 'apns-collapse-id': collapseId } : {}),
        },
        body: JSON.stringify(payload),
      });
    } catch (error) {
      logger.error(`[push-relay] Couldn't reach APNs: ${error?.code ?? error?.message ?? 'Error'}`);
      throw new HttpError(502, 'apns_unavailable');
    }
    if (answer.status === 200) return;
    let reason;
    try {
      reason = JSON.parse(answer.body).reason;
    } catch {
      // Logged as unknown below.
    }
    if (answer.status === 410 || reason === 'BadDeviceToken') throw new HttpError(410, 'unregistered');
    if (answer.status === 429 && reason === 'TooManyRequests') throw new HttpError(429, 'rate_limited');
    if (answer.status === 413) throw new HttpError(413, 'too_large');
    logger.error(`[push-relay] APNs answered ${answer.status} ${reason ?? 'without a reason'} (${device.environment}).`);
    if (answer.status >= 500) throw new HttpError(502, 'apns_unavailable');
    // What's left is about this relay's key, team or bundle ID, not the phone or its server.
    throw new HttpError(502, 'misconfigured');
  }

  const tokenHash = (deviceToken) => crypto.createHash('sha256').update(deviceToken).digest('base64url');

  /** The app, with its device token. The credential goes to the phone that has it, through Apple. */
  async function register(req) {
    const address = forwardedAddress(req);
    if (address) limit(`address:${address}`, limits.registrationsPerAddressPerHour, HOUR_MS);
    const body = await readJson(req);
    const deviceToken = typeof body.deviceToken === 'string' ? body.deviceToken.toLowerCase() : '';
    if (!/^(?:[0-9a-f]{2}){16,200}$/.test(deviceToken) || !Object.hasOwn(APNS_ORIGINS, body.environment)) {
      throw new HttpError(400, 'invalid_request');
    }
    if (body.bundleId !== bundleId) throw new HttpError(403, 'unsupported_app');
    if (!environments.includes(body.environment)) throw new HttpError(403, 'unsupported_environment');
    limit(`register:${tokenHash(deviceToken)}`, limits.registrationsPerHour, HOUR_MS);

    const device = { deviceToken, bundleId, environment: body.environment };
    await sendToApple(
      device,
      {
        // The app takes this in without showing it. iOS shows it if the app was closed meanwhile.
        aps: { alert: { title: 'SlopMiles', body: 'This device can get notifications from your server.' } },
        relayCredential: credentials.seal(device),
      },
      { priority: 10, ttlSeconds: 60, collapseId: 'slopmiles-relay-credential' }
    );
    return { ok: true };
  }

  /** A SlopMiles server, with the credential its phone gave it. */
  async function push(req) {
    const credential = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const device = credentials.open(credential);
    if (!device || device.bundleId !== bundleId || !environments.includes(device.environment)) {
      throw new HttpError(401, 'invalid_credential');
    }
    const hash = tokenHash(device.deviceToken);
    limit(`push-hour:${hash}`, limits.pushesPerHour, HOUR_MS);
    limit(`push-day:${hash}`, limits.pushesPerDay, 24 * HOUR_MS);

    const { message, collapseId, priority = 10, ttlSeconds = 86_400 } = await readJson(req);
    if (typeof message === 'string' && message.length > MAX_MESSAGE_CHARS) throw new HttpError(413, 'too_large');
    if (
      typeof message !== 'string' ||
      !/^[\w-]+$/.test(message) ||
      (collapseId !== undefined && !/^[\w-]{1,64}$/.test(String(collapseId))) ||
      (priority !== 5 && priority !== 10) ||
      !Number.isInteger(ttlSeconds) ||
      ttlSeconds < 0
    ) {
      throw new HttpError(400, 'invalid_request');
    }
    await sendToApple(
      device,
      {
        aps: {
          // Shown only if the phone can't decrypt the message, e.g. before its first unlock.
          alert: { title: 'SlopMiles', body: 'You have a new notification. Open the app to see it.' },
          sound: 'default',
          'mutable-content': 1,
        },
        encrypted: message,
      },
      { priority, ttlSeconds: Math.min(ttlSeconds, MAX_TTL_SECONDS), collapseId }
    );
    return { ok: true };
  }

  async function route(req) {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    switch (`${req.method} ${path}`) {
      case 'GET /healthz':
        return { ok: true };
      case 'POST /register':
        return register(req);
      case 'POST /push':
        return push(req);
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
      if (!(error instanceof HttpError)) logger.error(`[push-relay] Unexpected error: ${error?.name ?? 'Error'}`);
      status = error instanceof HttpError ? error.status : 500;
      body = { error: error instanceof HttpError ? error.code : 'internal' };
    }
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      // A body that wasn't read to its end can't be followed by another request.
      ...(status >= 400 && !req.complete ? { Connection: 'close' } : {}),
    });
    res.end(JSON.stringify(body));
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  server.on('close', () => transport.close?.());
  return server;
}

function main() {
  const env = (name) => process.env[name]?.trim() ?? '';
  const fail = (message) => {
    console.error(`[push-relay] ${message}`);
    process.exit(1);
  };
  const keyId = env('APNS_KEY_ID');
  const teamId = env('APNS_TEAM_ID');
  if (!/^[A-Z0-9]{10}$/.test(keyId)) fail('Set APNS_KEY_ID to the 10-character ID of the APNs key.');
  if (!/^[A-Z0-9]{10}$/.test(teamId)) fail('Set APNS_TEAM_ID to the 10-character ID of the team that signs the app.');
  const secret = env('RELAY_SECRET');
  if (secret.length < 32) fail('Set RELAY_SECRET to at least 32 random characters: openssl rand -hex 32');
  const environments = (env('APNS_ENVIRONMENTS') || 'production').split(',').map((name) => name.trim());
  if (environments.some((name) => !Object.hasOwn(APNS_ORIGINS, name))) {
    fail('APNS_ENVIRONMENTS can have production and development, separated by a comma.');
  }
  let privateKey;
  try {
    const keyPath = env('APNS_KEY_PATH') || `AuthKey_${keyId}.p8`;
    privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8'));
  } catch (error) {
    fail(`Couldn't read the APNs key (.p8): ${error.message}`);
  }
  if (privateKey.asymmetricKeyType !== 'ec') fail('The APNs key must be the .p8 file from Apple.');

  const port = Number(process.env.PORT || 8788);
  const host = process.env.HOST || '0.0.0.0';
  const bundleId = env('APNS_BUNDLE_ID') || 'app.slopmiles.ios';
  const server = createPushRelay({ keyId, teamId, privateKey, secret, bundleId, environments });
  server.listen(port, host, () =>
    console.log(`[push-relay] Listening on http://${host}:${port} for ${bundleId} (${environments.join(', ')})`)
  );
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3_000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
