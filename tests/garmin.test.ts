import assert from 'node:assert/strict';
import test from 'node:test';
import type { PlannedWorkout, WeeklyReportRecord } from '../shared/types.js';
import { dataSourceLabel, historySourcesFor, sharesHistory } from '../shared/dataSources.js';
import {
  clearGarminScheduledWorkouts,
  deleteAllAppleHealthData,
  deleteAllGarminData,
  deleteWeeklyReport,
  getAppleHealthStatus,
  getGarminStatus,
  getGarminTokens,
  listGarminScheduledWorkouts,
  listHealthDailyMetrics,
  listHealthWorkouts,
  listSyncedRuns,
  listWeeklyReports,
  saveDataSource,
  saveGarminMeta,
  saveGarminTokens,
  saveWeeklyReport,
  upsertHealthDailyMetrics,
  upsertHealthWorkouts,
  type GarminTokens,
} from '../server/db.js';
import { buildHealthCoachContext } from '../server/services/appleHealth.js';
import {
  GarminAuthError,
  GarminClient,
  GarminRateLimitError,
  clearPendingGarminMfa,
  type FetchLike,
} from '../server/services/garminClient.js';
import {
  buildGarminRunPayload,
  buildGarminStrengthPayload,
  buildGarminWorkoutsForDay,
} from '../server/services/garminWorkoutBuilder.js';
import {
  clearAllPushedGarminWorkouts,
  deleteGarminLocalData,
  extractGarminSeries,
  garminActivityToHealthWorkout,
  mapGarminActivityType,
  mergeGarminDailyMetrics,
  syncGarminInbound,
  syncGarminScheduledWorkouts,
} from '../server/services/garminSync.js';
import { isHealthStrengthActivity } from '../shared/workoutUtils.js';
import { syncMatchedRunsToReports } from '../server/services/reviewEngine.js';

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

function makeMemoryTokenStore(initial: GarminTokens | null = null) {
  let current = initial;
  const saves: Array<GarminTokens | null> = [];
  return {
    getTokens: () => current,
    saveTokens: (tokens: GarminTokens | null) => {
      current = tokens;
      saves.push(tokens);
    },
    get saves() {
      return saves;
    },
  };
}

// ---------------------------------------------------------------------------
// 1. GarminClient: Auth, MFA, Token Rotation, Rate Limits & Challenge Handling
// ---------------------------------------------------------------------------

test('GarminClient SSO login -> MFA challenge -> verify -> DI OAuth2 token exchange', async () => {
  clearPendingGarminMfa();
  const store = makeMemoryTokenStore();
  const requests: Array<{ url: string; method: string; body?: string }> = [];

  const fetchImpl: FetchLike = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : undefined;
    requests.push({ url, method, body });

    if (url.includes('/sso/embed')) {
      return makeResponse('<html></html>', { headers: { 'set-cookie': 'SESSION=abc; Path=/' } });
    }
    if (url.includes('/sso/signin') && method === 'GET') {
      return makeResponse(
        '<html><form><input type="hidden" name="_csrf" value="csrf-1"></form></html>',
        { headers: { 'set-cookie': 'CASTGC=pre; Path=/' } }
      );
    }
    if (url.includes('/sso/signin') && method === 'POST') {
      assert.ok(body?.includes('_csrf=csrf-1'));
      return makeResponse(
        '<html><title>Garmin | MFA</title><input name="_csrf" value="csrf-2"><input name="mfa-code"></html>'
      );
    }
    if (url.includes('/sso/verifyMFA/loginEnterMfaCode') && method === 'POST') {
      assert.ok(body?.includes('mfa-code=654321'));
      assert.ok(body?.includes('_csrf=csrf-2'));
      return makeResponse(
        '<html><script>window.location = "https://sso.garmin.com/sso/embed?ticket=ST-999-testticket";</script></html>'
      );
    }
    if (url.includes('diauth.garmin.com/di-oauth2-service/oauth/token')) {
      assert.ok(body?.includes('service_ticket=ST-999-testticket'));
      return makeResponse({
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token_expires_in: 2592000,
      });
    }
    throw new Error(`Unexpected URL: ${method} ${url}`);
  };

  const client = new GarminClient({ fetchImpl, tokenStore: store, now: () => 1_700_000_000_000 });
  const step1 = await client.login({ email: 'runner@example.com', password: 'secret' });
  assert.equal(step1.status, 'mfa_required');
  assert.ok(step1.mfaSessionId);
  assert.equal(store.getTokens(), null);

  const step2 = await client.completeMfa({ mfaSessionId: step1.mfaSessionId, code: '654 321' });
  assert.equal(step2.status, 'connected');
  assert.equal(step2.tokens.accessToken, 'access-1');
  assert.equal(step2.tokens.refreshToken, 'refresh-1');
  assert.equal(store.getTokens()?.refreshToken, 'refresh-1');
});

test('GarminClient refreshes expired tokens with mutex and persists rotated refresh token', async () => {
  let nowMs = 1_700_000_000_000;
  const store = makeMemoryTokenStore({
    accessToken: 'expired-access',
    refreshToken: 'refresh-v1',
    tokenType: 'Bearer',
    expiresAt: nowMs - 1000,
    clientId: 'GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2',
    domain: 'garmin.com',
    updatedAt: new Date(nowMs - 3600_000).toISOString(),
  });

  let refreshCalls = 0;
  const fetchImpl: FetchLike = async (input, init) => {
    const url = String(input);
    if (url.includes('diauth.garmin.com/di-oauth2-service/oauth/token')) {
      refreshCalls++;
      return makeResponse({
        access_token: 'access-v2',
        refresh_token: 'refresh-v2',
        token_type: 'Bearer',
        expires_in: 3600,
      });
    }
    if (url.includes('connectapi.garmin.com/userprofile-service/socialProfile')) {
      const auth = new Headers(init?.headers).get('authorization');
      assert.equal(auth, 'Bearer access-v2');
      return makeResponse({ displayName: 'runner42', fullName: 'Alex Runner' });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const client = new GarminClient({ fetchImpl, tokenStore: store, now: () => nowMs });
  // Fire two parallel requests: only ONE token refresh should happen!
  const [p1, p2] = await Promise.all([client.getSocialProfile(), client.getSocialProfile()]);
  assert.equal(refreshCalls, 1);
  assert.equal(p1?.displayName, 'runner42');
  assert.equal(p2?.fullName, 'Alex Runner');
  assert.equal(store.getTokens()?.accessToken, 'access-v2');
  assert.equal(store.getTokens()?.refreshToken, 'refresh-v2');
});

test('GarminClient surfaces CAPTCHA/bot blocks and 429 rate limits cleanly', async () => {
  const captchaFetch: FetchLike = async (input) => {
    const url = String(input);
    if (url.includes('/sso/embed')) return makeResponse('<html></html>');
    return makeResponse('<html><div class="cf-turnstile">Verify you are human</div></html>', {
      status: 403,
    });
  };
  const clientA = new GarminClient({ fetchImpl: captchaFetch, tokenStore: makeMemoryTokenStore() });
  await assert.rejects(
    () => clientA.login({ email: 'a@b.com', password: 'pw' }),
    (err: unknown) => err instanceof GarminAuthError && err.code === 'garmin_challenge_blocked'
  );

  const rateFetch: FetchLike = async () => makeResponse('Too Many Requests', { status: 429 });
  const clientB = new GarminClient({ fetchImpl: rateFetch, tokenStore: makeMemoryTokenStore() });
  await assert.rejects(
    () => clientB.login({ email: 'a@b.com', password: 'pw' }),
    (err: unknown) => err instanceof GarminRateLimitError
  );
});

// ---------------------------------------------------------------------------
// 2. GarminWorkoutBuilder: Runs, Treadmill, Strength, Hashing & Filtering
// ---------------------------------------------------------------------------

test('buildGarminRunPayload maps warmup, repeat pace/HR intervals, treadmill cues, and cooldown', () => {
  const intervalWorkout: PlannedWorkout = {
    id: 'w-intervals',
    dayOfWeek: 'Tuesday',
    date: '2026-10-13',
    title: '6 × 800m Intervals',
    workoutType: 'intervals',
    targetDistanceKm: 10,
    targetDurationMinutes: 55,
    targetPaceDescription: '6:20–6:30/mi',
    targetHrZone: 'Z4',
    details: '6 × 800m at 5K pace with 2 min jog recovery',
    rationale: 'VO2max stimulus',
    structure: {
      warmup: { durationSeconds: 900, minHeartrate: 125, maxHeartrate: 142 },
      blocks: [
        {
          repeat: 6,
          steps: [
            { purpose: 'work', distanceMeters: 800, minSpeedMps: 4.1, maxSpeedMps: 4.3 },
            { purpose: 'recovery', durationSeconds: 120 },
          ],
        },
      ],
      cooldown: { durationSeconds: 600 },
    },
  };

  const payload = buildGarminRunPayload(intervalWorkout, 'mi');
  assert.equal(payload.sportType.sportTypeId, 1);
  const steps = payload.workoutSegments[0].workoutSteps;
  assert.equal(steps.length, 3);
  // Warmup: time + HR BPM range
  assert.equal(steps[0].type, 'ExecutableStepDTO');
  if (steps[0].type === 'ExecutableStepDTO') {
    assert.equal(steps[0].stepOrder, 1);
    assert.equal(steps[0].endCondition.conditionTypeKey, 'time');
    assert.equal(steps[0].endConditionValue, 900);
    assert.equal(steps[0].targetType.workoutTargetTypeKey, 'heart.rate.zone');
    assert.equal(steps[0].targetValueOne, 125);
    assert.equal(steps[0].targetValueTwo, 142);
  }
  // Repeat block: 6x (800m pace + 120s recovery)
  assert.equal(steps[1].type, 'RepeatGroupDTO');
  if (steps[1].type === 'RepeatGroupDTO') {
    assert.equal(steps[1].stepOrder, 2);
    assert.equal(steps[1].numberOfIterations, 6);
    assert.equal(steps[1].workoutSteps.length, 2);
    const work = steps[1].workoutSteps[0];
    assert.equal(work.type, 'ExecutableStepDTO');
    if (work.type === 'ExecutableStepDTO') {
      assert.equal(work.stepOrder, 3);
      assert.equal(work.endCondition.conditionTypeKey, 'distance');
      assert.equal(work.endConditionValue, 800);
      assert.equal(work.targetType.workoutTargetTypeKey, 'pace.zone');
      assert.equal(work.targetValueOne, 4.1);
      assert.equal(work.targetValueTwo, 4.3);
    }
    assert.equal(steps[1].workoutSteps[1].stepOrder, 4);
  }
  // Cooldown: stepOrder continues depth-first at 5
  assert.equal(steps[2].stepOrder, 5);

  // Treadmill run preserves belt speed + incline in step description and uses HR target
  const treadmillWorkout: PlannedWorkout = {
    ...intervalWorkout,
    id: 'w-treadmill',
    title: 'Tempo Run',
    treadmill: true,
    targetDistanceKm: 0,
    structure: {
      blocks: [
        {
          repeat: 1,
          steps: [
            {
              purpose: 'work',
              durationSeconds: 1200,
              minSpeedMps: 3.576, // ~8.0 mph
              maxSpeedMps: 3.576,
              inclinePercent: 1.5,
              minHeartrate: 155,
              maxHeartrate: 165,
            },
          ],
        },
      ],
    },
  };
  const tmPayload = buildGarminRunPayload(treadmillWorkout, 'mi');
  assert.ok(tmPayload.workoutName.includes('(Treadmill)'));
  const tmStep = tmPayload.workoutSegments[0].workoutSteps[0];
  assert.equal(tmStep.type, 'ExecutableStepDTO');
  if (tmStep.type === 'ExecutableStepDTO') {
    assert.ok(tmStep.description?.includes('8.0 mph'));
    assert.ok(tmStep.description?.includes('1.5% incline'));
    assert.equal(tmStep.targetType.workoutTargetTypeKey, 'heart.rate.zone');
  }
});

test('buildGarminStrengthPayload and buildGarminWorkoutsForDay handle strength add-ons and completion filtering', () => {
  const dayWorkout: PlannedWorkout = {
    id: 'w-easy-plus-str',
    dayOfWeek: 'Wednesday',
    date: '2026-10-14',
    title: 'Easy 5 mi',
    workoutType: 'easy',
    targetDistanceKm: 8.05,
    targetDurationMinutes: 45,
    targetPaceDescription: '8:45–9:15/mi',
    targetHrZone: 'Z2',
    details: 'Easy aerobic run',
    rationale: 'Aerobic base',
    strengthAddon: 'Runner core & legs',
    strengthStructure: {
      title: 'Runner Strength',
      activity: 'functional',
      blocks: [
        {
          repeat: 3,
          steps: [
            { purpose: 'work', name: 'Goblet squat', reps: '10' },
            { purpose: 'work', name: 'Side plank', durationSeconds: 45 },
            { purpose: 'recovery', durationSeconds: 60 },
          ],
        },
      ],
    },
  };

  const strPayload = buildGarminStrengthPayload(dayWorkout.strengthStructure!, 'Strength');
  assert.equal(strPayload.sportType.sportTypeId, 5);
  const group = strPayload.workoutSegments[0].workoutSteps[0];
  assert.equal(group.type, 'RepeatGroupDTO');
  if (group.type === 'RepeatGroupDTO') {
    assert.equal(group.numberOfIterations, 3);
    const squat = group.workoutSteps[0];
    if (squat.type === 'ExecutableStepDTO') {
      assert.equal(squat.endCondition.conditionTypeKey, 'reps');
      assert.equal(squat.endConditionValue, 10);
    }
    const plank = group.workoutSteps[1];
    if (plank.type === 'ExecutableStepDTO') {
      assert.equal(plank.endCondition.conditionTypeKey, 'time');
      assert.equal(plank.endConditionValue, 45);
    }
    const rest = group.workoutSteps[2];
    if (rest.type === 'ExecutableStepDTO') {
      assert.equal(rest.stepType.stepTypeKey, 'rest');
      assert.equal(rest.endConditionValue, 60);
    }
  }

  // Uncompleted day yields both primary run and strength add-on
  const both = buildGarminWorkoutsForDay({
    reportId: 'rep-1',
    workout: dayWorkout,
    units: 'mi',
    todayIso: '2026-10-14',
  });
  assert.equal(both.length, 2);
  assert.equal(both[0].kind, 'primary');
  assert.equal(both[1].kind, 'strength_addon');

  // Completed run omits primary but keeps uncompleted strength add-on
  const afterRun = buildGarminWorkoutsForDay({
    reportId: 'rep-1',
    workout: { ...dayWorkout, completed: true },
    units: 'mi',
    todayIso: '2026-10-14',
  });
  assert.equal(afterRun.length, 1);
  assert.equal(afterRun[0].kind, 'strength_addon');

  // Past day yields nothing
  const past = buildGarminWorkoutsForDay({
    reportId: 'rep-1',
    workout: dayWorkout,
    units: 'mi',
    todayIso: '2026-10-15',
  });
  assert.equal(past.length, 0);
});

// ---------------------------------------------------------------------------
// 3. Normalization, DB Isolation, Shared History & Two-Way Sync
// ---------------------------------------------------------------------------

test('Garmin normalization strips GPS coordinates and converts Garmin units accurately', () => {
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

  const startIso = '2026-10-12T12:00:00.000Z';
  const startMs = Date.parse(startIso);
  const series = extractGarminSeries(
    {
      metricDescriptors: [
        { metricsIndex: 0, key: 'directTimestamp' },
        { metricsIndex: 1, key: 'directHeartRate' },
        { metricsIndex: 2, key: 'directLatitude' },
        { metricsIndex: 3, key: 'directLongitude' },
        { metricsIndex: 4, key: 'directStrideLength' },
        { metricsIndex: 5, key: 'directVerticalOscillation' },
        { metricsIndex: 6, key: 'directRunCadence' },
      ],
      activityDetailMetrics: [
        { metrics: [startMs, 145, 37.7749, -122.4194, 115, 84, 88] },
        { metrics: [startMs + 10_000, 150, 37.7755, -122.419, 118, 86, 90] },
      ],
    },
    startMs
  );
  assert.ok(series);
  assert.equal('latitude' in series, false);
  assert.deepEqual(series.heartRate, [
    [0, 145],
    [10, 150],
  ]);
  assert.deepEqual(series.strideLength, [
    [0, 1.15],
    [10, 1.18],
  ]);
  assert.deepEqual(series.verticalOscillation, [
    [0, 8.4],
    [10, 8.6],
  ]);
  assert.deepEqual(series.cadence, [
    [0, 176],
    [10, 180],
  ]);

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
    weather: { temp: 59, relativeHumidity: 65 }, // 59F = 15C
    timezone: 'America/Chicago',
  });
  assert.ok(built);
  assert.equal(built.workout.id, 'garmin-987654');
  assert.equal(built.workout.temperatureC, 15);
  assert.equal(built.workout.humidityPercent, 65);
  assert.equal(built.workout.effortScore, 7);
  assert.equal(built.workout.stats?.strideLength?.avg, 1.16);
  assert.equal(built.localDate, '2026-10-12');
  assert.equal(built.customName, 'Lakefront Tempo');

  const daily = mergeGarminDailyMetrics({
    dates: ['2026-10-12'],
    summaries: new Map([
      [
        '2026-10-12',
        {
          calendarDate: '2026-10-12',
          restingHeartRate: 48,
          totalSteps: 12450,
          activeKilocalories: 680,
          bodyBatteryHighestValue: 92,
          bodyBatteryLowestValue: 34,
          averageStressLevel: 26,
        },
      ],
    ]),
    sleeps: new Map([
      [
        '2026-10-12',
        {
          dailySleepDTO: {
            calendarDate: '2026-10-12',
            sleepTimeSeconds: 27000, // 450m
            deepSleepSeconds: 5400, // 90m
            lightSleepSeconds: 16200, // 270m
            remSleepSeconds: 5400, // 90m
          },
        },
      ],
    ]),
    hrvRange: { hrvSummaries: [{ calendarDate: '2026-10-12', lastNightAvg: 64 }] },
    vo2Range: [{ calendarDate: '2026-10-12', generic: { vo2MaxPreciseValue: 54.2 } }],
    weightRange: {
      dailyWeightSummaries: [
        { summaryDate: '2026-10-12', latestWeight: { weight: 71500, bodyFat: 13.4 } },
      ],
    },
    readiness: new Map([['2026-10-12', [{ calendarDate: '2026-10-12', score: 82 }]]]),
  });
  assert.equal(daily.length, 1);
  assert.equal(daily[0].restingHeartRate, 48);
  assert.equal(daily[0].hrvSdnnMs, 64);
  assert.equal(daily[0].hrvMethod, 'rmssd');
  assert.equal(daily[0].vo2Max, 54.2);
  assert.equal(daily[0].bodyMassKg, 71.5);
  assert.equal(daily[0].bodyBatteryHigh, 92);
  assert.equal(daily[0].trainingReadinessScore, 82);
  assert.equal(daily[0].sleep?.asleepMinutes, 450);
});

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

  // Seed Garmin tokens & run inbound sync against mocked Garmin API
  const now = new Date('2026-10-12T15:00:00.000Z');
  saveGarminTokens({
    accessToken: 'tok-ok',
    refreshToken: 'ref-ok',
    tokenType: 'Bearer',
    expiresAt: now.getTime() + 3600_000,
    clientId: 'GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2',
    domain: 'garmin.com',
    updatedAt: now.toISOString(),
  });
  saveDataSource('garmin');

  const createdWorkouts: Array<{ id: string; payload: Record<string, unknown> }> = [];
  const scheduled: Array<{ workoutId: string; date: string; scheduleId: string }> = [];
  const deletedWorkouts: string[] = [];
  const unscheduled: string[] = [];
  let nextWorkoutSeq = 100;

  const mockFetch: FetchLike = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.includes('/userprofile-service/socialProfile')) {
      return makeResponse({ displayName: 'garmin_runner', fullName: 'Garmin Runner' });
    }
    if (url.includes('/activitylist-service/activities/search/activities')) {
      if (url.includes('start=0')) {
        return makeResponse([
          {
            activityId: 5001,
            activityName: 'Morning Garmin Run',
            startTimeGMT: '2026-10-12 12:00:00',
            startTimeLocal: '2026-10-12 07:00:00',
            activityType: { typeKey: 'running' },
            distance: 9656,
            duration: 2800,
            movingDuration: 2780,
            elapsedDuration: 2820,
            averageHR: 148,
            maxHR: 165,
            averageSpeed: 3.47,
          },
          {
            activityId: 5002,
            activityName: 'Strength Session',
            startTimeGMT: '2026-10-12 13:00:00',
            startTimeLocal: '2026-10-12 08:00:00',
            activityType: { typeKey: 'strength_training' },
            duration: 1800,
            averageHR: 112,
          },
        ]);
      }
      return makeResponse([]);
    }
    if (url.includes('/activity-service/activity/5001/details')) {
      return makeResponse({ metricDescriptors: [], activityDetailMetrics: [] });
    }
    if (url.includes('/activity-service/activity/5001/splits')) {
      return makeResponse({ lapDTOs: [] });
    }
    if (url.includes('/activity-service/activity/5001/weather')) {
      return makeResponse({ temp: 62, relativeHumidity: 55 });
    }
    if (url.includes('/hrv-service/hrv/daily/')) {
      return makeResponse({ hrvSummaries: [{ calendarDate: '2026-10-12', lastNightAvg: 67 }] });
    }
    if (url.includes('/metrics-service/metrics/maxmet/daily/')) {
      return makeResponse([{ calendarDate: '2026-10-12', generic: { vo2MaxPreciseValue: 55.1 } }]);
    }
    if (url.includes('/weight-service/weight/range/')) {
      return makeResponse({ dailyWeightSummaries: [] });
    }
    if (url.includes('/usersummary-service/usersummary/daily/')) {
      return makeResponse({
        calendarDate: '2026-10-12',
        restingHeartRate: 46,
        bodyBatteryHighestValue: 95,
        bodyBatteryLowestValue: 40,
      });
    }
    if (url.includes('/wellness-service/wellness/dailySleepData/')) {
      return makeResponse({
        dailySleepDTO: { calendarDate: '2026-10-12', sleepTimeSeconds: 28800, deepSleepSeconds: 6000 },
      });
    }
    if (url.includes('/metrics-service/metrics/trainingreadiness/')) {
      return makeResponse([{ calendarDate: '2026-10-12', score: 86 }]);
    }
    if (url.endsWith('/workout-service/workout') && method === 'POST') {
      const id = String(++nextWorkoutSeq);
      createdWorkouts.push({ id, payload: JSON.parse(String(init?.body)) });
      return makeResponse({ workoutId: Number(id) });
    }
    if (url.includes('/workout-service/schedule/') && method === 'POST') {
      const workoutId = url.split('/').pop()!;
      const body = JSON.parse(String(init?.body)) as { date: string };
      const scheduleId = `sched-${workoutId}`;
      scheduled.push({ workoutId, date: body.date, scheduleId });
      return makeResponse({ workoutScheduleId: scheduleId });
    }
    if (url.includes('/workout-service/schedule/') && method === 'DELETE') {
      unscheduled.push(url.split('/').pop()!);
      return makeResponse(null, { status: 204 });
    }
    if (url.includes('/workout-service/workout/') && method === 'DELETE') {
      deletedWorkouts.push(url.split('/').pop()!);
      return makeResponse(null, { status: 204 });
    }
    return makeResponse({}, { status: 404 });
  };

  const client = new GarminClient({ fetchImpl: mockFetch, now: () => now.getTime() });
  const inbound = await syncGarminInbound({ client, now });
  assert.equal(inbound.workoutsUpserted, 2);
  assert.equal(inbound.runsUpserted, 1);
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

  // Outbound workout push: skips completed Monday, pushes & schedules upcoming Tuesday
  const push1 = await syncGarminScheduledWorkouts({ client, now });
  assert.equal(push1.pushed, 1);
  assert.equal(push1.removed, 0);
  assert.equal(createdWorkouts.length, 1);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].date, '2026-10-13');
  assert.equal(listGarminScheduledWorkouts().length, 1);

  // Re-running push without changes is idempotent (skips)
  const push2 = await syncGarminScheduledWorkouts({ client, now });
  assert.equal(push2.pushed, 0);
  assert.equal(push2.updated, 0);
  assert.equal(push2.skipped, 1);

  // Clear pushed workouts (reverse state) removes from Garmin calendar & library
  const cleared = await clearAllPushedGarminWorkouts({ client });
  assert.deepEqual(cleared.errors, []);
  assert.equal(cleared.removed, 1);
  assert.equal(unscheduled.length, 1);
  assert.equal(deletedWorkouts.length, 1);
  assert.equal(listGarminScheduledWorkouts().length, 0);

  // Deleting Garmin data leaves Apple Health untouched!
  deleteAllGarminData();
  assert.equal(getGarminStatus().hasData, false);
  assert.equal(getAppleHealthStatus().workoutsCount, 1);
  assert.equal(getAppleHealthStatus().dailyMetricsCount, 1);
  assert.ok(getGarminTokens()?.accessToken); // Tokens stay until explicitly disconnected
});

// ---------------------------------------------------------------------------
// 4. Repeated syncs, sign-in lifetime and the Garmin calendar
// ---------------------------------------------------------------------------

const NOW = new Date('2026-10-12T15:00:00.000Z');
const daysLater = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

function garminTokens(overrides?: Partial<GarminTokens>): GarminTokens {
  return {
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    tokenType: 'Bearer',
    expiresAt: NOW.getTime() + 365 * 86_400_000,
    clientId: 'GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2',
    domain: 'garmin.com',
    updatedAt: NOW.toISOString(),
    ...overrides,
  };
}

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
  let nextId = 100;
  const garmin = {
    activities,
    requests: [] as string[],
    /** Workouts in the Garmin library, by id, with the dates they are scheduled on. */
    library: new Map<string, { name: string; dates: string[] }>(),
    override: undefined as
      | ((url: string, method: string) => Response | Promise<Response> | undefined)
      | undefined,
    client: undefined as unknown as GarminClient,
  };
  const fetchImpl: FetchLike = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    garmin.requests.push(`${method} ${url}`);
    const overridden = await garmin.override?.(url, method);
    if (overridden) return overridden;
    if (url.includes('/socialProfile')) return makeResponse({ displayName: 'runner' });
    if (url.includes('/search/activities')) {
      return new Response(JSON.stringify(url.includes('start=0&') ? garmin.activities : []));
    }
    const activity = garmin.activities.find((a) => url.includes(`/activity/${a.activityId}/`));
    if (activity && url.includes('/details')) {
      const start = Date.parse(`${String(activity.startTimeGMT).replace(' ', 'T')}Z`);
      return makeResponse({
        metricDescriptors: [
          { metricsIndex: 0, key: 'directTimestamp' },
          { metricsIndex: 1, key: 'directHeartRate' },
        ],
        activityDetailMetrics: [0, 10, 20].map((s) => ({ metrics: [start + s * 1000, 150] })),
      });
    }
    if (activity && url.includes('/weather')) return makeResponse({ temp: 50, relativeHumidity: 40 });
    if (url.includes('/usersummary/daily/')) return makeResponse({ restingHeartRate: 47 });
    if (url.includes('/trainingreadiness/')) return new Response(JSON.stringify([{ score: 80 }]));
    if (url.endsWith('/workout-service/workout') && method === 'POST') {
      const id = String(++nextId);
      const { workoutName } = JSON.parse(String(init?.body)) as { workoutName: string };
      garmin.library.set(id, { name: workoutName, dates: [] });
      return makeResponse({ workoutId: Number(id) });
    }
    if (url.includes('/workout-service/schedule/') && method === 'POST') {
      const id = url.split('/').pop()!;
      const { date } = JSON.parse(String(init?.body)) as { date: string };
      garmin.library.get(id)?.dates.push(date);
      return makeResponse({ workoutScheduleId: `s-${id}` });
    }
    if (url.includes('/workout-service/workout/') && method === 'DELETE') {
      garmin.library.delete(url.split('/').pop()!);
      return makeResponse(null, { status: 204 });
    }
    return makeResponse({}, { status: 404 });
  };
  garmin.client = new GarminClient({ fetchImpl, now: () => NOW.getTime() });
  return garmin;
}

/** Starts from an empty Garmin account that is signed in and the active source. */
function resetGarmin() {
  clearGarminScheduledWorkouts();
  deleteAllGarminData();
  for (const report of listWeeklyReports(-1)) deleteWeeklyReport(report.id);
  saveGarminMeta({ autoPushWorkouts: true });
  saveGarminTokens(garminTokens());
  saveDataSource('garmin');
}

function planReport(
  id: string,
  createdAt: string,
  plan: Array<Partial<PlannedWorkout> & { date: string }>
): WeeklyReportRecord {
  return {
    id,
    createdAt,
    weekStartDate: '2026-10-05',
    weekEndDate: '2026-10-11',
    planStartDate: '2026-10-12',
    planEndDate: '2026-10-18',
    dataSource: 'garmin',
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
      summary: '',
      reviewMarkdown: '',
      highlights: [],
      risksOrWatchouts: [],
      coachNotes: [],
      plan: plan.map((day) => ({
        id: `${id}-${day.date}`,
        dayOfWeek: 'Tuesday',
        title: 'Easy run',
        workoutType: 'easy',
        targetDistanceKm: 8,
        targetDurationMinutes: 45,
        targetPaceDescription: '',
        targetHrZone: '',
        details: '',
        rationale: '',
        ...day,
      })),
    },
  };
}

test('a later Garmin sync keeps run detail and daily metrics it does not fetch again', async () => {
  resetGarmin();
  const garmin = fakeGarmin([garminRun(1, '2026-10-12')]);
  await syncGarminInbound({ client: garmin.client, now: NOW });
  const [first] = listHealthWorkouts({ source: 'garmin' });
  assert.equal(first.series?.heartRate?.length, 3);

  // Nine days on, the run is too old to fetch again, readiness is out of range and summaries fail.
  garmin.requests.length = 0;
  garmin.override = (url) =>
    url.includes('/usersummary/') ? makeResponse('down', { status: 500 }) : undefined;
  await syncGarminInbound({ client: garmin.client, now: daysLater(9) });
  assert.ok(!garmin.requests.some((r) => r.includes('/details')));

  const [later] = listHealthWorkouts({ source: 'garmin' });
  assert.equal(later.series?.heartRate?.length, 3);
  assert.equal(later.temperatureC, 10);
  const day = listHealthDailyMetrics({ source: 'garmin' }).find((d) => d.date === '2026-10-12');
  assert.equal(day?.restingHeartRate, 47);
  assert.equal(day?.trainingReadinessScore, 80);
});

test('a rate-limited first Garmin sync keeps what it has and finishes on the next one', async () => {
  resetGarmin();
  const garmin = fakeGarmin([garminRun(2, '2026-10-12'), garminRun(1, '2026-09-01')]);
  garmin.override = (url) =>
    url.includes('/activity/1/') ? makeResponse('slow down', { status: 429 }) : undefined;
  await syncGarminInbound({ client: garmin.client, now: NOW });
  assert.equal(listHealthWorkouts({ source: 'garmin' }).length, 2);
  assert.match(getGarminStatus().lastSyncError ?? '', /rate-limited/);
  assert.ok(!garmin.requests.some((r) => r.includes('/usersummary/')), 'stops asking once limited');

  // The September run is older than a routine sync looks, so the first sync has to be resumed.
  garmin.override = undefined;
  await syncGarminInbound({ client: garmin.client, now: NOW });
  assert.ok(listHealthWorkouts({ source: 'garmin' }).every((w) => w.series?.heartRate?.length));
  assert.equal(getGarminStatus().lastSyncError, undefined);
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

test('Garmin token refresh is shared, survives outages and never outlives a sign-out', async () => {
  const refreshed = { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 };
  const setup = (tokenResponse: () => Response | Promise<Response>) => {
    const store = makeMemoryTokenStore(garminTokens());
    const refreshTokensSent: string[] = [];
    const fetchImpl: FetchLike = async (input, init) => {
      if (String(input).includes('/oauth/token')) {
        refreshTokensSent.push(new URLSearchParams(String(init?.body)).get('refresh_token') ?? '');
        return tokenResponse();
      }
      const auth = new Headers(init?.headers).get('authorization');
      if (auth !== 'Bearer access-1') return makeResponse({ displayName: 'runner' });
      // The slow request learns its token was rejected only after the other one renewed it.
      if (String(input).includes('/user-settings')) await new Promise((r) => setTimeout(r, 20));
      return makeResponse('expired', { status: 401 });
    };
    const client = () => new GarminClient({ fetchImpl, tokenStore: store, now: () => NOW.getTime() });
    return { store, refreshTokensSent, client };
  };

  // A sync and a calendar push each make their own client; Garmin accepts a refresh token once.
  const shared = setup(() => makeResponse(refreshed));
  await Promise.all([
    shared.client().getSocialProfile(),
    shared.client().getSocialProfile(),
    shared.client().getUserSettings(),
  ]);
  assert.deepEqual(shared.refreshTokensSent, ['refresh-1']);
  assert.equal(shared.store.getTokens()?.refreshToken, 'refresh-2');

  const outage = setup(() => makeResponse('bad gateway', { status: 502 }));
  await assert.rejects(
    () => outage.client().getSocialProfile(),
    (err: unknown) => !(err instanceof GarminAuthError)
  );
  assert.equal(outage.store.getTokens()?.refreshToken, 'refresh-1');

  // A refused refresh token is dead: signing out brings back the sign-in form.
  const revoked = setup(() => makeResponse({ error: 'invalid_grant' }, { status: 400 }));
  await assert.rejects(() => revoked.client().getSocialProfile(), GarminAuthError);
  assert.equal(revoked.store.getTokens(), null);

  const signedOut = setup(() => {
    signedOut.store.saveTokens(null);
    return makeResponse(refreshed);
  });
  await assert.rejects(() => signedOut.client().getSocialProfile(), GarminAuthError);
  assert.equal(signedOut.store.getTokens(), null);
});

test('the Garmin calendar follows the current plan without duplicates or leftovers', async () => {
  resetGarmin();
  const garmin = fakeGarmin();
  const push = () => syncGarminScheduledWorkouts({ client: garmin.client, now: NOW });
  const scheduled = () => [...garmin.library.values()].map((w) => `${w.name} ${w.dates.join()}`);

  saveWeeklyReport(
    planReport('old', '2026-10-11T20:00:00.000Z', [
      { date: '2026-10-13', title: 'Old Tuesday' },
      { date: '2026-10-14', title: 'Old Wednesday' },
    ])
  );
  // The newer plan rests on Tuesday, so the older plan's run there is off.
  saveWeeklyReport(
    planReport('new', '2026-10-11T21:00:00.000Z', [
      { date: '2026-10-13', title: 'Rest', workoutType: 'rest' },
      { date: '2026-10-14', title: 'New Wednesday' },
    ])
  );

  // Created but not scheduled: it must not stay behind in the Garmin library.
  garmin.override = (url) =>
    url.includes('/schedule/') ? makeResponse('down', { status: 500 }) : undefined;
  assert.equal((await push()).errors.length, 1);
  assert.equal(garmin.library.size, 0);

  garmin.override = undefined;
  await push();
  assert.deepEqual(scheduled(), ['New Wednesday 2026-10-14']);

  // Deleting synced data keeps track of what is on the calendar.
  deleteGarminLocalData();
  await push();
  assert.deepEqual(scheduled(), ['New Wednesday 2026-10-14']);

  // A plan that changes while a push is running gets a push of its own.
  let changed = false;
  saveWeeklyReport(
    planReport('newer', '2026-10-11T22:00:00.000Z', [{ date: '2026-10-14', title: 'Draft' }])
  );
  let followUp: Promise<unknown> | undefined;
  garmin.override = (url, method) => {
    if (!changed && method === 'POST' && url.includes('/schedule/')) {
      changed = true;
      saveWeeklyReport(
        planReport('newer', '2026-10-11T22:00:00.000Z', [{ date: '2026-10-14', title: 'Final' }])
      );
      followUp = push();
    }
    return undefined;
  };
  await push();
  await followUp;
  assert.deepEqual(scheduled(), ['Final 2026-10-14']);

  // Removing pushed workouts also stops automatic pushes, or the next sync would put them back.
  await clearAllPushedGarminWorkouts({ client: garmin.client });
  await push();
  assert.deepEqual(scheduled(), []);
  assert.equal(getGarminStatus().autoPushWorkouts, false);
});
