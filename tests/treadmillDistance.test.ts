import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HealthWorkoutUpload, PlannedWorkout, RunCorrection, StravaRun } from '../shared/types.js';
import type { TrainingDay } from '../shared/trainingWeeks.js';
import {
  applyCorrectionToRun,
  buildManualRunCorrection,
  DEFAULT_TREADMILL_DISTANCE_REASON,
  formatDistanceInputValue,
  getBaseRunValues,
  hasCorrectedDistance,
  isTreadmillRun,
  parseDistanceInputToMeters,
  sessionHasCorrectedDistance,
} from '../shared/runCorrections.js';
import { normalizeStravaActivity } from '../server/services/strava.js';
import { DayDetailContent } from '../src/components/DayDetailPanel.js';

const db = await import('../server/db.js');
const { describeWorkoutAndRuns } = await import('../server/services/runDecisions.js');
const { buildHealthCoachContextFromData } = await import('../server/services/appleHealth.js');
const { syncMatchedRunsToReports } = await import('../server/services/reviewEngine.js');

const BASE_RUN: StravaRun = {
  id: 'run-tm-1',
  name: 'Morning Indoor Run',
  sportType: 'Run',
  startDate: '2026-12-14T13:00:00.000Z',
  startDateLocal: '2026-12-14T07:00:00Z',
  distanceMeters: 7050, // watch guessed ~4.38 mi
  movingTimeSeconds: 2700, // 45:00
  elapsedTimeSeconds: 2710,
  totalElevationGainMeters: 0,
  averageSpeedMps: 7050 / 2700,
  averageHeartrate: 144,
  source: 'apple_health',
  health: {
    activityType: 'running',
    isIndoor: true,
  },
  splits: [
    { splitNumber: 1, distanceMeters: 1000, elapsedSeconds: 383, averageSpeedMps: 1000 / 383 },
  ],
};

const TREADMILL_WORKOUT: PlannedWorkout = {
  id: 'w-tm-1',
  dayOfWeek: 'Monday',
  date: '2026-12-14',
  title: 'Easy Treadmill Run',
  workoutType: 'easy',
  treadmill: true,
  targetDistanceKm: 0,
  targetDurationMinutes: 45,
  targetPaceDescription: '6.7 mph at 1%',
  targetHrZone: 'Z2 (135–148 bpm)',
  details: 'Steady easy treadmill run.',
  rationale: 'Icy roads.',
  matchedRun: {
    runId: BASE_RUN.id,
    name: BASE_RUN.name,
    sportType: BASE_RUN.sportType,
    startDate: BASE_RUN.startDate,
    distanceMeters: BASE_RUN.distanceMeters,
    movingTimeSeconds: BASE_RUN.movingTimeSeconds,
    averageSpeedMps: BASE_RUN.averageSpeedMps,
    averageHeartrate: BASE_RUN.averageHeartrate,
  },
};

function makeDay(run: StravaRun, workout: PlannedWorkout | null = TREADMILL_WORKOUT): TrainingDay {
  return {
    date: '2026-12-14',
    dayOfWeek: 'Monday',
    isToday: false,
    isPast: true,
    isFuture: false,
    workout: workout
      ? {
          ...workout,
          matchedRun: {
            runId: run.id,
            name: run.name,
            sportType: run.sportType,
            startDate: run.startDate,
            distanceMeters: run.distanceMeters,
            movingTimeSeconds: run.movingTimeSeconds,
            averageSpeedMps: run.averageSpeedMps,
            averageHeartrate: run.averageHeartrate,
          },
        }
      : null,
    workoutReportId: workout ? 'report-1' : null,
    runs: [run],
    races: [],
    loggedDistanceMeters: run.distanceMeters,
    loggedMovingSeconds: run.movingTimeSeconds,
  };
}

beforeEach(() => {
  db.deleteAllUserData();
  db.saveDataSource('apple_health');
});

describe('treadmill run detection and distance parsing', () => {
  it('detects treadmill runs from workout flag, indoor flags, VirtualRun, or title', () => {
    const outdoor: StravaRun = {
      ...BASE_RUN,
      name: 'Morning Run',
      health: { activityType: 'running', isIndoor: false },
    };
    assert.equal(isTreadmillRun(outdoor), false);
    assert.equal(isTreadmillRun(outdoor, TREADMILL_WORKOUT), true);
    assert.equal(isTreadmillRun({ ...outdoor, isIndoor: true }), true);
    assert.equal(isTreadmillRun({ ...outdoor, health: { activityType: 'running', isIndoor: true } }), true);
    assert.equal(isTreadmillRun({ ...outdoor, sportType: 'VirtualRun' }), true);
    assert.equal(isTreadmillRun({ ...outdoor, name: 'Lunch Treadmill Tempo' }), true);
    assert.equal(isTreadmillRun({ ...outdoor, name: 'Evening Indoor Run' }), true);
  });

  it('parses and formats decimal distance inputs in miles and kilometers', () => {
    assert.equal(parseDistanceInputToMeters('5', 'mi'), 8046.7);
    assert.equal(parseDistanceInputToMeters('5.25', 'mi'), 8449.1);
    assert.equal(parseDistanceInputToMeters('5,25', 'mi'), 8449.1);
    assert.equal(parseDistanceInputToMeters('.5', 'km'), 500);
    assert.equal(parseDistanceInputToMeters('8.42', 'km'), 8420);

    assert.equal(parseDistanceInputToMeters('', 'mi'), null);
    assert.equal(parseDistanceInputToMeters('0', 'mi'), null);
    assert.equal(parseDistanceInputToMeters('-3', 'mi'), null);
    assert.equal(parseDistanceInputToMeters('5 mi', 'mi'), null);
    assert.equal(parseDistanceInputToMeters('1000', 'km'), null);

    assert.equal(formatDistanceInputValue(8046.7, 'mi'), '5.00');
    assert.equal(formatDistanceInputValue(8420, 'km'), '8.42');
  });

  it('sets isIndoor on Strava trainer and VirtualRun activities', () => {
    const trainer = normalizeStravaActivity({
      id: 101,
      name: 'Morning Run',
      type: 'Run',
      sport_type: 'Run',
      start_date: '2026-12-14T13:00:00Z',
      distance: 7000,
      moving_time: 2700,
      elapsed_time: 2700,
      total_elevation_gain: 0,
      average_speed: 7000 / 2700,
      trainer: true,
    });
    assert.equal(trainer.isIndoor, true);

    const virtualRun = normalizeStravaActivity({
      id: 102,
      name: 'Zwift Run',
      sport_type: 'VirtualRun',
      start_date: '2026-12-14T13:00:00Z',
      distance: 8000,
      moving_time: 2700,
      elapsed_time: 2700,
      total_elevation_gain: 0,
      average_speed: 8000 / 2700,
    });
    assert.equal(virtualRun.isIndoor, true);

    const outdoor = normalizeStravaActivity({
      id: 103,
      name: 'Park Loop',
      sport_type: 'Run',
      start_date: '2026-12-14T13:00:00Z',
      distance: 8000,
      moving_time: 2700,
      elapsed_time: 2700,
      total_elevation_gain: 45,
      average_speed: 8000 / 2700,
      trainer: false,
    });
    assert.equal(outdoor.isIndoor, undefined);
  });
});

describe('manual treadmill distance corrections', () => {
  it('validates payloads, defaults reason, preserves prior overrides, and keeps exact confirmations', () => {
    const original = getBaseRunValues(BASE_RUN);

    const bad = buildManualRunCorrection({
      runId: BASE_RUN.id,
      body: { distanceMeters: 0 },
      original,
      nowIso: '2026-12-14T14:00:00Z',
    });
    assert.equal(bad.ok, false);

    // Existing HR override should stay intact when correcting distance
    const existing: RunCorrection = {
      runId: BASE_RUN.id,
      reason: 'Fixed chest strap spike',
      overrides: { averageHeartrate: 140 },
      originalSnapshot: original,
      source: 'coach_chat',
      createdAt: '2026-12-14T13:50:00Z',
      updatedAt: '2026-12-14T13:50:00Z',
    };
    const merged = buildManualRunCorrection({
      runId: BASE_RUN.id,
      body: { distanceMeters: 8046.7 },
      original,
      existing,
      nowIso: '2026-12-14T14:00:00Z',
    });
    assert.equal(merged.ok, true);
    assert.equal(merged.correction.overrides.distanceMeters, 8046.7);
    assert.equal(merged.correction.overrides.averageHeartrate, 140);
    assert.equal(merged.correction.reason, 'Fixed chest strap spike');

    // Fresh distance correction defaults reason to "Treadmill distance" and keeps distance even if equal to watch
    const confirmed = buildManualRunCorrection({
      runId: BASE_RUN.id,
      body: { distanceMeters: original.distanceMeters },
      original,
      nowIso: '2026-12-14T14:00:00Z',
    });
    assert.equal(confirmed.ok, true);
    assert.equal(confirmed.correction.reason, DEFAULT_TREADMILL_DISTANCE_REASON);
    assert.equal(confirmed.correction.overrides.distanceMeters, original.distanceMeters);
  });

  it('updates persisted runs, shoe mileage, and matched plan runs on save and revert', () => {
    db.upsertSyncedRuns([BASE_RUN], { timezone: 'America/Chicago', sourceOverride: 'apple_health' });
    const shoe = db.saveShoe({
      id: 'shoe-1',
      name: 'Pegasus',
      initialDistanceMeters: 0,
      isDefault: false,
      retired: false,
      hasImage: false,
      sortOrder: 0,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    });
    db.setRunShoe(BASE_RUN.id, shoe.id);
    db.saveWeeklyReport({
      id: 'report-1',
      createdAt: '2026-12-13T19:00:00Z',
      weekStartDate: '2026-12-07',
      weekEndDate: '2026-12-13',
      planStartDate: '2026-12-14',
      planEndDate: '2026-12-20',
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
      analysis: { reviewMarkdown: 'Review.', plan: [TREADMILL_WORKOUT] },
    });

    const built = buildManualRunCorrection({
      runId: BASE_RUN.id,
      body: { distanceMeters: 8046.7 },
      original: getBaseRunValues(BASE_RUN),
      nowIso: '2026-12-14T14:00:00Z',
    });
    assert.equal(built.ok, true);
    db.saveRunCorrection(built.correction);

    const corrected = db.getSyncedRunById(BASE_RUN.id, 'apple_health')!;
    assert.equal(hasCorrectedDistance(corrected), true);
    assert.equal(sessionHasCorrectedDistance([corrected]), true);
    assert.equal(corrected.distanceMeters, 8046.7);
    assert.ok(Math.abs(corrected.averageSpeedMps - 8046.7 / 2700) < 0.001);

    const shoes = db.listShoesWithStats({ source: 'apple_health' });
    assert.equal(shoes[0].loggedDistanceMeters, 8046.7);

    const updatedReports = syncMatchedRunsToReports({ dataSource: 'apple_health' });
    assert.equal(updatedReports.length, 1);
    assert.equal(updatedReports[0].analysis.plan[0].matchedRun?.distanceMeters, 8046.7);

    db.deleteRunCorrection(BASE_RUN.id);
    const reverted = db.getSyncedRunById(BASE_RUN.id, 'apple_health')!;
    assert.equal(hasCorrectedDistance(reverted), false);
    assert.equal(reverted.distanceMeters, BASE_RUN.distanceMeters);
  });

  it('includes corrected distance and average pace in effort scoring while omitting watch splits', () => {
    const uncorrectedText = describeWorkoutAndRuns({
      workout: TREADMILL_WORKOUT,
      runs: [BASE_RUN],
      units: 'mi',
    });
    assert.doesNotMatch(uncorrectedText, /- Distance:/);
    assert.doesNotMatch(uncorrectedText, /- Average pace:/);
    assert.doesNotMatch(uncorrectedText, /- Splits:/);

    const correctedRun = applyCorrectionToRun(BASE_RUN, {
      runId: BASE_RUN.id,
      reason: DEFAULT_TREADMILL_DISTANCE_REASON,
      overrides: { distanceMeters: 8046.7 },
      source: 'manual',
      createdAt: '2026-12-14T14:00:00Z',
      updatedAt: '2026-12-14T14:00:00Z',
    });
    const correctedText = describeWorkoutAndRuns({
      workout: TREADMILL_WORKOUT,
      runs: [correctedRun],
      units: 'mi',
    });
    assert.match(correctedText, /- Distance: 5\.00 mi/);
    assert.match(correctedText, /- Average pace: 9:00 \/mi/);
    assert.doesNotMatch(correctedText, /- Splits:/);
    assert.doesNotMatch(correctedText, /- Elevation gain:/);
  });

  it('leaves watch distance and pace out of effort scoring for an indoor run on a day planned outside', () => {
    const { treadmill: _treadmill, ...outdoorWorkout } = TREADMILL_WORKOUT;
    const indoorText = describeWorkoutAndRuns({ workout: outdoorWorkout, runs: [BASE_RUN], units: 'mi' });
    assert.doesNotMatch(indoorText, /- Distance:/);
    assert.doesNotMatch(indoorText, /- Average pace:/);
    assert.doesNotMatch(indoorText, /- Splits:/);
    assert.match(indoorText, /- Where: Indoors, on a treadmill/);
    assert.match(indoorText, /- Average heart rate:/);

    const outdoorRun: StravaRun = { ...BASE_RUN, name: 'Morning Run', health: { activityType: 'running' } };
    const outdoorText = describeWorkoutAndRuns({ workout: outdoorWorkout, runs: [outdoorRun], units: 'mi' });
    assert.match(outdoorText, /- Distance:/);
    assert.match(outdoorText, /- Average pace:/);
    assert.match(outdoorText, /- Splits:/);
    assert.doesNotMatch(outdoorText, /- Where:/);

    // An outdoor warmup and an indoor main run: the session's totals can't be trusted either.
    const sessionText = describeWorkoutAndRuns({
      workout: outdoorWorkout,
      runs: [{ ...outdoorRun, id: 'run-out-1' }, BASE_RUN],
      units: 'mi',
    });
    const [totals, ...perRun] = sessionText.split('RUN 1 OF 2');
    assert.doesNotMatch(totals, /- Distance:|- Average pace:/);
    assert.match(perRun.join(''), /- Splits:/);
  });

  it('applies run distance corrections to Apple Health coach context workouts', () => {
    const upload: HealthWorkoutUpload = {
      id: BASE_RUN.id,
      activityType: 'running',
      isIndoor: true,
      startDate: '2026-12-14T13:00:00Z',
      endDate: '2026-12-14T13:45:00Z',
      timeZone: 'America/Chicago',
      durationSeconds: 2700,
      distanceMeters: 7050,
      stats: { heartRate: { avg: 144, min: 120, max: 158 } },
    };
    const correction: RunCorrection = {
      runId: BASE_RUN.id,
      reason: DEFAULT_TREADMILL_DISTANCE_REASON,
      overrides: { distanceMeters: 8046.7 },
      source: 'manual',
      createdAt: '2026-12-14T14:00:00Z',
      updatedAt: '2026-12-14T14:00:00Z',
    };
    const ctx = buildHealthCoachContextFromData({
      todayIso: '2026-12-14',
      timezone: 'America/Chicago',
      workouts: [upload],
      daily: [],
      runCorrections: [correction],
    });
    assert.equal(ctx.workouts.length, 1);
    assert.equal(ctx.workouts[0].distanceMeters, 8046.7);
    assert.equal(ctx.workouts[0].averageSpeedMps, Math.round((8046.7 / 2700) * 1000) / 1000);
    assert.equal(
      ctx.workouts[0].efficiencyFactor,
      Math.round((8046.7 / (2700 / 60) / 144) * 1000) / 1000
    );
  });
});

describe('treadmill distance UI rendering', () => {
  it('shows Correct distance on uncorrected treadmill runs and hides distance/pace in PlanVsActual', () => {
    const html = renderToStaticMarkup(
      createElement(DayDetailContent, {
        day: makeDay(BASE_RUN),
        units: 'mi',
        onToggleWorkout: () => {},
        onToggleStrength: () => {},
        onSaveRunCorrection: async () => {},
        onRevertRunCorrection: async () => {},
        onSaveRunNote: async () => {},
      })
    );
    assert.match(html, /Correct distance<\/button>/);
    assert.doesNotMatch(html, /4\.4 mi/);
    assert.doesNotMatch(html, /Edit distance/);
  });

  it('shows corrected distance & pace in PlanVsActual and Edit distance after correcting', () => {
    const correctedRun = applyCorrectionToRun(BASE_RUN, {
      runId: BASE_RUN.id,
      reason: DEFAULT_TREADMILL_DISTANCE_REASON,
      overrides: { distanceMeters: 8046.7 },
      source: 'manual',
      createdAt: '2026-12-14T14:00:00Z',
      updatedAt: '2026-12-14T14:00:00Z',
    });
    const html = renderToStaticMarkup(
      createElement(DayDetailContent, {
        day: makeDay(correctedRun),
        units: 'mi',
        onToggleWorkout: () => {},
        onToggleStrength: () => {},
        onSaveRunCorrection: async () => {},
        onRevertRunCorrection: async () => {},
        onSaveRunNote: async () => {},
      })
    );
    assert.match(html, /5\.0 mi/);
    assert.match(html, /9:00 \/mi/);
    assert.match(html, /Edit distance<\/button>/);
    assert.match(html, /Original Watch Splits/);
    assert.doesNotMatch(html, /Correct distance<\/button>/);
  });

  it('hides watch distance and pace in PlanVsActual for an indoor run on a day planned outside', () => {
    const { treadmill: _treadmill, ...outdoorWorkout } = TREADMILL_WORKOUT;
    const plan: PlannedWorkout = { ...outdoorWorkout, title: 'Easy Run', targetDistanceKm: 8, targetPaceDescription: '9:00 /mi' };
    const html = renderToStaticMarkup(
      createElement(DayDetailContent, {
        day: makeDay(BASE_RUN, plan),
        units: 'mi',
        onToggleWorkout: () => {},
        onToggleStrength: () => {},
        onSaveRunCorrection: async () => {},
        onRevertRunCorrection: async () => {},
        onSaveRunNote: async () => {},
      })
    );
    assert.match(html, /~5\.0 mi/);
    assert.doesNotMatch(html, /4\.4 mi/);
    assert.doesNotMatch(html, /10:1\d \/mi/);
    assert.match(html, /144 bpm/);
  });

  it('does not show Correct distance on ordinary outdoor runs', () => {
    const outdoor: StravaRun = {
      ...BASE_RUN,
      name: 'Morning Run',
      health: { activityType: 'running', isIndoor: false },
    };
    const outdoorWorkout: PlannedWorkout = {
      ...TREADMILL_WORKOUT,
      title: 'Easy Run',
      treadmill: undefined,
      targetDistanceKm: 8,
    };
    const html = renderToStaticMarkup(
      createElement(DayDetailContent, {
        day: makeDay(outdoor, outdoorWorkout),
        units: 'mi',
        onToggleWorkout: () => {},
        onToggleStrength: () => {},
        onSaveRunCorrection: async () => {},
        onSaveRunNote: async () => {},
      })
    );
    assert.doesNotMatch(html, /Correct distance<\/button>/);
    assert.doesNotMatch(html, /Edit distance<\/button>/);
  });
});
