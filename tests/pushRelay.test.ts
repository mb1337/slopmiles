import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
// @ts-expect-error A plain module, so its image needs no build.
import { createPushRelay } from '../push-relay/server.mjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-relay-test-'));
process.env.DATA_DIR = tmpDir;
for (const name of ['APNS_KEY', 'APNS_KEY_PATH', 'APNS_KEY_ID', 'APNS_TEAM_ID']) delete process.env[name];

const db = await import('../server/db.js');
const { sendTestPushNotification } = await import('../server/services/pushNotifications.js');
const { encryptPushMessage, normalizePushRelay } = await import('../server/services/pushRelay.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
beforeEach(() => {
  for (const device of db.listApnsDevices()) db.deleteApnsDeviceById(device.id);
});

const RELAY_URL = 'https://push.example.com';
const BUNDLE_ID = 'app.slopmiles.ios';
const TOKEN = 'ab'.repeat(32);
const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

interface AppleRequest {
  origin: string;
  path: string;
  headers: Record<string, string>;
  body: any;
}

/** Runs the relay against a stand-in for APNs. `delivered` is what reached a phone. */
async function withRelay(
  run: (relay: {
    post: (path: string, body: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
    /** `fetch` for the server, which only ever talks to the relay over HTTPS. */
    fetchImpl: typeof fetch;
    delivered: AppleRequest[];
    logs: string[];
    answerWith: (status: number, reason?: string) => void;
  }) => Promise<void>,
  options: Record<string, unknown> = {}
) {
  const delivered: AppleRequest[] = [];
  const logs: string[] = [];
  const log = (...args: unknown[]) => void logs.push(args.join(' '));
  let answer = { status: 200, body: '' };
  const server = createPushRelay({
    keyId: 'ABC123DEFG',
    teamId: 'TEAM123456',
    privateKey,
    secret: 'a-secret-only-the-relay-has-0123456789',
    bundleId: BUNDLE_ID,
    logger: { log, error: log },
    transport: async (request: AppleRequest & { body: string }) => {
      if (answer.status === 200) delivered.push({ ...request, body: JSON.parse(request.body) });
      return answer;
    },
    ...options,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run({
      post: async (route, body, headers) => {
        const response = await fetch(base + route, { method: 'POST', body: JSON.stringify(body), headers });
        return { status: response.status, body: await response.json() };
      },
      fetchImpl: (input, init) => fetch(String(input).replace(RELAY_URL, base), init),
      delivered,
      logs,
      answerWith: (status, reason) => {
        answer = { status, body: reason ? JSON.stringify({ reason }) : '' };
      },
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const registration = { deviceToken: TOKEN, bundleId: BUNDLE_ID, environment: 'production' };

function decrypt(message: string, encryptionKey: string) {
  const data = Buffer.from(message, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(encryptionKey, 'base64'), data.subarray(0, 12));
  decipher.setAAD(Buffer.from('slopmiles-push-v1'));
  decipher.setAuthTag(data.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString('utf8'));
}

test('delivers from a server without a key, and neither the relay nor Apple can read it', async () => {
  await withRelay(async ({ post, fetchImpl, delivered, logs, answerWith }) => {
    const answer = await post('/register', registration);
    // Whoever asks doesn't get the credential: it goes to the phone that has the token.
    assert.deepEqual(answer, { status: 200, body: { ok: true } });
    const credential = delivered[0].body.relayCredential;
    assert.equal(delivered[0].path, `/3/device/${TOKEN}`);
    assert.ok(!Buffer.from(credential.slice(3), 'base64url').includes(TOKEN));

    const encryptionKey = crypto.randomBytes(32).toString('base64');
    const device = db.upsertApnsDevice({
      deviceToken: TOKEN,
      bundleId: BUNDLE_ID,
      environment: 'production',
      label: 'iPhone',
      relay: normalizePushRelay({ url: RELAY_URL, credential, encryptionKey }),
    });
    assert.equal(device.endpointHost, 'APNs via push.example.com');
    assert.ok(!JSON.stringify(device).includes(credential) && !JSON.stringify(device).includes(encryptionKey));

    const sent = await sendTestPushNotification({ id: device.id, fetchImpl });
    assert.deepEqual(sent, { ok: true, sent: 1, failed: 0, removed: 0 });
    const { body, headers, origin } = delivered[1];
    assert.equal(origin, 'https://api.push.apple.com');
    assert.equal(headers['apns-topic'], BUNDLE_ID);
    assert.equal(body.aps['mutable-content'], 1);
    const opened = decrypt(body.encrypted, encryptionKey);
    assert.equal(opened.category, 'test');
    assert.equal(opened.url, '/settings/notifications');
    for (const secret of [opened.title, opened.body, opened.tag]) {
      assert.ok(secret && !JSON.stringify(delivered[1]).includes(secret));
    }

    // A failure on the relay's side shows on the device and keeps it; a deleted app removes it.
    answerWith(403, 'BadEnvironmentKeyInToken');
    const refused = await sendTestPushNotification({ id: device.id, fetchImpl });
    assert.equal(refused.removed, 0);
    assert.match(refused.error ?? '', /push key/);
    assert.match(db.listApnsDevices()[0].lastError ?? '', /push key/);
    answerWith(410, 'Unregistered');
    assert.equal((await sendTestPushNotification({ id: device.id, fetchImpl })).removed, 1);
    assert.equal(db.listApnsDevices().length, 0);

    for (const line of logs) assert.ok(!line.includes(TOKEN) && !line.includes(credential));
  });
});

test('a device token or a made-up credential is not enough to send', async () => {
  await withRelay(async ({ post, delivered }) => {
    await post('/register', registration);
    const credential: string = delivered[0].body.relayCredential;
    const altered = `${credential.slice(0, -6)}${credential.endsWith('AAAAAA') ? 'BBBBBB' : 'AAAAAA'}`;
    for (const authorization of ['', `Bearer ${TOKEN}`, `Bearer ${altered}`]) {
      const answer = await post('/push', { message: 'abc' }, { Authorization: authorization });
      assert.deepEqual(answer, { status: 401, body: { error: 'invalid_credential' } });
    }
    assert.equal(delivered.length, 1);

    assert.equal((await post('/register', { ...registration, bundleId: 'com.example.other' })).status, 403);
    assert.equal((await post('/register', { ...registration, environment: 'development' })).status, 403);
  });
});

test('limits how often a device can be reached', async () => {
  let time = Date.now();
  await withRelay(
    async ({ post, delivered }) => {
      await post('/register', registration);
      const headers = { Authorization: `Bearer ${delivered[0].body.relayCredential}` };
      const push = async () => (await post('/push', { message: 'abc' }, headers)).status;
      assert.deepEqual([await push(), await push(), await push()], [200, 200, 429]);
      time += 3_600_001;
      assert.equal(await push(), 200);

      // Registering sends to the phone too, whoever asks.
      assert.equal((await post('/register', registration)).status, 200);
      assert.equal((await post('/register', registration)).status, 429);
    },
    { limits: { pushesPerHour: 2, registrationsPerHour: 1 }, now: () => time }
  );
});

test('fits long text in what APNs takes', async () => {
  await withRelay(async ({ post, delivered }) => {
    await post('/register', registration);
    const headers = { Authorization: `Bearer ${delivered[0].body.relayCredential}` };
    const key = crypto.randomBytes(32).toString('base64');
    const alert = { title: 'Coach', body: '🏃🏽‍♀️'.repeat(900), url: '/chat?session=1', tag: 't', category: 'chat' };
    const message = encryptPushMessage(alert, key);
    assert.equal((await post('/push', { message }, headers)).status, 200);
    assert.ok(Buffer.byteLength(JSON.stringify(delivered[1].body)) <= 4096);
    const { body } = decrypt(message, key);
    assert.ok(body.endsWith('…') && body.isWellFormed());
  });
});

test('only takes a relay on a public HTTPS address', () => {
  const relay = { url: RELAY_URL, credential: 'v1.abc', encryptionKey: crypto.randomBytes(32).toString('base64') };
  assert.equal(normalizePushRelay(undefined), undefined);
  assert.equal(normalizePushRelay({ ...relay, url: `${RELAY_URL}/path` })?.url, RELAY_URL);
  for (const url of ['http://push.example.com', 'https://192.168.1.5', 'https://localhost', 'nope']) {
    assert.throws(() => normalizePushRelay({ ...relay, url }));
  }
  assert.throws(() => normalizePushRelay({ ...relay, encryptionKey: 'c2hvcnQ=' }));
});
