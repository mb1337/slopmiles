import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { StravaRun } from '../shared/types.js';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-scheduler-status-test-'));
const mockAgyPath = path.join(tempDataDir, 'mock-agy.mjs');
fs.writeFileSync(
  mockAgyPath,
  `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';

const outputDir = path.join(process.cwd(), 'output');
const assessmentPath = path.join(outputDir, 'assessment.md');
if (fs.existsSync(assessmentPath)) {
  fs.writeFileSync(assessmentPath, '# Mock Assessment\\n\\nSolid base progression.', 'utf8');
}
const reviewPath = path.join(outputDir, 'review.md');
if (fs.existsSync(reviewPath)) {
  fs.writeFileSync(reviewPath, '## Weekly Review\\n\\nConsistent mileage.', 'utf8');
}
const schedulePath = path.join(outputDir, 'schedule.json');
if (fs.existsSync(schedulePath)) {
  const existing = JSON.parse(fs.readFileSync(schedulePath, 'utf8'));
  const filled = existing.map((d) => ({
    date: d.date,
    dayOfWeek: d.dayOfWeek,
    title: 'Easy Aerobic Run',
    workoutType: 'easy',
    targetDurationMinutes: 40,
    targetDistanceKm: 7,
    targetPaceDescription: '9:00 /mi',
    targetHrZone: 'Zone 2',
    rationale: 'Aerobic maintenance.',
    workoutFile: \`workouts/\${d.date}.md\`,
  }));
  fs.writeFileSync(schedulePath, JSON.stringify(filled, null, 2), 'utf8');
  for (const entry of filled) {
    fs.writeFileSync(path.join(outputDir, entry.workoutFile), '40 min easy conversational running.', 'utf8');
  }
}
console.log(JSON.stringify({ status: 'SUCCESS', response: 'Done', duration_seconds: 0.1 }));
`,
  { mode: 0o755 }
);

process.env.DATA_DIR = tempDataDir;
process.env.AGY_CLI_PATH = mockAgyPath;

const dbModule = await import('../server/db.js');
const schedulerModule = await import('../server/services/scheduler.js');

before(() => {
  dbModule.saveDataSource('demo');
  dbModule.saveAgyCliPath(mockAgyPath);
});

after(() => {
  schedulerModule.stopWeeklyScheduler();
  dbModule.closeDb();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

function makeRun(id: string, dateIso: string): StravaRun {
  return {
    id,
    name: 'Easy Run',
    sportType: 'Run',
    startDate: `${dateIso}T14:00:00Z`,
    startDateLocal: `${dateIso}T08:00:00`,
    distanceMeters: 8000,
    movingTimeSeconds: 2600,
    elapsedTimeSeconds: 2650,
    totalElevationGainMeters: 45,
    averageSpeedMps: 3.08,
    averageHeartrate: 142,
    source: 'demo',
  };
}

describe('scheduler active job status across refreshes', () => {
  it('exposes activeJob while an assessment is generating and records lastCompletedJob on success', async () => {
    let resolveRuns!: (runs: StravaRun[]) => void;
    const deferredRuns = new Promise<StravaRun[]>((resolve) => {
      resolveRuns = resolve;
    });

    const jobPromise = schedulerModule.runManualOrCoachAssessment({
      triggerType: 'manual',
      lookbackDaysOverride: 28,
      allowDemoFallback: true,
      now: new Date('2026-12-06T12:00:00Z'),
      fetchRunsOverride: () => deferredRuns,
    });

    // While in flight (e.g., right after a browser refresh), status must expose the running assessment
    const midFlight = schedulerModule.getSchedulerStatus();
    assert.equal(midFlight.isRunningNow, true);
    assert.ok(midFlight.activeJob);
    assert.equal(midFlight.activeJob.kind, 'assessment');
    assert.ok(midFlight.activeJob.id.length > 0);
    assert.ok(Number.isFinite(Date.parse(midFlight.activeJob.startedAt)));

    // Overlapping assessment should be rejected while active
    await assert.rejects(
      () =>
        schedulerModule.runManualOrCoachAssessment({
          allowDemoFallback: true,
          fetchRunsOverride: async () => [],
        }),
      /already in progress/i
    );

    resolveRuns([makeRun('run-1', '2026-12-04')]);
    const assessment = await jobPromise;

    const afterDone = schedulerModule.getSchedulerStatus();
    assert.equal(afterDone.isRunningNow, false);
    assert.equal(afterDone.activeJob, null);
    assert.ok(afterDone.lastCompletedJob);
    assert.equal(afterDone.lastCompletedJob.id, midFlight.activeJob.id);
    assert.equal(afterDone.lastCompletedJob.kind, 'assessment');
    assert.equal(afterDone.lastCompletedJob.status, 'success');
    assert.equal(afterDone.lastCompletedJob.assessmentId, assessment.id);
  });

  it('clears activeJob and records error details when an assessment fails', async () => {
    let rejectRuns!: (err: Error) => void;
    const deferredRuns = new Promise<StravaRun[]>((_resolve, reject) => {
      rejectRuns = reject;
    });

    const jobPromise = schedulerModule.runManualOrCoachAssessment({
      triggerType: 'manual',
      allowDemoFallback: true,
      fetchRunsOverride: () => deferredRuns,
    });

    const midFlight = schedulerModule.getSchedulerStatus();
    assert.equal(midFlight.isRunningNow, true);
    assert.equal(midFlight.activeJob?.kind, 'assessment');

    rejectRuns(new Error('Simulated Strava fetch failure'));
    await assert.rejects(() => jobPromise, /Simulated Strava fetch failure/);

    const afterFail = schedulerModule.getSchedulerStatus();
    assert.equal(afterFail.isRunningNow, false);
    assert.equal(afterFail.activeJob, null);
    assert.equal(afterFail.lastCompletedJob?.id, midFlight.activeJob?.id);
    assert.equal(afterFail.lastCompletedJob?.status, 'error');
    assert.match(afterFail.lastCompletedJob?.message ?? '', /Simulated Strava fetch failure/);
  });

  it('distinguishes initial_assessment vs weekly_review active job kinds', async () => {
    // 1. No weekly reports exist yet -> initial_assessment
    let resolveFirst!: (runs: StravaRun[]) => void;
    const firstRuns = new Promise<StravaRun[]>((resolve) => {
      resolveFirst = resolve;
    });

    const firstPromise = schedulerModule.runManualOrWebhookReview('manual', {
      allowDemoFallback: true,
      now: new Date('2026-12-06T12:00:00Z'),
      fetchRunsOverride: () => firstRuns,
    });

    const firstStatus = schedulerModule.getSchedulerStatus();
    assert.equal(firstStatus.isRunningNow, true);
    assert.equal(firstStatus.activeJob?.kind, 'initial_assessment');

    resolveFirst([makeRun('run-init-1', '2026-12-05')]);
    const firstResult = await firstPromise;

    const afterFirst = schedulerModule.getSchedulerStatus();
    assert.equal(afterFirst.isRunningNow, false);
    assert.equal(afterFirst.activeJob, null);
    assert.equal(afterFirst.lastCompletedJob?.kind, 'initial_assessment');
    assert.equal(afterFirst.lastCompletedJob?.status, 'success');
    assert.equal(afterFirst.lastCompletedJob?.reportId, firstResult.report.id);
    assert.equal(afterFirst.lastCompletedJob?.assessmentId, firstResult.assessment?.id);

    // 2. Now that a weekly report exists -> weekly_review
    let resolveSecond!: (runs: StravaRun[]) => void;
    const secondRuns = new Promise<StravaRun[]>((resolve) => {
      resolveSecond = resolve;
    });

    const secondPromise = schedulerModule.runManualOrWebhookReview('manual', {
      allowDemoFallback: true,
      now: new Date('2026-12-13T12:00:00Z'),
      fetchRunsOverride: () => secondRuns,
    });

    const secondStatus = schedulerModule.getSchedulerStatus();
    assert.equal(secondStatus.isRunningNow, true);
    assert.equal(secondStatus.activeJob?.kind, 'weekly_review');

    resolveSecond([makeRun('run-wk-2', '2026-12-10')]);
    const secondResult = await secondPromise;

    const afterSecond = schedulerModule.getSchedulerStatus();
    assert.equal(afterSecond.isRunningNow, false);
    assert.equal(afterSecond.activeJob, null);
    assert.equal(afterSecond.lastCompletedJob?.kind, 'weekly_review');
    assert.equal(afterSecond.lastCompletedJob?.status, 'success');
    assert.equal(afterSecond.lastCompletedJob?.reportId, secondResult.report.id);
  });
});
