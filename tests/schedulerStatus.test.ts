import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { StravaRun } from '../shared/types.js';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-scheduler-status-test-'));
const mockAgyPath = path.join(tempDataDir, 'mock-agy.mjs');
const mockNextAssessmentDatePath = path.join(tempDataDir, 'mock-next-date.txt');

fs.writeFileSync(
  mockAgyPath,
  `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';

const outputDir = path.join(process.cwd(), 'output');
const nextDateFile = ${JSON.stringify(mockNextAssessmentDatePath)};
const configuredNextDate = fs.existsSync(nextDateFile)
  ? fs.readFileSync(nextDateFile, 'utf8').trim()
  : '';

const assessmentPath = path.join(outputDir, 'assessment.md');
const isAssessmentWorkspace = fs.existsSync(assessmentPath);
if (isAssessmentWorkspace) {
  fs.writeFileSync(assessmentPath, '# Mock Assessment\\n\\nSolid base progression.', 'utf8');
}
const reviewPath = path.join(outputDir, 'review.md');
if (fs.existsSync(reviewPath)) {
  fs.writeFileSync(reviewPath, '## Weekly Review\\n\\nConsistent mileage.', 'utf8');
}
const nextAssessPath = path.join(outputDir, 'next_assessment.json');
if (fs.existsSync(nextAssessPath) && configuredNextDate) {
  fs.writeFileSync(
    nextAssessPath,
    JSON.stringify(
      {
        scheduledDate: configuredNextDate,
        lookbackWeeks: 12,
        reason: 'Coach scheduled check-in',
        raceId: null,
      },
      null,
      2
    ),
    'utf8'
  );
}
const roadmapPath = path.join(outputDir, 'roadmap.json');
if (fs.existsSync(roadmapPath)) {
  const existingRm = JSON.parse(fs.readFileSync(roadmapPath, 'utf8'));
  const startDate = existingRm.startDate || '2026-12-07';
  const endDate = configuredNextDate || existingRm.endDate || '2027-02-28';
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
            weeksCount: 8,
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

describe('scheduler active job status and scheduled assessments lifecycle', () => {
  it('runs initial assessment, schedules next assessment, allows weekly review reschedule, and runs scheduled assessment when due', async () => {
    // 1. Initial assessment on 2026-12-06 -> coach schedules next assessment for 2026-12-27
    fs.writeFileSync(mockNextAssessmentDatePath, '2026-12-27', 'utf8');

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
    assert.equal(firstResult.scheduledAssessment?.scheduledDate, '2026-12-27');
    assert.equal(dbModule.getScheduledAssessment('demo')?.scheduledDate, '2026-12-27');
    // Initial assessment has no roadmapId of its own, and creates the first upcoming roadmap
    assert.equal(firstResult.assessment?.triggerType, 'initial');
    assert.equal(firstResult.assessment?.roadmapId, undefined);
    assert.ok(firstResult.roadmap);
    assert.equal(firstResult.roadmap.sourceAssessmentId, firstResult.assessment?.id);

    // 2. Weekly review on 2026-12-13 -> coach reschedules next assessment earlier to 2026-12-20
    fs.writeFileSync(mockNextAssessmentDatePath, '2026-12-20', 'utf8');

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
    assert.equal(secondResult.scheduledAssessment?.scheduledDate, '2026-12-20');
    assert.equal(secondResult.scheduledAssessment?.source, 'weekly_review');
    assert.equal(dbModule.getScheduledAssessment('demo')?.scheduledDate, '2026-12-20');

    // 3. Weekly review on 2026-12-20 -> scheduled assessment is DUE, runs automatically, and schedules the following one (2027-03-14)
    fs.writeFileSync(mockNextAssessmentDatePath, '2027-03-14', 'utf8');
    // Don't let weekly review overwrite 2026-12-20 before due check: wait — in our mock,
    // writing 2027-03-14 on weekly review would reschedule it away! Instead, clear the override
    // so weekly review leaves 2026-12-20 unchanged, triggers the assessment, and the assessment
    // falls back to computing a strictly future next scheduled date.
    fs.writeFileSync(mockNextAssessmentDatePath, '', 'utf8');

    const thirdResult = await schedulerModule.runManualOrWebhookReview('manual', {
      allowDemoFallback: true,
      now: new Date('2026-12-20T12:00:00Z'),
      fetchRunsOverride: async () => [makeRun('run-wk-3', '2026-12-18')],
    });

    assert.ok(thirdResult.assessment);
    assert.equal(thirdResult.report.assessmentId, thirdResult.assessment.id);
    // Scheduled assessment evaluates the first roadmap and produces the next roadmap
    assert.equal(thirdResult.assessment.roadmapId, firstResult.roadmap?.id);
    assert.ok(thirdResult.roadmap);
    assert.equal(thirdResult.roadmap.sourceAssessmentId, thirdResult.assessment.id);
    assert.notEqual(thirdResult.roadmap.id, firstResult.roadmap?.id);
    assert.ok(thirdResult.scheduledAssessment);
    assert.ok(thirdResult.scheduledAssessment.scheduledDate > '2026-12-20');
    assert.equal(thirdResult.scheduledAssessment.source, 'assessment');
    assert.equal(
      dbModule.getScheduledAssessment('demo')?.scheduledDate,
      thirdResult.scheduledAssessment.scheduledDate
    );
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
