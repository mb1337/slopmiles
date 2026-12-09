import crypto from 'node:crypto';
import net from 'node:net';
import {
  getStoredVapidKeys,
  saveStoredVapidKeys,
  type StoredPushSubscription,
  type StoredVapidKeys,
} from '../db.js';

const DEFAULT_VAPID_SUBJECT = 'mailto:alerts@slopmiles.app';
const DEFAULT_RECORD_SIZE = 4096;
const MAX_PLAINTEXT_BYTES = 3800; // Well under 4096-byte RFC 8291 record & APNs 4KB limit
const VAPID_JWT_LIFETIME_SECONDS = 12 * 3600; // 12h (Apple APNs rejects > 24h)
const PUSH_REQUEST_TIMEOUT_MS = 15_000;

export function toBase64Url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString('base64url');
}

export function fromBase64Url(input: string): Buffer {
  const trimmed = input.trim();
  if (!trimmed || !/^[A-Za-z0-9_-]+=*$/.test(trimmed)) {
    throw new Error('Invalid base64url value');
  }
  return Buffer.from(trimmed, 'base64url');
}

function padTo32Bytes(buf: Buffer): Buffer {
  if (buf.length === 32) return buf;
  if (buf.length > 32) {
    throw new Error(`Expected <= 32-byte EC coordinate, got ${buf.length} bytes`);
  }
  const padded = Buffer.alloc(32);
  buf.copy(padded, 32 - buf.length);
  return padded;
}

export function normalizeVapidSubject(raw?: string | null): string {
  const candidate = (raw ?? '').trim();
  if (!candidate) return DEFAULT_VAPID_SUBJECT;
  if (candidate.startsWith('mailto:') && candidate.includes('@') && !candidate.includes(' ')) {
    return candidate;
  }
  try {
    const parsed = new URL(candidate);
    if (
      parsed.protocol === 'https:' &&
      parsed.hostname &&
      parsed.hostname !== 'localhost' &&
      !net.isIP(parsed.hostname)
    ) {
      return candidate;
    }
  } catch {
    // fall back to default
  }
  return DEFAULT_VAPID_SUBJECT;
}

export function generateVapidKeys(subject?: string): StoredVapidKeys {
  const { privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const jwk = privateKey.export({ format: 'jwk' });
  if (!jwk.x || !jwk.y || !jwk.d) {
    throw new Error('Failed to export generated VAPID EC P-256 keypair');
  }

  const rawPublic = Buffer.concat([
    Buffer.from([0x04]),
    padTo32Bytes(fromBase64Url(jwk.x)),
    padTo32Bytes(fromBase64Url(jwk.y)),
  ]);
  const rawPrivate = padTo32Bytes(fromBase64Url(jwk.d));

  return {
    publicKey: toBase64Url(rawPublic),
    privateKey: toBase64Url(rawPrivate),
    subject: normalizeVapidSubject(subject ?? process.env.VAPID_SUBJECT),
    createdAt: new Date().toISOString(),
  };
}

function isValidVapidKeyPair(keys: { publicKey?: string; privateKey?: string } | null): boolean {
  if (!keys?.publicKey || !keys?.privateKey) return false;
  try {
    const pub = fromBase64Url(keys.publicKey);
    const priv = fromBase64Url(keys.privateKey);
    return pub.length === 65 && pub[0] === 0x04 && priv.length === 32;
  } catch {
    return false;
  }
}

export function getOrCreateVapidKeys(): StoredVapidKeys {
  const envPublic = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPrivate = process.env.VAPID_PRIVATE_KEY?.trim();
  if (envPublic && envPrivate && isValidVapidKeyPair({ publicKey: envPublic, privateKey: envPrivate })) {
    return {
      publicKey: envPublic,
      privateKey: envPrivate,
      subject: normalizeVapidSubject(process.env.VAPID_SUBJECT),
      createdAt: new Date().toISOString(),
    };
  }

  const stored = getStoredVapidKeys();
  if (stored && isValidVapidKeyPair(stored)) {
    const envSubject = process.env.VAPID_SUBJECT?.trim();
    const effectiveSubject = normalizeVapidSubject(envSubject || stored.subject);
    if (effectiveSubject !== stored.subject) {
      const updated = { ...stored, subject: effectiveSubject };
      saveStoredVapidKeys(updated);
      return updated;
    }
    return stored;
  }

  const generated = generateVapidKeys(process.env.VAPID_SUBJECT);
  saveStoredVapidKeys(generated);
  console.log('[push] Generated new VAPID keypair for Web Push notifications.');
  return generated;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const ipVersion = net.isIP(lower);
  if (ipVersion !== 0) {
    // Real Web Push services (Apple APNs, FCM, Mozilla, WNS) always use public HTTPS hostnames
    return true;
  }
  return false;
}

export function validatePushSubscriptionInput(input: {
  endpoint?: unknown;
  keys?: { p256dh?: unknown; auth?: unknown } | null;
}): { endpoint: string; p256dh: string; auth: string } {
  const rawEndpoint = typeof input.endpoint === 'string' ? input.endpoint.trim() : '';
  if (!rawEndpoint || rawEndpoint.length > 2048) {
    throw new Error('A valid push subscription endpoint URL is required.');
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawEndpoint);
  } catch {
    throw new Error('Push subscription endpoint is not a valid URL.');
  }

  if (parsedUrl.protocol !== 'https:') {
    throw new Error('Push subscription endpoint must use HTTPS.');
  }
  if (!parsedUrl.hostname || isPrivateOrLocalHostname(parsedUrl.hostname)) {
    throw new Error('Push subscription endpoint host is not allowed.');
  }

  const rawP256dh = typeof input.keys?.p256dh === 'string' ? input.keys.p256dh.trim() : '';
  const rawAuth = typeof input.keys?.auth === 'string' ? input.keys.auth.trim() : '';
  if (!rawP256dh || !rawAuth) {
    throw new Error('Push subscription encryption keys (p256dh and auth) are required.');
  }

  let p256dhBuf: Buffer;
  let authBuf: Buffer;
  try {
    p256dhBuf = fromBase64Url(rawP256dh);
    authBuf = fromBase64Url(rawAuth);
  } catch {
    throw new Error('Push subscription keys must be valid base64url strings.');
  }

  if (p256dhBuf.length !== 65 || p256dhBuf[0] !== 0x04) {
    throw new Error('Invalid p256dh public key (expected 65-byte uncompressed P-256 point).');
  }
  if (authBuf.length !== 16) {
    throw new Error('Invalid auth secret (expected 16-byte key).');
  }

  // Verify the point is actually valid on prime256v1
  try {
    const testEcdh = crypto.createECDH('prime256v1');
    testEcdh.generateKeys();
    testEcdh.computeSecret(p256dhBuf);
  } catch {
    throw new Error('Invalid p256dh public key curve point.');
  }

  return {
    endpoint: parsedUrl.href,
    p256dh: toBase64Url(p256dhBuf),
    auth: toBase64Url(authBuf),
  };
}

function createVapidPrivateKeyObject(publicKeyBase64Url: string, privateKeyBase64Url: string): crypto.KeyObject {
  const pub = fromBase64Url(publicKeyBase64Url);
  const priv = fromBase64Url(privateKeyBase64Url);
  if (pub.length !== 65 || pub[0] !== 0x04 || priv.length !== 32) {
    throw new Error('Invalid VAPID key material');
  }
  return crypto.createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: toBase64Url(pub.subarray(1, 33)),
      y: toBase64Url(pub.subarray(33, 65)),
      d: toBase64Url(priv),
    },
    format: 'jwk',
  });
}

export function buildVapidAuthorizationHeader(params: {
  endpoint: string;
  vapidKeys: Pick<StoredVapidKeys, 'publicKey' | 'privateKey' | 'subject'>;
  nowSeconds?: number;
  expirationSeconds?: number;
}): { authorization: string; jwt: string } {
  const audience = new URL(params.endpoint).origin;
  const nowSec = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const lifetime = Math.max(
    60,
    Math.min(23 * 3600, Math.floor(params.expirationSeconds ?? VAPID_JWT_LIFETIME_SECONDS))
  );
  const subject = normalizeVapidSubject(params.vapidKeys.subject);

  const headerPart = toBase64Url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }), 'utf8'));
  const payloadPart = toBase64Url(
    Buffer.from(
      JSON.stringify({
        aud: audience,
        exp: nowSec + lifetime,
        sub: subject,
      }),
      'utf8'
    )
  );
  const unsignedToken = `${headerPart}.${payloadPart}`;
  const keyObj = createVapidPrivateKeyObject(
    params.vapidKeys.publicKey,
    params.vapidKeys.privateKey
  );
  const signature = crypto.sign('sha256', Buffer.from(unsignedToken, 'utf8'), {
    key: keyObj,
    dsaEncoding: 'ieee-p1363',
  });
  const jwt = `${unsignedToken}.${toBase64Url(signature)}`;
  return {
    jwt,
    authorization: `vapid t=${jwt}, k=${params.vapidKeys.publicKey}`,
  };
}

/**
 * Encrypts a push message payload according to RFC 8291 (aes128gcm) & RFC 8188.
 * Supported by Apple Safari/APNs (iOS 16.4+), Chrome/FCM, Firefox, and Edge.
 */
export function encryptWebPushPayload(params: {
  plaintext: Buffer | Uint8Array | string;
  userPublicKey: string | Buffer;
  userAuthSecret: string | Buffer;
  salt?: Buffer;
  ephemeralPrivateKey?: Buffer;
  recordSize?: number;
}): Buffer {
  const plaintextBuf =
    typeof params.plaintext === 'string'
      ? Buffer.from(params.plaintext, 'utf8')
      : Buffer.from(params.plaintext);

  if (plaintextBuf.length > MAX_PLAINTEXT_BYTES) {
    throw new Error(`Push payload too large (${plaintextBuf.length} bytes; max ${MAX_PLAINTEXT_BYTES}).`);
  }

  const uaPublic =
    typeof params.userPublicKey === 'string'
      ? fromBase64Url(params.userPublicKey)
      : Buffer.from(params.userPublicKey);
  const authSecret =
    typeof params.userAuthSecret === 'string'
      ? fromBase64Url(params.userAuthSecret)
      : Buffer.from(params.userAuthSecret);

  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Invalid receiver p256dh key');
  }
  if (authSecret.length !== 16) {
    throw new Error('Invalid receiver auth secret');
  }

  const ecdh = crypto.createECDH('prime256v1');
  if (params.ephemeralPrivateKey) {
    ecdh.setPrivateKey(params.ephemeralPrivateKey);
  } else {
    ecdh.generateKeys();
  }
  const asPublic = ecdh.getPublicKey(null, 'uncompressed');
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  // RFC 8291 §3.3: IKM derivation
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  // RFC 8291 §3.4 / RFC 8188 §2.2-2.3: CEK and NONCE derivation
  const salt = params.salt ? Buffer.from(params.salt) : crypto.randomBytes(16);
  if (salt.length !== 16) {
    throw new Error('Salt must be 16 bytes');
  }

  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16)
  );
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12)
  );

  // RFC 8188 §2: final record delimiter 0x02
  const paddedPlaintext = Buffer.concat([plaintextBuf, Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([
    cipher.update(paddedPlaintext),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const recordSize = params.recordSize ?? DEFAULT_RECORD_SIZE;
  const rsBuf = Buffer.alloc(4);
  rsBuf.writeUInt32BE(recordSize, 0);

  return Buffer.concat([salt, rsBuf, Buffer.from([asPublic.length]), asPublic, ciphertext]);
}

/**
 * Decrypts an RFC 8291 (aes128gcm) payload given the receiver's private key & auth secret.
 * Primarily used for verification tests.
 */
export function decryptWebPushPayload(params: {
  encrypted: Buffer | Uint8Array;
  userPrivateKey: Buffer;
  userAuthSecret: Buffer;
}): Buffer {
  const buf = Buffer.from(params.encrypted);
  if (buf.length < 86 + 17) {
    throw new Error('Encrypted payload too short');
  }
  const salt = buf.subarray(0, 16);
  const idLen = buf[20];
  if (idLen !== 65) {
    throw new Error(`Unexpected keyid length: ${idLen}`);
  }
  const asPublic = buf.subarray(21, 21 + idLen);
  const ciphertextWithTag = buf.subarray(21 + idLen);
  const authTag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);

  const uaEcdh = crypto.createECDH('prime256v1');
  uaEcdh.setPrivateKey(params.userPrivateKey);
  const uaPublic = uaEcdh.getPublicKey(null, 'uncompressed');
  const ecdhSecret = uaEcdh.computeSecret(asPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, params.userAuthSecret, keyInfo, 32));
  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16)
  );
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12)
  );

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  // Strip trailing zero padding and final 0x02 delimiter (RFC 8188 §2)
  let idx = padded.length - 1;
  while (idx >= 0 && padded[idx] === 0x00) idx -= 1;
  if (idx < 0 || padded[idx] !== 0x02) {
    throw new Error('Missing RFC 8188 final record delimiter');
  }
  return padded.subarray(0, idx);
}

export function sanitizePushTopic(topic?: string): string | undefined {
  if (!topic) return undefined;
  const cleaned = topic.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  return cleaned || undefined;
}

export interface WebPushSendResult {
  ok: boolean;
  statusCode: number;
  expired: boolean;
  error?: string;
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export async function sendWebPushMessage(
  subscription: Pick<StoredPushSubscription, 'endpoint' | 'p256dh' | 'auth'>,
  payload: unknown,
  options?: {
    ttlSeconds?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    topic?: string;
    vapidKeys?: Pick<StoredVapidKeys, 'publicKey' | 'privateKey' | 'subject'>;
    fetchImpl?: FetchLike;
  }
): Promise<WebPushSendResult> {
  const vapidKeys = options?.vapidKeys ?? getOrCreateVapidKeys();
  const ttlSeconds = Math.max(0, Math.min(2_419_200, Math.round(options?.ttlSeconds ?? 86_400)));
  const urgency = options?.urgency ?? 'normal';
  const topic = sanitizePushTopic(options?.topic);

  const plaintext = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const body = encryptWebPushPayload({
    plaintext,
    userPublicKey: subscription.p256dh,
    userAuthSecret: subscription.auth,
  });

  const { authorization } = buildVapidAuthorizationHeader({
    endpoint: subscription.endpoint,
    vapidKeys,
  });

  const headers: Record<string, string> = {
    Authorization: authorization,
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    TTL: String(ttlSeconds),
    Urgency: urgency,
  };
  if (topic) {
    headers.Topic = topic;
  }

  const doFetch: FetchLike = options?.fetchImpl ?? fetch;
  try {
    const response = await doFetch(subscription.endpoint, {
      method: 'POST',
      headers,
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(PUSH_REQUEST_TIMEOUT_MS),
    });

    if (response.ok || (response.status >= 200 && response.status < 300)) {
      return { ok: true, statusCode: response.status, expired: false };
    }

    const rawText = (await response.text().catch(() => '')).trim().slice(0, 240);
    const expired = response.status === 404 || response.status === 410;
    return {
      ok: false,
      statusCode: response.status,
      expired,
      error: rawText
        ? `Push service HTTP ${response.status}: ${rawText}`
        : `Push service returned HTTP ${response.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: 0,
      expired: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
