import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http2 from 'node:http2';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import type { PlannedWorkout, WeeklyReportRecord } from '../shared/types.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-apns-test-'));
process.env.DATA_DIR = tmpDir;
delete process.env.APNS_KEY;
delete process.env.APNS_KEY_PATH;
delete process.env.APNS_KEY_ID;
delete process.env.APNS_TEAM_ID;

const db = await import('../server/db.js');
const apns = await import('../server/services/apns.js');
const pushNotifications = await import('../server/services/pushNotifications.js');
const scheduler = await import('../server/services/scheduler.js');

after(() => {
  scheduler.stopWeeklyScheduler();
  apns.closeApnsConnections();
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const KEY_ID = 'ABC123DEFG';
const TEAM_ID = 'TEAM123456';
const SANDBOX = 'https://api.sandbox.push.apple.com';
const PRODUCTION = 'https://api.push.apple.com';

const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const keyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();

function hexToken(seed: string): string {
  return crypto.createHash('sha256').update(seed).digest('hex');
}

function configureApns(): void {
  process.env.APNS_KEY_ID = KEY_ID;
  process.env.APNS_TEAM_ID = TEAM_ID;
  fs.writeFileSync(path.join(tmpDir, `AuthKey_${KEY_ID}.p8`), keyPem);
  apns.resetApnsConfigCache();
}

function clearApnsConfig(): void {
  delete process.env.APNS_KEY;
  delete process.env.APNS_KEY_PATH;
  delete process.env.APNS_KEY_ID;
  delete process.env.APNS_TEAM_ID;
  fs.rmSync(path.join(tmpDir, `AuthKey_${KEY_ID}.p8`), { force: true });
  apns.resetApnsConfigCache();
}

/** A fake APNs: `tokens` maps each known device token to the environment it belongs to. */
function fakeApns(tokens: Record<string, 'development' | 'production' | 'gone'>) {
  const requests: Array<{ origin: string; path: string; headers: Record<string, string>; body: any }> =
    [];
  const transport: import('../server/services/apns.js').ApnsTransport = async (req) => {
    requests.push({ ...req, body: JSON.parse(req.body) });
    const token = req.path.replace('/3/device/', '');
    const env = req.origin === SANDBOX ? 'development' : 'production';
    const known = tokens[token];
    if (known === 'gone') {
      return { status: 410, body: JSON.stringify({ reason: 'Unregistered', timestamp: 1 }) };
    }
    if (known !== env) {
      return { status: 400, body: JSON.stringify({ reason: 'BadDeviceToken' }) };
    }
    return { status: 200, body: '' };
  };
  return { requests, transport };
}

function removeAllDevices(): void {
  for (const device of db.listApnsDevices()) db.deleteApnsDeviceById(device.id);
  for (const sub of db.listPushSubscriptions()) db.deletePushSubscriptionById(sub.id);
}

describe('APNs request validation and signing', () => {
  it('normalizes device tokens, bundle ids and environments', () => {
    const token = hexToken('device-1');
    assert.equal(apns.normalizeApnsDeviceToken(`<${token.toUpperCase()}>`), token);
    assert.throws(() => apns.normalizeApnsDeviceToken('not-hex'));
    assert.throws(() => apns.normalizeApnsDeviceToken('abc'));
    assert.throws(() => apns.normalizeApnsDeviceToken(42));

    assert.equal(apns.normalizeApnsBundleId(' app.slopmiles.ios '), 'app.slopmiles.ios');
    assert.throws(() => apns.normalizeApnsBundleId('nodots'));
    assert.throws(() => apns.normalizeApnsBundleId('app/slopmiles'));

    assert.equal(apns.normalizeApnsEnvironment('development'), 'development');
    assert.equal(apns.normalizeApnsEnvironment('sandbox'), 'development');
    assert.equal(apns.normalizeApnsEnvironment(undefined), 'production');
    assert.throws(() => apns.normalizeApnsEnvironment('staging'));
  });

  it('signs ES256 provider tokens APNs can verify with the key', () => {
    const token = apns.buildApnsProviderToken({
      credentials: { keyId: KEY_ID, teamId: TEAM_ID, privateKey },
      nowSeconds: 1_800_000_000,
    });
    const [headerPart, claimsPart, signaturePart] = token.split('.');
    assert.deepEqual(JSON.parse(Buffer.from(headerPart, 'base64url').toString()), {
      alg: 'ES256',
      kid: KEY_ID,
    });
    assert.deepEqual(JSON.parse(Buffer.from(claimsPart, 'base64url').toString()), {
      iss: TEAM_ID,
      iat: 1_800_000_000,
    });
    const valid = crypto.verify(
      'sha256',
      Buffer.from(`${headerPart}.${claimsPart}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signaturePart, 'base64url')
    );
    assert.ok(valid);
  });

  it('builds an alert payload with the route to open', () => {
    const payload = apns.buildApnsPayload({
      title: "Today's Workout (7:00 AM): Tempo",
      body: 'Starts in 30 min',
      url: '/?date=2026-12-08',
      tag: 'slopmiles-workout-2026-12-08',
      category: 'workout',
    });
    assert.deepEqual(payload, {
      aps: {
        alert: { title: "Today's Workout (7:00 AM): Tempo", body: 'Starts in 30 min' },
        sound: 'default',
        'thread-id': 'workout',
      },
      url: '/?date=2026-12-08',
      category: 'workout',
      tag: 'slopmiles-workout-2026-12-08',
    });
  });
});

describe('APNs configuration', () => {
  beforeEach(clearApnsConfig);

  it('is off until the key id, team id and key are set', () => {
    assert.deepEqual(apns.getApnsStatus(), { configured: false, relay: true });

    process.env.APNS_KEY_ID = KEY_ID;
    process.env.APNS_TEAM_ID = TEAM_ID;
    const missingKey = apns.getApnsStatus();
    assert.equal(missingKey.configured, false);
    assert.match(missingKey.error ?? '', /AuthKey_ABC123DEFG\.p8/);

    // A key dropped into the data directory later is picked up without a restart.
    fs.writeFileSync(path.join(tmpDir, `AuthKey_${KEY_ID}.p8`), keyPem);
    assert.deepEqual(apns.getApnsStatus(), { configured: true, relay: true });
  });

  it('accepts the key inline with escaped newlines', () => {
    process.env.APNS_KEY_ID = KEY_ID;
    process.env.APNS_TEAM_ID = TEAM_ID;
    process.env.APNS_KEY = keyPem.replace(/\n/g, '\\n');
    assert.deepEqual(apns.getApnsStatus(), { configured: true, relay: true });
  });

  it('explains malformed ids and keys', () => {
    process.env.APNS_KEY_ID = 'short';
    process.env.APNS_TEAM_ID = TEAM_ID;
    process.env.APNS_KEY = keyPem;
    assert.match(apns.getApnsStatus().error ?? '', /APNS_KEY_ID/);

    process.env.APNS_KEY_ID = KEY_ID;
    process.env.APNS_KEY = '-----BEGIN PRIVATE KEY-----\nnope\n-----END PRIVATE KEY-----';
    apns.resetApnsConfigCache();
    assert.match(apns.getApnsStatus().error ?? '', /not a valid \.p8/);
  });

  it('reports a clear error instead of sending when unconfigured', async () => {
    const result = await apns.sendApnsNotification(
      { deviceToken: hexToken('x'), bundleId: 'app.slopmiles.ios', environment: 'production' },
      { title: 't', body: 'b', url: '/', tag: 't', category: 'test' },
      { transport: async () => assert.fail('should not send') }
    );
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /APNS_KEY_ID/);
  });
});

describe('Sending to APNs', () => {
  const credentials = { keyId: KEY_ID, teamId: TEAM_ID, privateKey };
  const payload = {
    title: 'Weekly Review Ready',
    body: '4 runs reviewed.',
    url: '/reviews',
    tag: 'slopmiles-review-rep-1',
    category: 'weekly_review',
  };

  it('posts an alert with the APNs headers', async () => {
    const token = hexToken('prod-device');
    const fake = fakeApns({ [token]: 'production' });
    const result = await apns.sendApnsNotification(
      { deviceToken: token, bundleId: 'app.slopmiles.ios', environment: 'production' },
      payload,
      { credentials, transport: fake.transport, ttlSeconds: 600, nowSeconds: 1_800_000_000 }
    );

    assert.deepEqual(result, { ok: true, statusCode: 200, expired: false });
    assert.equal(fake.requests.length, 1);
    const [request] = fake.requests;
    assert.equal(request.origin, PRODUCTION);
    assert.equal(request.path, `/3/device/${token}`);
    assert.equal(request.headers['apns-topic'], 'app.slopmiles.ios');
    assert.equal(request.headers['apns-push-type'], 'alert');
    assert.equal(request.headers['apns-priority'], '10');
    assert.equal(request.headers['apns-expiration'], String(1_800_000_600));
    assert.equal(request.headers['apns-collapse-id'], 'slopmiles-review-rep-1');
    assert.match(request.headers.authorization, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    assert.equal(request.body.aps.alert.title, 'Weekly Review Ready');
    assert.equal(request.body.url, '/reviews');
  });

  it('retries a token in the other environment and reports where it belongs', async () => {
    const token = hexToken('xcode-build');
    const fake = fakeApns({ [token]: 'development' });
    const result = await apns.sendApnsNotification(
      { deviceToken: token, bundleId: 'app.slopmiles.ios', environment: 'production' },
      payload,
      { credentials, transport: fake.transport }
    );
    assert.equal(result.ok, true);
    assert.equal(result.environment, 'development');
    assert.deepEqual(
      fake.requests.map((r) => r.origin),
      [PRODUCTION, SANDBOX]
    );
  });

  it('handles a key limited to one environment without dropping the device', async () => {
    const token = hexToken('limited-key');
    const sendWithSandboxKey = (tokenEnvironment: 'development' | 'production') => {
      const fake = fakeApns({ [token]: tokenEnvironment });
      return apns.sendApnsNotification(
        { deviceToken: token, bundleId: 'app.slopmiles.ios', environment: 'production' },
        payload,
        {
          credentials,
          transport: async (req) =>
            req.origin === PRODUCTION
              ? { status: 403, body: '{"reason":"BadEnvironmentKeyInToken"}' }
              : fake.transport(req),
        }
      );
    };

    // The app guessed wrong: the key does cover the token's real environment.
    const wrongGuess = await sendWithSandboxKey('development');
    assert.equal(wrongGuess.ok, true);
    assert.equal(wrongGuess.environment, 'development');

    // The sandbox's BadDeviceToken must not remove a phone that only needs a better key.
    const wrongKey = await sendWithSandboxKey('production');
    assert.equal(wrongKey.ok, false);
    assert.equal(wrongKey.expired, false);
    assert.equal(wrongKey.environment, undefined);
    assert.match(wrongKey.error ?? '', /doesn't cover Production/);
  });

  it('marks unregistered and unknown tokens as expired', async () => {
    const gone = hexToken('deleted-app');
    const unknown = hexToken('garbage');
    const fake = fakeApns({ [gone]: 'gone' });

    const goneResult = await apns.sendApnsNotification(
      { deviceToken: gone, bundleId: 'app.slopmiles.ios', environment: 'production' },
      payload,
      { credentials, transport: fake.transport }
    );
    assert.equal(goneResult.expired, true);
    assert.equal(goneResult.reason, 'Unregistered');

    const unknownResult = await apns.sendApnsNotification(
      { deviceToken: unknown, bundleId: 'app.slopmiles.ios', environment: 'production' },
      payload,
      { credentials, transport: fake.transport }
    );
    assert.equal(unknownResult.expired, true);
    assert.equal(unknownResult.reason, 'BadDeviceToken');
  });

  it('keeps the device when the topic is wrong and explains why', async () => {
    const token = hexToken('wrong-team');
    const result = await apns.sendApnsNotification(
      { deviceToken: token, bundleId: 'com.example.other', environment: 'production' },
      payload,
      {
        credentials,
        transport: async () => ({ status: 400, body: '{"reason":"DeviceTokenNotForTopic"}' }),
      }
    );
    assert.equal(result.ok, false);
    assert.equal(result.expired, false);
    assert.match(result.error ?? '', /bundle identifier/);
  });

  it('reports transport failures without throwing', async () => {
    const result = await apns.sendApnsNotification(
      { deviceToken: hexToken('offline'), bundleId: 'app.slopmiles.ios', environment: 'production' },
      payload,
      {
        credentials,
        transport: async () => {
          throw new Error('getaddrinfo ENOTFOUND api.push.apple.com');
        },
      }
    );
    assert.equal(result.ok, false);
    assert.equal(result.statusCode, 0);
    assert.match(result.error ?? '', /ENOTFOUND/);
  });
});

describe('HTTP/2 transport', () => {
  it('posts over HTTP/2 and returns the status and body', async () => {
    const received: Array<{ headers: http2.IncomingHttpHeaders; body: string }> = [];
    const server = http2.createServer();
    server.on('stream', (stream, headers) => {
      let body = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => (body += chunk));
      stream.on('end', () => {
        received.push({ headers, body });
        stream.respond({ ':status': 410, 'content-type': 'application/json' });
        stream.end('{"reason":"Unregistered"}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as import('node:net').AddressInfo;

    try {
      const response = await apns.http2ApnsTransport({
        origin: `http://127.0.0.1:${port}`,
        path: '/3/device/abcd',
        headers: { 'apns-topic': 'app.slopmiles.ios', 'content-type': 'application/json' },
        body: '{"aps":{}}',
      });
      assert.deepEqual(response, { status: 410, body: '{"reason":"Unregistered"}' });
      assert.equal(received[0].headers[':path'], '/3/device/abcd');
      assert.equal(received[0].headers[':method'], 'POST');
      assert.equal(received[0].headers['apns-topic'], 'app.slopmiles.ios');
      assert.equal(received[0].body, '{"aps":{}}');
    } finally {
      apns.closeApnsConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('Native devices in the push pipeline', () => {
  beforeEach(() => {
    removeAllDevices();
    configureApns();
  });

  function pairBearerSession(label: string) {
    const code = db.createAuthLoginCode({ label });
    const redeemed = db.consumeAuthLoginCode(code.code, label);
    assert.ok(redeemed);
    return redeemed.session;
  }

  it('lists native devices with web subscriptions without exposing the token', () => {
    const token = hexToken('listed');
    const summary = db.upsertApnsDevice({
      deviceToken: token,
      bundleId: 'app.slopmiles.ios',
      environment: 'development',
      label: 'Runner’s iPhone',
    });
    assert.equal(summary.kind, 'apns');
    assert.equal(summary.endpoint, `apns:${summary.id}`);
    assert.equal(summary.endpointHost, 'APNs (sandbox)');
    assert.ok(db.hasPushTargets());

    const listed = db.listPushSubscriptionSummaries();
    assert.equal(listed.length, 1);
    assert.ok(!JSON.stringify(listed).includes(token));

    // Registering the same token again updates the row instead of duplicating it.
    const again = db.upsertApnsDevice({
      deviceToken: token,
      bundleId: 'app.slopmiles.ios',
      environment: 'production',
      label: 'Renamed',
    });
    assert.equal(again.id, summary.id);
    assert.equal(again.label, 'Renamed');
    assert.equal(db.listApnsDevices().length, 1);
  });

  it('unregisters a device when its bearer session is revoked', () => {
    const session = pairBearerSession('iPhone app');
    const keeper = pairBearerSession('iPad app');
    db.upsertApnsDevice({
      deviceToken: hexToken('revoked-phone'),
      bundleId: 'app.slopmiles.ios',
      environment: 'production',
      label: 'iPhone app',
      authSessionId: session.id,
    });
    db.upsertApnsDevice({
      deviceToken: hexToken('kept-ipad'),
      bundleId: 'app.slopmiles.ios',
      environment: 'production',
      label: 'iPad app',
      authSessionId: keeper.id,
    });
    db.upsertApnsDevice({
      deviceToken: hexToken('auth-disabled'),
      bundleId: 'app.slopmiles.ios',
      environment: 'production',
      label: 'No auth',
    });
    assert.equal(db.listApnsDevices().length, 3);

    db.deleteAuthSessionById(session.id);
    assert.deepEqual(
      db.listApnsDevices().map((d) => d.label).sort(),
      ['No auth', 'iPad app']
    );
  });

  it('sends a test push to one device by id, remembers its environment and prunes dead tokens', async () => {
    const xcodeToken = hexToken('xcode-phone');
    const goneToken = hexToken('deleted-phone');
    const phone = db.upsertApnsDevice({
      deviceToken: xcodeToken,
      bundleId: 'app.slopmiles.ios',
      environment: 'production', // the app guessed wrong; APNs says sandbox
      label: 'Xcode iPhone',
    });
    db.upsertApnsDevice({
      deviceToken: goneToken,
      bundleId: 'app.slopmiles.ios',
      environment: 'production',
      label: 'Old iPhone',
    });
    const fake = fakeApns({ [xcodeToken]: 'development', [goneToken]: 'gone' });

    const single = await pushNotifications.sendTestPushNotification({
      id: phone.id,
      apnsTransport: fake.transport,
    });
    assert.deepEqual(single, { ok: true, sent: 1, failed: 0, removed: 0 });
    assert.ok(fake.requests.every((r) => r.path.endsWith(xcodeToken)));
    assert.equal(fake.requests.at(-1)?.body.category, 'test');
    assert.equal(fake.requests.at(-1)?.body.url, '/settings/notifications');

    const stored = db.listApnsDevices().find((d) => d.id === phone.id);
    assert.equal(stored?.environment, 'development');
    assert.ok(stored?.lastSentAt);

    fake.requests.length = 0;
    const all = await pushNotifications.sendTestPushNotification({ apnsTransport: fake.transport });
    assert.deepEqual(all, { ok: true, sent: 1, failed: 1, removed: 1 });
    // The corrected environment is used straight away: one request to the sandbox.
    assert.deepEqual(
      fake.requests.filter((r) => r.path.endsWith(xcodeToken)).map((r) => r.origin),
      [SANDBOX]
    );
    assert.deepEqual(db.listApnsDevices().map((d) => d.id), [phone.id]);
  });

  it('records the error and keeps the device when the server is not set up for APNs', async () => {
    clearApnsConfig();
    const device = db.upsertApnsDevice({
      deviceToken: hexToken('unconfigured'),
      bundleId: 'app.slopmiles.ios',
      environment: 'production',
      label: 'iPhone',
    });
    const result = await pushNotifications.sendTestPushNotification({
      id: device.id,
      apnsTransport: async () => assert.fail('should not send'),
    });
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /APNS_KEY_ID/);
    assert.match(db.listApnsDevices()[0].lastError ?? '', /APNS_KEY_ID/);
  });

  it('announces a coach reply only while it is unread', async () => {
    const token = hexToken('chat-phone');
    db.upsertApnsDevice({
      deviceToken: token,
      bundleId: 'app.slopmiles.ios',
      environment: 'production',
      label: 'iPhone',
    });
    const fake = fakeApns({ [token]: 'production' });
    const { id: sessionId } = db.createCoachChatSession('Tempo');
    const { id: messageId } = db.appendCoachChatMessage({
      id: 'chat-reply',
      sessionId,
      role: 'assistant',
      content: '**Ease off** today.',
      createdAt: new Date().toISOString(),
    });
    const notify = () =>
      pushNotifications.notifyChatReplyIfUnread({
        sessionId,
        messageId,
        apnsTransport: fake.transport,
      });

    await notify();
    assert.equal(fake.requests.length, 0);

    db.setCoachChatSessionUnread(sessionId, true);
    db.savePushNotificationConfig({ chatRepliesEnabled: false });
    await notify();
    assert.equal(fake.requests.length, 0);

    db.savePushNotificationConfig({ chatRepliesEnabled: true });
    await notify();
    assert.equal(fake.requests.length, 1);
    const { body } = fake.requests[0];
    assert.equal(body.category, 'chat');
    assert.equal(body.url, `/chat?session=${sessionId}`);
    // The iOS app clears the notification by this tag once the chat is read.
    assert.equal(body.tag, `slopmiles-chat-${sessionId}`);
    assert.equal((body.aps as { alert: { body: string } }).alert.body, 'Ease off today.');
  });

  it('sends workout reminders to a phone when no browser is subscribed', async () => {
    db.saveDataSource('demo');
    db.saveAthleteProfile({ units: 'mi' });
    db.saveScheduleConfig({ timezone: 'America/Chicago' });
    db.savePushNotificationConfig({ workoutsEnabled: true, workoutLeadMinutes: 30 });

    const token = hexToken('reminder-phone');
    db.upsertApnsDevice({
      deviceToken: token,
      bundleId: 'app.slopmiles.ios',
      environment: 'production',
      label: 'iPhone',
    });
    const fake = fakeApns({ [token]: 'production' });

    const plan: PlannedWorkout[] = [
      {
        id: 'apns-tue',
        dayOfWeek: 'Tuesday',
        date: '2026-12-15',
        scheduledTime: '07:00',
        title: 'Tempo Cruise Intervals',
        workoutType: 'tempo',
        targetDistanceKm: 10,
        targetDurationMinutes: 55,
        targetPaceDescription: '7:45 /mi',
        targetHrZone: 'Zone 3-4',
        details: '2x15 min at threshold.',
        rationale: 'Threshold.',
        completed: false,
      },
    ];
    const report: WeeklyReportRecord = {
      id: 'rep-apns-reminder',
      createdAt: '2026-12-13T23:00:00Z',
      weekStartDate: '2026-12-07',
      weekEndDate: '2026-12-13',
      planStartDate: '2026-12-14',
      planEndDate: '2026-12-20',
      dataSource: 'demo',
      generatorMode: 'antigravity_cli',
      modelUsed: 'test',
      triggerType: 'scheduled',
      runsCount: 0,
      totalDistanceKm: 0,
      totalMovingSeconds: 0,
      totalElevationMeters: 0,
      avgHeartrate: 140,
      runsSnapshot: [],
      analysis: { reviewMarkdown: '', plan },
    };
    db.saveWeeklyReport(report);

    const result = await pushNotifications.runScheduledWorkoutReminderCheck({
      now: new Date('2026-12-15T12:30:00Z'), // 06:30 CST, 30 min before 07:00
      apnsTransport: fake.transport,
    });
    assert.equal(result.reason, 'sent');
    assert.deepEqual(result.sentDates, ['2026-12-15']);
    assert.equal(fake.requests.length, 1);
    const [request] = fake.requests;
    assert.equal(request.body.category, 'workout');
    assert.equal(request.body.url, '/?date=2026-12-15');
    assert.match(request.body.aps.alert.title, /Tempo Cruise Intervals/);
    assert.equal(request.headers['apns-collapse-id'], 'slopmiles-workout-2026-12-15');
  });
});
