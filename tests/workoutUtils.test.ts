import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HealthWorkoutUpload, PlannedWorkout, SyncedRun } from '../shared/types.js';
import {
  formatTimestampLocalDate,
  formatTimestampLocalDateTime,
  getHealthWorkoutLocalDateIso,
  getRunLocalDateIso,
  getRunLocalTimestamp,
  hasSeparateStrengthAddon,
  isCompletableWorkout,
  isEligibleHealthStrengthWorkout,
  isEligibleSyncedRun,
  isHealthStrengthActivity,
  isStrengthTrainingCompleted,
  isWorkoutCompleted,
  isWorkoutFullyComplete,
  isWorkoutTitleCrossedOff,
  matchHealthStrengthWorkoutsToPlan,
  describeSyncedStrength,
  healthStrengthActivityLabel,
  isStrengthCompletionLocked,
  isWorkoutScheduleSettled,
  withRestDayCompletion,
  matchSyncedRunsToPlan,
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

function makeRun(overrides: Partial<SyncedRun> = {}): SyncedRun {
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
    source: overrides.source ?? 'apple_health',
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
  it('strips the trailing Z from startDateLocal and preserves wall-clock date/time', () => {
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
      dataSource: 'apple_health',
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

  it('invalidates a matched run when no replacement exists', () => {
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
    const runs = [makeRun({ id: 'r-walk', sportType: 'Walk', startDate: '2026-12-08T12:00:00Z' })];

    const res = matchSyncedRunsToPlan([syncedWorkout], runs, { timezone: 'UTC' });
    assert.equal(res.changed, true);
    assert.equal(res.plan[0].completed, false);
    assert.equal(res.plan[0].completionSource, undefined);
    assert.equal(res.plan[0].matchedRun, undefined);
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
      dataSource: 'apple_health',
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
      dataSource: 'apple_health',
      deletedRunIds: new Set(['r-deleted']),
    });
    assert.equal(res.changed, true);
    assert.equal(res.plan[0].completed, false);
    assert.equal(res.plan[0].matchedRun, undefined);
  });
});

function makeHealthWorkout(overrides: Partial<HealthWorkoutUpload> = {}): HealthWorkoutUpload {
  return {
    id: overrides.id ?? 'hw-strength-1',
    activityType: overrides.activityType ?? 'traditionalStrengthTraining',
    startDate: overrides.startDate ?? '2026-12-08T18:00:00Z',
    endDate: overrides.endDate ?? '2026-12-08T18:45:00Z',
    durationSeconds: overrides.durationSeconds ?? 2700,
    timeZone: overrides.timeZone ?? 'America/Chicago',
    ...overrides,
  };
}

describe('matchHealthStrengthWorkoutsToPlan', () => {
  it('recognizes eligible strength activities and filters out short or non-strength workouts', () => {
    assert.equal(isHealthStrengthActivity('traditionalStrengthTraining'), true);
    assert.equal(isHealthStrengthActivity('functionalStrengthTraining'), true);
    assert.equal(isHealthStrengthActivity('coreTraining'), true);
    assert.equal(isHealthStrengthActivity('strength_training'), true);
    assert.equal(isHealthStrengthActivity('running'), false);
    assert.equal(isHealthStrengthActivity('yoga'), false);

    assert.equal(
      isEligibleHealthStrengthWorkout(makeHealthWorkout({ durationSeconds: 180 })),
      true
    );
    assert.equal(
      isEligibleHealthStrengthWorkout(makeHealthWorkout({ durationSeconds: 179 })),
      false
    );
    assert.equal(
      isEligibleHealthStrengthWorkout(makeHealthWorkout({ activityType: 'cycling', durationSeconds: 1800 })),
      false
    );
    assert.equal(
      getHealthWorkoutLocalDateIso(
        makeHealthWorkout({ startDate: '2026-12-09T02:30:00Z', timeZone: 'America/Chicago' }),
        'UTC'
      ),
      '2026-12-08'
    );
  });

  it('auto-completes planned strengthAddon and standalone strength workouts by local date without changing run completion', () => {
    const plan: PlannedWorkout[] = [
      makeWorkout({
        id: 'tue-run',
        date: '2026-12-08',
        workoutType: 'easy',
        strengthAddon: '25 min lower-body & core strength',
        completed: false,
      }),
      makeWorkout({
        id: 'wed-strength',
        dayOfWeek: 'Wednesday',
        date: '2026-12-09',
        title: 'Full Body Strength',
        workoutType: 'strength',
        targetDistanceKm: 0,
        targetDurationMinutes: 40,
        strengthAddon: '',
        completed: false,
      }),
      makeWorkout({
        id: 'thu-rest',
        dayOfWeek: 'Thursday',
        date: '2026-12-10',
        title: 'Rest + Core',
        workoutType: 'rest',
        targetDistanceKm: 0,
        targetDurationMinutes: 0,
        strengthAddon: '15 min core stability',
        completed: false,
      }),
    ];

    const workouts: HealthWorkoutUpload[] = [
      // 2026-12-09T01:30Z is 2026-12-08 19:30 in America/Chicago
      makeHealthWorkout({
        id: 'hw-1',
        activityType: 'traditionalStrengthTraining',
        startDate: '2026-12-09T01:30:00Z',
        endDate: '2026-12-09T02:05:00Z',
        durationSeconds: 2100,
        timeZone: 'America/Chicago',
      }),
      makeHealthWorkout({
        id: 'hw-2',
        activityType: 'functionalStrengthTraining',
        startDate: '2026-12-09T17:00:00Z',
        endDate: '2026-12-09T17:40:00Z',
        durationSeconds: 2400,
        timeZone: 'America/Chicago',
      }),
      makeHealthWorkout({
        id: 'hw-3',
        activityType: 'coreTraining',
        startDate: '2026-12-10T18:00:00Z',
        endDate: '2026-12-10T18:20:00Z',
        durationSeconds: 1200,
        timeZone: 'America/Chicago',
      }),
    ];

    const res = matchHealthStrengthWorkoutsToPlan(plan, workouts, { timezone: 'UTC' });
    assert.equal(res.changed, true);
    assert.equal(res.newlyCompletedCount, 3);

    assert.equal(res.plan[0].completed, false);
    assert.equal(res.plan[0].strengthCompleted, true);
    assert.equal(res.plan[0].strengthCompletionSource, 'synced_health');

    assert.equal(res.plan[1].completed, true);
    assert.equal(res.plan[1].completionSource, 'synced_health');

    assert.equal(res.plan[2].completed, false);
    assert.equal(res.plan[2].strengthCompleted, true);
    assert.equal(res.plan[2].strengthCompletionSource, 'synced_health');
    assert.equal(isStrengthTrainingCompleted(res.plan[2]), true);
    assert.equal(isWorkoutFullyComplete(res.plan[1]), true);
    assert.equal(isWorkoutFullyComplete(res.plan[0]), false);
  });

  it('preserves manual check-offs and only reconciles synced_health completions on missing/reconciled dates', () => {
    const plan: PlannedWorkout[] = [
      makeWorkout({
        id: 'mon-manual-addon',
        date: '2026-12-07',
        workoutType: 'easy',
        strengthAddon: 'Core circuit',
        strengthCompleted: true,
        strengthCompletionSource: 'manual',
      }),
      makeWorkout({
        id: 'tue-legacy-manual-strength',
        date: '2026-12-08',
        workoutType: 'strength',
        targetDistanceKm: 0,
        completed: true,
      }),
      makeWorkout({
        id: 'wed-synced-strength',
        date: '2026-12-09',
        workoutType: 'strength',
        targetDistanceKm: 0,
        completed: true,
        completionSource: 'synced_health',
      }),
      makeWorkout({
        id: 'thu-synced-addon',
        date: '2026-12-10',
        workoutType: 'easy',
        strengthAddon: 'Single-leg strength',
        strengthCompleted: true,
        strengthCompletionSource: 'synced_health',
      }),
    ];

    // Without reconcileMissing, missing workouts leave synced_health intact
    const noReconcile = matchHealthStrengthWorkoutsToPlan(plan, [], { timezone: 'America/Chicago' });
    assert.equal(noReconcile.changed, false);

    // Reconcile only Wednesday -> clears wed-synced-strength, keeps thu-synced-addon & manual rows
    const partial = matchHealthStrengthWorkoutsToPlan(plan, [], {
      timezone: 'America/Chicago',
      reconcileDates: new Set(['2026-12-09', '2026-12-07', '2026-12-08']),
    });
    assert.equal(partial.changed, true);
    assert.equal(partial.plan[0].strengthCompleted, true);
    assert.equal(partial.plan[0].strengthCompletionSource, 'manual');
    assert.equal(partial.plan[1].completed, true);
    assert.equal(partial.plan[2].completed, false);
    assert.equal(partial.plan[2].completionSource, undefined);
    assert.equal(partial.plan[3].strengthCompleted, true);
    assert.equal(partial.plan[3].strengthCompletionSource, 'synced_health');

    // Full reconcileMissing clears remaining synced_health while preserving manual & legacy manual
    const full = matchHealthStrengthWorkoutsToPlan(plan, [], {
      timezone: 'America/Chicago',
      reconcileMissing: true,
    });
    assert.equal(full.changed, true);
    assert.equal(full.plan[0].strengthCompleted, true);
    assert.equal(full.plan[1].completed, true);
    assert.equal(full.plan[2].completed, false);
    assert.equal(full.plan[3].strengthCompleted, false);
    assert.equal(full.plan[3].strengthCompletionSource, undefined);
  });

  it('completes over manual check-offs and old unchecks, keeping the recorded workout', () => {
    const plan: PlannedWorkout[] = [
      makeWorkout({
        id: 'w-addon-dismissed',
        date: '2026-12-07',
        workoutType: 'easy',
        strengthAddon: 'Core 15m',
        completed: false,
        strengthCompleted: false,
        strengthCompletionSource: 'manual',
      }),
      makeWorkout({
        id: 'w-strength-manual',
        date: '2026-12-08',
        workoutType: 'strength',
        targetDistanceKm: 0,
        completed: true,
        completionSource: 'manual',
      }),
    ];

    const healthWorkouts: HealthWorkoutUpload[] = [
      {
        id: 'hk-mon',
        activityType: 'coreTraining',
        startDate: '2026-12-07T14:00:00Z',
        endDate: '2026-12-07T14:20:00Z',
        durationSeconds: 1200,
      },
      {
        id: 'hk-tue-short',
        activityType: 'traditionalStrengthTraining',
        startDate: '2026-12-08T12:00:00Z',
        endDate: '2026-12-08T12:10:00Z',
        durationSeconds: 600,
      },
      {
        id: 'hk-tue',
        activityType: 'traditionalStrengthTraining',
        startDate: '2026-12-08T14:00:00Z',
        endDate: '2026-12-08T14:30:00Z',
        timeZone: 'America/Chicago',
        durationSeconds: 1800.4,
        activeEnergyKcal: 212.6,
        estimatedEffortScore: 6,
        stats: { heartRate: { avg: 118.7, max: 151 } },
      },
    ];

    const matched = matchHealthStrengthWorkoutsToPlan(plan, healthWorkouts, {
      timezone: 'America/Chicago',
    });
    assert.equal(matched.changed, true);
    assert.equal(matched.newlyCompletedCount, 1);
    assert.equal(matched.plan[0].strengthCompleted, true);
    assert.equal(matched.plan[0].strengthCompletionSource, 'synced_health');
    assert.equal(matched.plan[0].matchedStrength?.workoutId, 'hk-mon');
    assert.equal(matched.plan[1].completed, true);
    assert.equal(matched.plan[1].completionSource, 'synced_health');
    // The longest workout that day is the one shown, with rounded stats
    assert.deepEqual(matched.plan[1].matchedStrength, {
      workoutId: 'hk-tue',
      activityType: 'traditionalStrengthTraining',
      startDate: '2026-12-08T14:00:00Z',
      endDate: '2026-12-08T14:30:00Z',
      timeZone: 'America/Chicago',
      durationSeconds: 1800,
      activeEnergyKcal: 213,
      averageHeartrate: 119,
      maxHeartrate: 151,
      effortScore: 6,
    });
    assert.equal(isStrengthCompletionLocked(matched.plan[0]), true);
    assert.equal(isStrengthCompletionLocked(matched.plan[1]), true);
    assert.equal(isWorkoutScheduleSettled(matched.plan[0]), false);
    assert.equal(isWorkoutScheduleSettled(matched.plan[1]), true);
    assert.deepEqual(describeSyncedStrength(matched.plan[1].matchedStrength!), {
      startTime: '8:00 AM',
      summary: ['8:00 AM', '30m', '213 kcal'],
      telemetry: ['8:00 AM', '30m', '213 kcal', 'Avg 119 bpm', 'Max 151 bpm', 'Effort 6/10'],
    });

    assert.equal(healthStrengthActivityLabel('traditionalStrengthTraining'), 'Strength Training');
    assert.equal(healthStrengthActivityLabel('functionalStrengthTraining'), 'Functional Strength');
    assert.equal(healthStrengthActivityLabel('coreTraining'), 'Core Training');

    // Re-matching the same workouts changes nothing
    const again = matchHealthStrengthWorkoutsToPlan(matched.plan, healthWorkouts, {
      timezone: 'America/Chicago',
    });
    assert.equal(again.changed, false);

    // Reconciling once the Health workouts are deleted clears the completions and their workouts
    // Gone, they may be from before a move. Still there as something else, they no longer count.
    assert.equal(matchHealthStrengthWorkoutsToPlan(matched.plan, [], { timezone: 'UTC' }).changed, false);
    const asYoga = healthWorkouts.map((w) => ({ ...w, activityType: 'yoga' }));
    const retyped = matchHealthStrengthWorkoutsToPlan(matched.plan, asYoga, { timezone: 'UTC' }).plan;
    assert.deepEqual([retyped[0].strengthCompleted, retyped[1].completed], [false, false]);

    const reconciled = matchHealthStrengthWorkoutsToPlan(matched.plan, [], {
      timezone: 'America/Chicago',
      reconcileDates: new Set(['2026-12-07', '2026-12-08']),
    });
    assert.equal(reconciled.changed, true);
    assert.equal(reconciled.plan[0].strengthCompleted, false);
    assert.equal(reconciled.plan[0].strengthCompletionSource, undefined);
    assert.equal(reconciled.plan[0].matchedStrength, undefined);
    assert.equal(reconciled.plan[1].completed, false);
    assert.equal(reconciled.plan[1].completionSource, undefined);
    assert.equal(reconciled.plan[1].matchedStrength, undefined);
  });
});
