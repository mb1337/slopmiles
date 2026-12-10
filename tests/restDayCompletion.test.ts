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
  it('completes rest days at midnight in the schedule timezone', (t) => {
    const beforeMidnight = new Date('2026-12-08T05:59:59Z');
    t.mock.timers.enable({ apis: ['Date'], now: beforeMidnight });
    db.saveScheduleConfig({ timezone: 'America/Chicago' });
    db.saveWeeklyReport(makeReport());

    const rest = () => db.getWeeklyReportById('report-rest-1')!.analysis.plan[0];
    assert.equal(rest().completed, false);
    assert.equal(rest().completionSource, undefined);

    t.mock.timers.tick(1000);
    assert.equal(rest().completed, true);
    db.updateWorkoutCompletion('report-rest-1', 'w-rest', {
      completed: false,
      athleteNotes: 'Felt well rested',
    });
    assert.equal(rest().completed, true);
    assert.equal(rest().athleteNotes, 'Felt well rested');
  });

  it('ignores manual run toggles before and after a synced match', () => {
    const report = makeReport();
    db.saveWeeklyReport(report);
    const patchRun = (completed: boolean) =>
      db.updateWorkoutCompletion(report.id, 'w-easy', { completed })!.analysis.plan[1];
    assert.equal(patchRun(true).completed, false);

    const matchedRun = {
      runId: 'morning-run',
      name: 'Morning run',
      sportType: 'Run',
      startDate: '2026-12-08T14:00:00Z',
      distanceMeters: 8000,
      movingTimeSeconds: 2700,
      averageSpeedMps: 8000 / 2700,
    };
    Object.assign(report.analysis.plan[1], {
      completed: true,
      completionSource: 'synced_run',
      matchedRun,
      dismissedMatchedRunIds: ['legacy-run'],
    });
    db.saveWeeklyReport(report);
    const patched = patchRun(false);
    assert.equal(patched.completed, true);
    assert.equal(patched.completionSource, 'synced_run');
    assert.deepEqual(patched.matchedRun, matchedRun);
    assert.equal('dismissedMatchedRunIds' in patched, false);
  });
});
