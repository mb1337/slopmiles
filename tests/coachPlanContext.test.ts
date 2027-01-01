import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type {
  AthleteProfile,
  DefaultWorkoutTimes,
  PlannedWorkout,
  SyncedRun,
  WeeklyReportRecord,
} from '../shared/types.js';
import { addDaysIso, getDayOfWeekName } from '../shared/trainingWeeks.js';
import { getLocalDateIso } from '../shared/workoutUtils.js';
import {
  createChatWorkspace,
  createWeeklyReviewWorkspace,
} from '../server/services/coachWorkspace.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-plan-context-test-'));
after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const db = await import('../server/db.js');
const { applyCoachChatProposal, runCoachChatTurn } = await import('../server/services/coachChat.js');

const athlete: AthleteProfile = {
  name: 'Test Runner',
  runDaysPerWeek: 4,
  preferredLongRunDay: 'Sunday',
  units: 'mi',
  injuriesOrConstraints: '',
  coachingPhilosophy: '',
  strengthDaysPerWeek: 0,
  strengthEquipment: '',
  strengthNotes: '',
};

const TIMES: DefaultWorkoutTimes = {
  sunday: '08:00',
  monday: '06:30',
  tuesday: '06:30',
  wednesday: '06:30',
  thursday: '06:30',
  friday: '06:30',
  saturday: '09:00',
};

function makeWorkout(date: string, overrides: Partial<PlannedWorkout> = {}): PlannedWorkout {
  return {
    id: `w-${date}`,
    date,
    dayOfWeek: getDayOfWeekName(date),
    title: 'Easy run',
    workoutType: 'easy',
    targetDistanceKm: 8,
    targetDurationMinutes: 45,
    targetPaceDescription: 'Conversational',
    targetHrZone: '',
    details: 'Run easy.',
    rationale: '',
    completed: false,
    ...overrides,
  };
}

function makeReport(plan: PlannedWorkout[]): WeeklyReportRecord {
  const start = plan[0].date;
  return {
    id: 'report-1',
    createdAt: `${addDaysIso(start, -1)}T12:00:00Z`,
    weekStartDate: addDaysIso(start, -7),
    weekEndDate: addDaysIso(start, -1),
    planStartDate: start,
    planEndDate: plan[plan.length - 1].date,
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
    analysis: {
      reviewMarkdown: '# Steady week',
      nextWeekTargetMinutes: 90,
      nextWeekTargetDistanceKm: 16,
      plan,
    },
  };
}

const readJson = (dir: string, ...rel: string[]) =>
  JSON.parse(fs.readFileSync(path.join(dir, ...rel), 'utf8'));

describe('athlete plan details for the coach', () => {
  const plan = [
    makeWorkout('2026-12-07', { scheduledTime: '18:15', athleteNotes: 'Calf tight, cut it short.' }),
    makeWorkout('2026-12-08', { athleteNotes: '  ' }),
    makeWorkout('2026-12-09', { workoutType: 'rest', title: 'Rest', targetDurationMinutes: 0, targetDistanceKm: 0 }),
  ];
  const report = makeReport(plan);

  it('shows times and notes in the chat plan and ignores edits to them', () => {
    const ws = createChatWorkspace({
      todayIso: '2026-12-08',
      athlete,
      activeReport: report,
      defaultWorkoutTimes: TIMES,
      allReports: [report],
      liveRuns: [],
      races: [],
      memories: [],
    });
    try {
      const schedule = readJson(ws.dir, 'plan', 'schedule.json');
      assert.equal(schedule[0].scheduledTime, '18:15');
      assert.equal(schedule[0].athleteNotes, 'Calf tight, cut it short.');
      assert.equal(schedule[1].scheduledTime, '06:30');
      assert.ok(!('athleteNotes' in schedule[1]));
      assert.ok(!('scheduledTime' in schedule[2]));
      assert.match(ws.instructions, /`scheduledTime` .* are read-only/);

      schedule[1].scheduledTime = '20:00';
      schedule[1].athleteNotes = 'Written by the coach';
      fs.writeFileSync(path.join(ws.dir, 'plan', 'schedule.json'), JSON.stringify(schedule));
      assert.deepEqual(ws.readChanges().workouts, []);

      schedule[1].title = 'Tempo run';
      fs.writeFileSync(path.join(ws.dir, 'plan', 'schedule.json'), JSON.stringify(schedule));
      const [change] = ws.readChanges().workouts;
      assert.equal(change.patch.title, 'Tempo run');
      assert.ok(!('scheduledTime' in change.patch));
      assert.ok(!('athleteNotes' in change.patch));
    } finally {
      ws.cleanup();
    }
  });

  it('shows a second run and a skip, and stages changes to the second run', async () => {
    const today = getLocalDateIso(new Date(), 'America/New_York');
    const [mon, tue, wed] = [1, 2, 3].map((n) => addDaysIso(today, n));
    const second = makeWorkout(mon, { id: 'second', title: 'Easy evening run', targetDurationMinutes: 25, targetDistanceKm: 4, scheduledTime: '18:00', scheduledTimeCustomized: true });
    const doubles = makeReport([
      makeWorkout(mon, { skipped: ['main'], secondRun: second }),
      makeWorkout(tue, { secondRun: { ...second, id: 'done', date: tue, completed: true, completionSource: 'manual' } }),
      makeWorkout(wed),
    ]);
    db.saveDataSource('apple_health');
    db.saveWeeklyReport(doubles);
    const ws = createChatWorkspace({
      todayIso: today,
      athlete,
      activeReport: db.getWeeklyReportById('report-1'),
      defaultWorkoutTimes: TIMES,
      allReports: [doubles],
      liveRuns: [],
      races: [],
      memories: [],
    });
    const file = path.join(ws.dir, 'plan', 'schedule.json');
    const validate = () => execFileSync(process.execPath, ['tools/validate.mjs'], { cwd: ws.dir, encoding: 'utf8', stdio: 'pipe' });
    try {
      const schedule = readJson(ws.dir, 'plan', 'schedule.json');
      assert.deepEqual([schedule[0].skipped, schedule[0].secondRun.title, schedule[0].secondRun.scheduledTime], [['main'], 'Easy evening run', '18:00']);
      assert.deepEqual(ws.readChanges().workouts, [], 'nothing changes by itself');

      schedule[0].secondRun.targetDurationMinutes = 35;
      delete schedule[1].secondRun;
      schedule[2].secondRun = { title: 'Shakeout', workoutType: 'strength', targetDurationMinutes: 20, targetDistanceKm: 3, details: 'Very easy.' };
      fs.writeFileSync(file, JSON.stringify(schedule));
      assert.throws(validate, /secondRun: workoutType must be a run/);
      schedule[2].secondRun.workoutType = 'recovery';
      fs.writeFileSync(file, JSON.stringify(schedule));
      assert.match(validate(), /Running: 5 runs, 190 min/);

      const { workouts } = ws.readChanges();
      assert.deepEqual(workouts.map(({ date }) => date).sort(), [mon, tue, wed]);
      assert.match(workouts.find(({ date }) => date === wed)!.changeSummary, /second run added: Shakeout, 20m/);

      const session = db.createCoachChatSession('Doubles');
      db.appendCoachChatMessage({
        id: 'doubles', sessionId: session.id, role: 'assistant', content: 'Done', createdAt: new Date().toISOString(),
        actions: { proposal: { status: 'pending', reportId: 'report-1', workouts } },
      } as Parameters<typeof db.appendCoachChatMessage>[0]);
      await applyCoachChatProposal('doubles');
      const [first, kept, added] = db.getWeeklyReportById('report-1')!.analysis.plan;
      assert.deepEqual([first.skipped, first.secondRun?.id, first.secondRun?.targetDurationMinutes, first.secondRun?.scheduledTime], [['main'], 'second', 35, '18:00']);
      assert.equal(kept.secondRun?.completed, true, 'a second run that is done stays');
      assert.deepEqual([added.secondRun?.title, added.secondRun?.date, added.secondRun?.scheduledTime], ['Shakeout', wed, '17:00']);
    } finally {
      ws.cleanup();
      db.deleteAllUserData();
    }
  });

  const matched = (runId: string, distanceMeters: number, movingTimeSeconds: number, averageHeartrate: number) => ({
    runId,
    name: runId,
    sportType: 'Run',
    startDate: '2026-12-07T13:00:00Z',
    distanceMeters,
    movingTimeSeconds,
    averageSpeedMps: distanceMeters / movingTimeSeconds,
    averageHeartrate,
  });

  it('shows times in weekly reviews for the reviewed week and the new plan', () => {
    const ws = createWeeklyReviewWorkspace({
      todayIso: '2026-12-13',
      lookbackDays: 7,
      isInitialReview: false,
      athlete,
      runs: [],
      previousReports: [report],
      races: [],
      memories: [],
      planDates: [
        { dayOfWeek: 'Monday', date: '2026-12-14' },
        { dayOfWeek: 'Saturday', date: '2026-12-19' },
      ],
      previousPlanWorkouts: [
        {
          ...plan[0],
          matchedRun: matched('race', 5000, 1200, 180),
          matchedRuns: [matched('warmup', 2000, 720, 130), matched('race', 5000, 1200, 180)],
        },
        ...plan.slice(1),
      ],
      hasPlannedPreviousWeek: true,
      defaultWorkoutTimes: TIMES,
    });
    try {
      const previous = readJson(ws.dir, 'previous_plan.json');
      assert.equal(previous[0].scheduledTime, '18:15');
      assert.equal(previous[0].athleteNotes, 'Calf tight, cut it short.');
      assert.deepEqual(
        previous[0].matchedRuns.map((run: { runId: string }) => run.runId),
        ['warmup', 'race']
      );
      assert.deepEqual(
        [previous[0].sessionTotals.distanceKm, previous[0].sessionTotals.movingMinutes, previous[0].sessionTotals.averageHeartrate],
        [7, 32, 161.3]
      );
      assert.deepEqual(
        readJson(ws.dir, 'output', 'schedule.json').map((d: { scheduledTime: string }) => d.scheduledTime),
        ['06:30', '09:00']
      );
    } finally {
      ws.cleanup();
    }
  });

  it('puts times and notes in the chat prompt', async () => {
    const promptPath = path.join(tmpDir, 'prompt.txt');
    const agyPath = path.join(tmpDir, 'mock-agy.mjs');
    fs.writeFileSync(
      agyPath,
      `#!${process.execPath}
import fs from 'node:fs';
const args = process.argv.slice(2);
if (!process.cwd().includes('slopmiles-summary-')) {
  fs.writeFileSync(${JSON.stringify(promptPath)}, args[args.indexOf('-p') + 1]);
}
process.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'ok' } }));
`,
      { mode: 0o755 }
    );
    const today = getLocalDateIso(new Date(), db.getScheduleConfig().timezone);
    db.saveDataSource('apple_health');
    db.saveAiProvider('antigravity_cli');
    db.saveAgyCliPath(agyPath);
    db.saveLiveRunsCache({
      source: 'apple_health',
      lookbackDays: 7,
      fetchedAt: new Date().toISOString(),
      runs: [],
    });
    db.saveWeeklyReport(
      makeReport([
        makeWorkout(today, { scheduledTime: '18:15', athleteNotes: 'Calf\ntight.' }),
        makeWorkout(addDaysIso(today, 1), { scheduledTime: '06:30', athleteNotes: 'x'.repeat(300) }),
      ])
    );
    await runCoachChatTurn({ message: 'Should I still run?', allowDemoFallback: false });

    const prompt = fs.readFileSync(promptPath, 'utf8');
    assert.match(prompt, new RegExp(`\\[${today} \\w{3} 18:15 · .*Easy run .*athlete note: "Calf tight\\."`));
    assert.match(prompt, /06:30 · .*"x{200}\.\.\. \[full note in plan\/schedule\.json\]"/);

    // A review run early plans next week before this one ends: chat works on that plan, the only
    // one its proposals can apply to (older apps still ask for the plan covering today).
    const tomorrow = addDaysIso(today, 1);
    const early = { ...makeReport([makeWorkout(tomorrow)]), id: 'report-early' };
    db.saveWeeklyReport(early);
    try {
      const turn = await runCoachChatTurn({ message: 'Move Wednesday?', allowDemoFallback: false });
      assert.match(fs.readFileSync(promptPath, 'utf8'), new RegExp(`Plan ${tomorrow}\\.\\.${tomorrow}`));
      assert.equal(turn.assistantMessage.reportId, early.id);
    } finally {
      db.deleteWeeklyReport(early.id);
    }
  });

  it('tells the coach to stage concrete workout changes from advice and applies them cleanly', async () => {
    const ws = createChatWorkspace({
      todayIso: '2026-12-08',
      athlete,
      activeReport: report,
      defaultWorkoutTimes: TIMES,
      allReports: [report],
      liveRuns: [],
      races: [],
      memories: [],
    });
    try {
      assert.match(
        ws.instructions,
        /When your advice recommends a concrete change to an upcoming editable workout/
      );
      assert.match(
        ws.instructions,
        /stage that edit in `plan\/schedule\.json` and `plan\/workouts\/<date>\.md` in the same turn/
      );
      assert.match(ws.instructions, /For pure what-if questions or advice that does not change an upcoming workout/);
      const planChangesSkill = fs.readFileSync(
        path.join(ws.dir, '.agents', 'skills', 'plan-changes', 'SKILL.md'),
        'utf8'
      );
      assert.match(
        planChangesSkill,
        /days the athlete asked to change or that your advice recommends changing/
      );
      assert.match(planChangesSkill, /remove `structure`/);
    } finally {
      ws.cleanup();
    }

    const today = getLocalDateIso(new Date(), db.getScheduleConfig().timezone);
    const thursday = addDaysIso(today, 1);
    const agyPath = path.join(tmpDir, 'mock-agy-advice.mjs');
    fs.writeFileSync(
      agyPath,
      `#!${process.execPath}
import fs from 'node:fs';
const schedule = JSON.parse(fs.readFileSync('plan/schedule.json', 'utf8'));
const target = schedule.find((d) => d.date === ${JSON.stringify(thursday)});
Object.assign(target, {
  title: 'Rest',
  workoutType: 'rest',
  targetDurationMinutes: 0,
  targetDistanceKm: 0,
  targetPaceDescription: '',
  targetHrZone: '',
  rationale: 'Let the Achilles settle instead of loading it with intervals.',
});
delete target.structure;
fs.writeFileSync('plan/schedule.json', JSON.stringify(schedule, null, 2));
fs.writeFileSync('plan/workouts/' + target.date + '.md', '');
process.stdout.write(JSON.stringify({ event: 'result', result: {
  status: 'SUCCESS',
  response: "Skip Thursday's 4 × 4 so the Achilles can settle. I've proposed switching Thursday to rest.",
} }));
`,
      { mode: 0o755 }
    );
    db.saveDataSource('apple_health');
    db.saveAiProvider('antigravity_cli');
    db.saveAgyCliPath(agyPath);
    db.saveLiveRunsCache({
      source: 'apple_health',
      lookbackDays: 7,
      fetchedAt: new Date().toISOString(),
      runs: [],
    });
    db.saveWeeklyReport(
      makeReport([
        makeWorkout(today),
        makeWorkout(thursday, {
          title: '4 × 4 min intervals',
          workoutType: 'intervals',
          targetDurationMinutes: 50,
          targetDistanceKm: 9,
          structure: {
            warmup: { durationSeconds: 900 },
            blocks: [
              {
                repeat: 4,
                steps: [
                  { purpose: 'work', durationSeconds: 240, minSpeedMps: 4.0, maxSpeedMps: 4.15 },
                  { purpose: 'recovery', durationSeconds: 180 },
                ],
              },
            ],
            cooldown: { durationSeconds: 600 },
          },
        }),
      ])
    );

    const turn = await runCoachChatTurn({
      message: 'My Achilles is sore today — should I still do Thursday 4 × 4?',
      allowDemoFallback: false,
    });
    const staged = turn.assistantMessage.actions?.proposal;
    assert.equal(staged?.status, 'pending');
    assert.equal(staged?.workouts?.length, 1);
    assert.equal(staged?.workouts?.[0].date, thursday);
    assert.equal(staged?.workouts?.[0].newType, 'rest');
    assert.equal(staged?.workouts?.[0].patch.structure, undefined);

    const applied = await applyCoachChatProposal(turn.assistantMessage.id);
    const updatedDay = applied.updatedReport?.analysis.plan.find((w) => w.date === thursday);
    assert.equal(updatedDay?.workoutType, 'rest');
    assert.equal(updatedDay?.targetDurationMinutes, 0);
    assert.equal(updatedDay?.structure, undefined);
  });
});

describe('tools/runs.mjs effort, tags and weather', () => {
  const makeRun = (id: string, overrides: Partial<SyncedRun>): SyncedRun => ({
    id,
    name: id,
    sportType: 'Run',
    startDate: '2026-12-06T14:00:00Z',
    distanceMeters: 8000,
    movingTimeSeconds: 2700,
    elapsedTimeSeconds: 2700,
    totalElevationGainMeters: 10,
    averageSpeedMps: 2.96,
    source: 'apple_health',
    ...overrides,
  });

  it('prints each only when the run has it', () => {
    const ws = createChatWorkspace({
      todayIso: '2026-12-08',
      athlete,
      activeReport: null,
      allReports: [],
      liveRuns: [
        makeRun('tagged', { workoutType: 'long', perceivedExertion: 7 }),
        makeRun('plain', { workoutType: 'default' }),
        makeRun('hot', {
          source: 'apple_health',
          health: { activityType: 'running', temperatureC: 29, humidityPercent: 70 },
        }),
        makeRun('freezing', {
          source: 'apple_health',
          health: { activityType: 'running', temperatureC: 0 },
        }),
      ],
      races: [],
      memories: [],
    });
    try {
      const out = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'runs.mjs')], {
        encoding: 'utf8',
      });
      const line = (id: string) => out.split('\n').find((l) => l.includes(`id=${id}`)) ?? '';
      assert.match(line('tagged'), /\(Run, tagged long run\).*\| RPE 7\/10/);
      assert.match(line('plain'), /\(Run\) 45m/);
      assert.doesNotMatch(line('plain'), /RPE|tagged|humidity/);
      assert.match(line('hot'), / \| 84F, 70% humidity$/);
      assert.match(line('freezing'), / \| 32F$/);
    } finally {
      ws.cleanup();
    }
  });
});

describe('weather outlook', () => {
  const planDates = [
    { dayOfWeek: 'Monday', date: '2026-12-14' },
    { dayOfWeek: 'Tuesday', date: '2026-12-15' },
  ];
  const instructionsFor = (
    location: string | undefined,
    extra: Partial<Parameters<typeof createWeeklyReviewWorkspace>[0]> = {}
  ) => {
    const ws = createWeeklyReviewWorkspace({
      todayIso: '2026-12-13',
      lookbackDays: 7,
      isInitialReview: false,
      athlete: { ...athlete, location },
      runs: [],
      previousReports: [],
      races: [],
      memories: [],
      planDates,
      ...extra,
    });
    try {
      return fs.readFileSync(path.join(ws.dir, 'INSTRUCTIONS.md'), 'utf8');
    } finally {
      ws.cleanup();
    }
  };

  it('asks for the forecast over the plan dates when a location is set', () => {
    for (const isInitialReview of [false, true]) {
      const text = instructionsFor('Denver, CO', { isInitialReview });
      assert.match(text, /## Weather Outlook\nThe athlete usually runs in "Denver, CO"\./);
      assert.match(text, /forecast there for 2026-12-14 to 2026-12-15/);
      assert.match(text, /put that run on the treadmill \(`treadmill: true`\)/);
    }
  });

  it('leaves weather out when no location is set', () => {
    assert.doesNotMatch(instructionsFor(undefined), /weather outlook/i);
    assert.doesNotMatch(instructionsFor('  '), /weather outlook/i);
  });

  it('keeps the location on one line', () => {
    assert.match(instructionsFor('Denver\n## Rules'), /usually runs in "Denver ## Rules"\./);
  });

  it('does not reshuffle an existing plan for weather alone', () => {
    const baseReport = makeReport(planDates.map((d) => makeWorkout(d.date)));
    const text = instructionsFor('Denver, CO', {
      amendment: {
        baseReport,
        sinceIso: baseReport.createdAt,
        extendedWeekEndDate: baseReport.weekEndDate,
        addedRuns: [],
        updatedRuns: [],
        addedOrUpdatedCorrections: [],
        addedOrUpdatedMemories: [],
        addedRaces: [],
        athleteProfileUpdated: false,
        otherContextUpdated: false,
      },
    });
    assert.match(text, /Do not change days because of weather alone/);
  });
});
