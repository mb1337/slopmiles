import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { WeeklyReportRecord } from '../shared/types.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-rest-day-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeReport(): WeeklyReportRecord {
  return {
    id: 'report-rest-1',
    createdAt: '2026-12-06T20:00:00Z',
    weekStartDate: '2026-11-30',
    weekEndDate: '2026-12-06',
    planStartDate: '2026-12-07',
    planEndDate: '2026-12-13',
    dataSource: 'strava_api',
    generatorMode: 'demo_fallback',
    modelUsed: 'demo',
    triggerType: 'manual',
    runsCount: 0,
    totalDistanceKm: 0,
    totalMovingSeconds: 0,
    totalElevationMeters: 0,
    avgHeartrate: null,
    runsSnapshot: [],
    analysis: {
      reviewMarkdown: '',
      nextWeekTargetMinutes: 45,
      nextWeekTargetDistanceKm: 8,
      plan: [
        {
          id: 'w-rest',
          dayOfWeek: 'Monday',
          date: '2026-12-07',
          title: 'Full Rest',
          workoutType: 'rest',
          targetDistanceKm: 0,
          targetDurationMinutes: 0,
          targetPaceDescription: 'Rest',
          targetHrZone: 'Rest',
          details: 'Take the day completely off.',
          strengthAddon: '',
          rationale: 'Recovery day.',
          completed: true,
          completionSource: 'manual',
        },
        {
          id: 'w-easy',
          dayOfWeek: 'Tuesday',
          date: '2026-12-08',
          title: 'Easy Aerobic Run',
          workoutType: 'easy',
          targetDistanceKm: 8,
          targetDurationMinutes: 45,
          targetPaceDescription: '9:00 /mi',
          targetHrZone: 'Zone 2',
          details: '45 min easy.',
          strengthAddon: '',
          rationale: 'Base building.',
          completed: false,
        },
      ],
    },
  };
}

describe('rest day completion persistence', () => {
  it('normalizes legacy completed rest days on read and prevents marking rest days complete', () => {
    db.saveWeeklyReport(makeReport());

    const loaded = db.getWeeklyReportById('report-rest-1');
    assert.ok(loaded);
    const loadedRest = loaded.analysis.plan.find((w) => w.id === 'w-rest');
    assert.ok(loadedRest);
    assert.equal(loadedRest.completed, false);
    assert.equal(loadedRest.completionSource, undefined);

    const afterRestPatch = db.updateWorkoutCompletion('report-rest-1', 'w-rest', {
      completed: true,
      athleteNotes: 'Felt well rested',
    });
    assert.ok(afterRestPatch);
    const patchedRest = afterRestPatch.analysis.plan.find((w) => w.id === 'w-rest');
    assert.ok(patchedRest);
    assert.equal(patchedRest.completed, false);
    assert.equal(patchedRest.completionSource, undefined);
    assert.equal(patchedRest.athleteNotes, 'Felt well rested');

    const afterRunPatch = db.updateWorkoutCompletion('report-rest-1', 'w-easy', {
      completed: true,
    });
    assert.ok(afterRunPatch);
    const patchedEasy = afterRunPatch.analysis.plan.find((w) => w.id === 'w-easy');
    assert.ok(patchedEasy);
    assert.equal(patchedEasy.completed, true);
    assert.equal(patchedEasy.completionSource, 'manual');
  });
});
