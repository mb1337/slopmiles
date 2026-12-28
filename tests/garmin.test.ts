import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import { FitBaseType, FitEncoder } from 'fit-file-parser/encoder';
import type { WeeklyReportRecord } from '../shared/types.js';
import { dataSourceLabel, historySourcesFor, sharesHistory } from '../shared/dataSources.js';
import {
  deleteAllAppleHealthData,
  deleteAllGarminData,
  deleteWeeklyReport,
  getAppleHealthStatus,
  getGarminCredentials,
  getGarminStatus,
  listHealthDailyMetrics,
  listHealthWorkouts,
  listSyncedRuns,
  listWeeklyReports,
  saveDataSource,
  saveGarminCredentials,
  saveGarminMeta,
  saveWeeklyReport,
  upsertHealthDailyMetrics,
  upsertHealthWorkouts,
  type GarminCredentials,
} from '../server/db.js';
import { buildHealthCoachContext } from '../server/services/appleHealth.js';
import {
  GarminApiError,
  GarminAuthError,
  GarminClient,
  GarminRateLimitError,
  type FetchLike,
} from '../server/services/garminClient.js';
import { readGarminActivityFile } from '../server/services/garminFit.js';
import {
  connectGarmin,
  deleteGarminLocalData,
  garminActivityToHealthWorkout,
  mapGarminActivityType,
  mergeGarminDailyMetrics,
  syncGarminInbound,
} from '../server/services/garminSync.js';
import { isHealthStrengthActivity } from '../shared/workoutUtils.js';
import { syncMatchedRunsToReports } from '../server/services/reviewEngine.js';

const NOW = new Date('2026-10-12T15:00:00.000Z');
const daysLater = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

function makeResponse(
  body: string | Record<string, unknown> | null,
  init?: { status?: number; headers?: Record<string, string> }
): Response {
  const status = init?.status ?? 200;
  if (body === null || status === 204) {
    return new Response(null, { status, headers: init?.headers });
  }
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(text, {
    status,
    headers: {
      ...(typeof body === 'string'
        ? { 'content-type': 'text/html' }
        : { 'content-type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  });
}

/** What Garmin's token endpoint answers: the bare token, not JSON. */
function garminToken(id: string, expiresAtMs = NOW.getTime() + 86_400_000): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ jti: id, exp: Math.floor(expiresAtMs / 1000) })}.sig`;
}

function makeMemoryStore(initial: GarminCredentials | null = null) {
  let current = initial;
  return {
    get: () => current,
    save: (credentials: GarminCredentials | null) => {
      current = credentials;
    },
  };
}

/** A FIT recording as Garmin Connect serves it: zipped, with the sizes only in the directory. */
function fitZip(
  startMs: number,
  options?: { seconds?: number; laps?: number[]; name?: string }
): Buffer {
  const fit = new FitEncoder();
  const { Enum, Sint32, Uint16, Uint32, Uint8 } = FitBaseType;
  const stamp = (ms: number) => FitEncoder.toFitTimestamp(new Date(ms));
  fit.writeMessage(0, [{ number: 0, size: 1, baseType: Enum, value: 4 }]);
  fit.writeMessage(3, [
    { number: 1, size: 1, baseType: Enum, value: 0 }, // female
    { number: 3, size: 1, baseType: Uint8, value: 168 }, // cm
  ]);
  for (let s = 0; s <= (options?.seconds ?? 20); s += 10) {
    fit.writeMessage(20, [
      { number: 253, size: 4, baseType: Uint32, value: stamp(startMs + s * 1000) },
      { number: 0, size: 4, baseType: Sint32, value: 451_000_000 }, // latitude
      { number: 1, size: 4, baseType: Sint32, value: -1_460_000_000 }, // longitude
      { number: 3, size: 1, baseType: Uint8, value: 150 },
      { number: 4, size: 1, baseType: Uint8, value: 88 }, // one foot
      { number: 5, size: 4, baseType: Uint32, value: s * 300 }, // 3 m/s, in cm
      { number: 39, size: 2, baseType: Uint16, value: 840 }, // 84.0 mm
      { number: 85, size: 2, baseType: Uint16, value: 11_500 }, // 1150.0 mm
    ]);
  }
  let lapStart = startMs;
  for (const seconds of options?.laps ?? []) {
    fit.writeMessage(19, [
      { number: 253, size: 4, baseType: Uint32, value: stamp(lapStart + seconds * 1000) },
      { number: 2, size: 4, baseType: Uint32, value: stamp(lapStart) },
      { number: 7, size: 4, baseType: Uint32, value: seconds * 1000 },
    ]);
    lapStart += seconds * 1000;
  }
  const data = zlib.deflateRawSync(fit.close());
  const name = Buffer.from(options?.name ?? '123_ACTIVITY.fit');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(name.length, 26);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(8, 10);
  entry.writeUInt32LE(data.length, 20);
  entry.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  return Buffer.concat([local, name, data, entry, name, end]);
}

// ---------------------------------------------------------------------------
// 1. API key and access tokens
// ---------------------------------------------------------------------------

test('a Garmin API key is stored only once Garmin accepts it', async () => {
  const store = makeMemoryStore();
  const sent: string[] = [];
  let answer = () => new Response(garminToken('a'));
  const fetchImpl: FetchLike = async (input, init) => {
    sent.push(`${init?.method} ${String(input)} ${new Headers(init?.headers).get('authorization')}`);
    return answer();
  };
  const client = new GarminClient({ fetchImpl, store, now: () => NOW.getTime() });

  await client.connect('  key-1\n');
  assert.deepEqual(sent, [
    'POST https://personal.connectapi.garmin.com/personalapitoken-service/personal-api/personal-api-key/token ApiKey key-1',
  ]);
  assert.equal(store.get()?.apiKey, 'key-1');
  assert.equal(store.get()?.expiresAt, NOW.getTime() + 86_400_000);

  // A bad key, a limit or an outage leaves the working key alone.
  answer = () => new Response('', { status: 401 });
  await assert.rejects(() => client.connect('key-2'), GarminAuthError);
  answer = () => new Response('', { status: 429 });
  await assert.rejects(() => client.connect('key-2'), GarminRateLimitError);
  answer = () => new Response('<html>Just a moment...</html>');
  await assert.rejects(() => client.connect('key-2'));
  await assert.rejects(() => client.connect('two words'), GarminAuthError);
  assert.equal(store.get()?.apiKey, 'key-1');
});

test('Garmin access tokens are renewed once, survive outages and never outlive a disconnect', async () => {
  const setup = (tokenResponse: () => Response) => {
    const old = garminToken('old');
    const store = makeMemoryStore({
      apiKey: 'key',
      accessToken: old,
      expiresAt: NOW.getTime() + 3_600_000,
    });
    let tokenRequests = 0;
    const fetchImpl: FetchLike = async (input, init) => {
      if (String(input).endsWith('/token')) {
        tokenRequests++;
        await new Promise((r) => setTimeout(r, 5));
        return tokenResponse();
      }
      const auth = new Headers(init?.headers).get('authorization');
      if (auth !== `Bearer ${old}`) return makeResponse({ displayName: 'runner' });
      // The slow request learns its token was refused only after the other one renewed it.
      if (String(input).includes('/hrv-service/')) await new Promise((r) => setTimeout(r, 30));
      return new Response('', { status: 401 });
    };
    const client = () => new GarminClient({ fetchImpl, store, now: () => NOW.getTime() });
    return { store, client, tokenRequests: () => tokenRequests };
  };

  const shared = setup(() => new Response(garminToken('new')));
  await Promise.all([
    shared.client().getProfileSettings(),
    shared.client().getProfileSettings(),
    shared.client().getDailyHrvRange('2026-10-01', '2026-10-02'),
  ]);
  assert.equal(shared.tokenRequests(), 1);
  assert.equal(shared.store.get()?.accessToken, garminToken('new'));

  const outage = setup(() => new Response('bad gateway', { status: 502 }));
  await assert.rejects(
    () => outage.client().getProfileSettings(),
    (err: unknown) => !(err instanceof GarminAuthError)
  );
  assert.equal(outage.store.get()?.apiKey, 'key');

  // An expired or deleted key is dead for good: dropping it brings back the connect form.
  const expired = setup(() => new Response('', { status: 401 }));
  await assert.rejects(
    () => expired.client().getProfileSettings(),
    (err: unknown) => err instanceof GarminAuthError && err.code === 'garmin_session_expired'
  );
  assert.equal(expired.store.get(), null);

  const disconnected = setup(() => {
    disconnected.store.save(null);
    return new Response(garminToken('new'));
  });
  await assert.rejects(() => disconnected.client().getProfileSettings(), GarminAuthError);
  assert.equal(disconnected.store.get(), null);

  // Body read timeouts map to the same 503 GarminApiError as connect timeouts.
  const bodyTimeout = new GarminClient({
    store: makeMemoryStore({
      apiKey: 'key',
      accessToken: garminToken('ok'),
      expiresAt: NOW.getTime() + 3_600_000,
    }),
    now: () => NOW.getTime(),
    fetchImpl: async () =>
      ({
        status: 200,
        ok: true,
        headers: new Headers(),
        arrayBuffer: async () => {
          throw new DOMException('timed out', 'TimeoutError');
        },
      }) as unknown as Response,
  });
  await assert.rejects(
    () => bodyTimeout.downloadActivity(1),
    (err: unknown) => err instanceof GarminApiError && err.status === 503 && /too long/.test(err.message)
  );
});

// ---------------------------------------------------------------------------
// 2. Reading Garmin's data
// ---------------------------------------------------------------------------

test('a Garmin recording becomes series and laps in our units, without GPS', async () => {
  const startMs = Date.parse('2026-10-12T12:00:00.000Z');
  const file = await readGarminActivityFile(fitZip(startMs, { laps: [12, 8] }), {
    startMs,
    elapsedSeconds: 20,
  });
  assert.deepEqual(Object.keys(file?.series ?? {}).toSorted(), [
    'cadence',
    'distance',
    'heartRate',
    'strideLength',
    'verticalOscillation',
  ]);
  assert.deepEqual(file?.series?.heartRate, [[0, 150], [10, 150], [20, 150]]);
  assert.deepEqual(file?.series?.distance, [[0, 0], [10, 30], [20, 60]]);
  assert.deepEqual(file?.series?.cadence?.[0], [0, 176]);
  assert.deepEqual(file?.series?.strideLength?.[0], [0, 1.15]);
  assert.deepEqual(file?.series?.verticalOscillation?.[0], [0, 8.4]);
  assert.deepEqual(file?.events, [
    { type: 'lap', start: '2026-10-12T12:00:00.000Z', end: '2026-10-12T12:00:12.000Z' },
    { type: 'lap', start: '2026-10-12T12:00:12.000Z', end: '2026-10-12T12:00:20.000Z' },
  ]);
  assert.deepEqual(file?.characteristics, { biologicalSex: 'female', heightCm: 168 });

  // Trimmed on Garmin Connect to its middle ten seconds: the file still has everything.
  const trimmed = await readGarminActivityFile(fitZip(startMs, { seconds: 30 }), {
    startMs: startMs + 10_000,
    elapsedSeconds: 10,
  });
  assert.deepEqual(trimmed?.series?.distance, [[0, 0], [10, 30]]);

  // Trimmed mid-interval: interpolate distance at t = 0 so splits stay aligned.
  const trimmedMid = await readGarminActivityFile(fitZip(startMs, { seconds: 30 }), {
    startMs: startMs + 15_000,
    elapsedSeconds: 10,
  });
  assert.deepEqual(trimmedMid?.series?.distance, [[5, 15]]);

  // Watches record every second, and a year of runs is read at once.
  const long = await readGarminActivityFile(fitZip(startMs, { seconds: 60_000 }), {
    startMs,
    elapsedSeconds: 60_000,
  });
  assert.ok(long!.series!.heartRate!.length <= 2001);
  assert.equal(long!.series!.distance!.at(-1)![1], 180_000);

  assert.equal(
    await readGarminActivityFile(fitZip(startMs, { name: 'route.gpx' }), { startMs, elapsedSeconds: 20 }),
    null
  );
});

test('Garmin activities and daily metrics are converted to our units', () => {
  assert.deepEqual(mapGarminActivityType('treadmill_running'), {
    activityType: 'running',
    isIndoor: true,
  });
  assert.deepEqual(mapGarminActivityType('strength_training'), {
    activityType: 'traditionalStrengthTraining',
    isIndoor: true,
  });
  // Cardio classes must not check off a planned strength day.
  for (const cardio of ['indoor_cardio', 'hiit', 'elliptical', 'fitness_equipment']) {
    assert.equal(isHealthStrengthActivity(mapGarminActivityType(cardio).activityType), false, cardio);
  }

  const built = garminActivityToHealthWorkout({
    activity: {
      activityId: 987654,
      activityName: 'Lakefront Tempo',
      startTimeGMT: '2026-10-12 12:00:00',
      startTimeLocal: '2026-10-12 07:00:00',
      activityType: { typeKey: 'running' },
      distance: 10_000,
      duration: 2700,
      movingDuration: 2680,
      elapsedDuration: 2720,
      averageHR: 158,
      maxHR: 174,
      averageSpeed: 3.73,
      avgStrideLength: 116, // cm -> 1.16m
      avgVerticalOscillation: 8.5, // cm
      avgGroundContactTime: 242, // ms
      workoutRpe: 70, // 70 -> 7/10
    },
    timezone: 'America/Chicago',
  });
  assert.ok(built);
  assert.equal(built.workout.id, 'garmin-987654');
  assert.equal(built.workout.effortScore, 7);
  assert.equal(built.workout.stats?.strideLength?.avg, 1.16);
  assert.equal(built.localDate, '2026-10-12');
  assert.equal(built.customName, 'Lakefront Tempo');

  const [day, ...rest] = mergeGarminDailyMetrics({
    summaries: [
      {
        calendarDate: '2026-10-12',
        movement: { steps: { value: 12450 } },
        calories: { burnedActive: 680 },
        heartRate: { restingValue: 48 },
        intensityMinutes: { moderate: 10, vigorous: 35 },
        stress: { avgLevel: 26 },
        bodyBattery: { minValue: 34, maxValue: 92 },
      },
    ],
    sleeps: [
      {
        calendarDate: '2026-10-12',
        sleepTimeSeconds: 27000,
        deepSleepSeconds: 5400,
        lightSleepSeconds: 16200,
        remSleepSeconds: 5400,
        sleepStartTimestampGMT: '2026-10-12T03:30:00.0',
        sleepEndTimestampGMT: Date.parse('2026-10-12T11:15:00.000Z'),
        averageRespirationValue: 13.6,
      },
    ],
    hrvRange: { hrvSummaries: [{ calendarDate: '2026-10-12', lastNightAvg: 64 }] },
    vo2Range: [{ generic: { calendarDate: '2026-10-12', vo2MaxPreciseValue: 54.2 } }],
    weightRange: {
      dailyWeightSummaries: [
        { summaryDate: '2026-10-12', latestWeight: { weight: 71500, bodyFat: 13.4 } },
      ],
    },
  });
  assert.deepEqual(rest, []);
  assert.deepEqual(day, {
    date: '2026-10-12',
    restingHeartRate: 48,
    steps: 12450,
    activeEnergyKcal: 680,
    exerciseMinutes: 45,
    stressAvg: 26,
    bodyBatteryHigh: 92,
    bodyBatteryLow: 34,
    sleep: {
      asleepMinutes: 450,
      coreMinutes: 270,
      deepMinutes: 90,
      remMinutes: 90,
      bedtime: '2026-10-12T03:30:00.000Z',
      wakeTime: '2026-10-12T11:15:00.000Z',
    },
    respiratoryRate: 13.6,
    hrvSdnnMs: 64,
    hrvMethod: 'rmssd',
    vo2Max: 54.2,
    bodyMassKg: 71.5,
    bodyFatPct: 13.4,
  });
});

// ---------------------------------------------------------------------------
// 3. Syncing
// ---------------------------------------------------------------------------

function garminRun(activityId: number, date: string, overrides?: Record<string, unknown>) {
  return {
    activityId,
    activityName: `Run ${activityId}`,
    startTimeGMT: `${date} 12:00:00`,
    startTimeLocal: `${date} 07:00:00`,
    activityType: { typeKey: 'running' },
    distance: 5000,
    duration: 1500,
    movingDuration: 1500,
    elapsedDuration: 1500,
    averageHR: 145,
    maxHR: 160,
    ...overrides,
  };
}

/** An in-memory Garmin Connect. `override` answers a request first, when it returns a response. */
function fakeGarmin(activities: Array<Record<string, unknown>> = []) {
  const garmin = {
    activities,
    requests: [] as string[],
    override: undefined as ((url: string) => Response | undefined) | undefined,
    client: undefined as unknown as GarminClient,
  };
  const fetchImpl: FetchLike = async (input) => {
    const url = String(input);
    garmin.requests.push(url);
    const overridden = garmin.override?.(url);
    if (overridden) return overridden;
    const date = '2026-10-12';
    if (url.endsWith('/personal-api-key/token')) return new Response(garminToken('a'));
    if (url.includes('/userprofile/settings')) return makeResponse({ displayName: 'runner' });
    if (url.includes('/search/activities')) {
      return Response.json(url.includes('start=0&') ? garmin.activities : []);
    }
    const activity = garmin.activities.find((a) => url.endsWith(`/files/activity/${a.activityId}`));
    if (activity) {
      const start = Date.parse(`${String(activity.startTimeGMT).replace(' ', 'T')}Z`);
      return new Response(new Uint8Array(fitZip(start)));
    }
    if (url.includes('/v2/dailysummaries')) {
      return Response.json({
        data: [
          {
            calendarDate: date,
            heartRate: { restingValue: 47 },
            bodyBattery: { minValue: 40, maxValue: 95 },
          },
        ],
      });
    }
    if (url.includes('/maxmet/daily/')) {
      return Response.json([{ generic: { calendarDate: date, vo2MaxPreciseValue: 55.1 } }]);
    }
    return new Response('', { status: 404 });
  };
  garmin.client = new GarminClient({ fetchImpl, now: () => NOW.getTime() });
  return garmin;
}

/** Starts from an empty Garmin account that is connected and the active source. */
function resetGarmin() {
  deleteGarminLocalData();
  for (const report of listWeeklyReports(-1)) deleteWeeklyReport(report.id);
  saveGarminMeta({});
  saveGarminCredentials({
    apiKey: 'key',
    accessToken: garminToken('a'),
    expiresAt: NOW.getTime() + 365 * 86_400_000,
  });
  saveDataSource('garmin');
}

test('Garmin and Apple Health share training history while keeping health tables isolated', async () => {
  deleteAllAppleHealthData();
  deleteAllGarminData();

  // Shared history contract
  assert.equal(sharesHistory('apple_health', 'garmin'), true);
  assert.equal(sharesHistory('garmin', 'demo'), false);
  assert.deepEqual(historySourcesFor('garmin'), ['apple_health', 'garmin']);
  assert.deepEqual(historySourcesFor('apple_health'), ['apple_health', 'garmin']);
  assert.deepEqual(historySourcesFor('demo'), ['demo']);
  assert.equal(dataSourceLabel('garmin'), 'Garmin');

  // Seed Apple Health data
  upsertHealthWorkouts(
    [
      {
        workout: {
          id: 'ah-1',
          activityType: 'running',
          startDate: '2026-10-10T12:00:00.000Z',
          endDate: '2026-10-10T12:40:00.000Z',
          durationSeconds: 2400,
          distanceMeters: 8000,
        },
        isRun: true,
        localDate: '2026-10-10',
      },
    ],
    'apple_health'
  );
  upsertHealthDailyMetrics([{ date: '2026-10-10', restingHeartRate: 52 }], 'apple_health');

  // Connect and sync against a mocked Garmin API
  resetGarmin();
  saveGarminCredentials(null);
  saveDataSource('apple_health');
  const { client } = fakeGarmin([
    garminRun(5001, '2026-10-12', { activityName: 'Morning Garmin Run', ownerFullName: 'Alex Runner' }),
    garminRun(5002, '2026-10-12', {
      startTimeGMT: '2026-10-12 13:00:00',
      startTimeLocal: '2026-10-12 08:00:00',
      activityType: { typeKey: 'strength_training' },
      distance: undefined,
    }),
  ]);
  const connected = await connectGarmin({ apiKey: 'key', client });
  assert.equal(connected.connected, true);
  assert.equal(connected.enabled, true);
  assert.ok(!JSON.stringify(connected).includes('key'), 'the API key stays on the server');
  const inbound = await syncGarminInbound({ client, now: NOW });
  assert.equal(inbound.workoutsUpserted, 2);
  assert.equal(inbound.runsUpserted, 1);
  assert.equal(inbound.status.accountName, 'Alex Runner');
  assert.ok(inbound.dailyMetricsUpserted >= 1);

  // Verify Apple Health and Garmin data stay cleanly isolated
  assert.equal(listHealthWorkouts({ source: 'apple_health' }).length, 1);
  assert.equal(listHealthWorkouts({ source: 'garmin' }).length, 2);
  assert.equal(listHealthDailyMetrics({ source: 'apple_health' }).length, 1);
  assert.ok(listHealthDailyMetrics({ source: 'garmin' }).length >= 1);
  assert.equal(listSyncedRuns({ source: 'garmin' }).length, 1);
  assert.equal(listSyncedRuns({ source: 'garmin' })[0].name, 'Morning Garmin Run');

  // Coach context builds Garmin-branded snapshot with Body Battery & Garmin VO2max
  const ctx = buildHealthCoachContext({
    source: 'garmin',
    todayIso: '2026-10-12',
    timezone: 'America/Chicago',
    active: true,
  });
  assert.ok(ctx);
  assert.equal(ctx.source, 'garmin');
  assert.ok(ctx.snapshot.includes('Garmin VO2max estimate: 55.1'));
  assert.ok(ctx.snapshot.includes('Body Battery 95–40'));

  // Save a report originally created under apple_health — Garmin shares its history!
  const report: WeeklyReportRecord = {
    id: 'rep-shared-garmin',
    createdAt: '2026-10-11T23:00:00.000Z',
    weekStartDate: '2026-10-05',
    weekEndDate: '2026-10-11',
    planStartDate: '2026-10-12',
    planEndDate: '2026-10-18',
    dataSource: 'apple_health',
    generatorMode: 'demo_fallback',
    modelUsed: 'test',
    triggerType: 'manual',
    runsCount: 0,
    totalDistanceKm: 0,
    totalMovingSeconds: 0,
    totalElevationMeters: 0,
    avgHeartrate: null,
    runsSnapshot: [],
    analysis: {
      summary: 'Test week',
      reviewMarkdown: 'Good week',
      highlights: [],
      risksOrWatchouts: [],
      coachNotes: [],
      plan: [
        {
          id: 'day-mon',
          dayOfWeek: 'Monday',
          date: '2026-10-12',
          title: 'Easy 6 mi',
          workoutType: 'easy',
          targetDistanceKm: 9.65,
          targetDurationMinutes: 48,
          targetPaceDescription: '8:00/mi',
          targetHrZone: 'Z2',
          details: 'Easy run',
          rationale: 'Base',
          strengthAddon: 'Core',
        },
        {
          id: 'day-tue',
          dayOfWeek: 'Tuesday',
          date: '2026-10-13',
          title: 'Threshold 5 mi',
          workoutType: 'tempo',
          targetDistanceKm: 8.05,
          targetDurationMinutes: 38,
          targetPaceDescription: '7:00/mi',
          targetHrZone: 'Z4',
          details: 'Tempo',
          rationale: 'LT',
        },
      ],
    },
  };
  saveWeeklyReport(report);
  assert.ok(listWeeklyReports(10, 'garmin').some((r) => r.id === 'rep-shared-garmin'));

  // Matching Garmin runs + strength auto-completes Monday's run and strength add-on
  const matched = syncMatchedRunsToReports({ dataSource: 'garmin' });
  const updatedMon = matched
    .find((r) => r.id === 'rep-shared-garmin')
    ?.analysis.plan.find((w) => w.id === 'day-mon');
  assert.equal(updatedMon?.completed, true);
  assert.equal(updatedMon?.strengthCompleted, true);
  assert.equal(updatedMon?.strengthCompletionSource, 'synced_health');

  // Deleting Garmin data leaves Apple Health untouched!
  deleteAllGarminData();
  assert.equal(getGarminStatus().hasData, false);
  assert.equal(getAppleHealthStatus().workoutsCount, 1);
  assert.equal(getAppleHealthStatus().dailyMetricsCount, 1);
  assert.ok(getGarminCredentials()?.apiKey); // The key stays until explicitly disconnected
});

test('a later Garmin sync keeps run detail and daily metrics it does not fetch again', async () => {
  resetGarmin();
  const garmin = fakeGarmin([garminRun(1, '2026-10-12'), garminRun(2, '2026-10-11')]);
  // Entered by hand, so there is no recording to download.
  garmin.override = (url) =>
    url.endsWith('/files/activity/2') ? new Response('', { status: 404 }) : undefined;
  await syncGarminInbound({ client: garmin.client, now: NOW });

  garmin.requests.length = 0;
  garmin.override = (url) =>
    url.includes('/dailysummaries') ? new Response('down', { status: 500 }) : undefined;
  await syncGarminInbound({ client: garmin.client, now: daysLater(1) });
  assert.ok(!garmin.requests.some((url) => url.includes('/files/activity/')));

  const later = listHealthWorkouts({ source: 'garmin' }).find((w) => w.id === 'garmin-1');
  assert.equal(later?.series?.heartRate?.length, 3);
  const day = listHealthDailyMetrics({ source: 'garmin' }).find((d) => d.date === '2026-10-12');
  assert.equal(day?.restingHeartRate, 47);
  assert.equal(day?.vo2Max, 55.1);

  // If a run is trimmed and the FIT download fails, don't keep stale untrimmed series and retry next sync.
  garmin.activities[0] = garminRun(1, '2026-10-12', {
    startTimeGMT: '2026-10-12 12:00:10',
    startTimeLocal: '2026-10-12 07:00:10',
    duration: 10,
    movingDuration: 10,
    elapsedDuration: 10,
  });
  garmin.override = (url) =>
    url.endsWith('/files/activity/1') ? new Response('down', { status: 500 }) : undefined;
  await syncGarminInbound({ client: garmin.client, now: daysLater(1) });
  const pendingTrim = listHealthWorkouts({ source: 'garmin' }).find((w) => w.id === 'garmin-1');
  assert.equal(pendingTrim?.series, undefined);

  garmin.requests.length = 0;
  garmin.override = (url) =>
    url.endsWith('/files/activity/1')
      ? new Response(new Uint8Array(fitZip(Date.parse('2026-10-12T12:00:00.000Z'), { seconds: 30 })))
      : undefined;
  await syncGarminInbound({ client: garmin.client, now: daysLater(1) });
  assert.ok(garmin.requests.some((url) => url.endsWith('/files/activity/1')));
  const retriedTrim = listHealthWorkouts({ source: 'garmin' }).find((w) => w.id === 'garmin-1');
  assert.deepEqual(retriedTrim?.series?.distance, [[0, 0], [10, 30]]);
});

test('a rate-limited first Garmin sync keeps what it has and finishes on the next one', async () => {
  resetGarmin();
  const garmin = fakeGarmin([garminRun(2, '2026-10-12'), garminRun(1, '2026-09-01')]);
  garmin.override = (url) =>
    url.endsWith('/files/activity/1') ? new Response('slow down', { status: 429 }) : undefined;
  await syncGarminInbound({ client: garmin.client, now: NOW });
  assert.equal(listHealthWorkouts({ source: 'garmin' }).length, 2);
  assert.match(getGarminStatus().lastSyncError ?? '', /rate-limited/);
  assert.ok(!garmin.requests.some((url) => url.includes('/dailysummaries')), 'stops asking once limited');

  // The September run is older than a routine sync looks, so the first sync has to be resumed.
  garmin.override = undefined;
  await syncGarminInbound({ client: garmin.client, now: NOW });
  assert.ok(listHealthWorkouts({ source: 'garmin' }).every((w) => w.series?.heartRate?.length));
  assert.equal(getGarminStatus().lastSyncError, undefined);
  // Garmin answers at most 31 days of sleep at a time.
  const sleep = garmin.requests.filter((url) => url.includes('/dailySleepSummariesByDate'));
  assert.deepEqual(
    sleep.map((url) => new URL(url).search),
    [
      '?startDate=2026-07-15&endDate=2026-08-13',
      '?startDate=2026-08-14&endDate=2026-09-12',
      '?startDate=2026-09-13&endDate=2026-10-12',
    ]
  );
});

test('activities deleted or changed to another sport on Garmin leave SlopMiles', async () => {
  resetGarmin();
  const garmin = fakeGarmin([
    garminRun(3, '2026-10-12'),
    garminRun(2, '2026-10-11'),
    garminRun(1, '2026-10-10'),
  ]);
  await syncGarminInbound({ client: garmin.client, now: NOW });
  assert.equal(listSyncedRuns({ source: 'garmin' }).length, 3);

  garmin.activities = [
    garminRun(3, '2026-10-12'),
    garminRun(1, '2026-10-10', { activityType: { typeKey: 'cycling' } }),
  ];
  await syncGarminInbound({ client: garmin.client, now: NOW });
  assert.deepEqual(listSyncedRuns({ source: 'garmin' }).map((r) => r.id), ['garmin-3']);
  assert.equal(listHealthWorkouts({ source: 'garmin' }).length, 2);

  // An empty answer is far more likely a Garmin hiccup than a cleared account.
  garmin.activities = [];
  await syncGarminInbound({ client: garmin.client, now: NOW });
  assert.equal(listHealthWorkouts({ source: 'garmin' }).length, 2);
});

test('disconnecting or deleting data during a Garmin sync is not undone by that sync', async () => {
  resetGarmin();
  const garmin = fakeGarmin([garminRun(1, '2026-10-12')]);
  garmin.override = (url) => {
    if (url.includes('/hrv-service/')) deleteGarminLocalData();
    return undefined;
  };
  await assert.rejects(() => syncGarminInbound({ client: garmin.client, now: NOW }));
  assert.equal(getGarminStatus().hasData, false);
  assert.equal(getGarminStatus().lastSyncError, undefined);
});
