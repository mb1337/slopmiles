import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { AthleteProfile, SyncedRun, VdotHistoryEntry, VdotRecord, WeeklyReportRecord } from '../shared/types.js';
import { isVdotStale, parseVdotDraft } from '../shared/vdot.js';
import { createAssessmentWorkspace, createChatWorkspace } from '../server/services/coachWorkspace.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-vdot-test-'));
const mockAgyPath = path.join(tmpDir, 'mock-agy.mjs');

// Mock coach CLI: saves VDOT 51.2 from the athlete's race into vdot.json.
fs.writeFileSync(
  mockAgyPath,
  `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';
fs.writeFileSync(
  path.join(process.cwd(), 'vdot.json'),
  JSON.stringify({ value: 51.2, source: 'race', detail: 'Jingle Bell 10K in 40:05', effortDate: '2026-12-05', runId: 'run-10k' })
);
console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Nice race! Your VDOT is now 51.2.', duration_seconds: 0.1 } }));
`,
  { mode: 0o755 }
);

process.env.DATA_DIR = tmpDir;
process.env.AGY_CLI_PATH = mockAgyPath;

const db = await import('../server/db.js');
db.saveCoachEnabled(true);
const coachChat = await import('../server/services/coachChat.js');
const { buildFitnessHealth, buildRaceInsight } = await import('../server/services/fitness.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const ATHLETE: AthleteProfile = {
  name: 'Matt',
  goalEvent: 'Half Marathon',
  runDaysPerWeek: 5,
  preferredLongRunDay: 'Sunday',
  units: 'mi',
  injuriesOrConstraints: '',
  coachingPhilosophy: '80/20 polarized',
  strengthDaysPerWeek: 0,
  strengthEquipment: '',
  strengthNotes: '',
};

const RACE_RUN: SyncedRun = {
  id: 'run-10k',
  name: 'Jingle Bell 10K',
  sportType: 'Run',
  startDate: '2026-12-05T14:00:00Z',
  startDateLocal: '2026-12-05T08:00:00Z',
  distanceMeters: 10000,
  movingTimeSeconds: 2405,
  elapsedTimeSeconds: 2405,
  totalElevationGainMeters: 20,
  averageSpeedMps: 10000 / 2405,
  source: 'apple_health',
};

const SAVED: VdotRecord = {
  value: 50,
  source: 'race',
  detail: 'Turkey Trot 5K in 19:57',
  effortDate: '2026-08-01',
  setBy: 'coach',
  updatedAt: '2026-08-02T12:00:00Z',
};

const HISTORY: VdotHistoryEntry[] = [
  {
    id: 'h2',
    recordedAt: '2026-08-02T17:00:00Z',
    setBy: 'coach',
    value: 50,
    source: 'race',
    detail: 'Turkey Trot 5K in 19:57',
    effortDate: '2026-08-01',
  },
  { id: 'h1', recordedAt: '2026-06-01T17:00:00Z', setBy: 'athlete', value: 48.6, source: 'manual', detail: 'Guess', effortDate: '2026-06-01' },
];

function chatWorkspace(currentVdot: VdotRecord | null, extra: { reports?: WeeklyReportRecord[] } = {}) {
  return createChatWorkspace({
    todayIso: '2026-12-06',
    timezone: 'America/Chicago',
    athlete: ATHLETE,
    activeReport: null,
    allReports: extra.reports ?? [],
    liveRuns: [RACE_RUN],
    races: [],
    memories: [],
    currentVdot,
    vdotHistory: currentVdot ? HISTORY : [],
  });
}

function makeReport(overrides: Partial<WeeklyReportRecord> = {}): WeeklyReportRecord {
  return {
    id: 'report-vdot-1',
    createdAt: '2026-11-29T20:00:00Z',
    weekStartDate: '2026-11-23',
    weekEndDate: '2026-11-29',
    planStartDate: '2026-11-30',
    planEndDate: '2026-12-06',
    dataSource: 'apple_health',
    generatorMode: 'demo_fallback',
    modelUsed: 'demo',
    triggerType: 'manual',
    runsCount: 0,
    totalDistanceKm: 0,
    totalMovingSeconds: 0,
    totalElevationMeters: 0,
    avgHeartrate: null,
    runsSnapshot: [],
    analysis: { reviewMarkdown: '# Week', nextWeekTargetMinutes: 200, nextWeekTargetDistanceKm: 40, plan: [] },
    ...overrides,
  };
}

const runNode = (file: string, ...args: string[]) =>
  execFileSync(process.execPath, [file, ...args], { encoding: 'utf8', stdio: 'pipe' });

describe('parseVdotDraft', () => {
  it('accepts a valid draft, rounds the value, and treats {} as unset', () => {
    const parsed = parseVdotDraft(
      { value: 50.04, source: 'time_trial', detail: ' 3K TT ', effortDate: '2026-12-01' },
      { todayIso: '2026-12-06' }
    );
    assert.deepEqual(parsed, {
      ok: true,
      draft: { value: 50, source: 'time_trial', detail: '3K TT', effortDate: '2026-12-01' },
    });
    assert.deepEqual(parseVdotDraft({}), { ok: true, draft: null });
  });

  it('rejects out-of-range values, unknown sources, and future dates', () => {
    const base = { value: 50, source: 'race', detail: '5K', effortDate: '2026-12-01' };
    assert.equal(parseVdotDraft({ ...base, value: 95 }).ok, false);
    assert.equal(parseVdotDraft({ ...base, source: 'vibes' }).ok, false);
    assert.equal(parseVdotDraft({ ...base, detail: '' }).ok, false);
    assert.equal(parseVdotDraft({ ...base, effortDate: '2026-12-07' }, { todayIso: '2026-12-06' }).ok, false);
  });

  it('flags efforts older than 12 weeks as stale', () => {
    assert.equal(isVdotStale({ effortDate: '2026-08-01' }, '2026-12-06'), true);
    assert.equal(isVdotStale({ effortDate: '2026-11-01' }, '2026-12-06'), false);
  });
});

describe('vdot.json in coach workspaces', () => {
  it('writes the saved VDOT and the tool prints it with a staleness warning', () => {
    const ws = chatWorkspace(SAVED);
    try {
      const file = JSON.parse(fs.readFileSync(path.join(ws.dir, 'vdot.json'), 'utf8'));
      assert.deepEqual(file, {
        value: 50,
        source: 'race',
        detail: 'Turkey Trot 5K in 19:57',
        effortDate: '2026-08-01',
      });
      const out = runNode(path.join(ws.dir, 'tools', 'vdot.mjs'));
      assert.match(out, /Saved VDOT: 50\.0 \(race: Turkey Trot 5K in 19:57, 2026-08-01, 127 days ago\)/);
      assert.match(out, /Warning: based on an effort more than 12 weeks old/);
      assert.match(out, /C Cruise:/);
      assert.match(runNode(path.join(ws.dir, 'tools', 'vdot.mjs'), '--run', 'run-10k'), /Compared to saved VDOT 50\.0: \+/);
      assert.equal(ws.readChanges().vdot, undefined);
    } finally {
      ws.cleanup();
    }
  });

  it('lists history in local time and shows each week\u2019s plan VDOT in reports.mjs', () => {
    const ws = chatWorkspace(SAVED, { reports: [makeReport({ planVdot: SAVED })] });
    try {
      const out = runNode(path.join(ws.dir, 'tools', 'vdot.mjs'), '--history');
      assert.match(out, /2026-08-02 12:00\s+50\.0 \(\+1\.4\)\s+race: Turkey Trot 5K in 19:57, effort 2026-08-01 · set by coach/);
      assert.match(out, /2026-06-01 12:00\s+48\.6\s+manual: Guess/);
      assert.match(runNode(path.join(ws.dir, 'tools', 'reports.mjs')), /Plan VDOT 50\.0/);
    } finally {
      ws.cleanup();
    }
  });

  it('reports coach edits, ignores clears, and validate.mjs catches bad files', () => {
    const ws = chatWorkspace(SAVED);
    const vdotPath = path.join(ws.dir, 'vdot.json');
    const validate = path.join(ws.dir, 'tools', 'validate.mjs');
    try {
      fs.writeFileSync(
        vdotPath,
        JSON.stringify({ value: 51.2, source: 'race', detail: 'Jingle Bell 10K', effortDate: '2026-12-05', runId: 'run-10k' })
      );
      assert.match(runNode(validate), /VALIDATION OK/);
      assert.deepEqual(ws.readChanges().vdot, {
        value: 51.2,
        source: 'race',
        detail: 'Jingle Bell 10K',
        effortDate: '2026-12-05',
        runId: 'run-10k',
      });

      fs.writeFileSync(vdotPath, '{}');
      assert.equal(ws.readChanges().vdot, undefined, 'clearing is left to the athlete');

      fs.writeFileSync(vdotPath, JSON.stringify({ value: 120, source: 'guess', detail: '', effortDate: '2027-01-01', runId: 'nope' }));
      assert.throws(() => runNode(validate), (err: { stderr?: string }) => {
        const stderr = String(err.stderr);
        return (
          /"value" must be a number between 20 and 90/.test(stderr) &&
          /"source" must be one of/.test(stderr) &&
          /"detail" is required/.test(stderr) &&
          /cannot be after 2026-12-06/.test(stderr) &&
          /unknown runId "nope"/.test(stderr)
        );
      });
      assert.equal(ws.readChanges().vdot, undefined);
    } finally {
      ws.cleanup();
    }
  });

  it('ignores a saved VDOT handed back without its run ID, but not a new value', () => {
    const ws = chatWorkspace({ ...SAVED, runId: 'run-5k' });
    const vdotPath = path.join(ws.dir, 'vdot.json');
    try {
      const { runId: _runId, ...restated } = JSON.parse(fs.readFileSync(vdotPath, 'utf8'));
      fs.writeFileSync(vdotPath, JSON.stringify(restated));
      assert.equal(ws.readChanges().vdot, undefined);

      fs.writeFileSync(vdotPath, JSON.stringify({ ...restated, value: 50.5 }));
      assert.deepEqual(ws.readChanges().vdot, { ...restated, value: 50.5 });
    } finally {
      ws.cleanup();
    }
  });

  it('returns VDOT changes from assessment workspaces', () => {
    const ws = createAssessmentWorkspace({
      todayIso: '2026-12-06',
      windowStartDate: '2026-09-14',
      windowEndDate: '2026-12-06',
      lookbackDays: 84,
      athlete: ATHLETE,
      runs: [RACE_RUN],
      previousReports: [],
      previousAssessments: [],
      races: [],
      memories: [],
      currentVdot: null,
    });
    try {
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ws.dir, 'vdot.json'), 'utf8')), {});
      assert.match(fs.readFileSync(path.join(ws.dir, 'INSTRUCTIONS.md'), 'utf8'), /vdot\.json/);
      fs.writeFileSync(path.join(ws.dir, 'output', 'assessment.md'), '# Block review\n', 'utf8');
      fs.writeFileSync(
        path.join(ws.dir, 'vdot.json'),
        JSON.stringify({ value: 49.5, source: 'workout', detail: 'Threshold reps trend', effortDate: '2026-12-02' })
      );
      assert.equal(ws.readResult().vdot?.value, 49.5);
    } finally {
      ws.cleanup();
    }
  });
});

describe('saved VDOT storage and chat auto-apply', () => {
  it('keeps a history: current is the latest entry, clears are logged, and wipe removes it', () => {
    assert.equal(db.saveCurrentVdot(null, { setBy: 'athlete' }), null, 'clearing nothing is a no-op');
    assert.equal(db.listVdotHistory().length, 0);

    db.saveCurrentVdot({ value: 48.3, source: 'manual', detail: 'Entered in Settings', effortDate: '2026-11-01' }, { setBy: 'athlete' });
    db.saveCurrentVdot({ value: 50.1, source: 'race', detail: '5K', effortDate: '2026-12-01' }, { setBy: 'coach' });
    assert.equal(db.getCurrentVdot()?.value, 50.1);
    assert.equal(db.getCurrentVdot()?.setBy, 'coach');
    assert.equal(db.getAppSettings().currentVdot?.value, 50.1);

    db.saveCurrentVdot(null, { setBy: 'athlete' });
    assert.equal(db.getCurrentVdot(), null);
    assert.deepEqual(
      db.listVdotHistory().map((h) => [h.value, h.setBy]),
      [
        [null, 'athlete'],
        [50.1, 'coach'],
        [48.3, 'athlete'],
      ]
    );

    db.deleteAllUserData();
    assert.equal(db.listVdotHistory().length, 0);
    assert.equal(db.getCurrentVdot(), null);
  });

  it('stores the plan VDOT with each weekly report', () => {
    db.saveWeeklyReport(makeReport({ id: 'with-vdot', planVdot: SAVED }));
    db.saveWeeklyReport(makeReport({ id: 'without-vdot' }));
    assert.deepEqual(db.getWeeklyReportById('with-vdot')?.planVdot, SAVED);
    assert.equal(db.getWeeklyReportById('without-vdot')?.planVdot, undefined);
    // Re-saving (e.g. ticking off a workout) keeps the stamp.
    const report = db.getWeeklyReportById('with-vdot')!;
    db.saveWeeklyReport({ ...report, modelUsed: 'demo-2' });
    assert.equal(db.getWeeklyReportById('with-vdot')?.planVdot?.value, 50);
    db.deleteAllUserData();
  });

  it('saves the coach’s VDOT from chat without a proposal', async () => {
    db.saveDataSource('apple_health');
    db.saveAgyCliPath(mockAgyPath);
    db.upsertSyncedRuns([RACE_RUN], { timezone: 'America/Chicago', sourceOverride: 'apple_health' });
    db.saveLiveRunsCache({ source: 'apple_health', lookbackDays: 7, fetchedAt: new Date().toISOString(), runs: [RACE_RUN] });

    const turn = await coachChat.runCoachChatTurn({
      message: 'Ran the Jingle Bell 10K in 40:05 yesterday!',
      allowDemoFallback: false,
    });

    const saved = db.getCurrentVdot();
    assert.equal(saved?.value, 51.2);
    assert.equal(saved?.setBy, 'coach');
    assert.equal(saved?.runId, 'run-10k');
    assert.equal(turn.assistantMessage.actions?.vdotUpdated?.value, 51.2);
    assert.equal(turn.assistantMessage.actions?.proposal, undefined);
    assert.equal(turn.currentVdot?.value, 51.2);
    assert.equal(db.listVdotHistory()[0].detail, 'Jingle Bell 10K in 40:05');
  });
});

describe('race insights and fitness health', () => {
  it('re-suggests VDOT when a race finish time changes on the same effort date', () => {
    const race = {
      id: 'race-half',
      name: 'Lakefront Half',
      date: '2026-11-01',
      distance: 'Half Marathon',
      finishTime: '1:39:00',
      createdAt: '2026-09-01T00:00:00Z',
    };
    const fromWatch = buildRaceInsight({
      race: { ...race, finishTime: '1:41:00' },
      todayIso: '2026-11-02',
      currentVdot: null,
      runs: [],
    });
    assert.ok(fromWatch.vdotSuggestion);
    const savedFromWatch: VdotRecord = {
      value: fromWatch.vdotSuggestion.value,
      source: 'race',
      detail: fromWatch.vdotSuggestion.detail,
      effortDate: race.date,
      setBy: 'athlete',
      updatedAt: '2026-11-02T12:00:00Z',
    };

    // Already applied -> hidden.
    assert.equal(
      buildRaceInsight({
        race: { ...race, finishTime: '1:41:00' },
        todayIso: '2026-11-02',
        currentVdot: savedFromWatch,
        runs: [],
      }).vdotSuggestion,
      undefined
    );

    // Official chip time yields a higher VDOT -> offered again.
    const official = buildRaceInsight({
      race,
      todayIso: '2026-11-02',
      currentVdot: savedFromWatch,
      runs: [],
    });
    assert.ok(official.vdotSuggestion);
    assert.ok(official.vdotSuggestion.value > savedFromWatch.value);
  });

  it('ignores runs with zero HR-zone time in the decoupling series', () => {
    const health = buildFitnessHealth(
      {
        todayIso: '2026-11-02',
        heartRateProfile: {
          maxHr: 190,
          maxHrSource: 'default',
          restingHr: 55,
          restingHrSource: 'default',
          zones: [
            { zone: 1, label: 'Recovery', minBpm: 120, maxBpm: 136 },
            { zone: 2, label: 'Aerobic', minBpm: 136, maxBpm: 150 },
            { zone: 3, label: 'Tempo', minBpm: 150, maxBpm: 163 },
            { zone: 4, label: 'Threshold', minBpm: 163, maxBpm: 177 },
            { zone: 5, label: 'VO2max', minBpm: 177, maxBpm: 190 },
          ],
        },
        daily: [],
        load: [],
        workouts: [
          {
            id: 'zero-hr',
            date: '2026-11-01',
            dayOfWeek: 'Sunday',
            activityType: 'running',
            isRun: true,
            isIndoor: false,
            movingSeconds: 3600,
            elapsedSeconds: 3600,
            hrZoneSeconds: [0, 0, 0, 0, 0],
            aerobicDecouplingPct: 3.2,
            hasSeries: false,
          },
        ],
        series: {},
        snapshot: '',
      },
      { todayIso: '2026-11-02', weekStartDow: 1 }
    );
    assert.deepEqual(health.decoupling, []);
    // Clients fill in heart rate targets from it, so a guess must not pass for the athlete's own.
    assert.equal(health.maxHeartRate, undefined);
  });
});
