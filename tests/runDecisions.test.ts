import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { PlannedWorkout, SyncedRun, WeeklyReportRecord } from '../shared/types.js';
import { workoutEffortLabel } from '../shared/workoutEffort.js';

const db = await import('../server/db.js');
const { describeRunEdits, scoreWorkoutEffort } = await import('../server/services/runDecisions.js');
const { getSchedulerStatus, maybeTriggerAutoAmendmentForPreviousWeek, resetSchedulerRunState } =
  await import('../server/services/scheduler.js');

const RUN: SyncedRun = {
  id: 'run-1',
  name: 'Morning Run',
  sportType: 'Run',
  startDate: '2026-12-02T12:00:00.000Z',
  distanceMeters: 8000,
  movingTimeSeconds: 2880,
  elapsedTimeSeconds: 2900,
  totalElevationGainMeters: 40,
  averageSpeedMps: 2.78,
  averageHeartrate: 162,
  description: 'Felt good',
  source: 'apple_health',
};

const WORKOUT: PlannedWorkout = {
  id: 'easy',
  date: '2026-12-02',
  dayOfWeek: 'Wednesday',
  title: 'Easy run',
  workoutType: 'easy',
  targetDurationMinutes: 45,
  targetDistanceKm: 8,
  targetPaceDescription: '9:30-10:15 /mi',
  targetHrZone: 'Z2 (133-147 bpm)',
  details: 'Keep it conversational.',
  rationale: '',
  matchedRun: {
    runId: RUN.id,
    name: RUN.name,
    sportType: RUN.sportType,
    startDate: RUN.startDate,
    distanceMeters: RUN.distanceMeters,
    movingTimeSeconds: RUN.movingTimeSeconds,
    averageSpeedMps: RUN.averageSpeedMps,
  },
};

const REPORT: WeeklyReportRecord = {
  id: 'report-1',
  createdAt: '2026-12-06T19:00:00Z',
  weekStartDate: '2026-11-30',
  weekEndDate: '2026-12-06',
  planStartDate: '2026-12-07',
  planEndDate: '2026-12-13',
  dataSource: 'apple_health',
  generatorMode: 'codex_cli',
  modelUsed: 'test',
  triggerType: 'manual',
  runsCount: 1,
  totalDistanceKm: 8,
  totalMovingSeconds: 2880,
  totalElevationMeters: 40,
  avgHeartrate: 162,
  runsSnapshot: [RUN],
  analysis: { reviewMarkdown: 'Solid week.', plan: [WORKOUT] },
};

const realFetch = globalThis.fetch;
let requests: { url: string; headers: Headers; body: any }[] = [];

function mockAnswer(answer: unknown, status = 200): void {
  globalThis.fetch = async (url, init) => {
    requests.push({
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    });
    return Response.json(
      status === 200 ? { answers: { answer } } : { error: { code: 'x', message: 'Nope' } },
      { status }
    );
  };
}

beforeEach(() => {
  db.deleteAllUserData();
  resetSchedulerRunState();
  db.saveDataSource('apple_health');
  db.saveAthleteProfile({ units: 'km' });
  db.upsertSyncedRuns([RUN]);
  db.saveWeeklyReport(REPORT);
  requests = [];
  process.env.GEMINI_DECISIONS_API_KEY = 'test-key';
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.GEMINI_DECISIONS_API_KEY;
});

async function waitForIdle(): Promise<void> {
  while (getSchedulerStatus().isRunningNow) await new Promise((resolve) => setTimeout(resolve, 5));
}

describe('judging run edits', () => {
  const edited: SyncedRun = { ...RUN, description: 'Felt good!' };
  const trigger = async (run: SyncedRun) => {
    const result = await maybeTriggerAutoAmendmentForPreviousWeek({
      rawRecentRuns: [run],
      // The rewrite itself isn't under test, so stop it at its first step.
      fetchRunsOverride: async () => {
        throw new Error('stop');
      },
    });
    await waitForIdle();
    return result.triggered;
  };

  it('keeps the review and logs why when an edit is trivial, asking only once', async () => {
    mockAnswer({ type: 'noul', noul: 0.04, confidence: 0.96 });
    assert.equal(await trigger(edited), false);
    assert.equal(await trigger(edited), false);
    resetSchedulerRunState();
    assert.equal(await trigger(edited), false);

    assert.equal(requests.length, 1);
    assert.equal(requests[0].headers.get('x-goog-api-key'), 'test-key');
    assert.match(requests[0].body.input, /Description: Felt good -> Felt good!/);
    assert.equal(requests[0].body.questions.answer.type, 'noul');
    const logs = db.listSchedulerLogs();
    assert.equal(logs.length, 1);
    assert.match(logs[0].message, /1 run edit \(4% likely to change the coaching\)/);
  });

  it('rewrites the review when an edit matters', async () => {
    mockAnswer({ type: 'noul', noul: 0.9, confidence: 0.9 });
    assert.equal(await trigger({ ...RUN, description: 'Sharp knee pain from mile 2' }), true);
  });

  it('rewrites the review without asking when there is a new run', async () => {
    mockAnswer({ type: 'noul', noul: 0, confidence: 1 });
    const { triggered } = await maybeTriggerAutoAmendmentForPreviousWeek({
      rawRecentRuns: [edited, { ...RUN, id: 'run-2', startDate: '2026-12-03T12:00:00.000Z' }],
      fetchRunsOverride: async () => {
        throw new Error('stop');
      },
    });
    await waitForIdle();
    assert.equal(triggered, true);
    assert.equal(requests.length, 0);
  });

  it('rewrites the review when the check fails or is off', async () => {
    mockAnswer(null, 429);
    assert.equal(await trigger(edited), true);
    mockAnswer({ type: 'noul', noul: 7, confidence: 1 });
    assert.equal(await trigger(edited), true);
    assert.equal(requests.length, 2);

    delete process.env.GEMINI_DECISIONS_API_KEY;
    assert.equal(await trigger(edited), true);
    assert.equal(requests.length, 2);
  });

  it('lists only what changed', () => {
    const text = describeRunEdits([RUN], [{ ...RUN, averageHeartrate: 150 }], 'km');
    assert.match(text, /Average heart rate: 162 bpm -> 150 bpm/);
    assert.doesNotMatch(text, /Description|Max heart rate/);
  });
});

describe('scoring effort against the plan', () => {
  it('sends the plan and the run, then remembers the score', async () => {
    mockAnswer({ type: 'score', score: 3.2, confidence: 0.81, probabilities: {}, legend: {} });
    const effort = await scoreWorkoutEffort(REPORT, WORKOUT);
    assert.deepEqual(effort, { score: 3.2, confidence: 0.81 });
    assert.deepEqual(await scoreWorkoutEffort(REPORT, WORKOUT), effort);
    assert.equal(requests.length, 1);
    const { input, questions } = requests[0].body;
    assert.match(input, /Heart rate: Z2 \(133-147 bpm\)/);
    assert.match(input, /Average heart rate: 162 bpm/);
    // Guessed zones would mislead it, and there is no Apple Health data here.
    assert.doesNotMatch(input, /Heart-rate zones|ATHLETE/);
    assert.equal(questions.answer.criteria.length, 5);
  });

  it('describes each run of a session in order, under its combined totals', async () => {
    const splits = [{ splitNumber: 1, distanceMeters: 1000, movingTimeSeconds: 240, averageSpeedMps: 4.17 }];
    const warmup = { ...RUN, id: 'warmup', name: 'Warmup', distanceMeters: 2000, movingTimeSeconds: 720, averageHeartrate: 130 };
    const race = { ...RUN, id: 'race', name: '5K Race', distanceMeters: 5000, movingTimeSeconds: 1200, averageHeartrate: 180, splits } as SyncedRun;
    db.upsertSyncedRuns([race, warmup]);
    const session = {
      ...WORKOUT,
      matchedRuns: [warmup, race].map((run) => ({ ...WORKOUT.matchedRun!, runId: run.id })),
    };
    mockAnswer({ type: 'score', score: 2, confidence: 0.8 });
    await scoreWorkoutEffort(REPORT, session);
    const { input, questions } = requests[0].body;
    assert.match(
      input,
      /COMPLETED SESSION \(recorded as 2 runs.*Distance: 7\.00 km.*Average heart rate: 161 bpm.*RUN 1 OF 2\n- Name: Warmup.*130 bpm.*RUN 2 OF 2\n- Name: 5K Race.*180 bpm.*Splits:/s
    );
    assert.match(questions.answer.instructions, /several runs/);

    mockAnswer({ type: 'score', score: 2, confidence: 0.8 });
    await scoreWorkoutEffort(REPORT, {
      ...session,
      structure: {
        warmup: { durationSeconds: 720 },
        blocks: [{ repeat: 1, steps: [{ purpose: 'work', distanceMeters: 5000 }] }],
      },
    });
    const structured = requests[requests.length - 1].body;
    assert.match(structured.input, /EACH PLANNED PART.*Warmup, 12 min: 12m at .*Hard part, 5 km: 20m at 4:00 \/km, 180 bpm/s);
    assert.match(structured.questions.answer.instructions, /mainly by the hard parts/);

    const missing = { ...session, matchedRuns: [...session.matchedRuns, { ...WORKOUT.matchedRun!, runId: 'gone' }] };
    assert.equal(await scoreWorkoutEffort(REPORT, missing), null);
  });

  it('asks again once the run changes', async () => {
    mockAnswer({ type: 'score', score: 3, confidence: 0.8 });
    await scoreWorkoutEffort(REPORT, WORKOUT);
    db.upsertSyncedRuns([{ ...RUN, averageHeartrate: 140 }]);
    await scoreWorkoutEffort(REPORT, WORKOUT);
    assert.equal(requests.length, 2);
  });

  it('scores nothing without a key, a matched run, or a running workout', async () => {
    mockAnswer({ type: 'score', score: 3, confidence: 0.8 });
    assert.equal(await scoreWorkoutEffort(REPORT, { ...WORKOUT, matchedRun: undefined }), null);
    assert.equal(await scoreWorkoutEffort(REPORT, { ...WORKOUT, workoutType: 'cross' }), null);
    delete process.env.GEMINI_DECISIONS_API_KEY;
    assert.equal(await scoreWorkoutEffort(REPORT, WORKOUT), null);
    assert.equal(requests.length, 0);
  });

  it('labels scores, and says when it is hard to tell', () => {
    assert.equal(workoutEffortLabel({ score: 2.1, confidence: 0.8 }), 'As planned');
    assert.equal(workoutEffortLabel({ score: 3.4, confidence: 0.6 }), 'A little harder than planned');
    assert.equal(workoutEffortLabel({ score: 4, confidence: 0.3 }), 'Hard to tell');
  });
});
