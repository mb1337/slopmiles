import assert from 'node:assert/strict';
import fs from 'node:fs';
import { beforeEach, describe, it } from 'node:test';
import type { PlannedWorkout, SyncedRun, WeeklyReportRecord } from '../shared/types.js';
import { combineRuns, getSessionRuns } from '../shared/workoutSession.js';
import { matchSyncedRunsToPlan, withSkippedParts } from '../shared/workoutUtils.js';

const db = await import('../server/db.js');
const { amendWeeklyReviewReport } = await import('../server/services/reviewEngine.js');
const { syncMatchedRunsToReports } = await import('../server/services/runSync.js');

const DATE = '2026-12-12';

function workout(overrides: Partial<PlannedWorkout> = {}): PlannedWorkout {
  return {
    id: 'race-day',
    dayOfWeek: 'Saturday',
    date: DATE,
    title: '5K race',
    workoutType: 'race',
    targetDistanceKm: 10,
    targetDurationMinutes: 60,
    targetPaceDescription: '',
    targetHrZone: '',
    details: '',
    rationale: '',
    completed: false,
    ...overrides,
  };
}

function run(id: string, time: string, minutes: number, km: number, hr?: number): SyncedRun {
  return {
    id,
    name: id,
    sportType: 'Run',
    startDate: `${DATE}T${time}:00Z`,
    distanceMeters: km * 1000,
    movingTimeSeconds: minutes * 60,
    elapsedTimeSeconds: minutes * 60,
    totalElevationGainMeters: 0,
    averageSpeedMps: (km * 1000) / (minutes * 60),
    ...(hr ? { averageHeartrate: hr } : {}),
    source: 'apple_health',
  };
}

const warmup = run('warmup', '14:00', 25, 4, 130);
const race = run('race', '15:00', 20, 5, 180);
const cooldown = run('cooldown', '15:40', 15, 2);
const DAY = [warmup, race, cooldown];

const match = (plan: PlannedWorkout[], runs: SyncedRun[], deleted?: string[]) =>
  matchSyncedRunsToPlan(plan, runs, {
    timezone: 'UTC',
    ...(deleted ? { deletedRunIds: new Set(deleted) } : {}),
  });
const ids = (w: PlannedWorkout) => getSessionRuns(w).map((r) => r.runId);

function permutations<T>(items: T[]): T[][] {
  if (items.length < 2) return [items];
  return items.flatMap((item, i) =>
    permutations(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest])
  );
}

describe('combining a day of runs into one session', () => {
  it('gives the same session however the runs sync', () => {
    const together = match([workout()], DAY);
    assert.deepEqual(ids(together.plan[0]), ['warmup', 'race', 'cooldown']);
    assert.equal(together.plan[0].matchedRun?.runId, 'race');
    assert.equal(together.newlyCompletedCount, 1);

    for (const order of permutations(DAY)) {
      assert.deepEqual(match([workout()], order).plan, together.plan);
      let plan = [workout()];
      for (let count = 1; count <= order.length; count++) {
        plan = match(plan, order.slice(0, count)).plan;
      }
      assert.deepEqual(plan, together.plan);
    }
    assert.equal(match(together.plan, DAY).changed, false);
  });

  it('adds up distance and time, and weights heart rate by time', () => {
    const totals = combineRuns(DAY);
    assert.equal(totals.distanceMeters, 11_000);
    assert.equal(totals.movingTimeSeconds, 3600);
    assert.ok(Math.abs(totals.averageSpeedMps - 11_000 / 3600) < 1e-9);
    // The cooldown has no heart rate, so it doesn't count.
    assert.ok(Math.abs(totals.averageHeartrate! - (130 * 25 + 180 * 20) / 45) < 1e-9);
    assert.equal(combineRuns([cooldown, cooldown]).averageHeartrate, undefined);
  });

  it('leaves a single run as it is, averages included', () => {
    const only = { ...race, averageSpeedMps: 4.2 };
    const { plan } = match([workout()], [only]);
    assert.deepEqual(ids(plan[0]), ['race']);
    assert.deepEqual(plan[0].matchedRuns, [plan[0].matchedRun]);
    assert.equal(combineRuns(getSessionRuns(plan[0])).averageSpeedMps, 4.2);
  });

  it('follows edits, and drops runs that stop being eligible or move to another day', () => {
    const { plan } = match([workout()], DAY);
    const edited = match(plan, [warmup, { ...race, distanceMeters: 5100 }, cooldown]);
    assert.equal(edited.changed, true);
    assert.equal(combineRuns(getSessionRuns(edited.plan[0])).distanceMeters, 11_100);

    const ride = match(plan, [{ ...warmup, sportType: 'Ride' }, race, cooldown]);
    assert.deepEqual(ids(ride.plan[0]), ['race', 'cooldown']);
    const moved = match(plan, [warmup, race, { ...cooldown, startDate: '2026-12-13T15:40:00Z' }]);
    assert.deepEqual(ids(moved.plan[0]), ['warmup', 'race']);
  });

  it('drops deleted runs, and un-completes the workout only once they are all gone', () => {
    const { plan } = match([workout()], DAY);
    // With and without the remaining runs in the sync.
    for (const rest of [[warmup, cooldown], []]) {
      const { plan: after } = match(plan, rest, ['race']);
      assert.deepEqual(ids(after[0]), ['warmup', 'cooldown']);
      assert.equal(after[0].matchedRun?.runId, 'warmup');
      assert.equal(after[0].completed, true);
    }
    const { plan: gone } = match(plan, [], DAY.map((r) => r.id));
    assert.equal(gone[0].completed, false);
    assert.ok(!('matchedRun' in gone[0]) && !('matchedRuns' in gone[0]));
  });

  it('keeps runs outside the sync window, also when the window cuts the day in two', () => {
    const { plan } = match([workout()], DAY);
    const otherDay = { ...race, id: 'later', startDate: '2026-12-20T15:00:00Z' };
    assert.equal(match(plan, [otherDay]).changed, false);
    assert.equal(match(plan, [race, cooldown]).changed, false);
  });

  it('does not count a run twice when it comes back from another source', () => {
    const { plan } = match([workout()], DAY);
    const fromHealth = DAY.map((r) => ({
      ...r,
      id: `health-${r.id}`,
      startDate: r.startDate.replace(':00Z', ':03Z'),
    }));
    assert.deepEqual(ids(match(plan, fromHealth).plan[0]), fromHealth.map((r) => r.id));
  });

  it('fills in the other runs of plans saved with only one', () => {
    const { plan } = match([workout()], DAY);
    const { matchedRuns: _runs, ...saved } = { ...plan[0], matchedRun: plan[0].matchedRuns![0] };
    assert.deepEqual(ids(saved), ['warmup']);
    assert.deepEqual(match([saved], DAY).plan, plan);
  });
});

describe('two run workouts on one day', () => {
  const am = workout({ id: 'am', workoutType: 'easy', targetDurationMinutes: 30 });
  const pm = workout({ id: 'pm', targetDurationMinutes: 60 });
  const shakeout = run('shakeout', '08:00', 28, 5);

  it('splits the runs by order and targets, whatever order they sync in', () => {
    for (const order of permutations([shakeout, ...DAY])) {
      let plan = [am, pm];
      for (let count = 1; count <= order.length; count++) {
        plan = match(plan, order.slice(0, count)).plan;
      }
      assert.deepEqual(plan.map(ids), [['shakeout'], ['warmup', 'race', 'cooldown']]);
    }
  });

  it('never completes both with one run', () => {
    assert.deepEqual(match([am, pm], [shakeout]).plan.map(ids), [['shakeout'], []]);
    assert.deepEqual(match([am, pm], [run('long', '08:00', 58, 10)]).plan.map(ids), [[], ['long']]);
  });

  it('goes by scheduled time when both have one', () => {
    const plan = [
      { ...pm, scheduledTime: '15:00' },
      { ...am, scheduledTime: '08:00' },
    ];
    assert.deepEqual(match(plan, [shakeout, race]).plan.map(ids), [['race'], ['shakeout']]);
  });

  it('matches a second run kept in its day, and passes one that is skipped over', () => {
    const day = { ...am, secondRun: pm };
    const [both] = match([day], [shakeout, ...DAY]).plan;
    assert.deepEqual([ids(both), ids(both.secondRun!)], [['shakeout'], ['warmup', 'race', 'cooldown']]);
    const [one] = match([{ ...day, secondRun: withSkippedParts(pm, { main: true }) }], DAY).plan;
    assert.deepEqual([ids(one), ids(one.secondRun!)], [['warmup', 'race', 'cooldown'], []]);
  });

  it('gives a skipped one no run', () => {
    const plan = [withSkippedParts(am, { main: true }), pm];
    assert.deepEqual(match(plan, [shakeout]).plan.map(ids), [[], ['shakeout']]);
  });
});

describe('saved reports', () => {
  beforeEach(() => {
    db.deleteAllUserData();
    db.saveDataSource('apple_health');
  });

  const saveReport = (plan: PlannedWorkout[]) =>
    db.saveWeeklyReport({
      id: 'old',
      createdAt: '2026-12-06T19:00:00Z',
      weekStartDate: '2026-11-30',
      weekEndDate: '2026-12-06',
      planStartDate: '2026-12-07',
      planEndDate: '2026-12-13',
      dataSource: 'apple_health',
      generatorMode: 'codex_cli',
      modelUsed: 'test',
      triggerType: 'manual',
      runsCount: 0,
      totalDistanceKm: 0,
      totalMovingSeconds: 0,
      totalElevationMeters: 0,
      avgHeartrate: null,
      runsSnapshot: [],
      analysis: { reviewMarkdown: '', plan },
    } as WeeklyReportRecord);

  it('pick up the rest of the day from the synced runs', () => {
    const saved = match([workout()], [warmup]).plan[0];
    delete saved.matchedRuns;
    db.upsertSyncedRuns(DAY);
    saveReport([saved]);

    syncMatchedRunsToReports({ reportLimit: -1, timezone: 'UTC' });
    const [planned] = db.getWeeklyReportById('old')!.analysis.plan;
    assert.deepEqual(ids(planned), ['warmup', 'race', 'cooldown']);
    assert.equal(planned.matchedRun?.runId, 'race');
    assert.equal(syncMatchedRunsToReports({ reportLimit: -1, timezone: 'UTC' }).length, 0);
  });

  it('leave a skipped workout without its run until the skip is taken back', () => {
    db.upsertSyncedRuns([warmup]);
    saveReport([workout()]);
    const skip = (main: boolean) => {
      db.updateWorkoutCompletion('old', 'race-day', { skip: { main } });
      syncMatchedRunsToReports({ reportLimit: -1, timezone: 'UTC' });
      const [planned] = db.getWeeklyReportById('old')!.analysis.plan;
      return [planned.skipped, planned.completed, ids(planned)];
    };
    assert.deepEqual(skip(true), [['main'], false, []]);
    assert.deepEqual(skip(false), [undefined, true, ['warmup']]);
    assert.throws(() => skip(true), /already done/);
  });

  it('let the race be skipped after its own warmup, but not after the race', () => {
    const day = workout({
      structure: { warmup: { durationSeconds: 900 }, blocks: [{ repeat: 1, steps: [{ distanceMeters: 5000 }] }] },
    });
    const warmedUp = match([day], [warmup]).plan[0];
    assert.equal(warmedUp.completed, true);
    const skipped = withSkippedParts(warmedUp, { main: true });
    assert.deepEqual([skipped.completed, ids(skipped), skipped.skipped], [false, [], ['main']]);
    assert.deepEqual(match([skipped], [warmup]).plan.map(ids), [[]]);
    assert.throws(() => withSkippedParts(match([day], DAY).plan[0], { main: true }), /already done/);
  });

  it('lose a run that a review finds deleted', async (t) => {
    // Use the deterministic preview even when a local AI CLI is installed.
    db.saveAiProvider('antigravity_cli');
    t.mock.method(fs, 'existsSync', () => false);
    db.upsertSyncedRuns(DAY);
    saveReport(match([workout()], DAY).plan);
    const { report } = await amendWeeklyReviewReport({
      reportId: 'old',
      triggerType: 'manual',
      force: true,
      allowDemoFallback: true,
      now: new Date('2026-12-13T12:00:00Z'),
      fetchRunsOverride: async () => [race, cooldown],
    });
    assert.deepEqual(report.analysis.plan.flatMap(ids), ['race', 'cooldown']);
    assert.deepEqual(db.getWeeklyReportById('old')!.analysis.plan.flatMap(ids), ['race', 'cooldown']);
  });
});
