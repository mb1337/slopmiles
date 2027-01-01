import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
// @ts-expect-error A plain module, so its image needs no build.
import { createStravaAuth } from '../strava-auth/server.mjs';

const SECRET = 'the-client-secret';

/** Runs the service against a stand-in for Strava, and collects what it logs. */
async function withService(
  strava: (url: string, form: URLSearchParams, headers: Record<string, string>) => Response,
  run: (post: (path: string, body: unknown) => Promise<{ status: number; text: string }>, logs: string[]) => Promise<void>
) {
  const logs: string[] = [];
  const log = (...args: unknown[]) => void logs.push(args.join(' '));
  const server = createStravaAuth({
    clientId: '42',
    clientSecret: SECRET,
    logger: { log, error: log },
    fetchImpl: async (url: string, init: RequestInit) =>
      strava(url, new URLSearchParams(String(init.body)), init.headers as Record<string, string>),
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run(async (path, body) => {
      const response = await fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
      return { status: response.status, text: await response.text() };
    }, logs);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('signs in, refreshes and revokes with the secret, and never passes it on', async () => {
  const sent: string[] = [];
  await withService((url, form, headers) => {
    sent.push(`${new URL(url).pathname} ${form.get('grant_type') ?? headers.Authorization}`);
    if (url.endsWith('/oauth/revoke')) return new Response(null, { status: 200 });
    assert.equal(form.get('client_secret'), SECRET);
    return Response.json({
      access_token: 'access', refresh_token: 'rotated', expires_at: 1_800_000_000,
      athlete: { id: 7, firstname: 'Ada', lastname: 'Run', city: 'Private' },
    });
  }, async (post, logs) => {
    const signIn = await post('/token', { code: 'one-time' });
    assert.deepEqual(JSON.parse(signIn.text), {
      accessToken: 'access', refreshToken: 'rotated', expiresAt: 1_800_000_000, athlete: { id: '7', name: 'Ada Run' },
    });
    const refresh = await post('/token', { refreshToken: 'old' });
    const revoke = await post('/revoke', { token: 'access' });
    assert.equal(revoke.status, 200);
    assert.deepEqual(sent, [
      '/oauth/token authorization_code',
      '/oauth/token refresh_token',
      `/oauth/revoke Basic ${Buffer.from(`42:${SECRET}`).toString('base64')}`,
    ]);
    for (const text of [signIn.text, refresh.text, revoke.text, ...logs]) assert.ok(!text.includes(SECRET));
    // Both at once, or neither, isn't a request this service makes.
    assert.equal((await post('/token', { code: 'a', refreshToken: 'b' })).status, 400);
    assert.equal((await post('/token', {})).status, 400);
    assert.equal((await post('/token', { code: 'x'.repeat(10_000) })).status, 413);
  });
});

test('only an athlete Strava refuses has to sign in again', async () => {
  const refusal = (resource: string) => ({ message: 'x', errors: [{ resource, field: 'x', code: 'invalid' }] });
  const cases: [Response, number, string][] = [
    [Response.json(refusal('RefreshToken'), { status: 400 }), 401, 'invalid_grant'],
    // A wrong secret here would otherwise sign everyone out.
    [Response.json(refusal('Application'), { status: 401 }), 502, 'misconfigured'],
    [Response.json({}, { status: 429 }), 429, 'rate_limited'],
    [new Response('down', { status: 503 }), 502, 'strava_unavailable'],
    [Response.json({ message: 'ok' }), 502, 'strava_unavailable'],
  ];
  for (const [response, status, error] of cases) {
    await withService(() => response, async (post) => {
      const answer = await post('/token', { refreshToken: 'mine' });
      assert.deepEqual([answer.status, JSON.parse(answer.text).error], [status, error]);
    });
  }
});
