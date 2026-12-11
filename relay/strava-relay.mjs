// SlopMiles Strava webhook relay.
//
// A tiny, dependency-free public endpoint for Strava's push subscription. It answers
// Strava's subscription validation itself, acknowledges every event within Strava's
// 2-second window, and forwards a sanitized copy of each event to the private SlopMiles
// server (authenticated with STRAVA_RELAY_SECRET), retrying while SlopMiles is down.
//
// Only this relay needs to be reachable from the internet; SlopMiles stays on your LAN.

import crypto from 'node:crypto';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const VERIFY_TOKEN_CONTEXT = 'slopmiles-strava-verify-token';
const MAX_BODY_BYTES = 16 * 1024;
const MAX_CHALLENGE_LENGTH = 256;
const MAX_UPDATE_KEYS = 16;
const MAX_UPDATE_VALUE_LENGTH = 512;
const OBJECT_TYPES = new Set(['activity', 'athlete']);
const ASPECT_TYPES = new Set(['create', 'update', 'delete']);
export const DEFAULT_RETRY_DELAYS_MS = [2_000, 10_000, 30_000, 120_000, 600_000, 1_800_000];

/**
 * Strava echoes a verify_token during subscription validation. Both the relay and
 * SlopMiles derive it from the shared relay secret, so there is nothing extra to configure.
 * Keep in sync with deriveStravaVerifyToken in server/services/stravaWebhook.ts.
 */
export function deriveVerifyToken(secret) {
  return crypto
    .createHmac('sha256', secret)
    .update(VERIFY_TOKEN_CONTEXT)
    .digest('hex')
    .slice(0, 32);
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function isPositiveSafeInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * Validates a Strava webhook event and returns a copy with only the documented fields,
 * or null when the payload is not a Strava event.
 */
export function sanitizeStravaEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { object_type, aspect_type, object_id, owner_id, subscription_id, event_time } = raw;
  if (!OBJECT_TYPES.has(object_type) || !ASPECT_TYPES.has(aspect_type)) return null;
  if (
    !isPositiveSafeInteger(object_id) ||
    !isPositiveSafeInteger(owner_id) ||
    !isPositiveSafeInteger(subscription_id) ||
    !isPositiveSafeInteger(event_time)
  ) {
    return null;
  }

  const updates = {};
  if (raw.updates !== undefined && raw.updates !== null) {
    if (typeof raw.updates !== 'object' || Array.isArray(raw.updates)) return null;
    const entries = Object.entries(raw.updates);
    if (entries.length > MAX_UPDATE_KEYS) return null;
    for (const [key, value] of entries) {
      if (key.length > 64) return null;
      if (typeof value === 'string') {
        updates[key] = value.slice(0, MAX_UPDATE_VALUE_LENGTH);
      } else if (typeof value === 'boolean' || typeof value === 'number') {
        updates[key] = String(value);
      }
    }
  }

  return { object_type, aspect_type, object_id, owner_id, subscription_id, event_time, updates };
}

function eventKey(event) {
  return [
    event.object_type,
    event.object_id,
    event.aspect_type,
    event.event_time,
    JSON.stringify(event.updates),
  ].join(':');
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function sendText(res, status, text, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(text);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      reject(Object.assign(new Error('Body too large'), { status: 413 }));
      return;
    }
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        req.removeAllListeners('data');
        req.pause();
        reject(Object.assign(new Error('Body too large'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * @param {{
 *   secret: string;
 *   forwardUrl: string;
 *   webhookPath?: string;
 *   fetchImpl?: typeof fetch;
 *   retryDelaysMs?: number[];
 *   maxQueue?: number;
 *   maxEventsPerMinute?: number;
 *   forwardTimeoutMs?: number;
 *   logger?: Pick<Console, 'log' | 'warn' | 'error'>;
 * }} options
 */
export function createRelay(options) {
  const secret = options.secret;
  const forwardUrl = options.forwardUrl;
  const webhookPath = options.webhookPath ?? '/strava/webhook';
  const fetchImpl = options.fetchImpl ?? fetch;
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const maxQueue = options.maxQueue ?? 200;
  const maxEventsPerMinute = options.maxEventsPerMinute ?? 120;
  const forwardTimeoutMs = options.forwardTimeoutMs ?? 10_000;
  const logger = options.logger ?? console;
  const verifyToken = deriveVerifyToken(secret);

  /** @type {{ event: object; key: string; attempts: number; notBefore: number }[]} */
  const queue = [];
  const recentKeys = new Map(); // key -> expiry ms
  let rateWindowStart = Date.now();
  let rateWindowCount = 0;
  let drainPromise = null;
  let drainTimer = null;
  let closed = false;
  const stats = { received: 0, forwarded: 0, dropped: 0, lastForwardError: null };

  function rememberKey(key) {
    const now = Date.now();
    for (const [k, expiry] of recentKeys) {
      if (expiry <= now) recentKeys.delete(k);
    }
    if (recentKeys.has(key)) return false;
    recentKeys.set(key, now + 10 * 60_000);
    return true;
  }

  function withinRateLimit() {
    const now = Date.now();
    if (now - rateWindowStart >= 60_000) {
      rateWindowStart = now;
      rateWindowCount = 0;
    }
    rateWindowCount += 1;
    return rateWindowCount <= maxEventsPerMinute;
  }

  function scheduleDrain(delayMs) {
    if (closed) return;
    if (drainTimer) clearTimeout(drainTimer);
    drainTimer = setTimeout(() => {
      drainTimer = null;
      void drain();
    }, Math.max(0, delayMs));
    drainTimer.unref?.();
  }

  async function forward(event) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), forwardTimeoutMs);
    try {
      const res = await fetchImpl(forwardUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${secret}`,
        },
        body: JSON.stringify(event),
        signal: controller.signal,
      });
      return { ok: res.ok, status: res.status };
    } finally {
      clearTimeout(timeout);
    }
  }

  function drain() {
    if (closed) return Promise.resolve();
    if (!drainPromise) {
      drainPromise = drainLoop().finally(() => {
        drainPromise = null;
      });
    }
    return drainPromise;
  }

  async function drainLoop() {
    while (queue.length > 0 && !closed) {
      const item = queue[0];
      const waitMs = item.notBefore - Date.now();
      if (waitMs > 0) {
        scheduleDrain(waitMs);
        return;
      }
      let outcome;
      try {
        outcome = await forward(item.event);
      } catch (err) {
        outcome = { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
      }

      if (outcome.ok) {
        queue.shift();
        stats.forwarded += 1;
        stats.lastForwardError = null;
        continue;
      }

      const permanent =
        outcome.status >= 400 && outcome.status < 500 && outcome.status !== 408 && outcome.status !== 429;
      const reason = outcome.error ?? `HTTP ${outcome.status}`;
      stats.lastForwardError = reason;
      if (permanent) {
        queue.shift();
        stats.dropped += 1;
        logger.error(
          `[relay] SlopMiles rejected ${item.event.object_type} ${item.event.aspect_type} (${reason}); dropping. ` +
            (outcome.status === 401 || outcome.status === 404
              ? 'Check that STRAVA_RELAY_SECRET matches on both services.'
              : '')
        );
        continue;
      }

      if (item.attempts >= retryDelaysMs.length) {
        queue.shift();
        stats.dropped += 1;
        logger.error(`[relay] Giving up on event after ${item.attempts + 1} attempts (${reason}).`);
        continue;
      }

      const delay = retryDelaysMs[item.attempts];
      item.attempts += 1;
      item.notBefore = Date.now() + delay;
      logger.warn(`[relay] Forward failed (${reason}); retrying in ${Math.round(delay / 1000)}s.`);
      scheduleDrain(delay);
      return;
    }
  }

  function enqueue(event) {
    const key = eventKey(event);
    if (!rememberKey(key)) return false;
    if (queue.length >= maxQueue) {
      queue.shift();
      stats.dropped += 1;
      logger.warn('[relay] Queue full; dropped oldest event.');
    }
    queue.push({ event, key, attempts: 0, notBefore: 0 });
    void drain();
    return true;
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://relay.invalid');

    if (url.pathname === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
      sendText(res, 200, 'ok');
      return;
    }

    if (url.pathname !== webhookPath) {
      sendText(res, 404, 'Not found');
      return;
    }

    if (req.method === 'GET') {
      const mode = url.searchParams.get('hub.mode');
      const token = url.searchParams.get('hub.verify_token') ?? '';
      const challenge = url.searchParams.get('hub.challenge') ?? '';
      if (
        mode !== 'subscribe' ||
        !challenge ||
        challenge.length > MAX_CHALLENGE_LENGTH ||
        !safeEqual(token, verifyToken)
      ) {
        sendText(res, 403, 'Forbidden');
        return;
      }
      logger.log('[relay] Answered Strava subscription validation.');
      sendJson(res, 200, { 'hub.challenge': challenge });
      return;
    }

    if (req.method === 'POST') {
      if (!withinRateLimit()) {
        sendText(res, 429, 'Too many requests');
        return;
      }
      let raw;
      try {
        raw = JSON.parse(await readBody(req, MAX_BODY_BYTES));
      } catch (err) {
        if (err?.status === 413) {
          // Reply, then drop the connection instead of reading the rest of the body.
          res.on('finish', () => req.destroy());
          sendText(res, 413, 'Payload too large', { Connection: 'close' });
        } else {
          sendText(res, 400, 'Bad request');
        }
        return;
      }
      const event = sanitizeStravaEvent(raw);
      if (!event) {
        sendText(res, 400, 'Bad request');
        return;
      }
      stats.received += 1;
      // Acknowledge immediately: Strava requires a 200 within two seconds.
      sendText(res, 200, 'ok');
      if (enqueue(event)) {
        logger.log(`[relay] Queued ${event.object_type} ${event.aspect_type} ${event.object_id}.`);
      }
      return;
    }

    res.setHeader('Allow', 'GET, POST');
    sendText(res, 405, 'Method not allowed');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      logger.error('[relay] Unhandled error:', err);
      if (!res.headersSent) sendText(res, 500, 'Internal error');
      else res.end();
    });
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;

  return {
    server,
    verifyToken,
    stats,
    get queueLength() {
      return queue.length;
    },
    /** Waits for any in-flight forwarding attempt to finish (used by tests). */
    async settle() {
      while (drainPromise) await drainPromise;
    },
    /** Retries every queued event right away and waits for the attempt (used by tests). */
    async flush() {
      while (drainPromise) await drainPromise;
      for (const item of queue) item.notBefore = 0;
      await drain();
    },
    close() {
      closed = true;
      if (drainTimer) clearTimeout(drainTimer);
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function main() {
  const secret = process.env.STRAVA_RELAY_SECRET?.trim() ?? '';
  if (secret.length < 32) {
    console.error(
      '[relay] STRAVA_RELAY_SECRET must be set to a random string of at least 32 characters ' +
        '(e.g. `openssl rand -hex 32`), and the same value must be set for SlopMiles.'
    );
    process.exit(1);
  }
  const forwardUrl =
    process.env.FORWARD_URL?.trim() || 'http://127.0.0.1:3001/api/strava/webhook/events';
  const webhookPath = process.env.WEBHOOK_PATH?.trim() || '/strava/webhook';
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '0.0.0.0';

  const relay = createRelay({ secret, forwardUrl, webhookPath });
  relay.server.listen(port, host, () => {
    console.log(`[relay] Listening on http://${host}:${port}${webhookPath} → ${forwardUrl}`);
  });

  const shutdown = () => {
    console.log('[relay] Shutting down.');
    void relay.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 3_000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
