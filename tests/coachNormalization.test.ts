import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type {
  AssessmentRecord,
  AthleteProfile,
  CoachMemory,
  RunCorrection,
  RunNote,
  SyncedRun,
  WeeklyReportRecord,
} from '../shared/types.js';
import {
  createAssessmentWorkspace,
  createChatWorkspace,
  createWeeklyReviewWorkspace,
} from '../server/services/coachWorkspace.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-coach-norm-test-'));
const capturedPromptPath = path.join(tmpDir, 'captured-prompt.txt');
const capturedHistoryPath = path.join(tmpDir, 'captured-history.md');
const mockAgyPath = path.join(tmpDir, 'mock-agy.mjs');

fs.writeFileSync(
  mockAgyPath,
  `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';

const pIdx = process.argv.indexOf('-p');
const prompt = pIdx >= 0 ? process.argv[pIdx + 1] : '';
// Chat titles and summaries run in their own folder; this mock records only coach turns.
if (path.basename(process.cwd()).startsWith('slopmiles-summary-')) {
  console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '{"title":"Chat","needsRefinement":false}' } }));
  process.exit(0);
}
fs.writeFileSync(${JSON.stringify(capturedPromptPath)}, prompt, 'utf8');
const histPath = path.join(process.cwd(), 'context', 'history.md');
if (fs.existsSync(histPath)) {
  fs.writeFileSync(${JSON.stringify(capturedHistoryPath)}, fs.readFileSync(histPath, 'utf8'), 'utf8');
}
console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Looks good!', duration_seconds: 0.1 } }));
`,
  { mode: 0o755 }
);

process.env.DATA_DIR = tmpDir;
process.env.AGY_CLI_PATH = mockAgyPath;

const db = await import('../server/db.js');
db.saveCoachEnabled(true);
const { mergeInitialRunsWithRecent } = await import('../server/services/reviewEngine.js');
const coachChat = await import('../server/services/coachChat.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const ATHLETE_MI: AthleteProfile = {
  name: 'Matt',
  goalEvent: 'Half Marathon',
  runDaysPerWeek: 5,
  preferredLongRunDay: 'Sunday',
  units: 'mi',
  injuriesOrConstraints: '',
  coachingPhilosophy: '80/20 polarized',
  strengthDaysPerWeek: 2,
  strengthEquipment: 'Dumbbells',
  strengthNotes: '',
};

function makeRun(overrides: Partial<SyncedRun> = {}): SyncedRun {
  const distanceMeters = overrides.distanceMeters ?? 8046.72; // 5.00 mi
  const movingTimeSeconds = overrides.movingTimeSeconds ?? 2700; // 45m -> 9:00/mi
  return {
    id: overrides.id ?? 'run-1',
    name: overrides.name ?? 'Easy Run',
    sportType: overrides.sportType ?? 'Run',
    startDate: overrides.startDate ?? '2026-12-04T13:15:00Z',
    distanceMeters,
    movingTimeSeconds,
    elapsedTimeSeconds: overrides.elapsedTimeSeconds ?? movingTimeSeconds + 30,
    totalElevationGainMeters: overrides.totalElevationGainMeters ?? 40,
    averageSpeedMps: overrides.averageSpeedMps ?? distanceMeters / movingTimeSeconds,
    averageHeartrate: overrides.averageHeartrate ?? 145,
    maxHeartrate: overrides.maxHeartrate ?? 160,
    averageCadence: overrides.averageCadence ?? 86,
    source: overrides.source ?? 'apple_health',
    ...overrides,
  };
}

describe('coach workspace timestamp and data normalization', () => {
  it('separates a late-night run from the next morning run in context/runs.json and tools/runs.mjs', () => {
    // Late Thursday night (21:30 CST on 2026-12-03 = 03:30 UTC on 2026-12-04), with a fake 'Z' on startDateLocal
    const thursdayNight = makeRun({
      id: 'run-thu-night',
      name: 'Thursday Night Shakeout',
      startDate: '2026-12-04T03:30:00Z',
      startDateLocal: '2026-12-03T21:30:00Z',
      averageCadence: 87,
    });
    // Friday morning (07:15 CST on 2026-12-04 = 13:15 UTC on 2026-12-04), without startDateLocal (fallback to timezone)
    const fridayMorning = makeRun({
      id: 'run-fri-morning',
      name: 'Friday Morning Easy',
      startDate: '2026-12-04T13:15:00Z',
      startDateLocal: undefined,
      averageCadence: 86,
    });

    const lateNightNote: RunNote = {
      id: 'rn-late',
      runId: thursdayNight.id,
      content: 'Ran after dinner under streetlights.',
      source: 'manual',
      createdAt: '2026-12-04T04:30:00Z', // 22:30 CST on 2026-12-03
      updatedAt: '2026-12-04T04:30:00Z',
    };
    const lateNightMemory: CoachMemory = {
      id: 'mem-late',
      category: 'schedule',
      content: 'Prefers late evening runs on Thursdays.',
      source: 'manual',
      createdAt: '2026-12-04T04:15:00Z', // 22:15 CST on 2026-12-03
      updatedAt: '2026-12-04T04:15:00Z',
    };
    const lateNightCorrection: RunCorrection = {
      runId: thursdayNight.id,
      reason: 'Treadmill belt read 5.2 mi',
      overrides: { distanceMeters: 8369 },
      source: 'manual',
      createdAt: '2026-12-04T04:40:00Z', // 22:40 CST on 2026-12-03
      updatedAt: '2026-12-04T04:40:00Z',
    };

    const ws = createChatWorkspace({
      todayIso: '2026-12-04',
      timezone: 'America/Chicago',
      reviewDayOfWeek: 0,
      athlete: ATHLETE_MI,
      activeReport: null,
      allReports: [],
      liveRuns: [fridayMorning, thursdayNight],
      races: [],
      memories: [lateNightMemory],
      runCorrections: [lateNightCorrection],
      runNotes: [lateNightNote],
    });

    try {
      const runsJson = JSON.parse(
        fs.readFileSync(path.join(ws.dir, 'context', 'runs.json'), 'utf8')
      ) as Array<Record<string, unknown>>;

      assert.equal(runsJson.length, 2);
      const [fri, thu] = runsJson;

      // Neither run exposes raw UTC startDate
      assert.equal('startDate' in fri, false);
      assert.equal('startDate' in thu, false);
      assert.equal('averageCadence' in fri, false);
      assert.equal('averageCadence' in thu, false);

      assert.equal(fri.date, '2026-12-04');
      assert.equal(fri.dayOfWeek, 'Friday');
      assert.equal(fri.startTimeLocal, '07:15');
      assert.equal(fri.startDateLocal, '2026-12-04T07:15:00');
      assert.equal(fri.cadenceSpm, 172);
      assert.equal(fri.distanceDisplay, '5.00 mi');
      assert.equal(fri.paceDisplay, '9:00/mi');
      assert.equal(fri.elevationDisplay, '+131 ft');

      assert.equal(thu.date, '2026-12-03');
      assert.equal(thu.dayOfWeek, 'Thursday');
      assert.equal(thu.startTimeLocal, '21:30');
      assert.equal(thu.startDateLocal, '2026-12-03T21:30:00'); // trailing 'Z' stripped
      assert.equal(thu.cadenceSpm, 174);
      assert.equal((thu.correction as { correctedDate: string }).correctedDate, '2026-12-03');
      assert.equal((thu.notes as Array<{ date: string }>)[0].date, '2026-12-03');

      // notes.json and run_notes.json use local dates
      const notesJson = JSON.parse(fs.readFileSync(path.join(ws.dir, 'notes.json'), 'utf8')) as Array<{
        updatedAt: string;
      }>;
      assert.equal(notesJson[0].updatedAt, '2026-12-03');
      const runNotesJson = JSON.parse(
        fs.readFileSync(path.join(ws.dir, 'run_notes.json'), 'utf8')
      ) as Array<{ runDate: string; updatedAt: string }>;
      assert.equal(runNotesJson[0].runDate, '2026-12-03');
      assert.equal(runNotesJson[0].updatedAt, '2026-12-03');

      // tools/runs.mjs prints distinct local dates, days of week, local times, and ft elevation
      const runsOut = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'runs.mjs')], {
        encoding: 'utf8',
      });
      assert.match(runsOut, /\[2026-12-04 Fri 07:15\] \(id=run-fri-morning.*?"Friday Morning Easy"/);
      assert.match(
        runsOut,
        /\[2026-12-03 Thu 21:30\] \(id=run-thu-night.*?"Thursday Night Shakeout"/
      );
      assert.match(runsOut, /Run Note \(id=rn-late, 2026-12-03\): Ran after dinner/);
      assert.match(runsOut, /\+131 ft/);

      // --days 1 on 2026-12-04 includes only Friday's run, NOT Thursday night's run
      const oneDayOut = execFileSync(
        process.execPath,
        [path.join(ws.dir, 'tools', 'runs.mjs'), '--days', '1'],
        { encoding: 'utf8' }
      );
      assert.match(oneDayOut, /Friday Morning Easy/);
      assert.doesNotMatch(oneDayOut, /Thursday Night Shakeout/);

      // --search matches local date and day of week
      const thuSearch = execFileSync(
        process.execPath,
        [path.join(ws.dir, 'tools', 'runs.mjs'), '--search', '2026-12-03'],
        { encoding: 'utf8' }
      );
      assert.match(thuSearch, /Thursday Night Shakeout/);
      assert.doesNotMatch(thuSearch, /Friday Morning Easy/);

      // Reverting a correction reports local YYYY-MM-DD runDate (not UTC ISO)
      fs.writeFileSync(path.join(ws.dir, 'run_corrections.json'), '[]', 'utf8');
      const changes = ws.readChanges();
      assert.equal(changes.runCorrectionsRemoved.length, 1);
      assert.equal(changes.runCorrectionsRemoved[0].runDate, '2026-12-03');

      // The instructions clearly state timezone and local-time normalization
      const { instructions } = ws;
      assert.match(instructions, /Today: 2026-12-04 \(Friday\) · Timezone: America\/Chicago/);
      assert.match(instructions, /normalized to local time/);
    } finally {
      ws.cleanup();
    }
  });

  it('keeps earlier history available without counting it in the review window', () => {
    const workspace = createWeeklyReviewWorkspace({
      todayIso: '2026-12-06',
      lookbackDays: 7,
      isInitialReview: false,
      athlete: ATHLETE_MI,
      runs: [makeRun({ id: 'current', startDate: '2026-12-03T12:00:00Z' })],
      recentRuns: [makeRun({ id: 'older', startDate: '2026-11-22T12:00:00Z' })],
      previousReports: [],
      races: [],
      memories: [],
      planDates: [{ dayOfWeek: 'Monday', date: '2026-12-07' }],
    });
    try {
      const instructions = fs.readFileSync(path.join(workspace.dir, 'INSTRUCTIONS.md'), 'utf8');
      assert.match(instructions, /runs\.mjs --window --summary/);
      const runsTool = path.join(workspace.dir, 'tools', 'runs.mjs');
      const summary = (...flags: string[]) =>
        execFileSync(process.execPath, [runsTool, ...flags, '--summary'], { encoding: 'utf8' });
      assert.match(summary('--window'), /Runs: 1 /);
      assert.match(summary(), /Runs: 2 /);
    } finally {
      workspace.cleanup();
    }
  });

  it('groups late-night Sunday runs into the correct training week in runs.mjs --summary', () => {
    // Sunday night Dec 6, 2026 at 21:30 CST = Monday Dec 7 03:30 UTC
    const sundayNight = makeRun({
      id: 'run-sun-night',
      name: 'Sunday Night Miles',
      startDate: '2026-12-07T03:30:00Z',
      startDateLocal: '2026-12-06T21:30:00Z',
    });
    // Wednesday Dec 2, 2026 morning
    const wedMorning = makeRun({
      id: 'run-wed',
      name: 'Wednesday Tempo',
      startDate: '2026-12-02T13:00:00Z',
      startDateLocal: '2026-12-02T07:00:00Z',
    });

    // Review on Sunday (0) -> training weeks are Mon..Sun (2026-11-30..2026-12-06)
    const wsMonStart = createWeeklyReviewWorkspace({
      todayIso: '2026-12-06',
      timezone: 'America/Chicago',
      reviewDayOfWeek: 0,
      lookbackDays: 7,
      isInitialReview: false,
      athlete: ATHLETE_MI,
      runs: [sundayNight, wedMorning],
      previousReports: [],
      races: [],
      memories: [],
      planDates: [{ dayOfWeek: 'Monday', date: '2026-12-07' }],
    });

    try {
      const summary = execFileSync(
        process.execPath,
        [path.join(wsMonStart.dir, 'tools', 'runs.mjs'), '--summary'],
        { encoding: 'utf8' }
      );
      // Both runs belong to 2026-11-30..2026-12-06 (NOT leaking into 2026-12-07!)
      assert.match(summary, /Week of 2026-11-30\.\.2026-12-06: 2 runs/);
      assert.doesNotMatch(summary, /Week of 2026-12-07/);
    } finally {
      wsMonStart.cleanup();
    }

    // Review on Saturday (6) -> training weeks are Sun..Sat, so Sunday Dec 6 starts a NEW week (2026-12-06..2026-12-12)
    const wsSunStart = createWeeklyReviewWorkspace({
      todayIso: '2026-12-06',
      timezone: 'America/Chicago',
      reviewDayOfWeek: 6,
      lookbackDays: 7,
      isInitialReview: false,
      athlete: ATHLETE_MI,
      runs: [sundayNight, wedMorning],
      previousReports: [],
      races: [],
      memories: [],
      planDates: [{ dayOfWeek: 'Sunday', date: '2026-12-06' }],
    });

    try {
      const summary = execFileSync(
        process.execPath,
        [path.join(wsSunStart.dir, 'tools', 'runs.mjs'), '--summary'],
        { encoding: 'utf8' }
      );
      assert.match(summary, /Week of 2026-12-06\.\.2026-12-12: 1 runs/);
      assert.match(summary, /Week of 2026-11-29\.\.2026-12-05: 1 runs/);
    } finally {
      wsSunStart.cleanup();
    }
  });

  it('normalizes timestamps in reports.json, assessments.json, amendment.json, and travel runs', () => {
    // Travel run in Tokyo (07:00 JST on Dec 4 = 22:00 UTC on Dec 3 = 16:00 CST on Dec 3)
    const tokyoRun = makeRun({
      id: 'run-tokyo',
      name: 'Imperial Palace Loop',
      startDate: '2026-12-03T22:00:00Z',
      startDateLocal: '2026-12-04T07:00:00Z',
    });

    const baseReport: WeeklyReportRecord = {
      id: 'rep-1',
      createdAt: '2026-12-04T04:00:00Z', // 22:00 CST on 2026-12-03
      weekStartDate: '2026-11-30',
      weekEndDate: '2026-12-06',
      planStartDate: '2026-12-07',
      planEndDate: '2026-12-13',
      dataSource: 'apple_health',
      generatorMode: 'antigravity_cli',
      modelUsed: 'test',
      triggerType: 'manual',
      runsCount: 1,
      totalDistanceKm: 8.05,
      totalMovingSeconds: 2700,
      totalElevationMeters: 40,
      avgHeartrate: 145,
      runsSnapshot: [tokyoRun],
      analysis: {
        reviewMarkdown: '# Solid week',
        nextWeekTargetMinutes: 200,
        plan: [
          {
            id: 'w-1',
            dayOfWeek: 'Monday',
            date: '2026-12-07',
            title: 'Easy Run',
            workoutType: 'easy',
            targetDistanceKm: 8,
            targetDurationMinutes: 45,
            targetPaceDescription: '9:00/mi',
            targetHrZone: 'Z2',
            details: 'Easy miles.',
            rationale: 'Aerobic base',
          },
        ],
      },
    };

    const priorAssessment: AssessmentRecord = {
      id: 'assess-1',
      createdAt: '2026-12-04T03:45:00Z', // 21:45 CST on 2026-12-03
      windowStartDate: '2026-09-14',
      windowEndDate: '2026-12-03',
      lookbackDays: 84,
      dataSource: 'apple_health',
      generatorMode: 'antigravity_cli',
      modelUsed: 'test',
      triggerType: 'initial',
      runsCount: 20,
      totalDistanceKm: 160.9,
      totalMovingSeconds: 54000,
      totalElevationMeters: 800,
      avgHeartrate: 148,
      markdown: '# Initial Assessment',
    };

    const ws = createAssessmentWorkspace({
      todayIso: '2026-12-06',
      timezone: 'America/Chicago',
      reviewDayOfWeek: 0,
      windowStartDate: '2026-09-14',
      windowEndDate: '2026-12-06',
      lookbackDays: 84,
      athlete: ATHLETE_MI,
      runs: [tokyoRun],
      previousReports: [baseReport],
      previousAssessments: [priorAssessment],
      races: [],
      memories: [],
    });

    try {
      const runsJson = JSON.parse(
        fs.readFileSync(path.join(ws.dir, 'context', 'runs.json'), 'utf8')
      ) as Array<{ date: string; dayOfWeek: string; startTimeLocal: string }>;
      assert.equal(runsJson[0].date, '2026-12-04');
      assert.equal(runsJson[0].dayOfWeek, 'Friday');
      assert.equal(runsJson[0].startTimeLocal, '07:00');

      const reportsJson = JSON.parse(
        fs.readFileSync(path.join(ws.dir, 'context', 'reports.json'), 'utf8')
      ) as Array<{ createdAt: string }>;
      assert.equal(reportsJson[0].createdAt, '2026-12-03 22:00');

      const assessmentsJson = JSON.parse(
        fs.readFileSync(path.join(ws.dir, 'context', 'assessments.json'), 'utf8')
      ) as Array<{ createdAt: string }>;
      assert.equal(assessmentsJson[0].createdAt, '2026-12-03 21:45');

      // reports.mjs & assessments.mjs respect athlete's preferred mi units
      const reportsOut = execFileSync(
        process.execPath,
        [path.join(ws.dir, 'tools', 'reports.mjs')],
        { encoding: 'utf8' }
      );
      assert.match(reportsOut, /5\.0 mi/);
      assert.match(reportsOut, /Plan \[2026-12-07\.\.2026-12-13\] target 200m/);

      const assessmentsOut = execFileSync(
        process.execPath,
        [path.join(ws.dir, 'tools', 'assessments.mjs')],
        { encoding: 'utf8' }
      );
      assert.match(assessmentsOut, /100\.0 mi/);
    } finally {
      ws.cleanup();
    }

    // mergeInitialRunsWithRecent uses startDateLocal for travel runs
    const merged = mergeInitialRunsWithRecent({
      initialSnapshot: [],
      rawRecentRuns: [tokyoRun],
      runCorrections: [],
      weekStartDate: '2026-12-04',
      weekEndDate: '2026-12-06',
      timezone: 'America/Chicago',
    });
    assert.equal(merged.addedRuns.length, 1);
    assert.equal(merged.addedRuns[0].id, 'run-tokyo');
  });

  it('includes the runner’s schedule preferences in the chat prompt when specified', async () => {
    db.saveAgyCliPath(mockAgyPath);
    db.saveLiveRunsCache({
      source: 'demo',
      lookbackDays: 7,
      fetchedAt: new Date().toISOString(),
      runs: [],
    });
    for (const specified of [true, false]) {
      db.saveAthleteProfile({
        runDaysPerWeek: specified ? 4 : null,
        preferredLongRunDay: specified ? 'Saturday' : '',
      });
      await coachChat.runCoachChatTurn({
        message: 'How should I arrange my runs?',
        allowDemoFallback: false,
      });
      const prompt = fs.readFileSync(capturedPromptPath, 'utf8');
      if (specified) {
        assert.match(prompt, /Preferred run days per week: 4/);
        assert.match(prompt, /Preferred long run day: Saturday/);
      } else {
        assert.doesNotMatch(prompt, /Preferred (run days per week|long run day):/);
      }
    }
  });

  it('normalizes late-night chat history timestamps into local time in Coach Chat', async () => {
    db.saveDataSource('apple_health');
    db.saveAgyCliPath(mockAgyPath);
    db.saveScheduleConfig({
      ...db.getScheduleConfig(),
      timezone: 'America/Chicago',
      dayOfWeek: 0,
    });

    const session = db.createCoachChatSession('Late night check-in');
    db.appendCoachChatMessage({
      id: 'msg-late-1',
      sessionId: session.id,
      role: 'user',
      content: 'Just finished a late night run!',
      createdAt: '2026-12-04T03:45:00Z', // 21:45 CST on 2026-12-03
    });

    await coachChat.runCoachChatTurn({
      sessionId: session.id,
      message: 'How should tomorrow look?',
      allowDemoFallback: false,
    });

    const prompt = fs.readFileSync(capturedPromptPath, 'utf8');
    const historyMd = fs.readFileSync(capturedHistoryPath, 'utf8');

    assert.match(prompt, /2026-12-03 21:45/);
    assert.doesNotMatch(prompt, /2026-12-04T03:45/);
    assert.match(historyMd, /2026-12-03 21:45/);
    assert.doesNotMatch(historyMd, /2026-12-04T03:45/);
  });
});
