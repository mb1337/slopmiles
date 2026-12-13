import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type express from 'express';
import {
  buildMobilePairingUri,
  isLoopbackServerUrl,
  normalizeServerBaseUrl,
  parseMobilePairingUri,
} from '../shared/pairing.js';
import { buildQrSvgPath, encodeQrCode, renderQrTerminal } from '../shared/qrCode.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-mobile-pairing-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');
const auth = await import('../server/services/auth.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('mobile pairing URI helpers', () => {
  it('normalizes server URLs and detects loopback addresses', () => {
    assert.equal(normalizeServerBaseUrl('192.168.1.50:3001'), 'http://192.168.1.50:3001');
    assert.equal(normalizeServerBaseUrl('http://nas.local:3001///'), 'http://nas.local:3001');
    assert.equal(
      normalizeServerBaseUrl('https://box.tail1234.ts.net/api'),
      'https://box.tail1234.ts.net'
    );
    assert.equal(normalizeServerBaseUrl('ftp://host'), null);
    assert.equal(normalizeServerBaseUrl('not a url'), null);

    assert.equal(isLoopbackServerUrl('http://localhost:3001'), true);
    assert.equal(isLoopbackServerUrl('http://127.0.0.1:3001'), true);
    assert.equal(isLoopbackServerUrl('http://[::1]:3001'), true);
    assert.equal(isLoopbackServerUrl('http://192.168.1.50:3001'), false);
    assert.equal(isLoopbackServerUrl('https://box.tail1234.ts.net'), false);
  });

  it('round-trips slopmiles://pair URIs with and without a code', () => {
    const uri = buildMobilePairingUri({
      serverUrl: 'http://192.168.1.50:3001/',
      code: 'abc123_XYZ-99',
    });
    assert.equal(
      uri,
      'slopmiles://pair?server=http%3A%2F%2F192.168.1.50%3A3001&code=abc123_XYZ-99'
    );
    assert.deepEqual(parseMobilePairingUri(uri), {
      serverUrl: 'http://192.168.1.50:3001',
      code: 'abc123_XYZ-99',
    });

    const noCodeUri = buildMobilePairingUri({
      serverUrl: 'https://box.tail1234.ts.net',
      code: null,
    });
    assert.equal(noCodeUri, 'slopmiles://pair?server=https%3A%2F%2Fbox.tail1234.ts.net');
    assert.deepEqual(parseMobilePairingUri(noCodeUri), {
      serverUrl: 'https://box.tail1234.ts.net',
      code: null,
    });
  });

  it('parses web magic login URLs and rejects unrelated URIs', () => {
    assert.deepEqual(
      parseMobilePairingUri('http://192.168.1.50:3001/auth/login?code=MAGIC_1'),
      {
        serverUrl: 'http://192.168.1.50:3001',
        code: 'MAGIC_1',
      }
    );
    assert.equal(parseMobilePairingUri('https://example.com/no-code'), null);
    assert.equal(parseMobilePairingUri('slopmiles://other?server=http://192.168.1.50:3001'), null);
    assert.equal(parseMobilePairingUri('slopmiles://pair?server=javascript:alert(1)&code=x'), null);
    assert.equal(parseMobilePairingUri('slopmiles://pair?code=missing-server'), null);
  });
});

describe('QR code encoder and renderers', () => {
  it('encodes pairing URIs with valid finder, timing, and SVG/terminal output', () => {
    const uri = buildMobilePairingUri({
      serverUrl: 'https://slopmiles.tail1234.ts.net',
      code: 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012345',
    });
    const qr = encodeQrCode(uri);
    assert.ok(qr.version >= 4 && qr.version <= 10);
    assert.equal(qr.size, qr.version * 4 + 17);
    assert.equal(qr.modules.length, qr.size);
    assert.equal(qr.modules[0].length, qr.size);

    // Top-left finder corners and fixed dark module
    assert.equal(qr.modules[0][0], true);
    assert.equal(qr.modules[3][3], true);
    assert.equal(qr.modules[1][1], false);
    assert.equal(qr.modules[qr.size - 8][8], true);

    const svg = buildQrSvgPath(qr, 4);
    assert.equal(svg.viewBoxSize, qr.size + 8);
    assert.ok(svg.path.startsWith('M4,4h7v1h-7z'));

    const plainTerminal = renderQrTerminal(qr, { margin: 2, useAnsiWhiteBg: false });
    const ansiTerminal = renderQrTerminal(qr, { margin: 2, useAnsiWhiteBg: true });
    assert.ok(plainTerminal.split('\n').length >= Math.ceil((qr.size + 4) / 2));
    assert.match(ansiTerminal, /\x1b\[30;47m/);
  });

  it('rejects payloads exceeding maximum supported byte capacity', () => {
    assert.throws(() => encodeQrCode('x'.repeat(700)), /too large/i);
  });
});

describe('pairing code lifecycle and server URL resolution', () => {
  function makeMockReq(opts: {
    host?: string;
    secure?: boolean;
    forwardedProto?: string;
  }): express.Request {
    const headers: Record<string, string> = {};
    if (opts.host) headers.host = opts.host;
    if (opts.forwardedProto) headers['x-forwarded-proto'] = opts.forwardedProto;
    return {
      secure: Boolean(opts.secure),
      headers,
      get(name: string) {
        return headers[name.toLowerCase()];
      },
    } as unknown as express.Request;
  }

  it('tracks pairing code status from pending to paired and supports revoking unused codes', () => {
    const created = db.createAuthLoginCode({ ttlMinutes: 5 });
    assert.ok(created.id);

    const pending = db.getAuthLoginCodeStatusById(created.id);
    assert.ok(pending);
    assert.equal(pending.status, 'pending');
    assert.equal(pending.session, null);

    const redeemed = db.consumeAuthLoginCode(created.code, 'SlopMiles for iOS', null);
    assert.ok(redeemed);

    // Purge retains recently-used codes until expiry so polling still sees 'paired'
    db.purgeExpiredAuthRecords();
    const paired = db.getAuthLoginCodeStatusById(created.id);
    assert.ok(paired);
    assert.equal(paired.status, 'paired');
    assert.equal(paired.session?.id, redeemed.session.id);
    assert.equal(paired.session?.label, 'SlopMiles for iOS');

    // Revoking an already-used code returns false
    assert.equal(db.revokeAuthLoginCodeById(created.id), false);

    // Revoking an unused code removes it and prevents redemption
    const unused = db.createAuthLoginCode({ ttlMinutes: 5 });
    assert.equal(db.revokeAuthLoginCodeById(unused.id), true);
    assert.equal(db.getAuthLoginCodeStatusById(unused.id), null);
    assert.equal(db.consumeAuthLoginCode(unused.code, 'Phone', null), null);
  });

  it('resolves non-loopback request origins, APP_URL, and LAN IPs for mobile QR codes', () => {
    const tailscale = auth.resolveMobilePairingServerUrl(
      makeMockReq({ host: 'box.tail1234.ts.net', forwardedProto: 'https' })
    );
    assert.deepEqual(tailscale, {
      serverUrl: 'https://box.tail1234.ts.net',
      isLoopback: false,
    });

    const lanReq = auth.resolveMobilePairingServerUrl(
      makeMockReq({ host: '192.168.1.42:3001' })
    );
    assert.deepEqual(lanReq, {
      serverUrl: 'http://192.168.1.42:3001',
      isLoopback: false,
    });

    const fromAppUrl = auth.resolveMobilePairingServerUrl(
      makeMockReq({ host: 'localhost:3001' }),
      { appUrl: 'https://my-host.ts.net', isDocker: true, lanIp: null }
    );
    assert.deepEqual(fromAppUrl, {
      serverUrl: 'https://my-host.ts.net',
      isLoopback: false,
    });

    const fromLanIp = auth.resolveMobilePairingServerUrl(
      makeMockReq({ host: 'localhost:3001' }),
      { appUrl: '', port: 3001, isDocker: false, lanIp: '192.168.1.88' }
    );
    assert.deepEqual(fromLanIp, {
      serverUrl: 'http://192.168.1.88:3001',
      isLoopback: false,
    });

    const loopbackFallback = auth.resolveMobilePairingServerUrl(
      makeMockReq({ host: 'localhost:3001' }),
      { appUrl: '', port: 3001, isDocker: true, lanIp: null }
    );
    assert.deepEqual(loopbackFallback, {
      serverUrl: 'http://localhost:3001',
      isLoopback: true,
    });
  });
});
