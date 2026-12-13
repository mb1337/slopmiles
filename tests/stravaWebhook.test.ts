import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-webhook-test-'));
process.env.DATA_DIR = tmpDir;
const SECRET = 'a'.repeat(64);
process.env.STRAVA_RELAY_SECRET = SECRET;
process.env.STRAVA_CLIENT_ID = '12345';
process.env.STRAVA_CLIENT_SECRET = 'client-secret';

const db = await import('../server/db.js');
const webhook = await import('../server/services/stravaWebhook.js');
const scheduler = await import('../server/services/scheduler.js');
// @ts-expect-error -- plain ESM module without type declarations
const relayModule = await import('../relay/strava-relay.mjs');

after(() => {
  webhook.stopStravaWebhookSync();
  scheduler.stopWeeklyScheduler();
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const ATHLETE_ID = 134815;

function makeEvent(overrides: Record<string, unknown> = {}) {
  return {
    aspect_type: 'create',
    event_time: 1516126040,
    object_id: 1360128428,
    object_type: 'activity',
    owner_id: ATHLETE_ID,
    subscription_id: 120475,
    updates: {},
    ...overrides,
  };
}

const silentLogger = { log() {}, warn() {}, error() {} };

describe('verify token', () => {
  it('is derived identically by the relay and SlopMiles', () => {
    assert.equal(relayModule.deriveVerifyToken(SECRET), webhook.deriveStravaVerifyToken(SECRET));
    assert.notEqual(webhook.deriveStravaVerifyToken(SECRET), SECRET);
    assert.equal(webhook.deriveStravaVerifyToken(SECRET).length, 32);
  });
});

describe('relay', () => {
  let forwarded: { headers: Record<string, string>; body: unknown }[];
  let forwardStatus: number[];
  let relay: ReturnType<typeof relayModule.createRelay>;
  let baseUrl: string;

  beforeEach(async () => {
    forwarded = [];
    forwardStatus = [];
    const fetchImpl = async (_url: string, init: RequestInit) => {
      forwarded.push({
        headers: init.headers as Record<string, string>,
        body: JSON.parse(String(init.body)),
      });
      const status = forwardStatus.shift() ?? 202;
      return new Response('{}', { status });
    };
    relay = relayModule.createRelay({
      secret: SECRET,
      forwardUrl: 'http://slopmiles.test/api/strava/webhook/events',
      fetchImpl,
      retryDelaysMs: [60_000, 60_000],
      maxEventsPerMinute: 1000,
      logger: silentLogger,
    });
    await new Promise<void>((resolve) => relay.server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(relay.server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await relay.close();
  });

  const post = (body: unknown) =>
    fetch(`${baseUrl}/strava/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  it('answers Strava subscription validation only with the derived verify token', async () => {
    const token = relayModule.deriveVerifyToken(SECRET);
    const ok = await fetch(
      `${baseUrl}/strava/webhook?hub.mode=subscribe&hub.challenge=abc123&hub.verify_token=${token}`
    );
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { 'hub.challenge': 'abc123' });

    const wrong = await fetch(
      `${baseUrl}/strava/webhook?hub.mode=subscribe&hub.challenge=abc123&hub.verify_token=nope`
    );
    assert.equal(wrong.status, 403);
  });

  it('only serves the webhook path and health check', async () => {
    assert.equal((await fetch(`${baseUrl}/`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/settings`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/healthz`)).status, 200);
  });

  it('acknowledges events and forwards a sanitized copy with the relay secret', async () => {
    const res = await post({ ...makeEvent({ updates: { title: 'Messy' } }), extra: 'drop me' });
    assert.equal(res.status, 200);
    await relay.flush();
    assert.equal(forwarded.length, 1);
    assert.equal(forwarded[0].headers.Authorization, `Bearer ${SECRET}`);
    assert.deepEqual(forwarded[0].body, makeEvent({ updates: { title: 'Messy' } }));
  });

  it('rejects malformed events without forwarding', async () => {
    assert.equal((await post('not json')).status, 400);
    assert.equal((await post(makeEvent({ object_type: 'route' }))).status, 400);
    assert.equal((await post(makeEvent({ owner_id: '1' }))).status, 400);
    assert.equal((await post('x'.repeat(20_000))).status, 413);
    await relay.flush();
    assert.equal(forwarded.length, 0);
  });

  it('drops duplicate deliveries of the same event', async () => {
    await post(makeEvent());
    await post(makeEvent());
    await relay.flush();
    assert.equal(forwarded.length, 1);
  });

  it('retries while SlopMiles is unavailable, then delivers', async () => {
    forwardStatus.push(503);
    await post(makeEvent());
    await relay.settle();
    assert.equal(forwarded.length, 1);
    assert.equal(relay.queueLength, 1);
    await relay.flush();
    assert.equal(forwarded.length, 2);
    assert.equal(relay.queueLength, 0);
    assert.equal(relay.stats.forwarded, 1);
  });

  it('drops events SlopMiles rejects as unauthorized instead of retrying', async () => {
    forwardStatus.push(401);
    await post(makeEvent());
    await relay.flush();
    assert.equal(relay.queueLength, 0);
    assert.equal(relay.stats.dropped, 1);
  });
});

describe('SlopMiles webhook event handling', () => {
  let syncCalls: number;

  beforeEach(() => {
    syncCalls = 0;
    webhook.configureStravaWebhookSync({
      debounceMs: 20,
      maxWaitMs: 200,
      minIntervalMs: 0,
      runSync: async () => {
        syncCalls += 1;
      },
    });
    db.saveStravaWebhookState(null);
    db.saveDataSource('strava_api');
    db.saveStravaTokens({
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      athleteName: 'Runner',
      athleteId: ATHLETE_ID,
    });
  });

  afterEach(() => {
    webhook.configureStravaWebhookSync();
  });

  it('parses only well-formed Strava events', () => {
    assert.ok(webhook.parseStravaWebhookEvent(makeEvent()));
    assert.equal(webhook.parseStravaWebhookEvent(makeEvent({ aspect_type: 'nuke' })), null);
    assert.equal(webhook.parseStravaWebhookEvent(makeEvent({ object_id: -1 })), null);
    assert.equal(webhook.parseStravaWebhookEvent([makeEvent()]), null);
  });

  it('coalesces a burst of activity events into one sync', async () => {
    for (const aspect of ['create', 'update', 'update']) {
      const outcome = webhook.handleStravaWebhookEvent(
        webhook.parseStravaWebhookEvent(makeEvent({ aspect_type: aspect }))!
      );
      assert.equal(outcome.action, 'sync_scheduled');
    }
    await webhook.waitForStravaWebhookSyncIdle();
    assert.equal(syncCalls, 1);
    const state = db.getStravaWebhookState();
    assert.equal(state.lastEventSummary, 'activity update 1360128428');
    assert.ok(state.lastSyncAt);
    assert.equal(state.lastSyncError, null);
  });

  it('records sync failures', async () => {
    webhook.configureStravaWebhookSync({
      debounceMs: 0,
      minIntervalMs: 0,
      runSync: async () => {
        throw new Error('Strava API error (503)');
      },
    });
    webhook.handleStravaWebhookEvent(webhook.parseStravaWebhookEvent(makeEvent())!);
    await webhook.waitForStravaWebhookSyncIdle();
    assert.equal(db.getStravaWebhookState().lastSyncError, 'Strava API error (503)');
  });

  it('ignores events for other athletes or other subscriptions', async () => {
    assert.deepEqual(
      webhook.handleStravaWebhookEvent(
        webhook.parseStravaWebhookEvent(makeEvent({ owner_id: 999 }))!
      ),
      { action: 'ignored', reason: 'owner_mismatch' }
    );
    db.saveStravaWebhookState({ subscriptionId: 1, callbackUrl: 'https://relay.example.com/hook' });
    assert.deepEqual(
      webhook.handleStravaWebhookEvent(webhook.parseStravaWebhookEvent(makeEvent())!),
      { action: 'ignored', reason: 'subscription_mismatch' }
    );
    await webhook.waitForStravaWebhookSyncIdle();
    assert.equal(syncCalls, 0);
  });

  it('ignores activity events while using demo data', async () => {
    db.saveDataSource('demo');
    const outcome = webhook.handleStravaWebhookEvent(webhook.parseStravaWebhookEvent(makeEvent())!);
    assert.deepEqual(outcome, { action: 'ignored', reason: 'strava_not_active' });
  });

  it('clears the Strava token when the athlete revokes access', () => {
    const outcome = webhook.handleStravaWebhookEvent(
      webhook.parseStravaWebhookEvent(
        makeEvent({
          object_type: 'athlete',
          aspect_type: 'update',
          object_id: ATHLETE_ID,
          updates: { authorized: 'false' },
        })
      )!
    );
    assert.equal(outcome.action, 'deauthorized');
    assert.equal(db.getStravaTokens(), null);
    assert.equal(db.getDataSource(), 'demo');
  });

  it('does not switch to demo mode on Strava deauthorization in production', () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const outcome = webhook.handleStravaWebhookEvent(
        webhook.parseStravaWebhookEvent(
          makeEvent({
            object_type: 'athlete',
            aspect_type: 'update',
            object_id: ATHLETE_ID,
            updates: { authorized: 'false' },
          })
        )!
      );
      assert.equal(outcome.action, 'deauthorized');
      assert.equal(db.getStravaTokens(), null);
      assert.equal(db.getDataSource(), 'strava_api');
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
  });
});

describe('callback URL validation', () => {
  it('accepts public URLs', () => {
    assert.equal(
      webhook.normalizeWebhookCallbackUrl(' https://strava.example.com/strava/webhook '),
      'https://strava.example.com/strava/webhook'
    );
    assert.ok(webhook.normalizeWebhookCallbackUrl('http://strava.example.com:8787/strava/webhook'));
    assert.ok(webhook.normalizeWebhookCallbackUrl('https://box.tail1234.ts.net/strava/webhook'));
  });

  it('rejects addresses Strava cannot reach', () => {
    for (const url of [
      'http://localhost:8787/strava/webhook',
      'http://192.168.1.50:8787/strava/webhook',
      'http://10.0.0.2/strava/webhook',
      'http://100.101.102.103/strava/webhook',
      'http://ubuntu.local/strava/webhook',
      'ftp://strava.example.com/hook',
      'https://user:pw@strava.example.com/hook',
      'not a url',
    ]) {
      assert.throws(() => webhook.normalizeWebhookCallbackUrl(url), undefined, url);
    }
  });
});

describe('subscription management', () => {
  const realFetch = globalThis.fetch;
  let remote: { id: number; callback_url: string }[];
  let calls: { method: string; url: string; body?: string }[];

  beforeEach(() => {
    db.saveStravaWebhookState(null);
    remote = [];
    calls = [];
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? String(init.body) : undefined });
      if (!url.startsWith('https://www.strava.com/api/v3/push_subscriptions')) {
        throw new Error(`Unexpected fetch ${url}`);
      }
      if (method === 'GET') return Response.json(remote);
      if (method === 'POST') {
        const params = new URLSearchParams(String(init?.body));
        remote = [{ id: 77, callback_url: params.get('callback_url')! }];
        return Response.json({ id: 77 });
      }
      if (method === 'DELETE') {
        remote = [];
        return new Response(null, { status: 204 });
      }
      return new Response('nope', { status: 405 });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const URL_A = 'https://strava.example.com/strava/webhook';

  it('creates a subscription with the derived verify token', async () => {
    const status = await webhook.enableStravaWebhook(URL_A);
    assert.equal(status.active, true);
    assert.equal(status.subscriptionId, 77);
    const create = calls.find((c) => c.method === 'POST')!;
    const params = new URLSearchParams(create.body);
    assert.equal(params.get('verify_token'), webhook.deriveStravaVerifyToken(SECRET));
    assert.equal(params.get('callback_url'), URL_A);
  });

  it('adopts an existing subscription to the same URL', async () => {
    remote = [{ id: 5, callback_url: URL_A }];
    const status = await webhook.enableStravaWebhook(URL_A);
    assert.equal(status.subscriptionId, 5);
    assert.equal(status.active, true);
    assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  });

  it('refuses to replace a different subscription unless asked', async () => {
    remote = [{ id: 5, callback_url: 'https://old.example.com/hook' }];
    await assert.rejects(
      webhook.enableStravaWebhook(URL_A),
      (err: unknown) =>
        err instanceof webhook.StravaWebhookConflictError &&
        err.existingCallbackUrl === 'https://old.example.com/hook'
    );
    const status = await webhook.enableStravaWebhook(URL_A, { replace: true });
    assert.equal(status.subscriptionId, 77);
    assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.includes('/push_subscriptions/5?')));
  });

  it('deletes the subscription when turned off', async () => {
    await webhook.enableStravaWebhook(URL_A);
    const status = await webhook.disableStravaWebhook();
    assert.equal(status.active, false);
    assert.equal(status.subscriptionId, undefined);
    assert.equal(status.callbackUrl, URL_A);
    assert.deepEqual(remote, []);
  });

  it('reports inactive when Strava no longer has the saved subscription', async () => {
    await webhook.enableStravaWebhook(URL_A);
    remote = [];
    const status = await webhook.getStravaWebhookStatus();
    assert.equal(status.active, false);
    assert.equal(status.subscriptionId, 77);
  });
});

describe('live runs cache without polling', () => {
  it('serves an old cache without fetching, and fetches only when forced', async () => {
    const reviewEngine = await import('../server/services/reviewEngine.js');
    db.saveDataSource('demo');
    const lookbackDays = db.getScheduleConfig().lookbackDays ?? 7;
    const staleFetchedAt = new Date(Date.now() - 3 * 86400_000).toISOString();
    db.saveLiveRunsCache({ source: 'demo', lookbackDays, fetchedAt: staleFetchedAt, runs: [] });

    const cached = await reviewEngine.syncLiveRuns();
    assert.equal(cached.fromCache, true);
    assert.equal(cached.fetchedAt, staleFetchedAt);

    const forced = await reviewEngine.syncLiveRuns({ force: true });
    assert.equal(forced.fromCache, false);
    assert.notEqual(forced.fetchedAt, staleFetchedAt);
  });
});
