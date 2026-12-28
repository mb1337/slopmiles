/**
 * Client for the Garmin Connect Personal API, Garmin's official read-only API for your own data.
 *
 * The athlete creates an API key on Garmin Connect's website; it is traded for access tokens that
 * last 24 hours. SlopMiles never sees a Garmin password.
 * Docs: https://developer.garmin.com/gc-developer-program/personal/swagger-docs/
 */
import type { GarminCredentials } from '../db.js';
import { getGarminCredentials, saveGarminCredentials } from '../db.js';

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

const API_BASE = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;
/** Used only when a token doesn't say when it expires. Garmin's last 24 hours. */
const DEFAULT_TOKEN_LIFETIME_MS = 23 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30 * 1000;

export class GarminAuthError extends Error {
  readonly code: string;
  constructor(message: string, code = 'garmin_auth_error') {
    super(message);
    this.name = 'GarminAuthError';
    this.code = code;
  }
}

export class GarminRateLimitError extends Error {
  readonly retryAfterSeconds?: number;
  constructor(message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'GarminRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class GarminApiError extends Error {
  readonly status: number;
  readonly body?: string;
  constructor(status: number, message: string, body?: string) {
    super(message);
    this.name = 'GarminApiError';
    this.status = status;
    this.body = body;
  }
}

function jwtExpiry(token: string): number | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

export interface GarminCredentialStore {
  get(): GarminCredentials | null;
  save(credentials: GarminCredentials | null): void;
}

/** Token requests in progress, by store, so clients that work at the same time share one. */
const tokensInFlight = new WeakMap<GarminCredentialStore, Promise<string>>();

const defaultStore: GarminCredentialStore = {
  get: getGarminCredentials,
  save: saveGarminCredentials,
};

export interface GarminClientOptions {
  fetchImpl?: FetchLike;
  store?: GarminCredentialStore;
  now?: () => number;
}

export class GarminClient {
  private readonly fetchImpl: FetchLike;
  private readonly store: GarminCredentialStore;
  private readonly now: () => number;

  constructor(options?: GarminClientOptions) {
    this.fetchImpl = options?.fetchImpl ?? ((input, init) => fetch(input, init));
    this.store = options?.store ?? defaultStore;
    this.now = options?.now ?? (() => Date.now());
  }

  private toNetworkError(err: unknown): GarminApiError {
    const timedOut = err instanceof Error && err.name === 'TimeoutError';
    return new GarminApiError(
      503,
      timedOut
        ? 'Garmin Connect took too long to answer. Try again in a few minutes.'
        : "Couldn't reach Garmin Connect. Check your server's internet connection and try again.",
      err instanceof Error ? err.message : String(err)
    );
  }

  /** The timeout also covers reading the body. */
  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (err) {
      throw this.toNetworkError(err);
    }
  }

  private async readBody<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (err) {
      throw this.toNetworkError(err);
    }
  }

  // -------------------------------------------------------------------------
  // API key -> access token
  // -------------------------------------------------------------------------

  /** Trades an API key for an access token, or returns null when Garmin doesn't accept the key. */
  private async requestToken(
    apiKey: string
  ): Promise<{ accessToken: string; expiresAt: number } | null> {
    const res = await this.fetchWithTimeout(`${API_BASE}${TOKEN_PATH}`, {
      method: 'POST',
      headers: { Accept: '*/*', Authorization: `ApiKey ${apiKey}` },
    });
    const accessToken = (await this.readBody(() => res.text())).trim();
    if (res.status === 401) return null;
    if (res.status === 429) throw rateLimitError(res);
    // The answer is the bare token. Anything with spaces or markup is an error page.
    if (!res.ok || !/^[\w.~+/=-]+$/.test(accessToken)) {
      throw new GarminApiError(
        res.status,
        `Garmin Connect couldn't check the API key (HTTP ${res.status}). Try again in a few minutes.`
      );
    }
    return {
      accessToken,
      expiresAt: jwtExpiry(accessToken) ?? this.now() + DEFAULT_TOKEN_LIFETIME_MS,
    };
  }

  /** Checks a new API key with Garmin and stores it once it works. */
  async connect(rawKey: string): Promise<void> {
    const apiKey = rawKey.trim();
    if (!/^[\x21-\x7e]+$/.test(apiKey)) {
      throw new GarminAuthError('Paste the API key exactly as Garmin Connect shows it.');
    }
    const token = await this.requestToken(apiKey);
    if (!token) {
      throw new GarminAuthError(
        "Garmin Connect didn't accept that API key. Check that you copied all of it and that it hasn't expired."
      );
    }
    this.store.save({ apiKey, ...token });
  }

  /** `rejected` is the token Garmin just refused, if any. */
  private async getAccessToken(rejected?: string): Promise<string> {
    const credentials = this.store.get();
    if (!credentials) throw new GarminAuthError('Garmin Connect is not connected.');
    const { accessToken, expiresAt, apiKey } = credentials;
    if (
      accessToken &&
      accessToken !== rejected &&
      this.now() < (expiresAt ?? 0) - TOKEN_REFRESH_BUFFER_MS
    ) {
      return accessToken;
    }
    const running = tokensInFlight.get(this.store);
    if (running) return running;

    const renew = (async () => {
      const token = await this.requestToken(apiKey);
      // Disconnected, or connected with another key, while Garmin was answering: that decision stands.
      const latest = this.store.get();
      if (latest?.apiKey !== apiKey) {
        if (latest?.accessToken) return latest.accessToken;
        throw new GarminAuthError('Garmin Connect is not connected.');
      }
      if (!token) {
        // The key expired or was deleted for good. Dropping it brings the connect form back.
        this.store.save(null);
        throw new GarminAuthError(
          'Your Garmin API key expired or was deleted. Create a new one and add it in Settings → Connection.',
          'garmin_session_expired'
        );
      }
      this.store.save({ apiKey, ...token });
      return token.accessToken;
    })().finally(() => tokensInFlight.delete(this.store));
    tokensInFlight.set(this.store, renew);
    return renew;
  }

  // -------------------------------------------------------------------------
  // Authenticated requests
  // -------------------------------------------------------------------------

  /** Returns null for "not found" and "no content", which Garmin uses for days without data. */
  private async request(apiPath: string, accept: string): Promise<Response | null> {
    const send = async (accessToken: string) =>
      this.fetchWithTimeout(`${API_BASE}${apiPath}`, {
        headers: { Accept: accept, Authorization: `Bearer ${accessToken}` },
      });
    const accessToken = await this.getAccessToken();
    let res = await send(accessToken);
    if (res.status === 401) res = await send(await this.getAccessToken(accessToken));
    if (res.status === 404 || res.status === 204) return null;
    if (res.status === 429) throw rateLimitError(res);
    if (res.status === 401) {
      throw new GarminAuthError(
        'Garmin Connect refused access. Create a new API key and add it in Settings → Connection.',
        'garmin_session_expired'
      );
    }
    if (!res.ok) {
      throw new GarminApiError(
        res.status,
        `Garmin Connect API error (${res.status}) on ${apiPath}`,
        (await this.readBody(() => res.text()).catch(() => '')).slice(0, 500)
      );
    }
    return res;
  }

  private async requestJson<T>(apiPath: string): Promise<T | null> {
    const res = await this.request(apiPath, 'application/json');
    const text = res ? await this.readBody(() => res.text()) : undefined;
    if (!text?.trim()) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new GarminApiError(502, `Garmin Connect sent an unreadable answer on ${apiPath}`);
    }
  }

  private async requestList<T>(apiPath: string): Promise<T[]> {
    const data = await this.requestJson<T[]>(apiPath);
    if (data !== null && !Array.isArray(data)) {
      throw new GarminApiError(502, `Garmin Connect sent an unexpected answer on ${apiPath}`);
    }
    return data ?? [];
  }

  // -------------------------------------------------------------------------
  // Endpoints. Dates are the athlete's local calendar days, and ranges include both ends.
  // -------------------------------------------------------------------------

  async getProfileSettings(): Promise<GarminProfileSettings | null> {
    return this.requestJson('/userprofile-service/userprofile/settings');
  }

  async getActivities(start = 0, limit = 50): Promise<GarminActivitySummary[]> {
    return this.requestList(
      `/activitylist-service/activities/search/activities?start=${start}&limit=${limit}`
    );
  }

  /** The original file from the watch, usually a zipped FIT file. Null when there is none. */
  async downloadActivity(activityId: string | number): Promise<Buffer | null> {
    const res = await this.request(
      `/download-service/files/activity/${encodeURIComponent(String(activityId))}`,
      'application/zip, application/x-zip-compressed, application/octet-stream'
    );
    return res ? Buffer.from(await this.readBody(() => res.arrayBuffer())) : null;
  }

  /** At most a year at a time. */
  async getDailySummaries(startDate: string, endDate: string): Promise<GarminDailySummary[]> {
    const res = await this.requestJson<{ data?: GarminDailySummary[] }>(
      `/usersummary-service/v2/dailysummaries?startDate=${startDate}&endDate=${endDate}`
    );
    return res?.data ?? [];
  }

  /** At most 31 days at a time. */
  async getDailySleep(startDate: string, endDate: string): Promise<GarminDailySleep[]> {
    return this.requestList(
      `/sleep-service/sleep/dailySleepSummariesByDate?startDate=${startDate}&endDate=${endDate}`
    );
  }

  async getDailyHrvRange(startDate: string, endDate: string): Promise<GarminHrvRangeResponse | null> {
    return this.requestJson(`/hrv-service/hrv/daily/${startDate}/${endDate}`);
  }

  async getVo2MaxRange(startDate: string, endDate: string): Promise<GarminMaxMetEntry[]> {
    return this.requestList(`/metrics-service/metrics/maxmet/daily/${startDate}/${endDate}`);
  }

  async getWeightRange(startDate: string, endDate: string): Promise<GarminWeightRangeResponse | null> {
    return this.requestJson(`/weight-service/weight/range/${startDate}/${endDate}`);
  }
}

function rateLimitError(res: Response): GarminRateLimitError {
  const retryAfter = Number(res.headers.get('retry-after') ?? NaN);
  return new GarminRateLimitError(
    'Garmin Connect rate-limited requests. Try again in a few minutes.',
    Number.isFinite(retryAfter) ? retryAfter : undefined
  );
}

// ---------------------------------------------------------------------------
// Response shapes (partial, defensive)
// ---------------------------------------------------------------------------

export interface GarminProfileSettings {
  /** Identifies the account. Often a random ID rather than a name. */
  displayName?: string;
}

export interface GarminActivitySummary {
  activityId: number;
  activityName?: string;
  startTimeLocal?: string; // "2026-10-12 07:15:00"
  startTimeGMT?: string; // "2026-10-12 12:15:00"
  activityType?: {
    typeKey?: string;
    parentTypeId?: number;
  };
  distance?: number; // meters
  duration?: number; // seconds
  elapsedDuration?: number; // seconds
  movingDuration?: number; // seconds
  elevationGain?: number; // meters
  elevationLoss?: number; // meters
  averageSpeed?: number; // m/s
  maxSpeed?: number; // m/s
  calories?: number;
  averageHR?: number;
  maxHR?: number;
  averageRunningCadenceInStepsPerMinute?: number;
  maxRunningCadenceInStepsPerMinute?: number;
  avgStrideLength?: number; // centimeters on Garmin
  avgVerticalOscillation?: number; // centimeters on Garmin
  avgGroundContactTime?: number; // milliseconds
  avgPower?: number;
  maxPower?: number;
  steps?: number;
  averageBikingCadenceInRevPerMinute?: number;
  vO2MaxValue?: number;
  workoutFeel?: number;
  workoutRpe?: number;
  ownerFullName?: string;
}

export interface GarminDailySummary {
  calendarDate?: string;
  movement?: { steps?: { value?: number } };
  calories?: { burnedActive?: number };
  heartRate?: { restingValue?: number };
  intensityMinutes?: { moderate?: number; vigorous?: number };
  stress?: { avgLevel?: number };
  bodyBattery?: { minValue?: number; maxValue?: number };
  pulseOx?: { avgValue?: number };
}

export interface GarminDailySleep {
  calendarDate?: string;
  sleepTimeSeconds?: number;
  deepSleepSeconds?: number;
  lightSleepSeconds?: number;
  remSleepSeconds?: number;
  awakeSleepSeconds?: number;
  sleepStartTimestampGMT?: string | number;
  sleepEndTimestampGMT?: string | number;
  averageRespirationValue?: number;
  averageSpO2Value?: number;
}

export interface GarminHrvRangeResponse {
  hrvSummaries?: Array<{
    calendarDate?: string;
    lastNightAvg?: number;
    weeklyAvg?: number;
    status?: string;
  }>;
}

export interface GarminMaxMetEntry {
  generic?: {
    calendarDate?: string;
    vo2MaxPreciseValue?: number;
    vo2MaxValue?: number;
  };
}

export interface GarminWeightRangeResponse {
  dailyWeightSummaries?: Array<{
    summaryDate?: string;
    latestWeight?: {
      weight?: number; // grams
      bodyFat?: number;
    };
  }>;
}
