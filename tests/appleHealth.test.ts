import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import type {
  AthleteProfile,
  HealthDailyMetrics,
  HealthSeries,
  HealthWorkoutUpload,
  RunCorrection,
  SyncedRun,
  WeeklyReportRecord,
} from '../shared/types.js';
import { parseWorkoutTemplate } from '../shared/workoutTemplates.js';
import { matchHealthStrengthWorkoutsToPlan, matchSyncedRunsToPlan } from '../shared/workoutUtils.js';
import { historySourcesFor, reportsForCoach, runSourceForRecord, sharesHistory } from '../shared/dataSources.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-apple-health-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');
db.saveCoachEnabled(true);
const scheduler = await import('../server/services/scheduler.js');
const { runCoachChatTurn } = await import('../server/services/coachChat.js');
const health = await import('../server/services/appleHealth.js');
const analytics = await import('../server/services/healthAnalytics.js');
const { createChatWorkspace, createWeeklyReviewWorkspace } = await import(
  '../server/services/coachWorkspace.js'
);
const { amendWeeklyReviewReport, detectPreviousWeekDataChanges } = await import(
  '../server/services/reviewEngine.js'
);
const { syncMatchedRunsToReports } = await import('../server/services/runSync.js');
const { processDeltaSync } = await import('../server/services/sync.js');
const { applyTrainingSettings } = await import('../server/trainingRoutes.js');

after(() => {
  scheduler.stopWeeklyScheduler();
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const athlete: AthleteProfile = {
  name: 'Matt',
  goalEvent: 'Half Marathon',
  runDaysPerWeek: 5,
  preferredLongRunDay: 'Sunday',
  units: 'mi',
  injuriesOrConstraints: '',
  coachingPhilosophy: '80/20',
  strengthDaysPerWeek: 0,
  strengthEquipment: '',
  strengthNotes: '',
};

/** A steady run whose heart rate drifts up by `driftBpm` over the run (cardiac drift). */
function syntheticRun(
  id: string,
  startIso: string,
  minutes: number,
  options: { speed?: number; hrStart?: number; driftBpm?: number; laps?: number } = {}
): HealthWorkoutUpload {
  const speed = options.speed ?? 3;
  const hrStart = options.hrStart ?? 140;
  const drift = options.driftBpm ?? 10;
  const seconds = minutes * 60;
  const hr: HealthSeries = [];
  const distance: HealthSeries = [];
  const altitude: HealthSeries = [];
  const power: HealthSeries = [];
  for (let t = 0; t <= seconds; t += 5) {
    hr.push([t, hrStart + (drift * t) / seconds]);
    distance.push([t, speed * t]);
    altitude.push([t, 200 + 10 * Math.sin(t / 300)]);
    power.push([t, 250]);
  }
  const startMs = Date.parse(startIso);
  const laps = options.laps ?? 0;
  const events = Array.from({ length: laps }, (_, i) => ({
    type: 'segment',
    start: new Date(startMs + (i * seconds * 1000) / laps).toISOString(),
    end: new Date(startMs + ((i + 1) * seconds * 1000) / laps).toISOString(),
  }));
  return {
    id,
    activityType: 'running',
    startDate: startIso,
    endDate: new Date(startMs + seconds * 1000).toISOString(),
    timeZone: 'America/Chicago',
    durationSeconds: seconds,
    distanceMeters: speed * seconds,
    activeEnergyKcal: 600,
    effortScore: 6,
    temperatureC: 12,
    stats: {
      heartRate: { avg: hrStart + drift / 2, max: hrStart + drift, min: hrStart },
      stepCount: { sum: 170 * minutes },
      strideLength: { avg: 1.05 },
      groundContactTime: { avg: 250 },
      verticalOscillation: { avg: 8.5 },
    },
    ...(events.length ? { events } : {}),
    series: { heartRate: hr, distance, altitude, power },
  };
}

function dailyRange(endIso: string, days: number, last: Partial<HealthDailyMetrics> = {}): HealthDailyMetrics[] {
  const out: HealthDailyMetrics[] = [];
  const end = new Date(`${endIso}T12:00:00Z`);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(end);
    d.setUTCDate(d.getUTCDate() - i);
    const date = d.toISOString().slice(0, 10);
    out.push({
      date,
      restingHeartRate: 50 + (i % 3) - 1,
      hrvSdnnMs: 60 + (i % 5) - 2,
      respiratoryRate: 14,
      vo2Max: 52,
      steps: 9000,
      sleep: { asleepMinutes: 450 + (i % 4) * 5, deepMinutes: 60, remMinutes: 100, coreMinutes: 290 },
      ...(i === 0 ? last : {}),
    });
  }
  return out;
}

describe('data source history', () => {
  it('keeps demo history apart from Apple Health and Garmin', () => {
    assert.deepEqual(historySourcesFor('apple_health'), ['apple_health', 'garmin']);
    assert.deepEqual(historySourcesFor('garmin'), ['apple_health', 'garmin']);
    assert.deepEqual(historySourcesFor('demo'), ['demo']);
    assert.ok(sharesHistory('apple_health', 'garmin'));
    assert.ok(!sharesHistory('demo', 'apple_health'));
    assert.ok(!sharesHistory('demo', 'garmin'));
    assert.equal(runSourceForRecord('apple_health', 'apple_health'), 'apple_health');
    assert.equal(runSourceForRecord('apple_health', 'garmin'), 'garmin');
    assert.equal(runSourceForRecord('demo', 'apple_health'), 'demo');
  });
});

describe('Apple Health upload validation', () => {
  it('drops malformed workouts, series points and metrics', () => {
    const parsed = health.parseAppleHealthSyncRequest({
      workouts: [
        { id: 'ok', activityType: 'running', startDate: '2026-12-01T12:00:00Z', endDate: '2026-12-01T12:30:00Z', durationSeconds: 1800, series: { heartRate: [[0, 120], ['x', 1], [10, 999], [5, 125]] } },
        { id: 'bad-dates', activityType: 'running', startDate: 'nope', endDate: '2026-12-01T12:30:00Z' },
        { id: 'backwards', activityType: 'running', startDate: '2026-12-01T13:00:00Z', endDate: '2026-12-01T12:00:00Z' },
      ],
      dailyMetrics: [{ date: '2026-12-01', restingHeartRate: 48, hrvSdnnMs: -5 }, { date: '12/01/2026', steps: 1 }],
      characteristics: { dateOfBirth: '1990-05-01', biologicalSex: 'robot' },
    });
    assert.equal(parsed.workouts.length, 1);
    assert.equal(parsed.rejectedWorkouts, 2);
    assert.deepEqual(parsed.workouts[0].series?.heartRate, [[0, 120], [5, 125]]);
    assert.deepEqual(parsed.dailyMetrics, [{ date: '2026-12-01', restingHeartRate: 48 }]);
    assert.deepEqual(parsed.characteristics, { dateOfBirth: '1990-05-01' });
    assert.equal(parsed.final, true);
  });

  it('caps batch sizes', () => {
    assert.throws(
      () => health.parseAppleHealthSyncRequest({ workouts: Array.from({ length: health.MAX_WORKOUTS_PER_SYNC + 1 }, () => ({})) }),
      health.AppleHealthValidationError
    );
  });
});

describe('Apple Health analytics', () => {
  const profile = analytics.estimateHeartRateProfile({
    workouts: [],
    daily: dailyRange('2026-12-10', 30),
    characteristics: { dateOfBirth: '1990-01-01' },
    todayIso: '2026-12-10',
  });

  it('estimates max and resting heart rate and zone bounds', () => {
    assert.equal(profile.maxHrSource, 'age');
    assert.equal(profile.maxHr, Math.round(208 - 0.7 * 36));
    assert.equal(profile.restingHr, 50);
    assert.equal(profile.zones.length, 5);
    assert.ok(profile.zones.every((z, i) => i === 0 || z.minBpm === profile.zones[i - 1].maxBpm));
  });

  it('goes by the maximum heart rate in the profile and the zones in Apple Health before its own estimates', () => {
    const own = analytics.estimateHeartRateProfile({
      workouts: [syntheticRun('r0', '2026-12-08T12:00:00Z', 20, { hrStart: 190 })],
      daily: dailyRange('2026-12-10', 30),
      characteristics: { dateOfBirth: '1990-01-01', heartRateZoneStarts: [130, 145, 160, 178] },
      athleteMaxHr: 180,
      todayIso: '2026-12-10',
    });
    assert.deepEqual([own.maxHr, own.maxHrSource], [180, 'athlete']);
    assert.deepEqual(
      own.zones.map((z) => [z.minBpm, z.maxBpm]),
      [[115, 130], [130, 145], [145, 160], [160, 178], [178, 183]]
    );
  });

  it('separates overlapping kilometer and mile segments into tagged series', () => {
    // 3 m/s for 20 min = 3.6 km: km segments end every 333.3 s, mile segments every 536.4 s.
    const run = syntheticRun('seg', '2026-12-08T12:00:00Z', 20);
    const startMs = Date.parse(run.startDate);
    const at = (s: number) => new Date(startMs + s * 1000).toISOString();
    const series = (every: number) => {
      const bounds = [];
      for (let t = 0; t < 1200; t += every) bounds.push([t, Math.min(t + every, 1200)]);
      return bounds.map(([from, to]) => ({ type: 'segment', start: at(from), end: at(to) }));
    };
    run.events = [...series(1000 / 3), ...series(1609.344 / 3)].toSorted((a, b) => a.start.localeCompare(b.start));
    const laps = analytics.analyzeHealthWorkout(run, profile).laps ?? [];
    const km = laps.filter((l) => l.unit === 'km');
    const mi = laps.filter((l) => l.unit === 'mi');
    assert.equal(km.length, 4);
    assert.equal(mi.length, 3);
    assert.equal(km.length + mi.length, laps.length);
    assert.deepEqual(km.map((l) => l.index), [1, 2, 3, 4]);
    assert.deepEqual(mi.map((l) => l.index), [1, 2, 3]);
    assert.ok(Math.abs((km[0].distanceMeters ?? 0) - 1000) < 5);
    assert.ok(Math.abs((mi[0].distanceMeters ?? 0) - 1609.3) < 5);
  });

  it('leaves a single segment series untagged', () => {
    const laps = analytics.analyzeHealthWorkout(syntheticRun('one', '2026-12-08T12:00:00Z', 60, { laps: 3 }), profile).laps ?? [];
    assert.equal(laps.length, 3);
    assert.ok(laps.every((l) => l.unit === undefined));
  });

  it('computes zones, splits, laps, decoupling and load for a run', () => {
    const run = syntheticRun('r1', '2026-12-08T12:00:00Z', 60, { laps: 3 });
    const a = analytics.analyzeHealthWorkout(run, profile);
    assert.equal(a.splits?.length, 11); // 10.8 km
    assert.ok(Math.abs((a.splits?.[0].averageSpeedMps ?? 0) - 3) < 0.01);
    assert.equal(a.mileSplits?.length, 7); // 6.71 mi
    assert.ok(Math.abs((a.mileSplits?.[0].distanceMeters ?? 0) - 1609.3) < 0.1);
    assert.ok(Math.abs((a.mileSplits?.[0].elapsedSeconds ?? 0) - 536) < 2);
    // Altitude is 200 + 10·sin(t/300): every split and segment climbs a little, never more than the 20 m range.
    for (const row of [...(a.splits ?? []), ...(a.mileSplits ?? []), ...(a.laps ?? [])]) {
      const gain = row.elevationGainMeters;
      assert.ok(gain !== undefined && gain >= 0 && gain <= 20.5, `gain ${gain}`);
    }
    const climbed = (a.laps ?? []).reduce((sum, l) => sum + (l.elevationGainMeters ?? 0), 0);
    assert.ok(climbed > 0 && Math.abs(climbed - (a.elevationGainMeters ?? 0)) < 10);
    assert.equal(a.laps?.length, 3);
    assert.equal(a.laps?.[0].kind, 'segment');
    assert.ok(Math.abs((a.laps?.[0].durationSeconds ?? 0) - 1200) < 1);
    assert.ok((a.aerobicDecouplingPct ?? 0) > 2 && (a.aerobicDecouplingPct ?? 0) < 6);
    const zoneTotal = (a.hrZoneSeconds ?? []).reduce((x, y) => x + y, 0);
    assert.ok(Math.abs(zoneTotal - 3600) < 10);
    assert.ok((a.trimp ?? 0) > 50);
    assert.equal(a.averagePowerWatts, 250);
    assert.ok(Math.abs((a.averageCadenceSpm ?? 0) - 170) < 0.5);
    assert.ok((a.elevationGainMeters ?? 0) > 0);
  });

  it('excludes paused time from splits', () => {
    const run = syntheticRun('r2', '2026-12-08T12:00:00Z', 20);
    const start = Date.parse(run.startDate);
    run.events = [
      { type: 'pause', start: new Date(start + 60_000).toISOString() },
      { type: 'resume', start: new Date(start + 120_000).toISOString() },
    ];
    // Distance stands still while paused.
    run.series!.distance = run.series!.distance!.map(([t, d]) => [t, t < 60 ? d : t < 120 ? 180 : d - 180]);
    const a = analytics.analyzeHealthWorkout(run, profile);
    assert.ok(Math.abs((a.splits?.[0].averageSpeedMps ?? 0) - 3) < 0.05);
  });

  it('flags recovery against personal baselines', () => {
    const daily = analytics.computeDailyRecovery(
      dailyRange('2026-12-10', 30, { hrvSdnnMs: 38, restingHeartRate: 58, sleep: { asleepMinutes: 300 } })
    );
    const last = daily[daily.length - 1];
    assert.deepEqual(last.flags, ['hrv_low', 'resting_hr_high', 'short_sleep']);
    assert.equal(last.readiness, 'low');
    assert.equal(daily[daily.length - 2].readiness, 'good');
  });

  it('tracks fitness, fatigue and the acute:chronic ratio', () => {
    const loads = new Map<string, number>();
    for (let i = 0; i < 42; i++) {
      const d = new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10);
      loads.set(d, i >= 35 ? 150 : 60);
    }
    const series = analytics.computeTrainingLoad(loads, '2026-10-01', '2026-11-11');
    const last = series[series.length - 1];
    assert.ok(last.atl > last.ctl);
    assert.ok((last.acwr ?? 0) > 1.5);
  });
});

describe('Apple Health ingest', () => {
  it('stores workouts, projects runs and reports status', () => {
    const run = syntheticRun('HK-RUN-1', '2026-12-08T12:00:00Z', 45, { laps: 2 });
    const ride: HealthWorkoutUpload = {
      id: 'HK-RIDE-1',
      activityType: 'cycling',
      startDate: '2026-12-09T23:00:00Z',
      endDate: '2026-12-10T00:00:00Z',
      durationSeconds: 3600,
      stats: { heartRate: { avg: 125, max: 140 } },
    };
    const result = health.ingestAppleHealthSync(
      health.parseAppleHealthSyncRequest({
        workouts: [run, ride],
        dailyMetrics: dailyRange('2026-12-10', 30),
        device: { name: 'Matt’s iPhone', model: 'iPhone' },
      })
    );
    assert.deepEqual(result.upserted, { workouts: 2, runs: 1, days: 30 });

    const runs = db.listSyncedRuns({ source: 'apple_health' });
    assert.equal(runs.length, 1);
    const projected = runs[0];
    assert.equal(projected.id, 'HK-RUN-1');
    assert.equal(projected.name, 'Morning Run'); // 6:00 in Chicago
    assert.equal(projected.startDateLocal, '2026-12-08T06:00:00Z');
    assert.equal(projected.averageCadence, 85);
    assert.equal(projected.perceivedExertion, 6);
    assert.equal(projected.health?.laps?.length, 2);
    assert.ok(projected.health?.hrZoneSeconds);
    assert.ok((projected.splits?.length ?? 0) >= 8);

    const status = db.getAppleHealthStatus();
    assert.equal(status.workoutsCount, 2);
    assert.equal(status.runsCount, 1);
    assert.equal(status.dailyMetricsCount, 30);
    assert.equal(status.enabled, false);
    assert.equal(status.deviceLabel, 'Matt’s iPhone · iPhone');

    health.ingestAppleHealthSync(health.parseAppleHealthSyncRequest({ deletedWorkoutIds: ['HK-RUN-1'] }));
    assert.equal(db.listSyncedRuns({ source: 'apple_health' }).length, 0);
    assert.equal(db.getAppleHealthStatus().workoutsCount, 1);
    health.ingestAppleHealthSync(health.parseAppleHealthSyncRequest({ workouts: [run] }));
  });

  it('works out runs again for the zones in Apple Health and the maximum heart rate in the profile', () => {
    const upload = (request: Record<string, unknown>) =>
      health.ingestAppleHealthSync(health.parseAppleHealthSyncRequest({ final: true, ...request }));
    const read = () => {
      const run = db.listSyncedRuns({ source: 'apple_health' }).find((r) => r.id === 'HK-ZONES')?.health;
      return { zones: run?.hrZoneSeconds, trimp: run?.trimp };
    };
    // 140 to 150 bpm over an hour.
    upload({ workouts: [syntheticRun('HK-ZONES', '2026-12-07T12:00:00Z', 60)], characteristics: { dateOfBirth: '1990-01-01' } });
    const estimated = read();

    upload({ characteristics: { dateOfBirth: '1990-01-01', heartRateZoneStarts: [120, 135, 145, 160] } });
    const [, , z3 = 0, z4 = 0] = read().zones ?? [];
    assert.ok(Math.abs(z3 - 1800) < 10 && Math.abs(z4 - 1800) < 10, `${z3}/${z4}`);
    // The load goes by the maximum and resting heart rate, not by the zones.
    assert.equal(read().trimp, estimated.trimp);
    const withZones = read();

    const setMax = (maxHeartRate: number | null) =>
      applyTrainingSettings({ athlete: { maxHeartRate } }, { newId: () => 'id' });
    setMax(210);
    assert.deepEqual(read().zones, withZones.zones);
    assert.ok((read().trimp ?? 0) < (estimated.trimp ?? 0));
    setMax(999);
    assert.equal(db.getAthleteProfile().maxHeartRate, 210);

    // A phone that couldn't read the zones leaves them out. One without any sends an empty list.
    upload({ characteristics: { dateOfBirth: '1990-01-01' } });
    assert.deepEqual(read().zones, withZones.zones);
    upload({ characteristics: { dateOfBirth: '1990-01-01', heartRateZoneStarts: [] } });
    assert.notDeepEqual(read().zones, withZones.zones);

    // Cleared on a phone that syncs with the server.
    processDeltaSync({
      cursor: 1,
      changes: {
        settings: { athlete: { value: { ...db.getAthleteProfile(), maxHeartRate: null }, updatedAt: '2099-01-01T00:00:00.000Z' } },
      },
    });
    assert.deepEqual(read(), estimated);
    upload({ deletedWorkoutIds: ['HK-ZONES'] });
  });

  it('tags a run with the shoe picked on the watch, without undoing later changes', () => {
    const [peg, speed] = ['Pegasus', 'Speed'].map((name) => db.saveShoe({ name }));
    const id = 'HK-SHOE-RUN';
    const upload = (shoeId?: string) =>
      health.ingestAppleHealthSync(
        health.parseAppleHealthSyncRequest({
          workouts: [{ ...syntheticRun(id, '2026-11-02T12:00:00Z', 30), ...(shoeId ? { shoeId } : {}) }],
        })
      );
    const worn = () => db.listSyncedRuns({ source: 'apple_health' }).find((run) => run.id === id)?.shoeId;

    upload('deleted-shoe');
    assert.equal(worn(), undefined);
    // Also when an older server stored the run without its shoe.
    upload();
    upload(peg.id);
    assert.equal(worn(), peg.id);

    db.setRunShoe(id, speed.id);
    upload(peg.id);
    assert.equal(worn(), speed.id);
    db.setRunShoe(id, null);
    upload(peg.id);
    assert.equal(worn(), undefined);

    health.ingestAppleHealthSync(health.parseAppleHealthSyncRequest({ deletedWorkoutIds: [id] }));
    for (const shoe of [peg, speed]) db.deleteShoe(shoe.id);
  });

  it('keeps workouts started by themselves off the plan, with their steps', () => {
    const intervals = {
      title: '3 × 800 m',
      workoutType: 'intervals',
      structure: {
        blocks: [{ repeat: 3, steps: [{ purpose: 'work', distanceMeters: 800 }, { purpose: 'recovery', durationSeconds: 120 }] }],
      },
    };
    const lift: HealthWorkoutUpload = {
      id: 'HK-ADHOC-LIFT',
      activityType: 'functionalStrengthTraining',
      startDate: '2026-11-03T23:00:00Z',
      endDate: '2026-11-03T23:30:00Z',
      timeZone: 'America/Chicago',
      durationSeconds: 1800,
    };
    const ids = ['HK-ADHOC-RUN', 'HK-ADHOC-BAD', lift.id];
    const parsed = health.parseAppleHealthSyncRequest({
      workouts: [
        { ...syntheticRun(ids[0], '2026-11-03T12:00:00Z', 30), adHocWorkout: { ...intervals, course: { start: [1, 2] } } },
        // One this server can't read is an ordinary run.
        { ...syntheticRun(ids[1], '2026-11-04T12:00:00Z', 30), adHocWorkout: { title: 'Swim', workoutType: 'swim' } },
        { ...lift, adHocWorkout: { title: 'Core Circuit', workoutType: 'strength' } },
      ],
    });
    health.ingestAppleHealthSync(parsed);
    const runs = db.listSyncedRuns({ source: 'apple_health' });
    const [adHoc, ordinary] = ids.map((id) => runs.find((run) => run.id === id));
    assert.equal(adHoc?.name, '3 × 800 m');
    assert.deepEqual(adHoc?.adHocWorkout, intervals);
    assert.ok(ordinary && !ordinary.adHocWorkout);

    const day = (id: string, date: string, workoutType: 'easy' | 'strength') => ({
      id, date, workoutType, dayOfWeek: '', title: id, targetDistanceKm: 5, targetDurationMinutes: 30,
      targetPaceDescription: '', targetHrZone: '', details: '', rationale: '',
    });
    const options = { timezone: 'America/Chicago' };
    const ran = matchSyncedRunsToPlan([day('tue', '2026-11-03', 'easy'), day('wed', '2026-11-04', 'easy')], runs, options);
    assert.deepEqual(ran.plan.map((workout) => Boolean(workout.completed)), [false, true]);
    const lifted = matchHealthStrengthWorkoutsToPlan([day('tue', '2026-11-03', 'strength')], parsed.workouts, options);
    assert.ok(!lifted.plan[0].completed);
    assert.deepEqual(
      health.listAdHocStrength('apple_health').map(({ workoutId, date, title }) => ({ workoutId, date, title })),
      [{ workoutId: lift.id, date: '2026-11-03', title: 'Core Circuit' }]
    );

    health.ingestAppleHealthSync(health.parseAppleHealthSyncRequest({ deletedWorkoutIds: ids }));
  });

  it('refuses workouts a watch could not follow', () => {
    const step = { purpose: 'work', durationSeconds: 60 };
    const error = (workout: object) => {
      const parsed = parseWorkoutTemplate({ title: 'Test', workoutType: 'intervals', ...workout });
      return parsed.ok ? '' : parsed.error;
    };
    const blocks = (repeat: number, ...steps: object[]) => ({ structure: { blocks: [{ repeat, steps }] } });
    assert.equal(error(blocks(6, step)), '');
    assert.match(error(blocks(1e9, step)), /1 to 120/);
    assert.match(error(blocks(100, step, step)), /at most 120 steps/);
    assert.match(error(blocks(1, { ...step, purpose: 'recovery' })), /not a recovery/);
    assert.match(error(blocks(1, { ...step, distanceMeters: 400 })), /not both/);
    assert.match(error({ ...blocks(1, { purpose: 'work', distanceMeters: 400 }), treadmill: true }), /by time/);
    assert.match(error({ workoutType: 'rest' }), /not supported/);
    assert.match(error({ title: ' ' }), /title/);
    assert.equal(parseWorkoutTemplate(null).ok, false);
  });

  it('accepts uploads from one device until another takes over', () => {
    const upload = (body: Record<string, unknown>, sessionId?: string) =>
      health.ingestAppleHealthSync(health.parseAppleHealthSyncRequest(body), sessionId);
    const day = (restingHeartRate: number) => [{ date: '2026-12-10', restingHeartRate }];
    const stored = () => db.listHealthDailyMetrics({ startDate: '2026-12-10' })[0]?.restingHeartRate;
    const signIn = (label: string) => db.consumeAuthLoginCode(db.createAuthLoginCode().code, label)!.session.id;
    const phoneSession = signIn('iPhone');
    const padSession = signIn('iPad');
    const phone = { id: 'PHONE', name: 'iPhone' };
    const pad = { id: 'PAD', name: 'iPad' };
    const refused = (err: unknown) => err instanceof health.AppleHealthOtherDeviceError;

    // An older app sends no ID; its sign-in holds the place, and carries over once it's updated.
    upload({ dailyMetrics: day(50), device: { name: 'iPhone' } }, phoneSession);
    assert.deepEqual(db.getAppleHealthStatus().uploader, { name: 'iPhone' });
    assert.throws(() => upload({ dailyMetrics: day(99) }, padSession), refused);
    upload({ dailyMetrics: day(51), device: phone }, phoneSession);
    assert.deepEqual(db.getAppleHealthStatus().uploader, { id: 'PHONE', name: 'iPhone' });

    // Turning it on isn't enough to replace the phone, and nothing refused is stored.
    assert.throws(() => upload({ enable: true, dailyMetrics: day(99), device: pad }, padSession), refused);
    assert.equal(stored(), 51);

    upload({ takeOver: true, dailyMetrics: day(52), device: pad }, padSession);
    assert.throws(() => upload({ dailyMetrics: day(99), device: phone }, phoneSession), refused);
    assert.equal(stored(), 52);

    // Signing the uploading device out frees its place.
    db.deleteAuthSessionById(padSession);
    assert.equal(db.getAppleHealthStatus().uploader, undefined);
    upload({ dailyMetrics: day(53), device: phone }, phoneSession);
    assert.equal(stored(), 53);
    db.saveAppleHealthUploader(null);
    db.deleteAuthSessionById(phoneSession);
  });

  it('does not auto-amend a review whose Strava runs were deleted', () => {
    const report: WeeklyReportRecord = {
      id: 'former-strava-report',
      createdAt: '2026-12-06T19:00:00Z',
      weekStartDate: '2026-11-30',
      weekEndDate: '2026-12-06',
      planStartDate: '2026-12-07',
      planEndDate: '2026-12-13',
      dataSource: 'apple_health',
      generatorMode: 'antigravity_cli',
      modelUsed: 'test',
      triggerType: 'manual',
      runsCount: 1,
      totalDistanceKm: 5.4,
      totalMovingSeconds: 1800,
      totalElevationMeters: 0,
      avgHeartrate: null,
      // removeStravaData emptied the snapshot; the Apple Health copy of the run is not new.
      runsSnapshot: [],
      analysis: { reviewMarkdown: 'ok', plan: [] },
    };
    const healthRun = analytics.healthWorkoutToRun(
      syntheticRun('HK-SAME', '2026-12-02T12:00:00Z', 30),
      health.getHeartRateProfile('2026-12-10'),
      'America/Chicago'
    );
    const detection = detectPreviousWeekDataChanges({
      report,
      rawRecentRuns: [healthRun],
      runCorrections: [],
      timezone: 'America/Chicago',
    });
    assert.equal(detection.hasChanges, false);
  });

  it('does not auto-amend for a renamed run, but does when its training data also changed', () => {
    const run: SyncedRun = {
      id: '123',
      name: 'Morning Run',
      sportType: 'Run',
      startDate: '2026-12-02T12:00:00.000Z',
      distanceMeters: 5400,
      movingTimeSeconds: 1800,
      elapsedTimeSeconds: 1800,
      totalElevationGainMeters: 0,
      averageSpeedMps: 3,
      source: 'apple_health',
    };
    const report: WeeklyReportRecord = {
      id: 'renamed-run-report',
      createdAt: '2026-12-06T19:00:00Z',
      weekStartDate: '2026-11-30',
      weekEndDate: '2026-12-06',
      planStartDate: '2026-12-07',
      planEndDate: '2026-12-13',
      dataSource: 'apple_health',
      generatorMode: 'antigravity_cli',
      modelUsed: 'test',
      triggerType: 'manual',
      runsCount: 1,
      totalDistanceKm: 5.4,
      totalMovingSeconds: 1800,
      totalElevationMeters: 0,
      avgHeartrate: null,
      runsSnapshot: [run],
      analysis: { reviewMarkdown: 'ok', plan: [] },
    };
    const detect = (recent: SyncedRun, runCorrections: RunCorrection[] = []) =>
      detectPreviousWeekDataChanges({
        report,
        rawRecentRuns: [recent],
        runCorrections,
        timezone: 'America/Chicago',
      });
    const correction = (overrides: RunCorrection['overrides']): RunCorrection => ({
      runId: run.id,
      reason: 'Fix the run',
      overrides,
      source: 'coach_chat',
      createdAt: '2026-12-07T12:00:00Z',
      updatedAt: '2026-12-07T12:00:00Z',
    });

    assert.equal(detect({ ...run, name: 'River loop' }).hasChanges, false);
    assert.equal(detect(run, [correction({ name: 'River loop' })]).hasChanges, false);

    const longer = detect({ ...run, distanceMeters: 6000 });
    const longerAndRenamed = detect({ ...run, name: 'River loop', distanceMeters: 6000 });
    assert.equal(longerAndRenamed.hasChanges, true);
    assert.equal(longerAndRenamed.fingerprint, longer.fingerprint);
    assert.equal(
      detect(run, [correction({ name: 'River loop', distanceMeters: 6000 })]).hasChanges,
      true
    );
  });
});

describe('Apple Health lifecycle', () => {
  const workout = syntheticRun('HK-1', '2026-12-02T12:00:00Z', 30);
  const sync = (body: unknown) => health.ingestAppleHealthSync(health.parseAppleHealthSyncRequest(body));
  function report(run: SyncedRun): WeeklyReportRecord {
    return {
      id: 'plan', createdAt: '2026-12-06T19:00:00Z', weekStartDate: '2026-11-30',
      weekEndDate: '2026-12-06', planStartDate: '2026-12-07', planEndDate: '2026-12-13',
      dataSource: run.source, generatorMode: 'demo_fallback', modelUsed: 'test', triggerType: 'manual',
      runsCount: 1, totalDistanceKm: 5.4, totalMovingSeconds: 1800, totalElevationMeters: 0,
      avgHeartrate: null, runsSnapshot: [run],
      analysis: { reviewMarkdown: 'Keep this review.', plan: [{
        id: 'easy', date: '2026-12-07', dayOfWeek: 'Monday', title: 'Easy', workoutType: 'easy',
        targetDurationMinutes: 30, targetDistanceKm: 5, targetPaceDescription: 'Easy',
        targetHrZone: '', details: '', rationale: '',
      }] },
    };
  }

  beforeEach(() => {
    db.deleteAllUserData();
    db.saveDataSource('demo');
  });

  it('rejects empty activation but accepts history uploaded in earlier batches', () => {
    assert.throws(() => sync({ enable: true, workouts: [{}], device: { name: 'Phone' } }),
      health.AppleHealthValidationError);
    assert.equal(db.getDataSource(), 'demo');
    assert.deepEqual(db.getAppleHealthMeta(), {});
    sync({ workouts: [workout], final: false });
    assert.doesNotThrow(() => sync({ enable: true }));
  });

  it('does not restore deleted health data when editing a preserved plan', () => {
    sync({ workouts: [workout], dailyMetrics: dailyRange('2026-12-02', 2),
      device: { name: 'Phone' }, characteristics: { dateOfBirth: '1990-01-01' } });
    const run = db.listSyncedRuns({ source: 'apple_health' })[0];
    db.saveWeeklyReport(report(run));
    db.upsertSyncedRuns([{ ...run, id: '123', source: 'demo' }]);
    assert.deepEqual(db.deleteAllAppleHealthData(), { workouts: 1, dailyMetrics: 2, runs: 1 });
    assert.deepEqual(db.getAppleHealthMeta(), {});
    const edited = db.updateWorkoutCompletion('plan', 'easy', { athleteNotes: 'Edited' });
    assert.equal(edited?.analysis.reviewMarkdown, 'Keep this review.');
    assert.deepEqual(edited?.runsSnapshot, []);
    assert.deepEqual(db.listSyncedRuns({ source: 'apple_health' }), []);
    assert.equal(db.listSyncedRuns({ source: 'demo' }).length, 1);
  });

  it('clears a deleted workout match on a plan even with no remaining runs', () => {
    const monday = syntheticRun('HK-MON', '2026-12-07T12:00:00Z', 30);
    sync({ workouts: [monday] });
    const run = db.listSyncedRuns({ source: 'apple_health' })[0];
    db.saveWeeklyReport({ ...report(run), runsSnapshot: [] });
    const [matched] = syncMatchedRunsToReports({ dataSource: 'apple_health', runs: [run] });
    assert.equal(matched.analysis.plan[0].matchedRun?.runId, monday.id);
    const result = sync({ deletedWorkoutIds: [monday.id] });
    assert.equal(result.updatedReports[0].analysis.plan[0].completed, false);
    assert.equal(db.getWeeklyReportById('plan')?.analysis.plan[0].matchedRun, undefined);
    assert.deepEqual(db.listSyncedRuns({ source: 'apple_health' }), []);
  });

  it('drops the run projection if a workout becomes a walk', () => {
    sync({ workouts: [workout] });
    sync({ workouts: [{ ...workout, activityType: 'walking' }] });
    assert.equal(db.getAppleHealthStatus().workoutsCount, 1);
    assert.equal(db.getAppleHealthStatus().runsCount, 0);
    assert.deepEqual(db.listSyncedRuns({ source: 'apple_health' }), []);
  });

  it('keeps demo plans out of chat', async (t) => {
    db.saveDataSource('apple_health');
    db.saveAiProvider('antigravity_cli');
    t.mock.method(fs, 'existsSync', () => false);
    const run = analytics.healthWorkoutToRun(workout, health.getHeartRateProfile(), 'UTC');
    const demo = { ...report({ ...run, source: 'demo' }), id: 'demo' };
    db.saveWeeklyReport(demo);
    const empty = await runCoachChatTurn({ message: 'Hello', allowDemoFallback: true });
    assert.equal(empty.assistantMessage.reportId, undefined);
    const original = report(run);
    db.saveWeeklyReport(original);
    const real = await runCoachChatTurn({ message: 'Hello', allowDemoFallback: true });
    assert.equal(real.assistantMessage.reportId, original.id);
    assert.deepEqual(reportsForCoach([original, demo], 'apple_health').map(r => r.id), [original.id]);
  });

  it('amends from the full active window', async (t) => {
    sync({ workouts: [workout] });
    const run = db.listSyncedRuns({ source: 'apple_health' })[0];
    const original = report(run);
    db.saveWeeklyReport(original);
    db.saveDataSource('apple_health');
    // Force deterministic preview even when a local AI CLI is installed.
    db.saveAiProvider('antigravity_cli');
    t.mock.method(fs, 'existsSync', () => false);
    const { report: amended, summary } = await amendWeeklyReviewReport({
      reportId: original.id, triggerType: 'manual', force: true, allowDemoFallback: true,
      now: new Date('2026-12-12T19:00:00Z'),
      fetchRunsOverride: async (source, days) => {
        assert.equal(source, 'apple_health');
        assert.ok(days >= 13);
        return [run];
      },
    });
    assert.equal(amended.totalDistanceKm, 5.4);
    assert.doesNotMatch(summary, /new run/);
    assert.deepEqual(amended.runsSnapshot.map(r => r.id), ['HK-1']);
    assert.equal(db.getWeeklyReportById('plan')?.dataSource, 'apple_health');
    assert.deepEqual(db.listSyncedRuns().map(r => r.id), ['HK-1']);
  });
});

describe('coach health tools', () => {
  const todayIso = '2026-12-10';
  const context = health.buildHealthCoachContextFromData({
    todayIso,
    timezone: 'America/Chicago',
    workouts: [
      syntheticRun('HK-A', '2026-12-08T12:00:00Z', 60, { laps: 3 }),
      syntheticRun('HK-B', '2026-12-05T12:00:00Z', 40, { hrStart: 165, driftBpm: 5, speed: 3.6 }),
      syntheticRun('HK-C', '2026-11-20T12:00:00Z', 50),
      {
        id: 'HK-YOGA',
        activityType: 'yoga',
        startDate: '2026-12-09T23:00:00Z',
        endDate: '2026-12-09T23:45:00Z',
        durationSeconds: 2700,
        stats: { heartRate: { avg: 95, max: 110 } },
      },
    ],
    daily: dailyRange(todayIso, 60, { hrvSdnnMs: 38, restingHeartRate: 58 }),
    characteristics: { dateOfBirth: '1990-01-01', biologicalSex: 'male' },
    lastSyncAt: '2026-12-10T13:00:00Z',
  });

  it('summarizes readiness for the instructions', () => {
    assert.match(context.snapshot, /readiness \*\*low\*\*|readiness \*\*fair\*\*/);
    assert.match(context.snapshot, /Other workouts in the last 7 days: yoga 45m/);
    assert.match(context.snapshot, /HR zones use max/);
    assert.equal(Object.keys(context.series).sort().join(','), 'HK-A,HK-B,HK-C');
  });

  function withHealthWorkspace(fn: (tool: (...args: string[]) => string, instructions: string, dir: string) => void) {
    const ws = createChatWorkspace({
      todayIso,
      timezone: 'America/Chicago',
      athlete,
      activeReport: null,
      allReports: [],
      liveRuns: [],
      races: [],
      memories: [],
      health: context,
    });
    try {
      const toolPath = path.join(ws.dir, 'tools', 'health.mjs');
      fn((...args) => execFileSync(process.execPath, [toolPath, ...args], { encoding: 'utf8', stdio: 'pipe' }), ws.instructions, ws.dir);
    } finally {
      ws.cleanup();
    }
  }

  it('documents the tools in the chat instructions without the changing snapshot', () => {
    withHealthWorkspace((_tool, instructions, dir) => {
      assert.doesNotMatch(instructions, /Current snapshot/);
      assert.match(instructions, /## Apple Health/);
      assert.match(instructions, /node tools\/health\.mjs readiness/);
      const skill = fs.readFileSync(path.join(dir, '.agents/skills/apple-health/SKILL.md'), 'utf8');
      assert.match(skill, /splits per mile/);
      assert.doesNotMatch(instructions, /splits per mile/);
    });
  });

  it('runs every command', () => {
    withHealthWorkspace((tool) => {
      const readiness = tool();
      assert.match(readiness, /hrv_low/);
      assert.match(readiness, /Load today: fitness\/CTL/);
      assert.match(readiness, /VO2max \(Apple Watch estimate\): 52\.0/);

      assert.match(tool('daily', '--days', '3'), /2026-12-10/);
      assert.match(tool('trends', '--weeks', '4'), /week of/);
      assert.match(tool('load', '--days', '7'), /yoga 45m/);

      const list = tool('workouts', '--days', '30');
      assert.match(list, /HK-A/);
      assert.match(list, /HK-YOGA/);
      assert.doesNotMatch(tool('workouts', '--days', '30', '--runs'), /HK-YOGA/);

      const detail = tool('workout', '--id', 'HK-A', '--series', '600');
      assert.match(detail, /Splits per mi:/);
      assert.match(detail, /Laps \/ segments/);
      assert.match(detail, /aerobic decoupling/);
      assert.match(detail, /Form: cadence 170 spm, stride 1\.05 m/);
      assert.match(detail, /Series every 600s/);
      assert.match(tool('workout', '--id', 'nope'), /Unknown workout id/);

      assert.match(tool('zones', '--days', '28'), /Easy \(Z1-2\)/);
      assert.match(tool('efficiency', '--days', '60'), /EF = meters per minute/);
      assert.match(tool('form', '--days', '60'), /GCT ms/);
      assert.match(tool('hr-profile'), /Max HR \d+ bpm/);
      assert.match(tool('help'), /readiness/);
    });
  });

  it('adds the tools to weekly reviews only when Apple Health context exists', () => {
    const base = {
      todayIso,
      timezone: 'America/Chicago',
      lookbackDays: 7,
      isInitialReview: false,
      athlete,
      runs: [],
      previousReports: [],
      races: [],
      memories: [],
      planDates: [{ dayOfWeek: 'Friday', date: '2026-12-11' }],
      hasPlannedPreviousWeek: true,
    };
    const withHealth = createWeeklyReviewWorkspace({ ...base, health: context });
    const without = createWeeklyReviewWorkspace(base);
    try {
      assert.ok(fs.existsSync(path.join(withHealth.dir, 'tools', 'health.mjs')));
      assert.match(fs.readFileSync(path.join(withHealth.dir, 'INSTRUCTIONS.md'), 'utf8'), /`readiness --days 7`/);
      assert.match(fs.readFileSync(path.join(withHealth.dir, 'INSTRUCTIONS.md'), 'utf8'), /Current snapshot/);
      assert.ok(!fs.existsSync(path.join(without.dir, 'tools', 'health.mjs')));
      assert.doesNotMatch(fs.readFileSync(path.join(without.dir, 'INSTRUCTIONS.md'), 'utf8'), /Apple Health/);
    } finally {
      withHealth.cleanup();
      without.cleanup();
    }
  });
});

describe('Apple Health strength workout auto-completion', () => {
  it('auto-completes strengthAddon and standalone strength workouts with zero runs, preserves manual check-offs, and reconciles deletions/replacements/wipes', async () => {
    db.saveDataSource('apple_health');
    db.saveScheduleConfig({ timezone: 'America/Chicago' });
    db.deleteAllAppleHealthData();

    const makePlanReport = (): WeeklyReportRecord => ({
      id: 'rep-health-strength-1',
      createdAt: '2026-12-06T20:00:00Z',
      dataSource: 'apple_health',
      generatorMode: 'demo',
      modelUsed: 'test',
      triggerType: 'manual',
      weekStartDate: '2026-11-30',
      weekEndDate: '2026-12-06',
      planStartDate: '2026-12-07',
      planEndDate: '2026-12-13',
      runsCount: 0,
      totalDistanceKm: 0,
      totalMovingSeconds: 0,
      totalElevationMeters: 0,
      avgHeartrate: null,
      runsSnapshot: [],
      analysis: {
        summary: 'Test week',
        reviewMarkdown: '## Review',
        keyHighlights: [],
        warnings: [],
        nextWeekFocus: '',
        plan: [
          {
            id: 'mon-easy-addon',
            dayOfWeek: 'Monday',
            date: '2026-12-07',
            title: 'Easy Run',
            workoutType: 'easy',
            targetDistanceKm: 8,
            targetDurationMinutes: 45,
            targetPaceDescription: '9:00 /mi',
            targetHrZone: 'Z2',
            details: '45m easy',
            strengthAddon: '20 min lower body strength',
            rationale: 'Durability',
            completed: false,
          },
          {
            id: 'tue-standalone-strength',
            dayOfWeek: 'Tuesday',
            date: '2026-12-08',
            title: 'Full Body Strength',
            workoutType: 'strength',
            targetDistanceKm: 0,
            targetDurationMinutes: 40,
            targetPaceDescription: '',
            targetHrZone: '',
            details: '40m strength',
            strengthAddon: '',
            rationale: 'Power',
            completed: false,
          },
          {
            id: 'wed-manual-addon',
            dayOfWeek: 'Wednesday',
            date: '2026-12-09',
            title: 'Easy + Core',
            workoutType: 'easy',
            targetDistanceKm: 6,
            targetDurationMinutes: 35,
            targetPaceDescription: '9:00 /mi',
            targetHrZone: 'Z2',
            details: '35m easy',
            strengthAddon: '15 min core',
            rationale: 'Core stability',
            completed: false,
            strengthCompleted: true,
            strengthCompletionSource: 'manual',
          },
          {
            id: 'thu-legacy-manual-strength',
            dayOfWeek: 'Thursday',
            date: '2026-12-10',
            title: 'Mobility & Strength',
            workoutType: 'strength',
            targetDistanceKm: 0,
            targetDurationMinutes: 30,
            targetPaceDescription: '',
            targetHrZone: '',
            details: '30m mobility/strength',
            strengthAddon: '',
            rationale: 'Recovery',
            completed: true,
          },
        ],
      },
    });

    db.saveWeeklyReport(makePlanReport());

    const strengthMon: HealthWorkoutUpload = {
      id: 'HK-STR-MON',
      activityType: 'traditionalStrengthTraining',
      startDate: '2026-12-07T18:00:00Z',
      endDate: '2026-12-07T18:30:00Z',
      timeZone: 'America/Chicago',
      durationSeconds: 1800,
    };
    const strengthTue: HealthWorkoutUpload = {
      id: 'HK-STR-TUE',
      activityType: 'functionalStrengthTraining',
      startDate: '2026-12-09T01:00:00Z', // 2026-12-08 19:00 America/Chicago
      endDate: '2026-12-09T01:40:00Z',
      timeZone: 'America/Chicago',
      durationSeconds: 2400,
    };
    const shortStrengthFri: HealthWorkoutUpload = {
      id: 'HK-STR-SHORT',
      activityType: 'coreTraining',
      startDate: '2026-12-11T18:00:00Z',
      endDate: '2026-12-11T18:02:00Z',
      timeZone: 'America/Chicago',
      durationSeconds: 120,
    };

    // Sync ONLY strength workouts (0 running workouts in DB!)
    const ingest1 = health.ingestAppleHealthSync(
      health.parseAppleHealthSyncRequest({
        workouts: [strengthMon, strengthTue, shortStrengthFri],
      })
    );
    assert.equal(ingest1.upserted.runs, 0);
    const updated1 = syncMatchedRunsToReports({ dataSource: 'apple_health' });
    assert.equal(updated1.length, 1);
    const plan1 = updated1[0].analysis.plan;
    assert.equal(plan1[0].completed, false);
    assert.equal(plan1[0].strengthCompleted, true);
    assert.equal(plan1[0].strengthCompletionSource, 'synced_health');
    assert.equal(plan1[1].completed, true);
    assert.equal(plan1[1].completionSource, 'synced_health');
    // Manual check-offs remain untouched
    assert.equal(plan1[2].strengthCompleted, true);
    assert.equal(plan1[2].strengthCompletionSource, 'manual');
    assert.equal(plan1[3].completed, true);
    assert.equal(plan1[3].completionSource, undefined);

    // Health-completed strength carries the recorded workout and can't be unchecked
    assert.equal(plan1[0].matchedStrength?.workoutId, 'HK-STR-MON');
    assert.equal(plan1[1].matchedStrength?.workoutId, 'HK-STR-TUE');
    assert.equal(plan1[1].matchedStrength?.durationSeconds, 2400);
    assert.equal(plan1[2].matchedStrength, undefined);
    const monAndTue = () => {
      const [mon, tue] = db.getWeeklyReportById('rep-health-strength-1')!.analysis.plan;
      return [mon.strengthCompleted, tue.completed];
    };
    db.updateWorkoutCompletion('rep-health-strength-1', 'mon-easy-addon', { strengthCompleted: false });
    db.updateWorkoutCompletion('rep-health-strength-1', 'tue-standalone-strength', { completed: false });
    db.updateWorkoutCompletion('rep-health-strength-1', 'tue-standalone-strength', { strengthCompleted: false });
    assert.deepEqual(monAndTue(), [true, true]);
    const locked = db.getWeeklyReportById('rep-health-strength-1')!.analysis.plan;
    assert.equal(locked[0].strengthCompletionSource, 'synced_health');
    assert.equal(locked[1].completionSource, 'synced_health');
    assert.equal(locked[1].matchedStrength?.workoutId, 'HK-STR-TUE');
    // An uncheck on a day without a Health strength workout doesn't block a later one
    db.updateWorkoutCompletion('rep-health-strength-1', 'thu-legacy-manual-strength', { completed: false });
    assert.equal(
      db.getWeeklyReportById('rep-health-strength-1')!.analysis.plan[3].completionSource,
      undefined
    );
    db.saveWeeklyReport(makePlanReport());
    syncMatchedRunsToReports({ dataSource: 'apple_health' });

    // Deleting HK-STR-MON reconciles Monday's synced_health strengthAddon back to false
    health.ingestAppleHealthSync(
      health.parseAppleHealthSyncRequest({
        deletedWorkoutIds: ['HK-STR-MON'],
      })
    );
    const afterDelete = db.getWeeklyReportById('rep-health-strength-1')!;
    assert.equal(afterDelete.analysis.plan[0].strengthCompleted, false);
    assert.equal(afterDelete.analysis.plan[0].strengthCompletionSource, undefined);
    assert.equal(afterDelete.analysis.plan[1].completed, true);

    // Replacing HK-STR-TUE with yoga clears Tuesday's synced_health standalone strength completion
    health.ingestAppleHealthSync(
      health.parseAppleHealthSyncRequest({
        workouts: [
          strengthMon,
          {
            ...strengthTue,
            activityType: 'yoga',
          },
        ],
      })
    );
    const afterReplace = db.getWeeklyReportById('rep-health-strength-1')!;
    assert.equal(afterReplace.analysis.plan[1].completed, false);
    assert.equal(afterReplace.analysis.plan[1].completionSource, undefined);

    // Re-add HK-STR-TUE then wipe all Apple Health data -> clears synced_health but preserves manual check-offs
    health.ingestAppleHealthSync(
      health.parseAppleHealthSyncRequest({ workouts: [strengthTue] })
    );
    syncMatchedRunsToReports({ dataSource: 'apple_health' });
    assert.equal(db.getWeeklyReportById('rep-health-strength-1')!.analysis.plan[1].completed, true);

    db.deleteAllAppleHealthData();
    const afterWipe = db.getWeeklyReportById('rep-health-strength-1')!;
    assert.equal(afterWipe.analysis.plan[0].strengthCompleted, false);
    assert.equal(afterWipe.analysis.plan[1].completed, false);
    assert.equal(afterWipe.analysis.plan[2].strengthCompleted, true);
    assert.equal(afterWipe.analysis.plan[2].strengthCompletionSource, 'manual');
    assert.equal(afterWipe.analysis.plan[3].completed, true);

    // Re-sync strength workouts and amend report -> strength auto-completion is preserved/re-matched on amended plan
    health.ingestAppleHealthSync(
      health.parseAppleHealthSyncRequest({ workouts: [strengthMon, strengthTue] })
    );

    // Deleting HK-STR-MON then logging another Monday strength workout completes it again
    health.ingestAppleHealthSync(
      health.parseAppleHealthSyncRequest({ deletedWorkoutIds: ['HK-STR-MON'] })
    );
    assert.equal(
      db.getWeeklyReportById('rep-health-strength-1')!.analysis.plan[0].matchedStrength,
      undefined
    );
    health.ingestAppleHealthSync(
      health.parseAppleHealthSyncRequest({
        workouts: [{ ...strengthMon, id: 'HK-STR-MON-REAL' }],
      })
    );
    syncMatchedRunsToReports({ dataSource: 'apple_health' });
    assert.equal(
      db.getWeeklyReportById('rep-health-strength-1')!.analysis.plan[0].strengthCompleted,
      true
    );
    assert.equal(
      db.getWeeklyReportById('rep-health-strength-1')!.analysis.plan[0].strengthCompletionSource,
      'synced_health'
    );
    assert.equal(
      db.getWeeklyReportById('rep-health-strength-1')!.analysis.plan[0].matchedStrength?.workoutId,
      'HK-STR-MON-REAL'
    );
    const prevCliPath = db.getAgyCliPath();
    const mockCliPath = path.join(tmpDir, 'mock-agy-preserve.mjs');
    fs.writeFileSync(
      mockCliPath,
      `#!${process.execPath}\nconsole.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Done', duration_seconds: 0.1 } }));\n`,
      { mode: 0o755 }
    );
    db.saveAiProvider('antigravity_cli');
    db.saveAgyCliPath(mockCliPath);
    try {
      const amended = await amendWeeklyReviewReport({
        reportId: 'rep-health-strength-1',
        triggerType: 'manual',
        force: true,
        allowDemoFallback: false,
        now: new Date('2026-12-09T15:00:00Z'),
        fetchRunsOverride: async () => [],
      });
      assert.equal(amended.report.analysis.plan[0].strengthCompleted, true);
      assert.equal(amended.report.analysis.plan[0].strengthCompletionSource, 'synced_health');
      assert.equal(amended.report.analysis.plan[1].completed, true);
      assert.equal(amended.report.analysis.plan[1].completionSource, 'synced_health');
      assert.equal(amended.report.analysis.plan[2].strengthCompleted, true);
      assert.equal(amended.report.analysis.plan[2].strengthCompletionSource, 'manual');
      assert.equal(amended.report.analysis.plan[3].completed, true);
    } finally {
      db.saveAgyCliPath(prevCliPath);
    }
  });
});
