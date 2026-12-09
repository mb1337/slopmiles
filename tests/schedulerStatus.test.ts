import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { StravaRun } from '../shared/types.js';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-scheduler-status-test-'));
const mockAgyPath = path.join(tempDataDir, 'mock-agy.mjs');
const mockRoadmapEndDatePath = path.join(tempDataDir, 'mock-roadmap-end.txt');

fs.writeFileSync(
  mockAgyPath,
  `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';

const outputDir = path.join(process.cwd(), 'output');
const endDateFile = ${JSON.stringify(mockRoadmapEndDatePath)};
const configuredEndDate = fs.existsSync(endDateFile)
  ? fs.readFileSync(endDateFile, 'utf8').trim()
  : '';

const assessmentPath = path.join(outputDir, 'assessment.md');
if (fs.existsSync(assessmentPath)) {
  fs.writeFileSync(assessmentPath, '# Mock Assessment\\n\\nSolid base progression.', 'utf8');
}
const reviewPath = path.join(outputDir, 'review.md');
if (fs.existsSync(reviewPath)) {
  fs.writeFileSync(reviewPath, '## Weekly Review\\n\\nConsistent mileage.', 'utf8');
}
const roadmapPath = path.join(outputDir, 'roadmap.json');
if (fs.existsSync(roadmapPath)) {
  const existingRm = JSON.parse(fs.readFileSync(roadmapPath, 'utf8'));
  const startDate = existingRm.startDate || '2026-12-07';
  const endDate = configuredEndDate || existingRm.endDate || '2027-02-28';
  fs.writeFileSync(
    roadmapPath,
    JSON.stringify(
      {
        title: 'Mock Macrocycle Roadmap',
        summary: 'Structured aerobic progression.',
        startDate,
        endDate,
        goalRaceId: null,
        phases: [
          {
            id: 'phase-1',
            name: 'Aerobic Base',
            phaseType: 'base',
            startDate,
            endDate,
            weeksCount: 3,
            targetWeeklyMinutesMin: 220,
            targetWeeklyMinutesMax: 260,
            focus: 'Consistent easy volume.',
            keyWorkouts: ['Zone 2 aerobic runs'],
            details: 'Build durability.',
          },
        ],
      },
      null,
      2
    ),
    'utf8'
  );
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

describe('scheduler active job status and end-of-macrocycle assessment lifecycle', () => {
  it('runs initial assessment + roadmap, never runs mid-cycle assessments, and runs end-of-cycle assessment when the macrocycle ends', async () => {
    // 1. Initial assessment on 2026-12-06 -> coach designs first macrocycle ending 2026-12-27
    fs.writeFileSync(mockRoadmapEndDatePath, '2026-12-27', 'utf8');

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

    // Overlapping review should be rejected while active
    await assert.rejects(
      () =>
        schedulerModule.runManualOrWebhookReview('manual', {
          allowDemoFallback: true,
          fetchRunsOverride: async () => [],
        }),
      /already in progress/i
    );

    resolveFirst([makeRun('run-init-1', '2026-12-05')]);
    const firstResult = await firstPromise;

    const afterFirst = schedulerModule.getSchedulerStatus();
    assert.equal(afterFirst.isRunningNow, false);
    assert.equal(afterFirst.activeJob, null);
    assert.equal(afterFirst.lastCompletedJob?.kind, 'initial_assessment');
    assert.equal(afterFirst.lastCompletedJob?.status, 'success');
    assert.equal(afterFirst.lastCompletedJob?.reportId, firstResult.report.id);
    assert.equal(afterFirst.lastCompletedJob?.assessmentId, firstResult.assessment?.id);
    // Initial assessment has no roadmapId of its own, and creates the first upcoming roadmap
    assert.equal(firstResult.assessment?.triggerType, 'initial');
    assert.equal(firstResult.assessment?.roadmapId, undefined);
    assert.ok(firstResult.roadmap);
    assert.equal(firstResult.roadmap.sourceAssessmentId, firstResult.assessment?.id);
    assert.equal(firstResult.roadmap.endDate, '2026-12-27');

    // 2. Weekly review on 2026-12-13 (mid-cycle) -> NO assessment runs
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

    assert.equal(secondResult.assessment, undefined);
    assert.equal(secondResult.roadmap, undefined);
    assert.equal(dbModule.getActiveRoadmap('demo')?.id, firstResult.roadmap.id);

    // 3. Weekly review on 2026-12-20 (still before 2026-12-27) -> still NO assessment
    const thirdResult = await schedulerModule.runManualOrWebhookReview('manual', {
      allowDemoFallback: true,
      now: new Date('2026-12-20T12:00:00Z'),
      fetchRunsOverride: async () => [makeRun('run-wk-3', '2026-12-18')],
    });
    assert.equal(thirdResult.assessment, undefined);
    assert.equal(thirdResult.roadmap, undefined);

    // 4. Weekly review on 2026-12-27 (end of macrocycle!) -> assessment runs automatically and creates next roadmap
    fs.writeFileSync(mockRoadmapEndDatePath, '2027-03-21', 'utf8');

    const fourthResult = await schedulerModule.runManualOrWebhookReview('manual', {
      allowDemoFallback: true,
      now: new Date('2026-12-27T12:00:00Z'),
      fetchRunsOverride: async () => [makeRun('run-wk-4', '2026-12-25')],
    });

    assert.ok(fourthResult.assessment);
    assert.equal(fourthResult.assessment.triggerType, 'end_of_cycle');
    assert.equal(fourthResult.assessment.windowStartDate, firstResult.roadmap.startDate);
    assert.equal(fourthResult.assessment.windowEndDate, '2026-12-27');
    assert.equal(fourthResult.report.assessmentId, fourthResult.assessment.id);
    // End-of-cycle assessment evaluates the first roadmap and produces the next roadmap
    assert.equal(fourthResult.assessment.roadmapId, firstResult.roadmap.id);
    assert.ok(fourthResult.roadmap);
    assert.equal(fourthResult.roadmap.sourceAssessmentId, fourthResult.assessment.id);
    assert.notEqual(fourthResult.roadmap.id, firstResult.roadmap.id);
    assert.equal(fourthResult.roadmap.startDate, '2026-12-28');
    assert.equal(fourthResult.roadmap.endDate, '2027-03-21');
    assert.equal(dbModule.getActiveRoadmap('demo')?.id, fourthResult.roadmap.id);
  });

  it('clears activeJob and records error details when a weekly review fails', async () => {
    let rejectRuns!: (err: Error) => void;
    const deferredRuns = new Promise<StravaRun[]>((_resolve, reject) => {
      rejectRuns = reject;
    });

    const jobPromise = schedulerModule.runManualOrWebhookReview('manual', {
      allowDemoFallback: true,
      fetchRunsOverride: () => deferredRuns,
    });

    const midFlight = schedulerModule.getSchedulerStatus();
    assert.equal(midFlight.isRunningNow, true);
    assert.equal(midFlight.activeJob?.kind, 'weekly_review');

    rejectRuns(new Error('Simulated Strava fetch failure'));
    await assert.rejects(() => jobPromise, /Simulated Strava fetch failure/);

    const afterFail = schedulerModule.getSchedulerStatus();
    assert.equal(afterFail.isRunningNow, false);
    assert.equal(afterFail.activeJob, null);
    assert.equal(afterFail.lastCompletedJob?.id, midFlight.activeJob?.id);
    assert.equal(afterFail.lastCompletedJob?.status, 'error');
    assert.match(afterFail.lastCompletedJob?.message ?? '', /Simulated Strava fetch failure/);
  });
});
