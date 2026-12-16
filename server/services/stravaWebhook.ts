import crypto from 'node:crypto';
import net from 'node:net';
import type { StravaWebhookStatus } from '../../shared/types.js';
import {
  getDataSource,
  getEffectiveStravaClient,
  getStravaTokens,
  getStravaWebhookState,
  saveDataSource,
  saveStravaTokens,
  saveStravaWebhookState,
} from '../db.js';
import { syncLiveRuns } from './reviewEngine.js';
import { isDemoDataAvailable } from './demoData.js';
import { maybeTriggerAutoAmendmentForPreviousWeek } from './scheduler.js';
import {
  createStravaPushSubscription,
  deleteStravaPushSubscription,
  listStravaPushSubscriptions,
} from './strava.js';

const VERIFY_TOKEN_CONTEXT = 'slopmiles-strava-verify-token';
const MIN_RELAY_SECRET_LENGTH = 32;
const OBJECT_TYPES = new Set(['activity', 'athlete']);
const ASPECT_TYPES = new Set(['create', 'update', 'delete']);

export interface StravaWebhookEvent {
  object_type: 'activity' | 'athlete';
  aspect_type: 'create' | 'update' | 'delete';
  object_id: number;
  owner_id: number;
  subscription_id: number;
  event_time: number;
  updates: Record<string, string>;
}

export type StravaWebhookEventOutcome =
  | { action: 'sync_scheduled' }
  | { action: 'deauthorized' }
  | { action: 'ignored'; reason: string };

export class StravaWebhookConflictError extends Error {
  existingCallbackUrl: string;
  constructor(existingCallbackUrl: string) {
    super(
      `Strava already has a webhook subscription for this API app pointing at ${existingCallbackUrl}.`
    );
    this.name = 'StravaWebhookConflictError';
    this.existingCallbackUrl = existingCallbackUrl;
  }
}

/** The shared secret between the public relay and SlopMiles, or null when unset/too short. */
export function getStravaRelaySecret(): string | null {
  const secret = process.env.STRAVA_RELAY_SECRET?.trim() ?? '';
  return secret.length >= MIN_RELAY_SECRET_LENGTH ? secret : null;
}

/** Keep in sync with deriveVerifyToken in relay/strava-relay.mjs. */
export function deriveStravaVerifyToken(secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(VERIFY_TOKEN_CONTEXT)
    .digest('hex')
    .slice(0, 32);
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function parseStravaWebhookEvent(raw: unknown): StravaWebhookEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.object_type !== 'string' || !OBJECT_TYPES.has(r.object_type)) return null;
  if (typeof r.aspect_type !== 'string' || !ASPECT_TYPES.has(r.aspect_type)) return null;
  if (
    !isPositiveSafeInteger(r.object_id) ||
    !isPositiveSafeInteger(r.owner_id) ||
    !isPositiveSafeInteger(r.subscription_id) ||
    !isPositiveSafeInteger(r.event_time)
  ) {
    return null;
  }
  const updates: Record<string, string> = {};
  if (r.updates !== undefined && r.updates !== null) {
    if (typeof r.updates !== 'object' || Array.isArray(r.updates)) return null;
    for (const [key, value] of Object.entries(r.updates as Record<string, unknown>).slice(0, 16)) {
      if (typeof value === 'string') updates[key.slice(0, 64)] = value.slice(0, 512);
      else if (typeof value === 'number' || typeof value === 'boolean') {
        updates[key.slice(0, 64)] = String(value);
      }
    }
  }
  return {
    object_type: r.object_type as StravaWebhookEvent['object_type'],
    aspect_type: r.aspect_type as StravaWebhookEvent['aspect_type'],
    object_id: r.object_id,
    owner_id: r.owner_id,
    subscription_id: r.subscription_id,
    event_time: r.event_time,
    updates,
  };
}

// ---------------------------------------------------------------------------
// Debounced sync: Strava often sends a create followed by several updates as it
// finishes processing an upload, so coalesce a burst of events into one sync.
// ---------------------------------------------------------------------------

interface WebhookSyncConfig {
  debounceMs: number;
  maxWaitMs: number;
  minIntervalMs: number;
  runSync: () => Promise<void>;
}

async function defaultRunSync(): Promise<void> {
  if (getDataSource() !== 'strava_api' || !getStravaTokens()?.refreshToken) return;
  const state = await syncLiveRuns({ force: true });
  // Reads the freshly saved raw runs cache to detect changes to last week's reviewed runs.
  await maybeTriggerAutoAmendmentForPreviousWeek({ dataSource: state.source });
}

const DEFAULT_SYNC_CONFIG: WebhookSyncConfig = {
  debounceMs: 15_000,
  maxWaitMs: 60_000,
  minIntervalMs: 60_000,
  runSync: defaultRunSync,
};

let syncConfig: WebhookSyncConfig = { ...DEFAULT_SYNC_CONFIG };
let syncTimer: NodeJS.Timeout | null = null;
let firstPendingAtMs: number | null = null;
let syncRunning: Promise<void> | null = null;
let rerunAfterCurrent = false;
let lastSyncStartedMs = 0;

/** Test hook: override timings or the sync implementation. Pass nothing to reset. */
export function configureStravaWebhookSync(overrides?: Partial<WebhookSyncConfig>): void {
  stopStravaWebhookSync();
  syncConfig = { ...DEFAULT_SYNC_CONFIG, ...(overrides ?? {}) };
  lastSyncStartedMs = 0;
}

export function stopStravaWebhookSync(): void {
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = null;
  firstPendingAtMs = null;
  rerunAfterCurrent = false;
}

/** Resolves once any scheduled or running webhook sync has finished (used by tests). */
export async function waitForStravaWebhookSyncIdle(): Promise<void> {
  while (syncRunning || syncTimer) {
    if (syncRunning) await syncRunning;
    else await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function fireWebhookSync(): void {
  syncTimer = null;
  firstPendingAtMs = null;
  lastSyncStartedMs = Date.now();
  syncRunning = (async () => {
    try {
      await syncConfig.runSync();
      saveStravaWebhookState({ lastSyncAt: new Date().toISOString(), lastSyncError: null });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[strava-webhook] Sync after webhook event failed:', message);
      saveStravaWebhookState({ lastSyncAt: new Date().toISOString(), lastSyncError: message });
    }
  })().finally(() => {
    syncRunning = null;
    if (rerunAfterCurrent) {
      rerunAfterCurrent = false;
      scheduleStravaWebhookSync();
    }
  });
}

export function scheduleStravaWebhookSync(): void {
  if (syncRunning) {
    rerunAfterCurrent = true;
    return;
  }
  const now = Date.now();
  if (firstPendingAtMs === null) firstPendingAtMs = now;
  const debounceDue = now + syncConfig.debounceMs;
  const maxWaitDue = firstPendingAtMs + syncConfig.maxWaitMs;
  const intervalDue = lastSyncStartedMs + syncConfig.minIntervalMs;
  const dueAt = Math.max(Math.min(debounceDue, maxWaitDue), intervalDue);
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(fireWebhookSync, Math.max(0, dueAt - now));
  syncTimer.unref?.();
}

/**
 * Applies an event the relay forwarded. Events can't be authenticated as coming from
 * Strava, so they only ever trigger a re-sync from the Strava API (or a token wipe when
 * the athlete revoked access, which a real sync would also reveal).
 */
export function handleStravaWebhookEvent(event: StravaWebhookEvent): StravaWebhookEventOutcome {
  const state = getStravaWebhookState();
  if (state.subscriptionId && event.subscription_id !== state.subscriptionId) {
    return { action: 'ignored', reason: 'subscription_mismatch' };
  }
  const tokens = getStravaTokens();
  if (tokens?.athleteId && event.owner_id !== tokens.athleteId) {
    return { action: 'ignored', reason: 'owner_mismatch' };
  }

  const summary = `${event.object_type} ${event.aspect_type} ${event.object_id}`;
  saveStravaWebhookState({
    lastEventAt: new Date().toISOString(),
    lastEventSummary: summary,
  });

  if (event.object_type === 'athlete') {
    if (event.updates.authorized === 'false' && tokens) {
      console.log('[strava-webhook] Athlete revoked SlopMiles access on Strava; clearing token.');
      saveStravaTokens(null);
      if (getDataSource() === 'strava_api' && isDemoDataAvailable()) saveDataSource('demo');
      return { action: 'deauthorized' };
    }
    return { action: 'ignored', reason: 'athlete_event' };
  }

  if (getDataSource() !== 'strava_api' || !tokens?.refreshToken) {
    return { action: 'ignored', reason: 'strava_not_active' };
  }

  console.log(`[strava-webhook] ${summary}; syncing shortly.`);
  scheduleStravaWebhookSync();
  return { action: 'sync_scheduled' };
}

// ---------------------------------------------------------------------------
// Subscription management
// ---------------------------------------------------------------------------

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host.endsWith('.internal') || host.endsWith('.lan') || host.endsWith('.home.arpa')) return true;
  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const [a, b] = host.split('.').map(Number);
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT / Tailscale
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (ipVersion === 6) {
    return host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80');
  }
  return false;
}

/** Validates the public relay URL Strava should call. Returns the normalized URL. */
export function normalizeWebhookCallbackUrl(input: unknown): string {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) throw new Error('Enter the public URL of your Strava relay.');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Relay URL must be a full URL, e.g. https://strava.example.com/strava/webhook.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Relay URL must start with https:// or http://.');
  }
  if (url.username || url.password) {
    throw new Error('Relay URL must not contain a username or password.');
  }
  if (isPrivateHostname(url.hostname)) {
    throw new Error(
      'Strava must reach the relay from the internet: use your public domain, not a LAN, Tailscale, or localhost address.'
    );
  }
  url.hash = '';
  const normalized = url.toString();
  if (normalized.length > 255) throw new Error('Relay URL must be 255 characters or fewer.');
  return normalized;
}

function getDefaultCallbackUrl(): string | null {
  return process.env.STRAVA_WEBHOOK_CALLBACK_URL?.trim() || null;
}

export async function getStravaWebhookStatus(): Promise<StravaWebhookStatus> {
  const state = getStravaWebhookState();
  const client = getEffectiveStravaClient();
  const relaySecretConfigured = Boolean(getStravaRelaySecret());
  const stravaClientConfigured = Boolean(client.clientId && client.clientSecret);

  let remoteSubscription: StravaWebhookStatus['remoteSubscription'] = undefined;
  let remoteError: string | null = null;
  if (stravaClientConfigured) {
    try {
      remoteSubscription = (await listStravaPushSubscriptions())[0] ?? null;
    } catch (err) {
      remoteError = err instanceof Error ? err.message : String(err);
    }
  }

  const locallySubscribed = Boolean(state.subscriptionId && state.callbackUrl);
  const active =
    relaySecretConfigured &&
    locallySubscribed &&
    (remoteSubscription === undefined
      ? true // couldn't check Strava; trust local state (remoteError explains)
      : remoteSubscription !== null &&
        remoteSubscription.id === state.subscriptionId &&
        remoteSubscription.callbackUrl === state.callbackUrl);

  return {
    ...state,
    relaySecretConfigured,
    stravaClientConfigured,
    defaultCallbackUrl: getDefaultCallbackUrl(),
    remoteSubscription: remoteSubscription ?? null,
    remoteError,
    active,
  };
}

export async function enableStravaWebhook(
  callbackUrlInput: unknown,
  options?: { replace?: boolean }
): Promise<StravaWebhookStatus> {
  const secret = getStravaRelaySecret();
  if (!secret) {
    throw new Error(
      'Set STRAVA_RELAY_SECRET (at least 32 random characters) for SlopMiles and the relay, then restart.'
    );
  }
  const callbackUrl = normalizeWebhookCallbackUrl(callbackUrlInput);
  const existing = await listStravaPushSubscriptions();

  const matching = existing.find((s) => s.callbackUrl === callbackUrl);
  if (matching) {
    // Already subscribed to this relay (e.g. after a database reset): adopt it.
    saveStravaWebhookState({
      callbackUrl,
      subscriptionId: matching.id,
      subscribedAt: getStravaWebhookState().subscribedAt ?? new Date().toISOString(),
    });
    return getStravaWebhookStatus();
  }

  const conflicting = existing[0];
  if (conflicting) {
    if (!options?.replace) throw new StravaWebhookConflictError(conflicting.callbackUrl);
    await deleteStravaPushSubscription(conflicting.id);
  }

  const created = await createStravaPushSubscription(callbackUrl, deriveStravaVerifyToken(secret));
  saveStravaWebhookState({
    callbackUrl,
    subscriptionId: created.id,
    subscribedAt: new Date().toISOString(),
    lastSyncError: null,
  });
  console.log(`[strava-webhook] Subscribed (id ${created.id}) → ${callbackUrl}`);
  return getStravaWebhookStatus();
}

export async function disableStravaWebhook(): Promise<StravaWebhookStatus> {
  const state = getStravaWebhookState();
  const existing = await listStravaPushSubscriptions();
  for (const sub of existing) {
    if (sub.id === state.subscriptionId || (state.callbackUrl && sub.callbackUrl === state.callbackUrl)) {
      await deleteStravaPushSubscription(sub.id);
      console.log(`[strava-webhook] Deleted subscription ${sub.id}.`);
    }
  }
  saveStravaWebhookState({ subscriptionId: undefined, subscribedAt: undefined });
  stopStravaWebhookSync();
  return getStravaWebhookStatus();
}
