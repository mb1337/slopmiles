import {
  getEffectiveStravaClient,
  getStravaTokens,
  saveStravaTokens,
  type StravaTokenRecord,
} from '../db.js';
import type { RunSplit, StravaRun } from '../../shared/types.js';
import { isRunningSportType } from '../../shared/workoutUtils.js';

const STRAVA_API_BASE = 'https://www.strava.com/api/v3';
const STRAVA_OAUTH_BASE = 'https://www.strava.com/oauth';
const STRAVA_API_TIMEOUT_MS = 30_000;

export function buildStravaAuthUrl(redirectUri: string, state = 'slopmiles'): string {
  const { clientId } = getEffectiveStravaClient();
  if (!clientId) {
    throw new Error(
      'Strava Client ID is not configured. Add STRAVA_CLIENT_ID in .env or Settings → Connections.'
    );
  }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    approval_prompt: 'force',
    scope: 'read,activity:read_all',
    state,
  });
  return `${STRAVA_OAUTH_BASE}/authorize?${params.toString()}`;
}

interface StravaTokenResponse {
  token_type: string;
  access_token: string;
  expires_at: number;
  expires_in: number;
  refresh_token: string;
  athlete?: {
    id: number;
    firstname?: string;
    lastname?: string;
    username?: string;
  };
}

async function requestStravaOAuthToken(
  params: Record<string, string>,
  errorContext: string
): Promise<StravaTokenResponse> {
  const { clientId, clientSecret } = requireStravaClient(errorContext);
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    ...params,
  });

  const res = await fetch(`${STRAVA_OAUTH_BASE}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(STRAVA_API_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`${errorContext} (${res.status}): ${await readStravaError(res)}`);
  }

  return (await res.json()) as StravaTokenResponse;
}

export async function exchangeStravaCode(code: string): Promise<StravaTokenRecord> {
  const data = await requestStravaOAuthToken(
    { code, grant_type: 'authorization_code' },
    'Strava OAuth token exchange failed'
  );
  const athleteName = data.athlete
    ? [data.athlete.firstname, data.athlete.lastname].filter(Boolean).join(' ') ||
      data.athlete.username ||
      null
    : null;

  const record: StravaTokenRecord = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: data.expires_at,
    athleteName,
    athleteId: data.athlete?.id ?? null,
    scope: 'read,activity:read_all',
  };
  saveStravaTokens(record);
  return record;
}

export async function getValidStravaAccessToken(): Promise<string> {
  const tokens = getStravaTokens();
  if (!tokens?.refreshToken) {
    throw new Error(
      'Strava is not connected yet. Authorize with Strava in Settings → Strava & AI (or paste an activity:read_all refresh token).'
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (tokens.accessToken && tokens.expiresAt > nowSec + 300) {
    return tokens.accessToken;
  }

  const data = await requestStravaOAuthToken(
    { grant_type: 'refresh_token', refresh_token: tokens.refreshToken },
    'Failed to refresh Strava access token'
  );
  const updated: StravaTokenRecord = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || tokens.refreshToken,
    expiresAt: data.expires_at,
    athleteName: tokens.athleteName,
    athleteId: tokens.athleteId,
    scope: tokens.scope,
  };
  saveStravaTokens(updated);
  return updated.accessToken;
}

interface RawStravaActivity {
  id: number | string;
  name: string;
  type?: string;
  sport_type?: string;
  start_date: string;
  start_date_local?: string;
  distance: number;
  moving_time: number;
  elapsed_time: number;
  total_elevation_gain: number;
  average_speed: number;
  max_speed?: number;
  average_heartrate?: number;
  max_heartrate?: number;
  average_cadence?: number;
  suffer_score?: number;
  workout_type?: number;
  description?: string;
  perceived_exertion?: number;
  trainer?: boolean | number;
  splits_metric?: RawStravaSplit[];
  splits_standard?: RawStravaSplit[];
}

interface RawStravaSplit {
  split: number;
  distance: number;
  elapsed_time: number;
  average_speed: number;
  elevation_difference?: number;
  average_heartrate?: number;
}

function normalizeStravaSplits(raw: RawStravaSplit[] | undefined): RunSplit[] | undefined {
  return raw?.length
    ? raw.map((s) => ({
        splitNumber: s.split,
        distanceMeters: s.distance,
        elapsedSeconds: s.elapsed_time,
        averageSpeedMps: s.average_speed,
        elevationDiffMeters: s.elevation_difference,
        averageHeartrate: s.average_heartrate,
      }))
    : undefined;
}

function mapWorkoutType(code?: number): string | undefined {
  switch (code) {
    case 1:
      return 'race';
    case 2:
      return 'long';
    case 3:
      return 'workout';
    default:
      return 'default';
  }
}

export function normalizeStravaActivity(raw: RawStravaActivity): StravaRun {
  const splits = normalizeStravaSplits(raw.splits_metric);
  const mileSplits = normalizeStravaSplits(raw.splits_standard);
  const sportType = raw.sport_type || raw.type || 'Run';
  const isIndoor = Boolean(raw.trainer) || sportType === 'VirtualRun';

  return {
    id: String(raw.id),
    name: raw.name || 'Untitled Run',
    sportType,
    startDate: raw.start_date || raw.start_date_local || new Date().toISOString(),
    ...(raw.start_date_local ? { startDateLocal: raw.start_date_local } : {}),
    distanceMeters: Number(raw.distance ?? 0),
    movingTimeSeconds: Number(raw.moving_time ?? 0),
    elapsedTimeSeconds: Number(raw.elapsed_time ?? raw.moving_time ?? 0),
    totalElevationGainMeters: Number(raw.total_elevation_gain ?? 0),
    averageSpeedMps: Number(raw.average_speed ?? 0),
    maxSpeedMps: raw.max_speed !== undefined ? Number(raw.max_speed) : undefined,
    averageHeartrate:
      raw.average_heartrate !== undefined ? Number(raw.average_heartrate) : undefined,
    maxHeartrate: raw.max_heartrate !== undefined ? Number(raw.max_heartrate) : undefined,
    averageCadence: raw.average_cadence !== undefined ? Number(raw.average_cadence) : undefined,
    sufferScore: raw.suffer_score !== undefined ? Number(raw.suffer_score) : undefined,
    workoutType: mapWorkoutType(raw.workout_type),
    description: raw.description || undefined,
    perceivedExertion:
      raw.perceived_exertion !== undefined ? Number(raw.perceived_exertion) : undefined,
    splits,
    ...(mileSplits ? { mileSplits } : {}),
    ...(isIndoor ? { isIndoor: true } : {}),
    source: 'strava_api',
  };
}

export async function fetchStravaRunsViaApi(
  lookbackDays = 7,
  includeDetailsForTopN = 5
): Promise<StravaRun[]> {
  const accessToken = await getValidStravaAccessToken();
  const afterEpoch = Math.floor((Date.now() - lookbackDays * 86400_000) / 1000);

  const perPage = 200;
  const activities = new Map<RawStravaActivity['id'], RawStravaActivity>();
  for (let page = 1; ; page++) {
    const url = new URL(`${STRAVA_API_BASE}/athlete/activities`);
    url.searchParams.set('after', String(afterEpoch));
    url.searchParams.set('per_page', String(perPage));
    url.searchParams.set('page', String(page));

    const res = await fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(STRAVA_API_TIMEOUT_MS),
    });

    if (!res.ok) {
      const errText = await res.text();
      if (res.status === 401 && errText.includes('activity:read')) {
        throw new Error(
          'Strava token lacks activity:read_all permission (the default refresh token on strava.com/settings/api only has "read" scope). Use the Authorize with Strava link to grant activity:read_all.'
        );
      }
      throw new Error(`Strava API error (${res.status}): ${errText}`);
    }

    const batch = (await res.json()) as RawStravaActivity[];
    if (batch.length === 0) break;
    const previousCount = activities.size;
    for (const activity of batch) {
      activities.set(activity.id, activity);
    }
    if (activities.size === previousCount) {
      throw new Error('Strava returned a repeated activity page. Please retry the sync.');
    }
    if (batch.length < perPage) break;
  }

  const runs = Array.from(activities.values())
    .filter((a) => isRunningSportType(a.sport_type || a.type))
    .sort(
      (a, b) =>
        new Date(b.start_date || b.start_date_local || 0).getTime() -
        new Date(a.start_date || a.start_date_local || 0).getTime()
    );

  // Optionally enrich the top N recent runs with splits & description from GET /activities/{id}
  const enriched: StravaRun[] = [];
  for (let i = 0; i < runs.length; i++) {
    const base = runs[i];
    if (i < includeDetailsForTopN) {
      try {
        const detailRes = await fetch(`${STRAVA_API_BASE}/activities/${base.id}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(STRAVA_API_TIMEOUT_MS),
        });
        if (detailRes.ok) {
          const detail = (await detailRes.json()) as RawStravaActivity;
          enriched.push(normalizeStravaActivity(detail));
          continue;
        }
      } catch {
        // Fall back to summary activity
      }
    }
    enriched.push(normalizeStravaActivity(base));
  }

  return enriched.sort(
    (a, b) => new Date(b.startDate).getTime() - new Date(a.startDate).getTime()
  );
}

export async function testStravaConnection(): Promise<{
  athleteName: string;
  recentRuns7d: number;
  recentRuns30d: number;
  latestRun: { name: string; startDate: string; distanceMeters: number; movingTimeSeconds: number } | null;
}> {
  const accessToken = await getValidStravaAccessToken();

  // 1. Fetch athlete profile to verify token & grab name
  let athleteName = getStravaTokens()?.athleteName || 'Strava Athlete';
  const athleteRes = await fetch(`${STRAVA_API_BASE}/athlete`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(STRAVA_API_TIMEOUT_MS),
  });
  if (athleteRes.ok) {
    const ath = (await athleteRes.json()) as {
      id?: number;
      firstname?: string;
      lastname?: string;
      username?: string;
    };
    const resolved =
      [ath.firstname, ath.lastname].filter(Boolean).join(' ') || ath.username || athleteName;
    athleteName = resolved;
    const current = getStravaTokens();
    if (current) {
      saveStravaTokens({
        ...current,
        athleteName: resolved,
        athleteId: ath.id ?? current.athleteId,
      });
    }
  }

  // 2. Fetch last 30 days of runs (tests activity:read_all scope!)
  const runs30 = await fetchStravaRunsViaApi(30, 0);
  const cutoff7 = Date.now() - 7 * 86400_000;
  const runs7 = runs30.filter((r) => new Date(r.startDate).getTime() >= cutoff7);
  const latest = runs30[0]
    ? {
        name: runs30[0].name,
        startDate: runs30[0].startDate,
        distanceMeters: runs30[0].distanceMeters,
        movingTimeSeconds: runs30[0].movingTimeSeconds,
      }
    : null;

  return {
    athleteName,
    recentRuns7d: runs7.length,
    recentRuns30d: runs30.length,
    latestRun: latest,
  };
}

// ---------------------------------------------------------------------------
// Push subscriptions (webhooks). One subscription per Strava API application.
// ---------------------------------------------------------------------------

export interface StravaPushSubscription {
  id: number;
  callbackUrl: string;
}

function requireStravaClient(context = 'manage the webhook subscription'): {
  clientId: string;
  clientSecret: string;
} {
  const { clientId, clientSecret } = getEffectiveStravaClient();
  if (!clientId || !clientSecret) {
    throw new Error(`Strava Client ID and Client Secret are required (${context}).`);
  }
  return { clientId, clientSecret };
}

async function readStravaError(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const parsed = JSON.parse(text) as {
      message?: string;
      errors?: Array<{ resource?: string; field?: string; code?: string }>;
    };
    const details = (parsed.errors ?? [])
      .map((e) => [e.resource, e.field, e.code].filter(Boolean).join(' '))
      .filter(Boolean)
      .join('; ');
    return [parsed.message, details].filter(Boolean).join(': ') || `HTTP ${res.status}`;
  } catch {
    return text.trim().slice(0, 300) || `HTTP ${res.status}`;
  }
}

export async function listStravaPushSubscriptions(): Promise<StravaPushSubscription[]> {
  const { clientId, clientSecret } = requireStravaClient();
  const url = new URL(`${STRAVA_API_BASE}/push_subscriptions`);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('client_secret', clientSecret);
  const res = await fetch(url.toString(), { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    throw new Error(`Strava subscription lookup failed (${res.status}): ${await readStravaError(res)}`);
  }
  const data = (await res.json()) as Array<{ id?: number; callback_url?: string }>;
  return (Array.isArray(data) ? data : [])
    .filter((s) => typeof s.id === 'number')
    .map((s) => ({ id: s.id as number, callbackUrl: s.callback_url ?? '' }));
}

/**
 * Creates the push subscription. Strava validates the callback synchronously by sending a
 * GET with hub.challenge to callbackUrl (answered by the relay), so the relay must be up.
 */
export async function createStravaPushSubscription(
  callbackUrl: string,
  verifyToken: string
): Promise<StravaPushSubscription> {
  const { clientId, clientSecret } = requireStravaClient();
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    callback_url: callbackUrl,
    verify_token: verifyToken,
  });
  const res = await fetch(`${STRAVA_API_BASE}/push_subscriptions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`Strava rejected the webhook subscription (${res.status}): ${await readStravaError(res)}`);
  }
  const data = (await res.json()) as { id?: number };
  if (typeof data.id !== 'number') {
    throw new Error('Strava did not return a subscription id.');
  }
  return { id: data.id, callbackUrl };
}

export async function deleteStravaPushSubscription(id: number): Promise<void> {
  const { clientId, clientSecret } = requireStravaClient();
  const url = new URL(`${STRAVA_API_BASE}/push_subscriptions/${encodeURIComponent(String(id))}`);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('client_secret', clientSecret);
  const res = await fetch(url.toString(), {
    method: 'DELETE',
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Strava subscription delete failed (${res.status}): ${await readStravaError(res)}`);
  }
}
