import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-auth-session-test-'));
process.env.DATA_DIR = tmpDir;
delete process.env.AUTH_SESSION_DAYS;

const db = await import('../server/db.js');
const auth = await import('../server/services/auth.js');

after(() => {
  auth.clearSessionRefreshTracker();
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeMockReq(opts: { secure?: boolean; forwardedProto?: string } = {}): express.Request {
  const headers: Record<string, string> = {};
  if (opts.forwardedProto) headers['x-forwarded-proto'] = opts.forwardedProto;
  return {
    secure: Boolean(opts.secure),
    headers,
  } as unknown as express.Request;
}

function makeMockRes(): { res: express.Response; headers: Map<string, string | string[]> } {
  const headers = new Map<string, string | string[]>();
  const res = {
    setHeader(name: string, value: string | string[]) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
  } as unknown as express.Response;
  return { res, headers };
}

describe('parseSessionTtlConfig', () => {
  it('defaults to non-expiring DB sessions with 400-day browser cookies', () => {
    assert.deepEqual(auth.parseSessionTtlConfig(undefined), {
      sessionTtlDays: null,
      cookieMaxAgeDays: 400,
    });
    assert.deepEqual(auth.parseSessionTtlConfig('0'), {
      sessionTtlDays: null,
      cookieMaxAgeDays: 400,
    });
    assert.deepEqual(auth.parseSessionTtlConfig('never'), {
      sessionTtlDays: null,
      cookieMaxAgeDays: 400,
    });
  });

  it('honors explicit positive day values and clamps to the 400-day browser cap', () => {
    assert.deepEqual(auth.parseSessionTtlConfig('90'), {
      sessionTtlDays: 90,
      cookieMaxAgeDays: 90,
    });
    assert.deepEqual(auth.parseSessionTtlConfig('730'), {
      sessionTtlDays: 400,
      cookieMaxAgeDays: 400,
    });
  });
});

describe('persistent & sliding auth sessions', () => {
  it('creates non-expiring sessions by default and upgrades older finite sessions', () => {
    const login1 = db.createAuthLoginCode({ ttlMinutes: 15, label: 'iPhone PWA' });
    const redeemed1 = db.consumeAuthLoginCode(login1.code, 'Safari on iPhone', null);
    assert.ok(redeemed1);
    assert.equal(redeemed1.session.expiresAt, db.NEVER_EXPIRES_ISO);
    assert.equal(db.isNeverExpiringSession(redeemed1.session.expiresAt), true);

    // Purge must retain non-expiring sessions
    db.purgeExpiredAuthRecords();
    const fetched1 = db.getAuthSessionByToken(redeemed1.sessionToken, null);
    assert.ok(fetched1);
    assert.equal(fetched1.expiresAt, db.NEVER_EXPIRES_ISO);

    // Existing finite 90-day session automatically upgrades to never-expiring when accessed
    const login2 = db.createAuthLoginCode({ ttlMinutes: 15, label: 'Legacy Safari' });
    const redeemed2 = db.consumeAuthLoginCode(login2.code, 'Safari on macOS', 90);
    assert.ok(redeemed2);
    assert.equal(db.isNeverExpiringSession(redeemed2.session.expiresAt), false);

    const upgraded = db.getAuthSessionByToken(redeemed2.sessionToken, null);
    assert.ok(upgraded);
    assert.equal(upgraded.expiresAt, db.NEVER_EXPIRES_ISO);
  });

  it('re-issues the 400-day HttpOnly cookie on a sliding 12h cadence and respects HTTP vs HTTPS', () => {
    auth.clearSessionRefreshTracker();
    const sessionId = 'sess-sliding-1';
    const token = 'tok_abc123';
    const t0 = Date.UTC(2026, 11, 7, 12, 0, 0);

    // First HTTPS request refreshes cookie with Secure + Max-Age=400d
    const httpsReq = makeMockReq({ forwardedProto: 'https' });
    const first = makeMockRes();
    assert.equal(auth.maybeRefreshSessionCookie(httpsReq, first.res, sessionId, token, t0), true);
    const firstCookie = String(first.headers.get('set-cookie'));
    assert.match(firstCookie, /slopmiles_session=tok_abc123/);
    assert.match(firstCookie, /HttpOnly/);
    assert.match(firstCookie, /SameSite=Lax/);
    assert.match(firstCookie, /Max-Age=34560000/);
    assert.match(firstCookie, /Secure/);

    // Second request within 12h is throttled
    const second = makeMockRes();
    assert.equal(
      auth.maybeRefreshSessionCookie(httpsReq, second.res, sessionId, token, t0 + 60_000),
      false
    );
    assert.equal(second.headers.has('set-cookie'), false);

    // Request after 12h over plain HTTP LAN refreshes cookie WITHOUT Secure flag
    const httpReq = makeMockReq({ secure: false });
    const third = makeMockRes();
    assert.equal(
      auth.maybeRefreshSessionCookie(
        httpReq,
        third.res,
        sessionId,
        token,
        t0 + auth.COOKIE_REFRESH_INTERVAL_MS + 1000
      ),
      true
    );
    const thirdCookie = String(third.headers.get('set-cookie'));
    assert.match(thirdCookie, /Max-Age=34560000/);
    assert.doesNotMatch(thirdCookie, /;\s*Secure\b/);
  });
});

describe('native client bearer-token auth', () => {
  function makeHeaderReq(headers: Record<string, string>): express.Request {
    return { secure: false, headers } as unknown as express.Request;
  }

  it('parses Authorization: Bearer headers case-insensitively and ignores other schemes', () => {
    assert.equal(auth.getBearerToken(makeHeaderReq({ authorization: 'Bearer abc123' })), 'abc123');
    assert.equal(auth.getBearerToken(makeHeaderReq({ authorization: 'bearer   abc123  ' })), 'abc123');
    assert.equal(auth.getBearerToken(makeHeaderReq({ authorization: 'Basic abc123' })), null);
    assert.equal(auth.getBearerToken(makeHeaderReq({ authorization: 'Bearer ' })), null);
    assert.equal(auth.getBearerToken(makeHeaderReq({})), null);
  });

  it('prefers a bearer header over a session cookie and reports the source', () => {
    const both = makeHeaderReq({
      authorization: 'Bearer from-header',
      cookie: 'slopmiles_session=from-cookie',
    });
    assert.deepEqual(auth.getSessionCredential(both), { token: 'from-header', source: 'bearer' });
    assert.equal(auth.isBearerAuthenticatedRequest(both), true);

    const cookieOnly = makeHeaderReq({ cookie: 'slopmiles_session=from-cookie' });
    assert.deepEqual(auth.getSessionCredential(cookieOnly), { token: 'from-cookie', source: 'cookie' });
    assert.equal(auth.isBearerAuthenticatedRequest(cookieOnly), false);
    assert.equal(auth.getSessionCredential(makeHeaderReq({})), null);
  });

  it('authenticates a redeemed login code via bearer token without setting a cookie', () => {
    auth.clearSessionRefreshTracker();
    const login = db.createAuthLoginCode({ ttlMinutes: 15 });
    const redeemed = db.consumeAuthLoginCode(login.code, 'Runner’s iPhone', null);
    assert.ok(redeemed);
    assert.equal(redeemed.session.label, 'Runner’s iPhone');

    const req = makeHeaderReq({ authorization: `Bearer ${redeemed.sessionToken}` });
    const { res, headers } = makeMockRes();
    const session = auth.getAuthenticatedSession(req, res);
    assert.ok(session);
    assert.equal(session.id, redeemed.session.id);
    assert.equal(headers.has('set-cookie'), false);

    // Cookie-authenticated requests still get their sliding cookie refresh
    const cookieReq = makeHeaderReq({ cookie: `slopmiles_session=${redeemed.sessionToken}` });
    const cookieRes = makeMockRes();
    assert.ok(auth.getAuthenticatedSession(cookieReq, cookieRes.res));
    assert.equal(cookieRes.headers.has('set-cookie'), true);

    // Revoking the token (logout) invalidates bearer access
    assert.equal(db.deleteAuthSessionByToken(redeemed.sessionToken), true);
    assert.equal(auth.getAuthenticatedSession(req, makeMockRes().res), null);
  });

  it('normalizes client-reported device names', () => {
    assert.equal(auth.normalizeDeviceName('  Runner’s\n iPhone\t15  '), 'Runner’s iPhone 15');
    assert.equal(auth.normalizeDeviceName('x'.repeat(200)).length, 80);
    assert.equal(auth.normalizeDeviceName(42), '');
    assert.equal(auth.normalizeDeviceName(undefined), '');
  });
});

describe('resolveTrustProxySetting', () => {
  it('defaults to loopback outside Docker and loopback + Docker bridge inside Docker', () => {
    assert.equal(auth.resolveTrustProxySetting({ raw: '', isDocker: false }), 'loopback');
    assert.deepEqual(auth.resolveTrustProxySetting({ raw: '', isDocker: true }), [
      'loopback',
      '172.16.0.0/12',
    ]);
  });

  it('honors explicit TRUST_PROXY overrides', () => {
    assert.equal(auth.resolveTrustProxySetting({ raw: 'true' }), true);
    assert.equal(auth.resolveTrustProxySetting({ raw: 'false' }), false);
    assert.equal(auth.resolveTrustProxySetting({ raw: '1' }), 1);
    assert.equal(auth.resolveTrustProxySetting({ raw: 'loopback' }), 'loopback');
    assert.deepEqual(auth.resolveTrustProxySetting({ raw: 'loopback, 192.168.1.10' }), [
      'loopback',
      '192.168.1.10',
    ]);
  });
});

describe('Strava OAuth state validation', () => {
  it('allows matching session or cookie-less cross-browser handoff, rejects mismatched session and replays', () => {
    const s1 = auth.createStravaOAuthState('sess-A');
    assert.equal(auth.consumeStravaOAuthState(s1, 'sess-A'), true);
    assert.equal(auth.consumeStravaOAuthState(s1, 'sess-A'), false);

    // Copy Auth URL / iOS Home Screen PWA -> Safari handoff (no session cookie on callback)
    const s2 = auth.createStravaOAuthState('sess-A');
    assert.equal(auth.consumeStravaOAuthState(s2, null), true);

    // Mismatched authenticated session is rejected
    const s3 = auth.createStravaOAuthState('sess-A');
    assert.equal(auth.consumeStravaOAuthState(s3, 'sess-B'), false);
    assert.equal(auth.consumeStravaOAuthState(s3, 'sess-A'), false); // already consumed
  });
});
