import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
  buildWebAppManifest,
  getPwaIconFileName,
  getPwaIconPaths,
  getPwaManifestHref,
  isThemeColorId,
  normalizeThemeColorId,
  THEME_COLOR_IDS,
  THEME_DARK_CANVAS_COLORS,
  type PwaIconVariant,
} from '../shared/pwaIcons.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-pwa-icons-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');
const webPush = await import('../server/services/webPush.js');
const { decryptWebPushPayload } = await import('./helpers/webPushDecrypt.js');
const pushNotifications = await import('../server/services/pushNotifications.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  assert.equal(
    buf.subarray(0, 8).toString('hex'),
    '89504e470d0a1a0a',
    `Expected PNG signature for ${filePath}`
  );
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe('PWA theme icon synchronization', () => {
  it('has valid PNG assets on disk for every theme color and icon variant', () => {
    const publicDir = path.resolve(process.cwd(), 'public', 'pwa-icons');
    const expectedSizes: Record<PwaIconVariant, number> = {
      'apple-touch-icon': 180,
      '192': 192,
      '512': 512,
      'maskable-512': 512,
    };

    for (const theme of THEME_COLOR_IDS) {
      for (const [variant, size] of Object.entries(expectedSizes) as Array<
        [PwaIconVariant, number]
      >) {
        const fileName = getPwaIconFileName(theme, variant);
        const absPath = path.join(publicDir, fileName);
        assert.ok(fs.existsSync(absPath), `Missing icon asset ${absPath}`);
        const dims = readPngDimensions(absPath);
        assert.deepEqual(dims, { width: size, height: size }, `Unexpected size for ${fileName}`);
      }
    }
  });

  it('builds a theme-specific web app manifest while preserving app identity', () => {
    const cobaltLight = buildWebAppManifest('cobalt', 'light');
    assert.equal(cobaltLight.id, '/');
    assert.equal(cobaltLight.start_url, '/');
    assert.equal(cobaltLight.scope, '/');
    assert.equal(cobaltLight.background_color, '#FFFFFF');
    assert.equal(cobaltLight.theme_color, '#FFFFFF');
    assert.deepEqual(
      cobaltLight.icons.map((i) => ({ src: i.src, sizes: i.sizes, purpose: i.purpose })),
      [
        { src: '/pwa-icons/cobalt-192.png', sizes: '192x192', purpose: 'any' },
        { src: '/pwa-icons/cobalt-512.png', sizes: '512x512', purpose: 'any' },
        { src: '/pwa-icons/cobalt-maskable-512.png', sizes: '512x512', purpose: 'maskable' },
      ]
    );

    const matchaDark = buildWebAppManifest('matcha', 'dark');
    assert.equal(matchaDark.background_color, THEME_DARK_CANVAS_COLORS.matcha);
    assert.equal(matchaDark.theme_color, THEME_DARK_CANVAS_COLORS.matcha);
    assert.equal(matchaDark.icons[0].src, '/pwa-icons/matcha-192.png');
  });

  it('normalizes invalid theme inputs safely without path traversal', () => {
    assert.equal(isThemeColorId('berry'), true);
    assert.equal(isThemeColorId('../etc/passwd'), false);
    assert.equal(normalizeThemeColorId('../etc/passwd'), 'tangerine');
    assert.equal(getPwaIconFileName('../etc/passwd', 'apple-touch-icon'), 'tangerine-apple-touch-icon.png');
    assert.equal(getPwaManifestHref('grape'), '/manifest.webmanifest?theme=grape');
    assert.equal(getPwaManifestHref('unknown'), '/manifest.webmanifest?theme=tangerine');
    assert.equal(getPwaIconPaths('slate').appleTouchIcon, '/pwa-icons/slate-apple-touch-icon.png');
  });

  it('attaches the active theme 192px icon to outgoing Web Push notifications', async () => {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    const auth = crypto.randomBytes(16);

    db.upsertPushSubscription({
      endpoint: 'https://push.example.test/sub/theme-icon',
      p256dh: webPush.toBase64Url(ecdh.getPublicKey(null, 'uncompressed')),
      auth: webPush.toBase64Url(auth),
      label: 'Test Device',
      userAgent: 'Test',
    });

    db.saveThemeColor('grape');

    let capturedBody: Uint8Array | null = null;
    const fakeFetch: typeof fetch = async (_url, init) => {
      capturedBody = init?.body instanceof Uint8Array ? init.body : null;
      return new Response(null, { status: 201 });
    };

    const result = await pushNotifications.sendTestPushNotification({
      endpoint: 'https://push.example.test/sub/theme-icon',
      fetchImpl: fakeFetch,
    });

    assert.equal(result.ok, true);
    assert.ok(capturedBody, 'Expected encrypted push payload body');

    const decrypted = decryptWebPushPayload({
      encrypted: Buffer.from(capturedBody),
      userPrivateKey: ecdh.getPrivateKey(),
      userAuthSecret: auth,
    });
    const parsed = JSON.parse(decrypted) as { icon?: string };
    assert.equal(parsed.icon, '/pwa-icons/grape-192.png');
  });
});
