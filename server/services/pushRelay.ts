import crypto from 'node:crypto';
import { APNS_ENCRYPTION_KEY_BYTES } from '../../shared/types.js';
import type { ApnsAlertPayload, ApnsSendResult } from './apns.js';
import { isPrivateOrLocalHostname, type FetchLike } from './webPush.js';

/**
 * Native push through the hosted relay (`push-relay/`), for the App Store and TestFlight app. Only the
 * team that signs the app can push to it, so the relay holds that key and this server needs none.
 *
 * The phone registers with a credential for the relay and a key it shares with this server alone. The
 * notification is encrypted with that key, so the relay passes on text it can't read.
 */

export interface PushRelayRegistration {
  /** The relay's origin, e.g. `https://push.slopmiles.com`. */
  url: string;
  credential: string;
  /** Base64 of the AES-256 key shared with the phone. */
  encryptionKey: string;
}

const RELAY_TIMEOUT_MS = 20_000;
/** Encrypted and encoded, this still fits in the 4096 bytes APNs takes. */
const MAX_PLAINTEXT_BYTES = 2_800;
const AUTHENTICATED_DATA = Buffer.from('slopmiles-push-v1');

/** The `relay` of `POST /api/push/apns/register`. Undefined without one. */
export function normalizePushRelay(raw: unknown): PushRelayRegistration | undefined {
  if (raw === undefined || raw === null) return undefined;
  const { url, credential, encryptionKey } = raw as Record<string, unknown>;
  let parsed: URL;
  try {
    parsed = new URL(typeof url === 'string' ? url : '');
  } catch {
    throw new Error('relay.url must be an https:// address.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('relay.url must be an https:// address.');
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) throw new Error('relay.url host is not allowed.');
  if (typeof credential !== 'string' || !/^[\w.~-]{1,2048}$/.test(credential)) {
    throw new Error('relay.credential is required.');
  }
  if (
    typeof encryptionKey !== 'string' ||
    Buffer.from(encryptionKey, 'base64').length !== APNS_ENCRYPTION_KEY_BYTES
  ) {
    throw new Error(`relay.encryptionKey must be ${APNS_ENCRYPTION_KEY_BYTES} bytes in base64.`);
  }
  return { url: parsed.origin, credential, encryptionKey };
}

/** AES-256-GCM as the app's notification extension opens it: nonce, ciphertext, tag, in base64url. */
export function encryptPushMessage(payload: ApnsAlertPayload, encryptionKey: string): string {
  const { title, url, tag, category } = payload;
  let body = payload.body;
  const encode = () => Buffer.from(JSON.stringify({ title, body, url, tag, category }), 'utf8');
  let plaintext = encode();
  while (plaintext.length > MAX_PLAINTEXT_BYTES && body.length > 1) {
    // By code point, so an emoji is never cut in half.
    const characters = Array.from(body);
    body = `${characters.slice(0, Math.floor(characters.length * 0.9) - 1).join('')}…`;
    plaintext = encode();
  }
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(encryptionKey, 'base64'), nonce);
  cipher.setAAD(AUTHENTICATED_DATA);
  return Buffer.concat([nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]).toString(
    'base64url'
  );
}

/** Replaces an earlier notification with the same tag, without telling the relay what the tag says. */
function collapseId(tag: string, encryptionKey: string): string {
  return crypto
    .createHmac('sha256', Buffer.from(encryptionKey, 'base64'))
    .update(`collapse:${tag}`)
    .digest('base64url')
    .slice(0, 32);
}

function describeRelayFailure(status: number, code: string | undefined, host: string): string {
  switch (code) {
    case 'unregistered':
      return 'APNs: the app is no longer registered for notifications on this device.';
    case 'invalid_credential':
      return `${host} no longer accepts this device. Turn notifications off and on again in the app.`;
    case 'rate_limited':
      return `${host} is limiting notifications to this device. They start again within a day.`;
    case 'apns_unavailable':
      return `${host} couldn't reach Apple's push service. Try again later.`;
    case 'misconfigured':
      return `Apple refused ${host}'s push key. Whoever runs the relay has to fix it.`;
    default:
      return `${host} answered with HTTP ${status}${code ? `: ${code}` : ''}.`;
  }
}

export async function sendRelayNotification(
  relay: PushRelayRegistration,
  payload: ApnsAlertPayload,
  options?: {
    ttlSeconds?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    fetchImpl?: FetchLike;
  }
): Promise<ApnsSendResult> {
  const { host } = new URL(relay.url);
  const isLow = options?.urgency === 'low' || options?.urgency === 'very-low';
  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await (options?.fetchImpl ?? fetch)(`${relay.url}/push`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${relay.credential}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: encryptPushMessage(payload, relay.encryptionKey),
        collapseId: collapseId(payload.tag, relay.encryptionKey),
        priority: isLow ? 5 : 10,
        ttlSeconds: Math.max(0, Math.round(options?.ttlSeconds ?? 86_400)),
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === 'TimeoutError';
    return {
      ok: false,
      statusCode: 0,
      expired: false,
      error: timedOut ? `${host} didn't answer in time.` : `This server couldn't reach ${host}.`,
    };
  }
  if (response.status === 200) return { ok: true, statusCode: 200, expired: false };

  let code: string | undefined;
  try {
    const answer = JSON.parse(await response.text()) as { error?: unknown } | null;
    if (typeof answer?.error === 'string') code = answer.error.slice(0, 60);
  } catch {
    // Not from the relay itself, e.g. its reverse proxy's error page.
  }
  return {
    ok: false,
    statusCode: response.status,
    // Only when the relay says so: a proxy in front of it can answer 410 too.
    expired: code === 'unregistered',
    ...(code ? { reason: code } : {}),
    error: describeRelayFailure(response.status, code, host),
  };
}
