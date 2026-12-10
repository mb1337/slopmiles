import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PlannedWorkout, StravaRun } from '../shared/types.js';
import {
  formatTimestampLocalDate,
  formatTimestampLocalDateTime,
  getRunLocalDateIso,
  getRunLocalTimestamp,
  hasSeparateStrengthAddon,
  isCompletableWorkout,
  isEligibleSyncedRun,
  isStrengthTrainingCompleted,
  isWorkoutCompleted,
  isWorkoutFullyComplete,
  isWorkoutTitleCrossedOff,
  withRestDayCompletion,
  matchSyncedRunsToPlan,
  normalizeWorkoutDetails,
} from '../shared/workoutUtils.js';

function makeWorkout(overrides: Partial<PlannedWorkout> = {}): PlannedWorkout {
  return {
    id: overrides.id ?? 'w-1',
    dayOfWeek: overrides.dayOfWeek ?? 'Tuesday',
    date: overrides.date ?? '2026-12-08',
    title: overrides.title ?? 'Easy Aerobic Run',
    workoutType: overrides.workoutType ?? 'easy',
    targetDistanceKm: overrides.targetDistanceKm ?? 8,
    targetDurationMinutes: overrides.targetDurationMinutes ?? 45,
    targetPaceDescription: '9:00 /mi',
    targetHrZone: 'Zone 2',
    details: overrides.details ?? '45 min easy',
    strengthAddon: overrides.strengthAddon ?? '',
    rationale: 'Aerobic base',
    completed: overrides.completed ?? false,
    ...overrides,
  };
}

function makeRun(overrides: Partial<StravaRun> = {}): StravaRun {
  const distanceMeters = overrides.distanceMeters ?? 8000;
  const movingTimeSeconds = overrides.movingTimeSeconds ?? 2700;
  return {
    id: overrides.id ?? 'run-1',
    name: overrides.name ?? 'Morning Easy Run',
    sportType: overrides.sportType ?? 'Run',
    startDate: overrides.startDate ?? '2026-12-08T13:00:00Z',
    distanceMeters,
    movingTimeSeconds,
    elapsedTimeSeconds: overrides.elapsedTimeSeconds ?? movingTimeSeconds + 30,
    totalElevationGainMeters: overrides.totalElevationGainMeters ?? 40,
    averageSpeedMps: overrides.averageSpeedMps ?? distanceMeters / movingTimeSeconds,
    averageHeartrate: overrides.averageHeartrate ?? 144,
    source: overrides.source ?? 'strava_api',
    ...overrides,
  };
}

describe('getRunLocalDateIso', () => {
  it('prefers startDateLocal over UTC + timezone conversion (travel)', () => {
    // UTC is Dec 9 00:30, Chicago is Dec 8 18:30, Tokyo local wall-clock is Dec 9 09:30
    assert.equal(
      getRunLocalDateIso('2026-12-09T00:30:00Z', 'America/Chicago', '2026-12-09T09:30:00Z'),
      '2026-12-09'
    );
  });

  it('falls back to converting startDate in schedule timezone when startDateLocal is absent', () => {
    assert.equal(getRunLocalDateIso('2026-12-09T01:30:00Z', 'America/Chicago'), '2026-12-08');
  });
});

describe('getRunLocalTimestamp and local timestamp formatters', () => {
  it('strips trailing Z from Strava startDateLocal and preserves wall-clock date/time', () => {
    assert.deepEqual(
      getRunLocalTimestamp('2026-12-04T03:30:00Z', 'America/Chicago', '2026-12-03T21:30:15Z'),
      {
        date: '2026-12-03',
        time: '21:30',
        dateTime: '2026-12-03T21:30:15',
      }
    );
  });

  it('converts UTC startDate into schedule timezone when startDateLocal is absent', () => {
    assert.deepEqual(getRunLocalTimestamp('2026-12-04T03:30:00Z', 'America/Chicago'), {
      date: '2026-12-03',
      time: '21:30',
      dateTime: '2026-12-03T21:30:00',
    });
  });

  it('formats UTC timestamps to local date and local date-time without shifting date-only strings', () => {
    assert.equal(formatTimestampLocalDate('2026-12-04T03:30:00Z', 'America/Chicago'), '2026-12-03');
    assert.equal(formatTimestampLocalDate('2026-12-03', 'America/Chicago'), '2026-12-03');
    assert.equal(
      formatTimestampLocalDateTime('2026-12-04T03:30:00Z', 'America/Chicago'),
      '2026-12-03 21:30'
    );
    assert.equal(formatTimestampLocalDateTime('2026-12-03', 'America/Chicago'), '2026-12-03');
  });
});

describe('isEligibleSyncedRun', () => {
  it('filters out non-running sport types and tiny accidental recordings', () => {
    assert.equal(isEligibleSyncedRun(makeRun({ sportType: 'Ride' })), false);
    assert.equal(
      isEligibleSyncedRun(makeRun({ movingTimeSeconds: 60, distanceMeters: 150 })),
      false
    );
    assert.equal(
      isEligibleSyncedRun(makeRun({ movingTimeSeconds: 70, distanceMeters: 400 })),
      true
    );
    assert.equal(
      isEligibleSyncedRun(makeRun({ movingTimeSeconds: 180, distanceMeters: 200 })),
      true
    );
  });
});

describe('strength completion helpers', () => {
  it('treats dedicated strength days and strength add-ons distinctly', () => {
    const dedicated = makeWorkout({ workoutType: 'strength', completed: true });
    assert.equal(hasSeparateStrengthAddon(dedicated), false);
    assert.equal(isStrengthTrainingCompleted(dedicated), true);
    assert.equal(isWorkoutFullyComplete(dedicated), true);

    const runWithAddon = makeWorkout({
      workoutType: 'easy',
      strengthAddon: '- Split squats 3x10',
      completed: true,
      strengthCompleted: false,
    });
    assert.equal(hasSeparateStrengthAddon(runWithAddon), true);
    assert.equal(isStrengthTrainingCompleted(runWithAddon), false);
    assert.equal(isWorkoutFullyComplete(runWithAddon), false);
  });

  it('crosses off elapsed rest days independently of a strength add-on', () => {
    const restDay = makeWorkout({
      date: '2026-12-08',
      workoutType: 'rest',
      strengthAddon: 'Calf raises',
      strengthCompleted: false,
      completed: true,
    });
    for (const today of ['2026-12-07', '2026-12-08']) {
      assert.equal(isWorkoutTitleCrossedOff(withRestDayCompletion(restDay, today)), false);
    }
    const pastRest = withRestDayCompletion(restDay, '2026-12-09');
    assert.equal(isWorkoutCompleted(pastRest), true);
    assert.equal(isWorkoutTitleCrossedOff(pastRest), true);
    assert.equal(isStrengthTrainingCompleted(pastRest), false);
    assert.equal(isWorkoutFullyComplete(pastRest), false);
  });

  it('tracks completion of active workouts', () => {
    const easyRun = makeWorkout({ workoutType: 'easy', completed: true });
    assert.equal(isCompletableWorkout(easyRun), true);
    assert.equal(isWorkoutCompleted(easyRun), true);
    assert.equal(isWorkoutFullyComplete(easyRun), true);

    const crossDay = makeWorkout({ workoutType: 'cross', completed: false });
    assert.equal(isCompletableWorkout(crossDay), true);
    assert.equal(isWorkoutCompleted(crossDay), false);
  });
});

describe('matchSyncedRunsToPlan', () => {
  it('matches run workouts only and leaves rest, cross, strength, and strengthCompleted untouched', () => {
    const plan = [
      makeWorkout({ id: 'mon', date: '2026-12-07', workoutType: 'rest', targetDurationMinutes: 0, targetDistanceKm: 0 }),
      makeWorkout({ id: 'tue', date: '2026-12-08', workoutType: 'easy', strengthAddon: '- Calf raises 3x15' }),
      makeWorkout({ id: 'wed', date: '2026-12-09', workoutType: 'strength', targetDurationMinutes: 30, targetDistanceKm: 0 }),
      makeWorkout({ id: 'thu', date: '2026-12-10', workoutType: 'cross', targetDurationMinutes: 45, targetDistanceKm: 0 }),
    ];
    const runs = [
      makeRun({ id: 'r1', startDate: '2026-12-07T14:00:00Z' }),
      makeRun({ id: 'r2', startDate: '2026-12-09T01:30:00Z' }), // 2026-12-08 in America/Chicago
      makeRun({ id: 'r3', startDate: '2026-12-09T14:00:00Z' }),
      makeRun({ id: 'r4', startDate: '2026-12-10T14:00:00Z' }),
    ];

    const res = matchSyncedRunsToPlan(plan, runs, {
      timezone: 'America/Chicago',
      dataSource: 'strava_api',
    });

    assert.equal(res.changed, true);
    assert.equal(res.newlyCompletedCount, 1);
    assert.equal(res.plan[0].completed, false);
    assert.equal(res.plan[1].completed, true);
    assert.equal(res.plan[1].completionSource, 'synced_run');
    assert.equal(res.plan[1].matchedRun?.runId, 'r2');
    assert.equal(res.plan[1].strengthCompleted, undefined);
    assert.equal(res.plan[2].completed, false);
    assert.equal(res.plan[3].completed, false);
  });

  it('prevents a single synced run from completing two workouts on the same day', () => {
    const plan = [
      makeWorkout({ id: 'am', date: '2026-12-08', title: 'AM Shakeout', targetDurationMinutes: 30 }),
      makeWorkout({ id: 'pm', date: '2026-12-08', title: 'PM Easy', targetDurationMinutes: 45 }),
    ];
    const singleRun = [makeRun({ id: 'r-am', startDate: '2026-12-08T13:00:00Z', movingTimeSeconds: 1800 })];

    const resOne = matchSyncedRunsToPlan(plan, singleRun, { timezone: 'UTC' });
    assert.equal(resOne.newlyCompletedCount, 1);
    assert.equal(resOne.plan[0].completed, true);
    assert.equal(resOne.plan[0].matchedRun?.runId, 'r-am');
    assert.equal(resOne.plan[1].completed, false);
    assert.equal(resOne.plan[1].matchedRun, undefined);

    const twoRuns = [
      ...singleRun,
      makeRun({ id: 'r-pm', startDate: '2026-12-08T22:00:00Z', movingTimeSeconds: 2700 }),
    ];
    const resTwo = matchSyncedRunsToPlan(resOne.plan, twoRuns, { timezone: 'UTC' });
    assert.equal(resTwo.newlyCompletedCount, 1);
    assert.equal(resTwo.plan[0].matchedRun?.runId, 'r-am');
    assert.equal(resTwo.plan[1].completed, true);
    assert.equal(resTwo.plan[1].matchedRun?.runId, 'r-pm');
  });

  it('refreshes matchedRun metadata when a synced run is corrected', () => {
    const initial = makeWorkout({
      id: 'tue',
      date: '2026-12-08',
      completed: true,
      completionSource: 'synced_run',
      matchedRun: {
        runId: 'r-1',
        name: 'Treadmill Run',
        sportType: 'Run',
        startDate: '2026-12-08T14:00:00Z',
        distanceMeters: 5000,
        movingTimeSeconds: 1800,
        averageSpeedMps: 5000 / 1800,
      },
    });
    const corrected = makeRun({
      id: 'r-1',
      name: 'Treadmill Run (Corrected)',
      startDate: '2026-12-08T14:00:00Z',
      distanceMeters: 8047,
      movingTimeSeconds: 2700,
    });

    const res = matchSyncedRunsToPlan([initial], [corrected], { timezone: 'UTC' });
    assert.equal(res.changed, true);
    assert.equal(res.newlyCompletedCount, 0);
    assert.equal(res.plan[0].matchedRun?.name, 'Treadmill Run (Corrected)');
    assert.equal(res.plan[0].matchedRun?.distanceMeters, 8047);
  });

  it('replaces an invalidated run when another eligible run exists on that day', () => {
    const initial = makeWorkout({
      id: 'tue',
      date: '2026-12-08',
      completed: true,
      completionSource: 'synced_run',
      matchedRun: {
        runId: 'r-old',
        name: 'Accidental Walk',
        sportType: 'Run',
        startDate: '2026-12-08T12:00:00Z',
        distanceMeters: 4000,
        movingTimeSeconds: 1800,
        averageSpeedMps: 4000 / 1800,
      },
    });
    const runs = [
      makeRun({ id: 'r-old', sportType: 'Walk', startDate: '2026-12-08T12:00:00Z' }),
      makeRun({ id: 'r-new', name: 'Actual Easy Run', startDate: '2026-12-08T17:00:00Z' }),
    ];

    const res = matchSyncedRunsToPlan([initial], runs, { timezone: 'UTC' });
    assert.equal(res.changed, true);
    assert.equal(res.plan[0].completed, true);
    assert.equal(res.plan[0].matchedRun?.runId, 'r-new');
  });

  it('invalidates a sync-completed run when no replacement exists, but keeps manual completions', () => {
    const syncedWorkout = makeWorkout({
      id: 'w-synced',
      date: '2026-12-08',
      completed: true,
      completionSource: 'synced_run',
      matchedRun: {
        runId: 'r-walk',
        name: 'Walk',
        sportType: 'Run',
        startDate: '2026-12-08T12:00:00Z',
        distanceMeters: 3000,
        movingTimeSeconds: 1800,
        averageSpeedMps: 3000 / 1800,
      },
    });
    const manualWorkout = makeWorkout({
      id: 'w-manual',
      date: '2026-12-09',
      completed: true,
      completionSource: 'manual',
      matchedRun: {
        runId: 'r-walk-2',
        name: 'Walk 2',
        sportType: 'Run',
        startDate: '2026-12-09T12:00:00Z',
        distanceMeters: 3000,
        movingTimeSeconds: 1800,
        averageSpeedMps: 3000 / 1800,
      },
    });
    const runs = [
      makeRun({ id: 'r-walk', sportType: 'Walk', startDate: '2026-12-08T12:00:00Z' }),
      makeRun({ id: 'r-walk-2', sportType: 'Walk', startDate: '2026-12-09T12:00:00Z' }),
    ];

    const res = matchSyncedRunsToPlan([syncedWorkout, manualWorkout], runs, { timezone: 'UTC' });
    assert.equal(res.changed, true);
    assert.equal(res.plan[0].completed, false);
    assert.equal(res.plan[0].matchedRun, undefined);
    assert.equal(res.plan[1].completed, true);
    assert.equal(res.plan[1].completionSource, 'manual');
    assert.equal(res.plan[1].matchedRun, undefined);
  });

  it('skips dismissed runs while allowing a newer run on the same day to match', () => {
    const workout = makeWorkout({
      id: 'tue',
      date: '2026-12-08',
      completed: false,
      dismissedMatchedRunIds: ['r-dismissed'],
    });
    const dismissedOnly = [makeRun({ id: 'r-dismissed', startDate: '2026-12-08T12:00:00Z' })];
    const res1 = matchSyncedRunsToPlan([workout], dismissedOnly, { timezone: 'UTC' });
    assert.equal(res1.changed, false);
    assert.equal(res1.plan[0].completed, false);

    const withNew = [
      ...dismissedOnly,
      makeRun({ id: 'r-fresh', name: 'Evening Real Run', startDate: '2026-12-08T20:00:00Z' }),
    ];
    const res2 = matchSyncedRunsToPlan([workout], withNew, { timezone: 'UTC' });
    assert.equal(res2.changed, true);
    assert.equal(res2.plan[0].completed, true);
    assert.equal(res2.plan[0].matchedRun?.runId, 'r-fresh');
  });

  it('preserves matched runs that have rolled outside the current sync window', () => {
    const olderMatched = makeWorkout({
      id: 'mon',
      date: '2026-12-01',
      completed: true,
      completionSource: 'synced_run',
      matchedRun: {
        runId: 'r-old-window',
        name: 'Last Week Run',
        sportType: 'Run',
        startDate: '2026-12-01T14:00:00Z',
        distanceMeters: 8000,
        movingTimeSeconds: 2700,
        averageSpeedMps: 8000 / 2700,
      },
    });
    const newerRun = makeRun({ id: 'r-today', startDate: '2026-12-10T14:00:00Z' });

    const res = matchSyncedRunsToPlan([olderMatched], [newerRun], { timezone: 'UTC' });
    assert.equal(res.changed, false);
    assert.equal(res.plan[0].completed, true);
    assert.equal(res.plan[0].matchedRun?.runId, 'r-old-window');
  });

  it('isolates matches by dataSource', () => {
    const plan = [makeWorkout({ id: 'tue', date: '2026-12-08' })];
    const demoRun = [makeRun({ id: 'demo-1', source: 'demo', startDate: '2026-12-08T14:00:00Z' })];

    const res = matchSyncedRunsToPlan(plan, demoRun, {
      timezone: 'UTC',
      dataSource: 'strava_api',
    });
    assert.equal(res.changed, false);
    assert.equal(res.plan[0].completed, false);
  });

  it('invalidates a sync-completed workout when its run is confirmed deleted in the reconciled window', () => {
    const matched = makeWorkout({
      id: 'tue',
      date: '2026-12-08',
      completed: true,
      completionSource: 'synced_run',
      matchedRun: {
        runId: 'r-deleted',
        name: 'Accidental Pocket Recording',
        sportType: 'Run',
        startDate: '2026-12-08T14:00:00Z',
        distanceMeters: 2000,
        movingTimeSeconds: 700,
        averageSpeedMps: 2000 / 700,
      },
    });

    const res = matchSyncedRunsToPlan([matched], [], {
      timezone: 'UTC',
      dataSource: 'strava_api',
      deletedRunIds: new Set(['r-deleted']),
    });
    assert.equal(res.changed, true);
    assert.equal(res.plan[0].completed, false);
    assert.equal(res.plan[0].matchedRun, undefined);
  });
});

describe('normalizeWorkoutDetails', () => {
  it('returns details directly when present', () => {
    assert.equal(
      normalizeWorkoutDetails({ details: '  40 min easy run.  ', warmup: 'ignored' }),
      '40 min easy run.'
    );
  });

  it('combines legacy warmup, mainSet, and cooldown sections into markdown', () => {
    assert.equal(
      normalizeWorkoutDetails({
        warmup: '10 min easy',
        mainSet: '3 x 10 min tempo',
        cooldown: '10 min easy',
      }),
      '### Warm-up\n10 min easy\n\n### Main Set\n3 x 10 min tempo\n\n### Cool-down\n10 min easy'
    );
    assert.equal(
      normalizeWorkoutDetails({ warmup: '', mainSet: 'Easy 30 min', cooldown: '' }),
      'Easy 30 min'
    );
  });
});
