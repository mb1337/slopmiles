import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import type { SyncedRun } from '../shared/types.js';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-scheduler-status-test-'));
const mockAgyPath = path.join(tempDataDir, 'mock-agy.mjs');
const mockRoadmapEndDatePath = path.join(tempDataDir, 'mock-roadmap-end.txt');
const capturedRacesPath = path.join(tempDataDir, 'captured-races.json');
const capturedRunsPath = path.join(tempDataDir, 'captured-runs.json');
const capturedInvocationsPath = path.join(tempDataDir, 'captured-invocations.json');
const slowPhaseDelayPath = path.join(tempDataDir, 'slow-phase-delay.flag');
const failAssessmentFlagPath = path.join(tempDataDir, 'fail-assessment.flag');
const failWeeklyFlagPath = path.join(tempDataDir, 'fail-weekly.flag');

fs.writeFileSync(
  mockAgyPath,
  `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';

fs.copyFileSync('races.json', ${JSON.stringify(capturedRacesPath)});
fs.copyFileSync('context/runs.json', ${JSON.stringify(capturedRunsPath)});
const outputDir = path.join(process.cwd(), 'output');
const endDateFile = ${JSON.stringify(mockRoadmapEndDatePath)};
const configuredEndDate = fs.existsSync(endDateFile)
  ? fs.readFileSync(endDateFile, 'utf8').trim()
  : '';

const assessmentPath = path.join(outputDir, 'assessment.md');
const reviewPath = path.join(outputDir, 'review.md');
const isAssessmentWorkspace = fs.existsSync(assessmentPath);
const isWeeklyWorkspace = fs.existsSync(reviewPath);

if (isAssessmentWorkspace && fs.existsSync(${JSON.stringify(failAssessmentFlagPath)})) {
  process.stderr.write('Simulated end-of-cycle assessment CLI failure\\n');
  process.exit(1);
}

if (isWeeklyWorkspace && fs.existsSync(${JSON.stringify(failWeeklyFlagPath)})) {
  process.stderr.write('Simulated weekly review CLI failure\\n');
  process.exit(1);
}

const traceFile = ${JSON.stringify(capturedInvocationsPath)};
if (fs.existsSync(traceFile)) {
  const entries = JSON.parse(fs.readFileSync(traceFile, 'utf8'));
  const roadmapInRoot = fs.existsSync('roadmap.json')
    ? JSON.parse(fs.readFileSync('roadmap.json', 'utf8'))
    : null;
  const assessmentsInContext = fs.existsSync('context/assessments.json')
    ? JSON.parse(fs.readFileSync('context/assessments.json', 'utf8'))
    : [];
  entries.push({
    kind: isAssessmentWorkspace ? 'assessment' : isWeeklyWorkspace ? 'weekly_review' : 'amend_review',
    roadmapId: roadmapInRoot?.id ?? null,
    roadmapStartDate: roadmapInRoot?.startDate ?? null,
    assessmentIds: assessmentsInContext.map((a) => a.id),
  });
  fs.writeFileSync(traceFile, JSON.stringify(entries), 'utf8');
}

if ((isAssessmentWorkspace || isWeeklyWorkspace) && fs.existsSync(${JSON.stringify(slowPhaseDelayPath)})) {
  await new Promise((resolve) => setTimeout(resolve, 40));
}

if (isAssessmentWorkspace) {
  fs.writeFileSync(assessmentPath, '# Mock Assessment\\n\\nSolid base progression.', 'utf8');
}
if (isWeeklyWorkspace) {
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
            details: 'Consistent easy volume.\\n\\n- Zone 2 aerobic runs\\n\\nBuild durability.',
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
console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Done', duration_seconds: 0.1 } }));
`,
  { mode: 0o755 }
);

process.env.DATA_DIR = tempDataDir;
process.env.AGY_CLI_PATH = mockAgyPath;

const dbModule = await import('../server/db.js');
dbModule.saveCoachEnabled(true);
const schedulerModule = await import('../server/services/scheduler.js');
const usageLimitsModule = await import('../server/services/usageLimits.js');
const { buildEndOfCycleTriggerReason } = await import('../server/services/reviewEngine.js');
const { addDaysIso, buildTrainingWeeks } = await import('../shared/trainingWeeks.js');
const { formatTimestampLocalDate } = await import('../shared/workoutUtils.js');
const { applyCoachChatProposal } = await import('../server/services/coachChat.js');

before(() => {
  dbModule.saveDataSource('demo');
  dbModule.saveAgyCliPath(mockAgyPath);
  dbModule.saveScheduleConfig({ timezone: 'America/Chicago' });
});

after(() => {
  schedulerModule.stopWeeklyScheduler();
  dbModule.closeDb();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

function makeRun(id: string, dateIso: string): SyncedRun {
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

    let resolveFirst!: (runs: SyncedRun[]) => void;
    const firstRuns = new Promise<SyncedRun[]>((resolve) => {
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

    resolveFirst([
      makeRun('run-init-1', '2026-12-05'),
      makeRun('after-initial-assessment', '2026-12-07'),
    ]);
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
    assert.equal(firstResult.assessment?.runsCount, 1);
    assert.ok(firstResult.roadmap);
    assert.equal(firstResult.roadmap.sourceAssessmentId, firstResult.assessment?.id);
    assert.equal(firstResult.roadmap.endDate, '2026-12-27');
    // The first plan has no review to read.
    assert.deepEqual(dbModule.listUnread(), {
      reportIds: [],
      assessmentIds: [firstResult.assessment?.id],
    });

    // 2. Weekly review on 2026-12-13 (mid-cycle) -> NO assessment runs
    let resolveSecond!: (runs: SyncedRun[]) => void;
    const secondRuns = new Promise<SyncedRun[]>((resolve) => {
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

    resolveSecond([
      { ...makeRun('before-week', '2026-12-06'), startDate: '2026-12-07T03:00:00Z' },
      makeRun('run-wk-2', '2026-12-10'),
      makeRun('after-week', '2026-12-14'),
    ]);
    const secondResult = await secondPromise;

    assert.equal(secondResult.assessment, undefined);
    assert.equal(secondResult.roadmap, undefined);
    assert.equal(dbModule.getActiveRoadmap('demo')?.id, firstResult.roadmap.id);
    assert.equal(secondResult.report.weekStartDate, '2026-12-07');
    assert.equal(secondResult.report.weekEndDate, '2026-12-13');
    assert.deepEqual(secondResult.report.runsSnapshot.map((run) => run.id), ['run-wk-2']);
    assert.equal(secondResult.report.totalDistanceKm, 8);
    const contextRuns = JSON.parse(fs.readFileSync(capturedRunsPath, 'utf8')) as {
      id: string;
      inReviewWindow: boolean;
    }[];
    assert.equal(contextRuns.find((run) => run.id === 'before-week')?.inReviewWindow, false);
    assert.equal(contextRuns.find((run) => run.id === 'run-wk-2')?.inReviewWindow, true);

    // 3. Weekly review on 2026-12-20 (still before 2026-12-27) -> still NO assessment
    const thirdResult = await schedulerModule.runManualOrWebhookReview('manual', {
      allowDemoFallback: true,
      now: new Date('2026-12-20T12:00:00Z'),
      fetchRunsOverride: async () => [makeRun('run-wk-3', '2026-12-18')],
    });
    assert.equal(thirdResult.assessment, undefined);
    assert.equal(thirdResult.roadmap, undefined);

    // 4. Weekly review on 2026-12-27 (end of macrocycle!) -> assessment runs FIRST and creates next roadmap before Week 1 is planned
    fs.writeFileSync(mockRoadmapEndDatePath, '2027-03-21', 'utf8');
    fs.writeFileSync(capturedInvocationsPath, '[]', 'utf8');
    fs.writeFileSync(slowPhaseDelayPath, '1', 'utf8');

    const observedJobIds = new Set<string>();
    const observedKinds: string[] = [];
    const poll = setInterval(() => {
      const current = schedulerModule.getSchedulerStatus().activeJob;
      if (current) {
        observedJobIds.add(current.id);
        if (observedKinds[observedKinds.length - 1] !== current.kind) {
          observedKinds.push(current.kind);
        }
      }
    }, 5);

    let fourthResult!: Awaited<ReturnType<typeof schedulerModule.runManualOrWebhookReview>>;
    try {
      fourthResult = await schedulerModule.runManualOrWebhookReview('manual', {
        allowDemoFallback: true,
        now: new Date('2026-12-27T12:00:00Z'),
        fetchRunsOverride: async () => [
          makeRun('before-cycle', '2026-12-06'),
          makeRun('run-wk-4', '2026-12-25'),
          makeRun('after-cycle', '2026-12-28'),
        ],
      });
    } finally {
      clearInterval(poll);
      fs.rmSync(slowPhaseDelayPath, { force: true });
    }

    assert.ok(fourthResult.assessment);
    assert.equal(fourthResult.assessment.triggerType, 'end_of_cycle');
    assert.equal(fourthResult.assessment.windowStartDate, firstResult.roadmap.startDate);
    assert.equal(fourthResult.assessment.windowEndDate, '2026-12-27');
    assert.equal(fourthResult.assessment.runsCount, 1);
    assert.equal(fourthResult.assessment.totalDistanceKm, 8);
    assert.equal(fourthResult.report.assessmentId, fourthResult.assessment.id);
    // End-of-cycle assessment evaluates the first roadmap and produces the next roadmap
    assert.equal(fourthResult.assessment.roadmapId, firstResult.roadmap.id);
    assert.ok(fourthResult.roadmap);
    assert.equal(fourthResult.roadmap.sourceAssessmentId, fourthResult.assessment.id);
    assert.notEqual(fourthResult.roadmap.id, firstResult.roadmap.id);
    assert.equal(fourthResult.roadmap.startDate, '2026-12-28');
    assert.equal(fourthResult.roadmap.endDate, '2027-03-21');
    assert.equal(dbModule.getActiveRoadmap('demo')?.id, fourthResult.roadmap.id);

    // Reading the newest settles the ones it replaced.
    assert.equal(dbModule.listUnread().reportIds[0], fourthResult.report.id);
    assert.ok(dbModule.listUnread().reportIds.length > 1);
    dbModule.markRead('weekly_reports', fourthResult.report.id);
    dbModule.markRead('assessments', fourthResult.assessment.id);
    assert.deepEqual(dbModule.listUnread(), { reportIds: [], assessmentIds: [] });

    // No week shows a review of days without a plan, so nothing could clear its dot.
    const unplanned = {
      ...fourthResult.report,
      id: 'review-of-unplanned-week',
      weekStartDate: '2026-11-16',
      weekEndDate: '2026-11-22',
      createdAt: '2026-11-22T12:00:00.000Z',
    };
    dbModule.saveWeeklyReport(unplanned);
    dbModule.markUnread('weekly_reports', unplanned.id);
    assert.deepEqual(dbModule.listUnread().reportIds, []);
    dbModule.deleteWeeklyReport(unplanned.id);

    // End-of-cycle assessment must complete BEFORE weekly review workspace is invoked,
    // and activeJob must transition assessment -> weekly_review under the SAME job id.
    const invocations = JSON.parse(fs.readFileSync(capturedInvocationsPath, 'utf8')) as Array<{
      kind: string;
      roadmapId: string | null;
      roadmapStartDate: string | null;
      assessmentIds: string[];
    }>;
    assert.equal(invocations.length, 2);
    assert.equal(invocations[0].kind, 'assessment');
    assert.equal(invocations[1].kind, 'weekly_review');
    assert.equal(invocations[1].roadmapId, fourthResult.roadmap.id);
    assert.equal(invocations[1].roadmapStartDate, '2026-12-28');
    assert.ok(invocations[1].assessmentIds.includes(fourthResult.assessment.id));
    fs.rmSync(capturedInvocationsPath, { force: true });

    const afterFourth = schedulerModule.getSchedulerStatus();
    assert.equal(observedJobIds.size, 1);
    assert.equal(afterFourth.lastCompletedJob?.id, [...observedJobIds][0]);
    assert.equal(afterFourth.lastCompletedJob?.kind, 'weekly_review');
    assert.ok(observedKinds.includes('assessment'), `expected to observe assessment phase, got ${observedKinds.join(',')}`);
    assert.equal(observedKinds[observedKinds.length - 1], 'weekly_review');
  });

  it('clears activeJob and records error details when a weekly review fails', async () => {
    let rejectRuns!: (err: Error) => void;
    const deferredRuns = new Promise<SyncedRun[]>((_resolve, reject) => {
      rejectRuns = reject;
    });

    const jobPromise = schedulerModule.runManualOrWebhookReview('manual', {
      allowDemoFallback: true,
      fetchRunsOverride: () => deferredRuns,
    });

    const midFlight = schedulerModule.getSchedulerStatus();
    assert.equal(midFlight.isRunningNow, true);
    assert.equal(midFlight.activeJob?.kind, 'weekly_review');

    rejectRuns(new Error('Simulated run fetch failure'));
    await assert.rejects(() => jobPromise, /Simulated run fetch failure/);

    const afterFail = schedulerModule.getSchedulerStatus();
    assert.equal(afterFail.isRunningNow, false);
    assert.equal(afterFail.activeJob, null);
    assert.equal(afterFail.lastCompletedJob?.id, midFlight.activeJob?.id);
    assert.equal(afterFail.lastCompletedJob?.status, 'error');
    assert.match(afterFail.lastCompletedJob?.message ?? '', /Simulated run fetch failure/);
  });

  it('rejects a stale amendment and keeps the latest workout edits on retry', async () => {
    const report = dbModule.listWeeklyReports(1, 'demo')[0];
    const workout = report.analysis.plan.find((item) => item.workoutType === 'easy');
    assert.ok(workout);
    const deferred = Promise.withResolvers<SyncedRun[]>();
    const now = new Date('2026-12-28T12:00:00Z');
    const amendment = schedulerModule.runChatReviewAmendment({
      reportId: report.id,
      now,
      fetchRunsOverride: () => deferred.promise,
    });

    const edits = { scheduledTime: '13:22', athleteNotes: 'Felt easy' };
    dbModule.updateWorkoutCompletion(report.id, workout.id, edits);
    const runs = [
      ...report.runsSnapshot,
      makeRun('next-week-monday', '2026-12-28'),
      makeRun('after-amendment-window', '2026-12-29'),
    ];
    deferred.resolve(runs);
    await assert.rejects(amendment, /report changed during the amendment/i);

    // Reading the review meanwhile isn't an edit.
    dbModule.markUnread('weekly_reports', report.id);
    const retry = await schedulerModule.runChatReviewAmendment({
      reportId: report.id,
      now,
      fetchRunsOverride: async () => {
        dbModule.markRead('weekly_reports', report.id);
        return runs;
      },
    });
    assert.deepEqual(dbModule.listUnread().reportIds, [report.id]);
    const savedWorkout = retry.report.analysis.plan.find((item) => item.id === workout.id);
    assert.ok(savedWorkout);
    assert.equal(savedWorkout.completed, workout.completed);
    assert.equal(savedWorkout.scheduledTime, edits.scheduledTime);
    assert.equal(savedWorkout.athleteNotes, edits.athleteNotes);
    assert.equal(retry.report.weekEndDate, '2026-12-27');
    assert.deepEqual(retry.report.runsSnapshot.map((run) => run.id), ['run-wk-4']);
  });

  it('runs a scheduled review that came due during an amendment once the amendment ends', async () => {
    const report = dbModule.listWeeklyReports(1, 'demo')[0];
    const deferred = Promise.withResolvers<SyncedRun[]>();
    const amendment = schedulerModule.runChatReviewAmendment({
      reportId: report.id,
      now: new Date('2027-01-03T12:00:00Z'),
      fetchRunsOverride: () => deferred.promise,
    });
    await schedulerModule.triggerScheduledWeeklyReview(new Date('2027-01-04T01:00:00Z'));
    assert.equal(schedulerModule.getSchedulerStatus().activeJob?.kind, 'amendment');

    deferred.resolve(report.runsSnapshot);
    await amendment;
    assert.equal(schedulerModule.getSchedulerStatus().activeJob?.kind, 'weekly_review');
    while (schedulerModule.getSchedulerStatus().isRunningNow) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    const review = dbModule.listWeeklyReports(1, 'demo')[0];
    try {
      assert.notEqual(review.id, report.id);
      assert.equal(review.triggerType, 'scheduled');
      assert.equal(review.planStartDate, '2027-01-04');
    } finally {
      if (review.id !== report.id) dbModule.deleteWeeklyReport(review.id);
    }
  });

  it('commits a combined proposal and review only after the generation and writes succeed', async () => {
    const report = dbModule.listWeeklyReports(1, 'demo')[0];
    const race = dbModule.saveRace({
      id: 'proposal-race',
      name: 'Original 5K',
      date: '2027-01-03',
      distance: '5K',
      createdAt: '2026-12-27T12:00:00Z',
    });
    const message = dbModule.appendCoachChatMessage({
      id: 'combined-proposal',
      sessionId: dbModule.createCoachChatSession().id,
      role: 'assistant',
      content: 'Proposed race removal and review amendment.',
      createdAt: '2026-12-27T12:00:00Z',
      actions: {
        proposal: {
          status: 'pending',
          racesRemoved: [{ id: race.id, name: race.name, date: race.date, distance: race.distance }],
          reviewAmendment: {
            reportId: report.id,
            reason: 'Race cancelled',
            weekStartDate: report.weekStartDate,
            weekEndDate: report.weekEndDate,
            planStartDate: report.planStartDate,
            planEndDate: report.planEndDate,
          },
        },
      },
    });
    const deferred = Promise.withResolvers<SyncedRun[]>();
    const now = new Date('2026-12-29T12:00:00Z');
    const attempt = applyCoachChatProposal(message.id, { now, fetchRunsOverride: () => deferred.promise });
    assert.ok(dbModule.getRaceById(race.id));
    deferred.reject(new Error('Temporary fetch failure'));
    await assert.rejects(attempt, /Temporary fetch failure/);
    assert.ok(dbModule.getRaceById(race.id));
    assert.equal(dbModule.getCoachChatMessageById(message.id)?.actions?.proposal?.status, 'pending');

    const runs = [...report.runsSnapshot, makeRun('new-amendment-run', '2026-12-29')];
    const options = { now, fetchRunsOverride: async () => runs };
    const sqlite = new DatabaseSync(path.join(tempDataDir, 'slopmiles.db'));
    try {
      sqlite.exec(`
        CREATE TRIGGER fail_proposal_commit BEFORE UPDATE OF actions_json ON coach_chat_messages
        BEGIN SELECT RAISE(ABORT, 'Simulated proposal write failure'); END;
      `);
      await assert.rejects(applyCoachChatProposal(message.id, options), /Simulated proposal write failure/);
      assert.ok(dbModule.getRaceById(race.id));
      assert.equal(dbModule.getCoachChatMessageById(message.id)?.actions?.proposal?.status, 'pending');
      assert.equal(dbModule.getWeeklyReportById(report.id)?.amendedAt, report.amendedAt);
      assert.equal(dbModule.getSyncedRunById('new-amendment-run', 'demo'), null);
    } finally {
      sqlite.exec('DROP TRIGGER IF EXISTS fail_proposal_commit');
      sqlite.close();
    }

    const applied = await applyCoachChatProposal(message.id, options);
    assert.equal(applied.message.actions?.proposal?.status, 'applied');
    assert.equal(dbModule.getRaceById(race.id), null);
    assert.equal(dbModule.getWeeklyReportById(report.id)?.amendedAt, now.toISOString());
    assert.deepEqual(JSON.parse(fs.readFileSync(capturedRacesPath, 'utf8')), []);
  });

  it('retries a scheduled review that hit a usage limit once the limit resets, and shows when', () => {
    const now = new Date('2026-12-20T03:00:00Z');
    const limited = new usageLimitsModule.CoachUsageLimitError({
      provider: 'codex_cli',
      resetAt: new Date('2026-12-20T09:04:00Z'),
      detail: "Codex CLI turn failed: You've hit your usage limit.",
      displayTimeZone: 'America/Chicago',
      now,
    });
    try {
      const { retryAt } = schedulerModule.handleScheduledReviewUsageLimit(limited, now, now);
      assert.equal(retryAt, '2026-12-20T09:05:00.000Z');
      assert.equal(schedulerModule.getSchedulerStatus().usageLimitRetryAt, retryAt);
      const delayLogs = () =>
        schedulerModule
          .getSchedulerStatus()
          .recentLogs.filter((log) => log.message.startsWith('Weekly review delayed'))
          .map((log) => log.message);
      assert.match(delayLogs().join('\n'), /usage limit until tomorrow at 3:04 AM.*will try again tomorrow at 3:05 AM\./);

      // A reset too far off to retry before the next week's review leaves it to the athlete.
      const weekly = new usageLimitsModule.CoachUsageLimitError({
        provider: 'codex_cli',
        resetAt: new Date('2026-12-24T09:00:00Z'),
        detail: 'weekly limit',
        now,
      });
      assert.equal(schedulerModule.handleScheduledReviewUsageLimit(weekly, now, now).retryAt, null);
      assert.equal(schedulerModule.getSchedulerStatus().usageLimitRetryAt, null);
      assert.match(delayLogs().join('\n'), /once the limit resets/);

      // A retry that hits a usage limit again does not schedule another retry loop.
      assert.equal(
        schedulerModule.handleScheduledReviewUsageLimit(limited, now, now, { allowRetry: false }).retryAt,
        null
      );
      assert.equal(schedulerModule.getSchedulerStatus().usageLimitRetryAt, null);

      // Pausing the weekly schedule cancels any pending usage-limit retry.
      schedulerModule.handleScheduledReviewUsageLimit(limited, now, now);
      assert.ok(schedulerModule.getSchedulerStatus().usageLimitRetryAt);
      const prevSchedule = dbModule.getScheduleConfig();
      try {
        dbModule.saveScheduleConfig({ enabled: false });
        schedulerModule.refreshWeeklyScheduler();
        assert.equal(schedulerModule.getSchedulerStatus().usageLimitRetryAt, null);
      } finally {
        dbModule.saveScheduleConfig({ enabled: prevSchedule.enabled });
        schedulerModule.stopWeeklyScheduler();
      }
    } finally {
      schedulerModule.resetSchedulerRunState();
    }
  });

  it('computes a future ISO timestamp for enabled schedules and null when disabled', () => {
    const base = dbModule.getScheduleConfig();
    assert.equal(schedulerModule.computeNextRunIso({ ...base, enabled: false }), null);

    const nextIso = schedulerModule.computeNextRunIso({
      ...base,
      enabled: true,
      dayOfWeek: 0,
      hour: 18,
      minute: 0,
      timezone: 'America/Chicago',
    });
    assert.ok(nextIso, 'expected non-null nextRunIso for an enabled schedule');
    const nextDate = new Date(nextIso);
    assert.ok(!Number.isNaN(nextDate.getTime()));
    assert.ok(nextDate.getTime() > Date.now());
  });

  it('rejects invalid schedules and can start with invalid legacy settings', () => {
    const original = dbModule.getScheduleConfig();
    assert.throws(() => dbModule.saveScheduleConfig({ timezone: 'America/Chcago' }), /valid timezone/);
    assert.throws(() => dbModule.saveScheduleConfig({ hour: 24 }), /valid review day and time/);
    assert.deepEqual(dbModule.getScheduleConfig(), original);

    const sqlite = new DatabaseSync(path.join(tempDataDir, 'slopmiles.db'));
    try {
      sqlite.prepare("UPDATE kv_store SET value = ? WHERE key = 'schedule_config'").run(
        JSON.stringify({ ...original, timezone: 'America/Chcago', hour: null })
      );
      assert.doesNotThrow(() => schedulerModule.refreshWeeklyScheduler());
    } finally {
      schedulerModule.stopWeeklyScheduler();
      dbModule.saveScheduleConfig(original);
      sqlite.close();
    }
  });

  it('keeps generating the weekly review when an end-of-cycle assessment fails', async () => {
    fs.writeFileSync(failAssessmentFlagPath, '1', 'utf8');
    try {
      const result = await schedulerModule.runManualOrWebhookReview('manual', {
        allowDemoFallback: true,
        now: new Date('2027-03-21T12:00:00Z'),
        fetchRunsOverride: async () => [makeRun('run-eoc-fail', '2027-03-19')],
      });
      assert.ok(result.report);
      assert.equal(result.assessment, undefined);
      assert.equal(result.roadmap, undefined);
      const after = schedulerModule.getSchedulerStatus();
      assert.equal(after.activeJob, null);
      assert.equal(after.lastCompletedJob?.status, 'success');
      assert.equal(after.lastCompletedJob?.kind, 'weekly_review');
    } finally {
      fs.rmSync(failAssessmentFlagPath, { force: true });
    }
  });

  it('attaches the end-of-cycle assessment to the retry when the weekly review after it fails', async () => {
    fs.writeFileSync(mockRoadmapEndDatePath, '2027-06-20', 'utf8');
    fs.writeFileSync(failWeeklyFlagPath, '1', 'utf8');
    const review = (now: string) =>
      schedulerModule.runManualOrWebhookReview('manual', {
        allowDemoFallback: true,
        now: new Date(now),
        fetchRunsOverride: async () => [makeRun('run-eoc-retry', '2027-03-26')],
      });
    try {
      await assert.rejects(() => review('2027-03-28T12:00:00Z'));
    } finally {
      fs.rmSync(failWeeklyFlagPath, { force: true });
    }
    const assessment = dbModule.listAssessments(1, 'demo')[0];
    assert.equal(assessment.triggerType, 'end_of_cycle');
    assert.equal(dbModule.getActiveRoadmap('demo')?.sourceAssessmentId, assessment.id);

    const retry = await review('2027-03-28T12:10:00Z');
    assert.equal(retry.assessment?.id, assessment.id);
    assert.equal(retry.roadmap?.sourceAssessmentId, assessment.id);
    assert.equal(retry.report.assessmentId, assessment.id);
    assert.equal(
      schedulerModule.getSchedulerStatus().lastCompletedJob?.assessmentId,
      assessment.id
    );
    assert.equal(dbModule.listAssessments(1, 'demo')[0].id, assessment.id);

    // Already reported, so the next review doesn't announce it again.
    const next = await review('2027-04-04T12:00:00Z');
    assert.equal(next.assessment, undefined);
    assert.equal(next.report.assessmentId, undefined);
  });

  // A review run on Saturday 2027-04-10 (Sunday reviews), already planning 2027-04-12..18.
  function makeSaturdayReview(id: string) {
    const base = dbModule.listWeeklyReports(1, 'demo')[0];
    return {
      ...base,
      id,
      createdAt: '2027-04-10T18:00:00Z',
      weekStartDate: '2027-04-05',
      weekEndDate: '2027-04-10',
      planStartDate: '2027-04-12',
      planEndDate: '2027-04-18',
      runsSnapshot: [makeRun('friday', '2027-04-09')],
      analysis: {
        ...base.analysis,
        reviewMarkdown: '## Week so far',
        plan: base.analysis.plan.map((workout, i) => ({
          ...workout,
          id: `mid-week-${i}`,
          date: addDaysIso('2027-04-12', i),
          completed: false,
          completionSource: undefined,
          matchedRun: undefined,
        })),
      },
    };
  }
  const saturdayReviewRuns = [
    makeRun('friday', '2027-04-09'),
    makeRun('sunday-long', '2027-04-11'),
    makeRun('next-monday', '2027-04-12'),
  ];

  it('extends a review written before its week ended, but never into the planned week', async () => {
    const saturdayReview = makeSaturdayReview('rep-mid-week');
    const runs = saturdayReviewRuns;
    try {
      // Amended on the Sunday, and again once the planned week has started.
      for (const now of ['2027-04-11T23:00:00Z', '2027-04-13T18:00:00Z']) {
        dbModule.saveWeeklyReport(saturdayReview);
        const { report } = await schedulerModule.runChatReviewAmendment({
          reportId: saturdayReview.id,
          now: new Date(now),
          fetchRunsOverride: async () => runs,
        });
        assert.equal(report.weekEndDate, '2027-04-11');
        assert.deepEqual(report.runsSnapshot.map((run) => run.id).sort(), ['friday', 'sunday-long']);
      }
    } finally {
      dbModule.deleteWeeklyReport(saturdayReview.id);
    }
  });

  it('amends a review run early when the scheduled review comes, instead of reviewing the week twice', async () => {
    const saturdayReview = makeSaturdayReview('rep-early');
    dbModule.saveWeeklyReport(saturdayReview);
    const reportCount = dbModule.listWeeklyReports(100, 'demo').length;
    try {
      const result = await schedulerModule.runManualOrWebhookReview('webhook', {
        now: new Date('2027-04-11T23:00:00Z'),
        fetchRunsOverride: async () => saturdayReviewRuns,
      });
      assert.equal(result.report.id, saturdayReview.id);
      assert.equal(result.amendment?.amended, true);
      assert.equal(result.report.weekEndDate, '2027-04-11');
      assert.deepEqual(result.report.runsSnapshot.map((run) => run.id).sort(), ['friday', 'sunday-long']);
      assert.equal(dbModule.listWeeklyReports(100, 'demo').length, reportCount);
    } finally {
      dbModule.deleteWeeklyReport(saturdayReview.id);
    }
  });

  it('preserves weekEndDate and excludes next-week runs when follow-up answers amend a closed week', async () => {
    const todayIso = formatTimestampLocalDate(new Date().toISOString(), 'America/Chicago');
    const closedStart = addDaysIso(todayIso, -13);
    const closedEnd = addDaysIso(todayIso, -7);
    const planStart = addDaysIso(todayIso, -6);
    const planEnd = todayIso;
    const inWeekRunDate = addDaysIso(todayIso, -8);
    const nextWeekRunDate = addDaysIso(todayIso, -3);

    const closedRun = {
      ...makeRun('followup-in-week', inWeekRunDate),
      source: 'apple_health' as const,
      distanceMeters: 8000,
    };
    const nextWeekRun = {
      ...makeRun('followup-next-week', nextWeekRunDate),
      source: 'apple_health' as const,
      distanceMeters: 10000,
    };

    const closedReportId = 'rep-followup-closed-week';
    dbModule.saveDataSource('apple_health');
    try {
      dbModule.upsertSyncedRuns([closedRun, nextWeekRun], 'apple_health');
      dbModule.saveWeeklyReport({
        id: closedReportId,
        createdAt: `${closedEnd}T18:00:00Z`,
        dataSource: 'apple_health',
        generatorMode: 'antigravity_cli',
        modelUsed: 'test',
        triggerType: 'scheduled',
        weekStartDate: closedStart,
        weekEndDate: closedEnd,
        planStartDate: planStart,
        planEndDate: planEnd,
        runsCount: 1,
        totalDistanceKm: 8,
        totalMovingSeconds: 2600,
        totalElevationMeters: 45,
        avgHeartrate: 142,
        runsSnapshot: [closedRun],
        analysis: {
          summary: 'Solid closed week.',
          reviewMarkdown: '## Closed Week Review\n\nGood effort.',
          keyHighlights: [],
          warnings: [],
          nextWeekFocus: 'Stay steady.',
          plan: [
            {
              id: 'w-next-day',
              dayOfWeek: 'Thursday',
              date: nextWeekRunDate,
              title: 'Easy Aerobic Run',
              workoutType: 'easy',
              targetDistanceKm: 10,
              targetDurationMinutes: 50,
              targetPaceDescription: '9:00 /mi',
              targetHrZone: 'Z2',
              details: '50 min easy',
              strengthAddon: '',
              rationale: 'Base',
              completed: false,
            },
          ],
          followUpQuestions: [
            { id: 'q1', question: 'How did your legs feel after Sunday?' },
          ],
        },
        followUpAnswers: [
          {
            questionId: 'q1',
            question: 'How did your legs feel after Sunday?',
            answer: 'Fresh and ready to go.',
            answeredAt: new Date().toISOString(),
          },
        ],
      });

      const started = schedulerModule.startFollowUpAnswersAmendment({
        reportId: closedReportId,
        allowDemoFallback: true,
      });
      assert.equal(started, true);

      while (schedulerModule.getSchedulerStatus().isRunningNow) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      const afterStatus = schedulerModule.getSchedulerStatus();
      assert.equal(afterStatus.lastCompletedJob?.status, 'success');
      assert.equal(afterStatus.lastCompletedJob?.kind, 'amendment');

      const amended = dbModule.getWeeklyReportById(closedReportId)!;
      assert.equal(amended.weekStartDate, closedStart);
      assert.equal(amended.weekEndDate, closedEnd);
      assert.deepEqual(amended.runsSnapshot.map((r) => r.id), ['followup-in-week']);
      assert.equal(amended.totalDistanceKm, 8);

      const priorPlanReportId = 'rep-prior-planned-closed-week';
      const priorEnd = addDaysIso(closedStart, -1);
      const priorStart = addDaysIso(closedStart, -7);
      const priorPlanReport: import('../shared/types.js').WeeklyReportRecord = {
        id: priorPlanReportId,
        createdAt: `${priorEnd}T18:00:00Z`,
        dataSource: 'apple_health',
        generatorMode: 'antigravity_cli',
        modelUsed: 'test',
        triggerType: 'scheduled',
        weekStartDate: priorStart,
        weekEndDate: priorEnd,
        planStartDate: closedStart,
        planEndDate: closedEnd,
        runsCount: 0,
        totalDistanceKm: 0,
        totalMovingSeconds: 0,
        totalElevationMeters: 0,
        avgHeartrate: null,
        runsSnapshot: [],
        analysis: {
          summary: 'Prior week.',
          reviewMarkdown: '',
          keyHighlights: [],
          warnings: [],
          nextWeekFocus: '',
          plan: [
            {
              id: 'w-closed-day',
              dayOfWeek: 'Saturday',
              date: inWeekRunDate,
              title: 'Easy Aerobic Run',
              workoutType: 'easy',
              targetDistanceKm: 8,
              targetDurationMinutes: 43,
              targetPaceDescription: '9:00 /mi',
              targetHrZone: 'Z2',
              details: '43 min easy',
              strengthAddon: '',
              rationale: 'Base',
              completed: false,
            },
          ],
        },
      };

      const reviewDayOfWeek = new Date(`${closedEnd}T12:00:00Z`).getUTCDay();
      const weeks = buildTrainingWeeks({
        reports: [amended, priorPlanReport],
        runs: [closedRun, nextWeekRun],
        todayIso,
        reviewDayOfWeek,
        timezone: 'America/Chicago',
        dataSource: 'apple_health',
        runsAreAuthoritative: true,
      });
      const closedWeek = weeks.find((w) => w.endDate === closedEnd);
      const upcomingWeek = weeks.find((w) => w.startDate === planStart);
      assert.ok(closedWeek);
      assert.equal(closedWeek.reviewReport?.id, closedReportId);
      assert.ok(upcomingWeek);
      assert.equal(upcomingWeek.reviewReport, null);
      assert.deepEqual(upcomingWeek.runs.map((r) => r.id), ['followup-next-week']);
    } finally {
      dbModule.deleteAllAppleHealthData();
      dbModule.saveDataSource('demo');
    }
  });

  it('deduplicates race names in end-of-cycle triggerReason', () => {
    assert.equal(
      buildEndOfCycleTriggerReason('Winter Frost 10K', 'Winter Frost 10K'),
      'End of macrocycle (Winter Frost 10K)'
    );
    assert.equal(
      buildEndOfCycleTriggerReason('Winter Frost 10K Build', 'winter frost 10k'),
      'End of macrocycle (Winter Frost 10K Build)'
    );
    assert.equal(
      buildEndOfCycleTriggerReason('Spring Base Block', 'Turkey Trot 5K'),
      'End of macrocycle (Spring Base Block) after Turkey Trot 5K'
    );
    assert.equal(
      buildEndOfCycleTriggerReason('Autumn Build', undefined),
      'End of macrocycle (Autumn Build)'
    );
  });
});
