import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import type { PlannedWorkout, SyncedRun, WeeklyReportRecord } from '../shared/types.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-coach-switch-test-'));
const callsPath = path.join(tmpDir, 'calls.log');
const cliPath = path.join(tmpDir, 'fake-cli.mjs');
fs.writeFileSync(
  cliPath,
  `#!/usr/bin/env node
import fs from 'node:fs';
fs.appendFileSync(${JSON.stringify(callsPath)}, process.argv.slice(2).join(' ') + '\\n');
process.exit(1);
`,
  { mode: 0o755 }
);
process.env.DATA_DIR = tmpDir;
for (const cli of ['AGY', 'CODEX', 'PI', 'CLAUDE']) process.env[`${cli}_CLI_PATH`] = cliPath;
process.env.GEMINI_API_KEY = 'test-key';

const db = await import('../server/db.js');
/** Read before any test changes it. */
const enabledOnFreshInstall = db.isCoachEnabled();
const { runWorkspaceCoachPrompt, checkWorkspaceCoachAvailability } = await import('../server/services/aiProvider.js');
const { CoachOffError } = await import('../server/services/coachSwitch.js');
const { applyCoachChatProposal, runCoachChatTurn } = await import('../server/services/coachChat.js');
const { askDecision, isDecisionsConfigured } = await import('../server/services/decisions.js');
const { startModelRefresh, stopModelRefresh } = await import('../server/services/modelRefresh.js');
const scheduler = await import('../server/services/scheduler.js');
const { queueShoeCuration, stopShoeCuration } = await import('../server/services/shoeCuration.js');
const { saveCoachPlan, saveHandBuiltWorkouts } = await import('../server/services/coachTakeover.js');
const { addDaysIso, buildTrainingWeeks } = await import('../shared/trainingWeeks.js');
const { getLocalDateIso } = await import('../shared/workoutUtils.js');

after(() => {
  scheduler.stopWeeklyScheduler();
  stopModelRefresh();
  stopShoeCuration();
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const workout = (date: string, title: string, extra: Partial<PlannedWorkout> = {}): PlannedWorkout => ({
  id: `${title}-${date}`,
  date,
  dayOfWeek: '',
  title,
  workoutType: 'easy',
  targetDistanceKm: 0,
  targetDurationMinutes: 40,
  targetPaceDescription: '',
  targetHrZone: '',
  details: '',
  rationale: '',
  ...extra,
});

const report = (
  id: string,
  generatorMode: WeeklyReportRecord['generatorMode'],
  plan: PlannedWorkout[],
  extra: Partial<WeeklyReportRecord> = {}
): WeeklyReportRecord => ({
  id,
  createdAt: '2026-12-01T12:00:00Z',
  weekStartDate: '2026-11-23',
  weekEndDate: '2026-11-29',
  planStartDate: plan[0].date,
  planEndDate: plan[plan.length - 1].date,
  dataSource: 'demo',
  generatorMode,
  modelUsed: '',
  triggerType: 'manual',
  runsCount: 0,
  totalDistanceKm: 0,
  totalMovingSeconds: 0,
  totalElevationMeters: 0,
  avgHeartrate: null,
  runsSnapshot: [],
  analysis: { reviewMarkdown: '', plan },
  ...extra,
});

const run: SyncedRun = {
  id: 'run-1',
  name: 'Run',
  sportType: 'Run',
  startDate: '2026-12-02T14:00:00Z',
  startDateLocal: '2026-12-02T08:00:00',
  distanceMeters: 8000,
  movingTimeSeconds: 2600,
  elapsedTimeSeconds: 2650,
  totalElevationGainMeters: 45,
  averageSpeedMps: 3.08,
  source: 'demo',
};

beforeEach(() => {
  db.deleteAllUserData();
  db.saveDataSource('demo');
  db.saveScheduleConfig({ timezone: 'America/Chicago', dayOfWeek: 1 });
});

describe('the coach switch', () => {
  it('starts off on a new install', () => {
    assert.equal(enabledOnFreshInstall, false);
    const settings = db.getAppSettings();
    assert.equal(settings.coachEnabled, false);
  });

  it('stops every way to a model while it is off', async (t) => {
    db.saveCoachEnabled(false);
    const requests: unknown[] = [];
    t.mock.method(globalThis, 'fetch', async (url: unknown) => {
      requests.push(url);
      return new Response('{}');
    });
    const isOff = (err: unknown) => err instanceof CoachOffError;

    for (const provider of ['antigravity_cli', 'codex_cli', 'pi_cli', 'claude_cli'] as const) {
      db.saveAiProvider(provider);
      assert.equal(checkWorkspaceCoachAvailability('weekly_review').available, false, provider);
      await assert.rejects(
        runWorkspaceCoachPrompt({
          task: 'weekly_review',
          prompt: 'Hi',
          workspaceDir: tmpDir,
          // Even one that was checked before the coach was turned off.
          availability: { available: true, previewModelLabel: '', unavailableError: '' },
        } as unknown as Parameters<typeof runWorkspaceCoachPrompt>[0]),
        isOff,
        provider
      );
    }
    for (const trigger of ['manual', 'webhook'] as const) {
      await assert.rejects(async () => scheduler.runManualOrWebhookReview(trigger, {}), isOff);
    }
    await assert.rejects(runCoachChatTurn({ message: 'Hi', allowDemoFallback: false }), /turned off/);
    await assert.rejects(applyCoachChatProposal('msg-1'), isOff);
    assert.equal(isDecisionsConfigured(), false);
    await assert.rejects(askDecision(...(['', []] as unknown as Parameters<typeof askDecision>)), isOff);

    const today = getLocalDateIso(new Date(), 'America/Chicago');
    db.saveWeeklyReport(report('coach', 'claude_cli', [workout(today, 'Easy')]));
    assert.equal(scheduler.startFollowUpAnswersAmendment({ reportId: 'coach', allowDemoFallback: false }), false);
    const amended = await scheduler.maybeTriggerAutoAmendmentForPreviousWeek({ rawRecentRuns: [run] });
    assert.equal(amended.triggered, false);
    db.saveScheduleConfig({ enabled: true });
    scheduler.refreshWeeklyScheduler();
    assert.equal(scheduler.getSchedulerStatus().enabled, false);
    queueShoeCuration('shoe');
    startModelRefresh();
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.deepEqual(requests, []);
    assert.equal(fs.existsSync(callsPath), false, 'no CLI was started');
  });
});

describe('the coach taking over from weeks planned by hand', () => {
  it('starts with an assessment, and replaces only the days it plans', async () => {
    db.saveCoachEnabled(true);
    // The weekly review comes with the coach, also where it was paused before.
    db.saveScheduleConfig({ enabled: false });
    assert.ok(scheduler.getSchedulerStatus().nextRunIso);
    fs.rmSync(cliPath);
    const before = workout('2026-11-30', 'Mine before');
    const done = workout('2026-12-04', 'Mine done', { completed: true, completionSource: 'manual' });
    const later = workout('2026-12-14', 'Mine later');
    db.saveWeeklyReport(report('mine-1', 'manual', [before, workout('2026-12-03', 'Mine'), done]));
    // Newer than the coach's plan will be, and further ahead.
    db.saveWeeklyReport(report('mine-2', 'manual', [later], { createdAt: '2026-12-09T12:00:00Z' }));
    assert.equal(db.getLatestCoachReport('demo'), null);

    const first = await scheduler.runManualOrWebhookReview('manual', {
      allowDemoFallback: true,
      now: new Date('2026-12-03T12:00:00Z'),
      fetchRunsOverride: async () => [run],
    });

    assert.equal(first.assessment?.triggerType, 'initial');
    assert.ok(first.roadmap);
    assert.equal(db.getLatestCoachReport('demo')?.id, first.report.id);
    const covered = first.report.analysis.plan.map(({ date }) => date);
    assert.ok(covered.includes('2026-12-04') && !covered.includes('2026-12-14'));
    assert.deepEqual(db.getWeeklyReportById('mine-1')?.analysis.plan.map(({ title }) => title), [
      'Mine before',
      ...(covered.includes('2026-12-03') ? [] : ['Mine']),
    ]);
    assert.deepEqual(db.getWeeklyReportById('mine-2')?.analysis.plan.map(({ title }) => title), ['Mine later']);
    // What was already done stays.
    const saved = db.getWeeklyReportById(first.report.id);
    assert.equal(saved?.analysis.plan.find(({ date }) => date === '2026-12-04')?.title, 'Mine done');

    // Trimmed hand-built week updates its plan date bounds and never hijacks week.planReport from the coach.
    const trimmed = db.getWeeklyReportById('mine-1');
    assert.equal(trimmed?.planStartDate, '2026-11-30');
    assert.equal(trimmed?.planEndDate, trimmed?.analysis.plan.at(-1)?.date);
    const weeks = buildTrainingWeeks({
      reports: db.listWeeklyReports(-1, 'demo'),
      runs: [run],
      todayIso: '2026-12-03',
      reviewDayOfWeek: 0,
      timezone: 'America/Chicago',
      dataSource: 'demo',
    });
    const currentWeek = weeks.find((w) => w.startDate === '2026-11-30');
    assert.equal(currentWeek?.planReport?.id, first.report.id);

    // Completed strength add-on is also preserved on takeover even if the run isn't completed.
    db.saveWeeklyReport(
      report('mine-strength', 'manual', [
        workout('2026-12-15', 'Easy + Lift', {
          strengthAddon: 'Lift',
          strengthCompleted: true,
          strengthCompletionSource: 'synced_health',
        }),
      ])
    );
    saveCoachPlan(report('coach-next', 'claude_cli', [workout('2026-12-15', 'Coach Run')]));
    const nextCoach = db.getWeeklyReportById('coach-next');
    assert.equal(nextCoach?.analysis.plan.find((w) => w.date === '2026-12-15')?.strengthCompleted, true);
  });

  it('leaves the weeks planned by hand alone when saving the plan fails', () => {
    db.saveWeeklyReport(report('mine', 'manual', [workout('2026-12-03', 'Mine')]));
    const broken = report('coach', 'claude_cli', [workout('2026-12-03', 'Coach')]);
    assert.throws(() => saveCoachPlan({ ...broken, createdAt: null as unknown as string }));
    assert.equal(db.getWeeklyReportById('mine')?.analysis.plan.length, 1);
  });

  it('recomputes nextWeekTargetMinutes when preserving a completed hand-built workout', () => {
    db.saveWeeklyReport(
      report('mine-done', 'manual', [
        workout('2026-12-03', 'Short Shakeout', {
          targetDurationMinutes: 18,
          completed: true,
          completionSource: 'synced_health',
        }),
      ])
    );
    saveCoachPlan(
      report(
        'coach-with-target',
        'claude_cli',
        [
          workout('2026-12-03', 'Coach Easy', { targetDurationMinutes: 15 }),
          workout('2026-12-05', 'Coach Long', { targetDurationMinutes: 70 }),
        ],
        {
          analysis: {
            reviewMarkdown: '',
            nextWeekTargetMinutes: 85,
            plan: [
              workout('2026-12-03', 'Coach Easy', { targetDurationMinutes: 15 }),
              workout('2026-12-05', 'Coach Long', { targetDurationMinutes: 70 }),
            ],
          },
        }
      )
    );
    const saved = db.getWeeklyReportById('coach-with-target');
    assert.equal(saved?.analysis.plan.find((w) => w.date === '2026-12-03')?.targetDurationMinutes, 18);
    assert.equal(saved?.analysis.nextWeekTargetMinutes, 88);
  });

  it('can keep the workouts still ahead in the library, each once', () => {
    const today = getLocalDateIso(new Date(), 'America/Chicago');
    const [tomorrow, dayAfter] = [addDaysIso(today, 1), addDaysIso(today, 2)];
    db.saveWeeklyReport(
      report('mine', 'manual', [
        workout(addDaysIso(today, -1), 'Yesterday'),
        workout(tomorrow, 'Easy', { strengthAddon: 'Lift' }),
        workout(dayAfter, 'Easy'),
      ])
    );
    db.saveWeeklyReport(report('coach', 'claude_cli', [workout(addDaysIso(today, 3), 'Coach')]));
    let id = 0;
    saveHandBuiltWorkouts(() => `saved-${++id}`);
    saveHandBuiltWorkouts(() => `saved-${++id}`);
    assert.deepEqual(
      db.listSavedWorkouts().map(({ workout: saved }) => saved.title).sort(),
      ['Easy', 'Lift']
    );
  });
});
