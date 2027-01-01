import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type {
  AthleteProfile,
  HealthWorkoutEvent,
  HealthWorkoutUpload,
  PlannedWorkout,
  SyncedRun,
  WeeklyReportRecord,
  WorkoutStructure,
} from '../shared/types.js';
import { comparisonRows } from '../shared/workoutComparison.js';
import {
  formatStepGoal,
  formatStepTarget,
  parseCoachStructure,
  toCoachStructure,
} from '../shared/workoutStructure.js';
import { createChatWorkspace } from '../server/services/coachWorkspace.js';
import { analyzeHealthWorkout, healthWorkoutToRun } from '../server/services/healthAnalytics.js';
import { upsertHealthWorkouts } from '../server/db.js';
import { compareStructure, compareWorkout, describeComparison } from '../server/services/workoutComparison.js';

const START = Date.parse('2026-12-08T12:00:00Z');
const profile = { maxHr: 190, restingHr: 55, zones: [] } as unknown as Parameters<typeof analyzeHealthWorkout>[1];
const iso = (seconds: number) => new Date(START + seconds * 1000).toISOString();

type Stretch = [seconds: number, metersPerSecond: number];

/** A watch workout run at a steady speed for each stretch. */
function makeUpload(stretches: Stretch[], extra: Partial<HealthWorkoutUpload> = {}): HealthWorkoutUpload {
  const distance: [number, number][] = [[0, 0]];
  const heartRate: [number, number][] = [];
  let t = 0;
  let meters = 0;
  for (const [seconds, speed] of stretches) {
    for (let end = t + seconds; t < end; ) {
      const dt = Math.min(5, end - t);
      t += dt;
      meters += dt * speed;
      distance.push([t, meters]);
      heartRate.push([t, speed > 3.5 ? 170 : 140]);
    }
  }
  return {
    id: 'w1',
    activityType: 'running',
    startDate: iso(0),
    endDate: iso(t),
    durationSeconds: t,
    distanceMeters: meters,
    series: { distance, heartRate },
    ...extra,
  };
}

const boundsOf = (stretches: Stretch[]) => {
  let t = 0;
  return stretches.map(([seconds]) => [t, (t += seconds)] as const);
};

const compare = (structure: WorkoutStructure, uploads: HealthWorkoutUpload[]) =>
  compareStructure(
    structure,
    uploads.map((upload) => healthWorkoutToRun(upload, profile)),
    new Map(uploads.map((upload) => [upload.id, upload]))
  );

const EASY = 2.8;
const FAST = 4.2;
const JOG = 2.2;

const intervals: WorkoutStructure = {
  warmup: { durationSeconds: 600 },
  blocks: [
    {
      repeat: 4,
      steps: [
        { purpose: 'work', distanceMeters: 800, minSpeedMps: 4, maxSpeedMps: 4.3 },
        { purpose: 'recovery', durationSeconds: 120 },
      ],
    },
  ],
  cooldown: { durationSeconds: 600 },
};

/** The planned session, run as planned: 190 s is 798 m at the fast pace. */
const asPlanned = (reps = 4): Stretch[] => [
  [600, EASY],
  ...Array.from({ length: reps }, (): Stretch[] => [[190, FAST], [120, JOG]]).flat(),
  [600, EASY],
];

describe('workout structure', () => {
  const coach = {
    warmup: { seconds: 900, description: 'Easy jog, then 4 strides.' },
    blocks: [
      {
        repeat: 6,
        description: 'Start at the slow end.',
        steps: [
          { purpose: 'work' as const, meters: 800, time: '3:12-3:17', split: 200 },
          { purpose: 'recovery' as const, seconds: 120 },
        ],
        optional: { repeat: 1, if: 'you feel good' },
      },
      { repeat: 1, steps: [{ purpose: 'work' as const, meters: 8047, time: '37:30-38:20' }] },
      { repeat: 4, steps: [{ purpose: 'work' as const, seconds: 60, pace: '6:00-6:10', cue: 'Hard but controlled' }] },
    ],
    cooldown: { seconds: 600 },
  };

  it('reads the coach format and writes the same thing back', () => {
    const structure = parseCoachStructure(coach, 'mi');
    assert.ok(structure);
    assert.deepEqual(toCoachStructure(structure, 'mi'), coach);
    const [work] = structure.blocks[0].steps;
    assert.equal(formatStepGoal(work, 'mi'), '800 m');
    assert.equal(formatStepTarget(work, 'mi'), '3:12–3:17');
    // Long steps are checked every mile, so their pace says more than the total.
    assert.equal(formatStepTarget(structure.blocks[1].steps[0], 'mi'), '7:30–7:40 /mi');
    assert.equal(formatStepTarget(structure.blocks[2].steps[0], 'mi'), '6:00–6:10 /mi');
    // Plans saved with a pace for a rep still read the same.
    const older = parseCoachStructure({ blocks: [{ repeat: 1, steps: [{ purpose: 'work', meters: 800, pace: '6:25-6:35' }] }] }, 'mi');
    assert.equal(formatStepTarget(older!.blocks[0].steps[0], 'mi'), '3:11–3:16');
  });

  it('rejects steps that do not make sense', () => {
    const withStep = (step: object) => ({ blocks: [{ repeat: 2, steps: [step] }] });
    const work = { purpose: 'work' };
    assert.ok(parseCoachStructure(withStep(work), 'mi'), 'open-ended steps are fine');
    for (const step of [
      { ...work, seconds: 60, meters: 400 },
      { ...work, seconds: -5 },
      { ...work, pace: 'hard' },
      { ...work, pace: '4:00-4:10 /km' },
      { ...work, pace: '6:00-6:10', hr: '150-160' },
      { ...work, seconds: 60, time: '0:58-1:02' },
      { ...work, meters: 800, time: '30:00' },
      { ...work, meters: 800, split: 100 },
      { purpose: 'recovery', seconds: 60 },
      { seconds: 60 },
    ]) {
      assert.equal(parseCoachStructure(withStep(step), 'mi'), null, JSON.stringify(step));
    }
    const onTreadmill = (step: object) => parseCoachStructure(withStep(step), 'mi', { treadmill: true });
    assert.ok(onTreadmill({ ...work, seconds: 240, hr: '160-170' }));
    for (const step of [
      work,
      { ...work, meters: 800 },
      { ...work, seconds: 240, pace: '6:00-6:10' },
      { ...work, seconds: 240, speed: 'fast' },
      { ...work, seconds: 240, speed: 92 },
      { ...work, seconds: 240, incline: 50 },
      { ...work, seconds: 240, incline: '1%' },
    ]) {
      assert.equal(onTreadmill(step), null, JSON.stringify(step));
    }
    assert.equal(parseCoachStructure(withStep({ ...work, seconds: 240, speed: '9.2' }), 'mi'), null, 'only on a treadmill');
    assert.equal(parseCoachStructure(withStep({ ...work, seconds: 240, incline: 1 }), 'mi'), null, 'only on a treadmill');
    const rest = { purpose: 'recovery', seconds: 60 };
    const withExtra = (steps: object[], optional: object) => ({ blocks: [{ repeat: 2, steps, optional }] });
    assert.ok(parseCoachStructure(withExtra([work, rest], { repeat: 1, if: 'you feel good' }), 'mi'));
    assert.equal(parseCoachStructure(withExtra([work], { repeat: 1, if: 'you feel good' }), 'mi'), null, 'no rest to decide in');
    assert.equal(parseCoachStructure(withExtra([work, rest], { repeat: 1 }), 'mi'), null, 'no condition');
    assert.equal(parseCoachStructure({ blocks: [] }, 'mi'), null);
    assert.equal(parseCoachStructure('6 x 800', 'mi'), null);
  });

  it('sets a treadmill by belt speed, with heart rate beside it', () => {
    const treadmill = { treadmill: true };
    const belt = (speed: string | number, units: 'mi' | 'km' = 'mi') => {
      const steps = [{ purpose: 'work' as const, seconds: 240, speed, hr: '165-175' }];
      const structure = parseCoachStructure({ blocks: [{ repeat: 4, steps }] }, units, treadmill)!;
      return [
        formatStepTarget(structure.blocks[0].steps[0], units, treadmill),
        toCoachStructure(structure, units, treadmill).blocks[0].steps[0].speed,
      ];
    };
    assert.deepEqual(belt('9.2'), ['9.2 mph · 165–175 bpm', '9.2']);
    assert.deepEqual(belt(9.2), ['9.2 mph · 165–175 bpm', '9.2']);
    assert.deepEqual(belt('9.0-9.4 mph'), ['9.0–9.4 mph · 165–175 bpm', '9.0-9.4']);
    assert.deepEqual(belt('14.8', 'km'), ['14.8 km/h · 165–175 bpm', '14.8']);

    const hills = {
      blocks: [{
        repeat: 6,
        steps: [
          { purpose: 'work' as const, seconds: 60, speed: '7.0', incline: 6.5 },
          { purpose: 'recovery' as const, seconds: 90, incline: 0 },
        ],
      }],
    };
    const structure = parseCoachStructure(hills, 'mi', treadmill)!;
    assert.deepEqual(toCoachStructure(structure, 'mi', treadmill), hills);
    assert.deepEqual(
      structure.blocks[0].steps.map((step) => formatStepTarget(step, 'mi', treadmill)),
      ['7.0 mph at 6.5%', '0% incline']
    );
  });

  it('keeps familiar distances as they are written', () => {
    const goals = [400, 1609, 3219, 5000, 21097].map((distanceMeters) => formatStepGoal({ distanceMeters }, 'mi'));
    assert.deepEqual(goals, ['400 m', '1 mi', '2 mi', '5 km', '13.1 mi']);
    assert.deepEqual(
      [20, 90, 150, 900].map((durationSeconds) => formatStepGoal({ durationSeconds }, 'mi')),
      ['20 sec', '90 sec', '2:30 min', '15 min']
    );
  });
});

describe('piece by piece comparison', () => {
  it('uses the steps of a watch workout', () => {
    const stretches = asPlanned();
    const activities = boundsOf(stretches).map(([from, to]) => ({
      activityType: 'running',
      start: iso(from),
      end: iso(to),
    }));
    const result = compare(intervals, [makeUpload(stretches, { activities })]);
    assert.ok(result);
    assert.equal(result.estimated, false);
    const [warmup, work, recovery, cooldown] = result.steps;
    assert.equal(warmup.average?.durationSeconds, 600);
    assert.equal(work.completed, 4);
    assert.deepEqual(work.pieces.map((piece) => piece.durationSeconds), [190, 190, 190, 190]);
    assert.ok(Math.abs(work.average!.averageSpeedMps - FAST) < 0.02);
    assert.ok(work.average!.averageHeartrate! > 165);
    assert.equal(recovery.completed, 4);
    assert.equal(cooldown.average?.durationSeconds, 600);
  });

  it('keeps watch activity marks when a warm-up runs well past its planned time', () => {
    const fartlek: WorkoutStructure = {
      warmup: { durationSeconds: 30 },
      blocks: [
        {
          repeat: 2,
          steps: [
            { purpose: 'work', durationSeconds: 30 },
            { purpose: 'recovery', durationSeconds: 30 },
          ],
        },
      ],
      cooldown: { durationSeconds: 30 },
    };
    const stretches: Stretch[] = [
      [62, EASY],
      [30, FAST],
      [30, JOG],
      [30, FAST],
      [30, JOG],
      [11, EASY],
    ];
    const activities = boundsOf(stretches).map(([from, to]) => ({
      activityType: 'running',
      start: iso(from),
      end: iso(to),
    }));
    const result = compare(fartlek, [makeUpload(stretches, { activities })]);
    assert.ok(result);
    assert.equal(result.estimated, false);
    const [warmup, work, recovery, cooldown] = result.steps;
    assert.equal(warmup.average?.durationSeconds, 62);
    assert.equal(work.completed, 2);
    assert.deepEqual(work.pieces.map((p) => p.durationSeconds), [30, 30]);
    assert.equal(recovery.completed, 1);
    assert.equal(cooldown.average?.durationSeconds, 41);
  });

  it('repairs a watch step that runs on to the end of the workout', () => {
    const stretches = asPlanned();
    const bounds = boundsOf(stretches);
    const end = bounds[bounds.length - 1][1];
    // The second rep never ended, and its recovery is missing.
    const activities = bounds
      .map(([from, to], i) => ({ activityType: 'running', start: iso(from), end: iso(i === 3 ? end : to) }))
      .filter((_, i) => i !== 4);
    const upload = makeUpload(stretches, { activities });
    const laps = analyzeHealthWorkout(upload, profile).laps!;
    laps.slice(1).forEach((lap, i) => {
      assert.ok(lap.startOffsetSeconds >= laps[i].startOffsetSeconds + laps[i].durationSeconds);
    });
    const work = compare(intervals, [upload])?.steps[1];
    assert.equal(work?.completed, 4);
    for (const piece of work!.pieces) assert.ok(Math.abs(piece.durationSeconds - 190) <= 5);
  });

  it('uses button marks, and shows them as laps', () => {
    const stretches = asPlanned();
    const events: HealthWorkoutEvent[] = boundsOf(stretches)
      .slice(1)
      .map(([from]) => ({ type: 'marker', start: iso(from) }));
    const upload = makeUpload(stretches, { events });
    assert.equal(analyzeHealthWorkout(upload, profile).laps?.length, stretches.length);
    const result = compare(intervals, [upload]);
    assert.equal(result?.estimated, false);
    assert.equal(result?.steps[1].completed, 4);
  });

  it('still finds reps by pace when some lap presses were missed', () => {
    const structure: WorkoutStructure = {
      ...intervals,
      blocks: [
        {
          repeat: 6,
          steps: [
            { purpose: 'work', durationSeconds: 60 },
            { purpose: 'recovery', durationSeconds: 60 },
          ],
        },
      ],
    };
    const stretches: Stretch[] = [
      [600, EASY],
      ...Array.from({ length: 6 }, (): Stretch[] => [[60, FAST], [60, JOG]]).flat(),
      [600, EASY],
    ];
    const presses = boundsOf(stretches).slice(1);
    // Stopped pressing after the third rep, then forgot the first two presses.
    for (const pressed of [presses.slice(0, 7), presses.slice(2)]) {
      const events: HealthWorkoutEvent[] = pressed.map(([from]) => ({ type: 'marker', start: iso(from) }));
      const result = compare(structure, [makeUpload(stretches, { events })]);
      assert.equal(result?.steps[1].completed, 6);
      assert.equal(result?.estimated, true);
    }
  });

  it('finds the parts from pace when only automatic splits were recorded', () => {
    const upload = makeUpload(asPlanned());
    const distance = upload.series!.distance!;
    const timeAt = (meters: number) => distance.find(([, d]) => d >= meters)![0];
    const total = distance[distance.length - 1][1];
    const events: HealthWorkoutEvent[] = [];
    for (let m = 1000; m < total; m += 1000) {
      events.push({ type: 'segment', start: iso(m === 1000 ? 0 : timeAt(m - 1000)), end: iso(timeAt(m)) });
    }
    const result = compare(intervals, [{ ...upload, events }]);
    assert.equal(result?.estimated, true);
    const [warmup, work] = result!.steps;
    assert.ok(Math.abs(warmup.average!.durationSeconds - 600) <= 10);
    assert.equal(work.completed, 4);
    for (const piece of work.pieces) assert.ok(Math.abs(piece.durationSeconds - 190) <= 10);
  });

  it('counts only the reps that were run', () => {
    const work = compare(intervals, [makeUpload(asPlanned(3))])?.steps[1];
    assert.equal(work?.completed, 3);
    assert.equal(work?.planned.repeat, 4);
  });

  describe('with 4 x 800 m and 4 x 400 m planned', () => {
    const twoSets: WorkoutStructure = {
      warmup: { durationSeconds: 600 },
      blocks: [800, 400].map((distanceMeters) => ({
        repeat: 4,
        steps: [
          { purpose: 'work', distanceMeters },
          { purpose: 'recovery', durationSeconds: 120 },
        ],
      })),
      cooldown: { durationSeconds: 600 },
    };
    const ran = (long: number, short: number): Stretch[] => [
      [600, EASY],
      ...Array.from({ length: long }, (): Stretch[] => [[190, FAST], [120, JOG]]).flat(),
      ...Array.from({ length: short }, (): Stretch[] => [[90, 4.5], [120, JOG]]).flat(),
      [600, EASY],
    ];

    for (const [long, short] of [[4, 4], [3, 4], [4, 3], [4, 0], [0, 4]]) {
      it(`finds ${long} and ${short}, with or without watch steps`, () => {
        const stretches = ran(long, short);
        const activities = boundsOf(stretches).map(([from, to]) => ({
          activityType: 'running',
          start: iso(from),
          end: iso(to),
        }));
        for (const extra of [{ activities }, {}]) {
          const result = compare(twoSets, [makeUpload(stretches, extra)]);
          const reps = result?.steps.filter((step) => step.kind === 'work');
          assert.deepEqual(reps?.map((step) => step.completed), [long, short]);
          // A dropped rep is left out, not made up from easy running.
          assert.deepEqual(reps?.map((step) => step.pieces.length), [long, short]);
        }
      });
    }
  });

  it('compares nothing when the run does not look like the plan', () => {
    assert.equal(compare(intervals, [makeUpload([[2700, EASY]])]), null);
  });

  it('reads a warmup, race and cooldown from separate recordings without any series', () => {
    const recording = (id: string, hour: number, distanceMeters: number, movingTimeSeconds: number): SyncedRun => ({
      id,
      name: id,
      sportType: 'Run',
      startDate: `2026-12-12T${String(hour).padStart(2, '0')}:00:00Z`,
      distanceMeters,
      movingTimeSeconds,
      elapsedTimeSeconds: movingTimeSeconds,
      totalElevationGainMeters: 0,
      averageSpeedMps: distanceMeters / movingTimeSeconds,
      source: 'apple_health',
    });
    const race: WorkoutStructure = {
      warmup: { durationSeconds: 900 },
      blocks: [{ repeat: 1, steps: [{ purpose: 'work', distanceMeters: 5000 }] }],
      cooldown: { durationSeconds: 600 },
    };
    const runs = [recording('warmup', 14, 2500, 900), recording('race', 15, 5020, 1200), recording('cooldown', 16, 1600, 620)];
    const result = compareStructure(race, runs, new Map());
    assert.equal(result?.estimated, false);
    assert.deepEqual(
      result?.steps.map((step) => [step.kind, step.average?.durationSeconds, step.average?.distanceMeters]),
      [['warmup', 900, 2500], ['work', 1200, 5020], ['cooldown', 620, 1600]]
    );
    assert.deepEqual(comparisonRows(result!, 'km', '5K effort'), [
      { label: 'Warmup', planned: '15 min', actual: '15m' },
      { label: '5 km', planned: '5K effort', actual: '3:59 /km', note: '20m' },
      { label: 'Cooldown', planned: '10 min', actual: '10m 20s' },
    ]);
  });

  it('describes the result in rows and in words', () => {
    const result = compare(intervals, [makeUpload(asPlanned())])!;
    const rows = comparisonRows(result, 'km', null);
    assert.deepEqual(rows.map((row) => row.label), ['Warmup', '4 × 800 m', 'Cooldown']);
    assert.equal(rows[1].planned, '3:06–3:20');
    assert.match(rows[1].actual!, /^3:\d\d$/);
    assert.match(rows[1].note!, /^4 of 4 · 3:5\d \/km · slowest \d:\d\d$/);
    const lines = describeComparison(result, 'km');
    assert.match(lines[1], /^Hard part, 4 x 800 m in 3:06–3:20: 4 of 4 done, average .* Each: /);
    assert.match(lines[2], /^Recovery, 4 x 2 min: 4 of 4 done/);
  });

  it('counts an optional rep only when it was run', () => {
    const [set] = intervals.blocks;
    const planned = { ...intervals, blocks: [{ ...set, optional: { repeat: 1, condition: 'you feel good' } }] };
    const stretches = (reps: number) => {
      const run = asPlanned(reps);
      const activities = boundsOf(run).map(([from, to]) => ({ activityType: 'running', start: iso(from), end: iso(to) }));
      // With the watch's own steps, and without them.
      return [makeUpload(run, { activities }), makeUpload(run)];
    };
    for (const upload of stretches(4)) {
      const result = compare(planned, [upload])!;
      assert.deepEqual([result.steps[1].completed, result.steps[1].optionalCompleted], [4, undefined]);
      assert.equal(result.steps[1].planned.repeat, 4);
      assert.match(comparisonRows(result, 'km', null)[1].note!, /^4 of 4 · 3/);
    }
    for (const upload of stretches(5)) {
      const result = compare(planned, [upload])!;
      assert.deepEqual([result.steps[1].completed, result.steps[1].optionalCompleted], [4, 1]);
      assert.equal(result.steps[1].pieces.length, 5);
      assert.match(comparisonRows(result, 'km', null)[1].note!, /^4 of 4 · \+1 optional · /);
      assert.match(describeComparison(result, 'km')[1], /4 of 4 done plus 1 optional/);
    }
    // Skipping required reps still shows.
    assert.equal(compare(planned, [stretches(3)[0]])!.steps[1].completed, 3);
  });

  it('finds the parts of a treadmill run whatever the belt speed was', () => {
    // A belt speed far above the pace the watch guessed.
    const planned: WorkoutStructure = {
      ...intervals,
      blocks: intervals.blocks.map((block) => ({
        ...block,
        steps: block.steps.map((step) => (step.purpose === 'work' ? { ...step, minSpeedMps: 6, maxSpeedMps: 6 } : step)),
      })),
    };
    const upload = makeUpload(asPlanned());
    const result = compareStructure(planned, [healthWorkoutToRun(upload, profile)], new Map([[upload.id, upload]]), { treadmill: true })!;
    assert.equal(result.steps[1].completed, 4);
    assert.equal(comparisonRows(result, 'km', null)[1].planned, '21.6 km/h');
  });

  it('treats an indoor run as a treadmill run on a day planned outside', () => {
    const workout = { id: 'w-indoor', date: '2026-12-08', workoutType: 'intervals', structure: intervals } as PlannedWorkout;
    const indoor = makeUpload(asPlanned(), { id: 'w-indoor-run', isIndoor: true });
    const outdoor = makeUpload(asPlanned(), { id: 'w-outdoor-run' });
    upsertHealthWorkouts([indoor, outdoor].map((upload) => ({ workout: upload, isRun: true, localDate: '2026-12-08' })));

    const indoorResult = compareWorkout(workout, 'apple_health', [healthWorkoutToRun(indoor, profile)])!;
    assert.equal(indoorResult.treadmill, true);
    assert.equal(indoorResult.steps[1].completed, 4);
    const outdoorResult = compareWorkout(workout, 'apple_health', [healthWorkoutToRun(outdoor, profile)])!;
    assert.equal(outdoorResult.treadmill, undefined);
  });

  it('finds a race that was recorded without its warmup', () => {
    const structure = {
      warmup: { durationSeconds: 900 },
      blocks: [{ repeat: 1, steps: [{ distanceMeters: 5000, minSpeedMps: 4, maxSpeedMps: 4.4, purpose: 'work' as const }] }],
    };
    const workout = { id: 'w-race', date: '2026-12-08', workoutType: 'race', structure } as PlannedWorkout;
    const upload = makeUpload([[1190, 4.2]], { id: 'w-race-run' });
    upsertHealthWorkouts([{ workout: upload, isRun: true, localDate: '2026-12-08' }]);
    for (const skipped of [undefined, ['warmup' as const]]) {
      const steps = compareWorkout({ ...workout, ...(skipped ? { skipped } : {}) }, 'apple_health', [healthWorkoutToRun(upload, profile)])!.steps;
      assert.deepEqual(steps.map(({ kind, completed }) => [kind, completed]), [...(skipped ? [] : [['warmup', 0]]), ['work', 1]]);
    }
  });

  it('leaves distance and pace out of a treadmill run', () => {
    const result = { ...compare(intervals, [makeUpload(asPlanned())])!, treadmill: true as const };
    const text = JSON.stringify([comparisonRows(result, 'km', null).map(({ actual, note }) => [actual, note]), describeComparison(
      { ...result, steps: result.steps.map((step) => ({ ...step, planned: { repeat: step.planned.repeat, durationSeconds: 180 } })) },
      'km'
    )]);
    assert.match(text, /bpm/);
    assert.doesNotMatch(text, /km|slowest/);
  });
});

describe('structure in the coach files', () => {
  const athlete: AthleteProfile = {
    name: 'Test',
    units: 'mi',
    goals: '',
    coachingPhilosophy: '',
    runDaysPerWeek: 4,
    strengthDaysPerWeek: 0,
    strengthEquipment: [],
    strengthNotes: '',
  } as unknown as AthleteProfile;
  const structure = parseCoachStructure(
    {
      warmup: { seconds: 900 },
      blocks: [{ repeat: 5, steps: [{ purpose: 'work', seconds: 180, pace: '6:47-6:58' }, { purpose: 'recovery', seconds: 120 }] }],
      cooldown: { seconds: 600 },
    },
    'mi'
  )!;
  const workout = (date: string, extra: Partial<PlannedWorkout>): PlannedWorkout => ({
    id: date,
    date,
    dayOfWeek: 'Tuesday',
    title: '5 × 3 min',
    workoutType: 'intervals',
    targetDistanceKm: 9,
    targetDurationMinutes: 50,
    targetPaceDescription: '5K effort',
    targetHrZone: '',
    details: 'Run it.',
    structure,
    rationale: '',
    ...extra,
  });
  const plan = [workout('2026-12-07', { completed: true, completionSource: 'synced_run' }), workout('2026-12-08', {})];
  const report = {
    id: 'r1',
    createdAt: '2026-12-06T12:00:00Z',
    weekStartDate: '2026-11-30',
    weekEndDate: '2026-12-06',
    planStartDate: '2026-12-07',
    planEndDate: '2026-12-08',
    dataSource: 'apple_health',
    runsSnapshot: [],
    analysis: { reviewMarkdown: '# Week', plan },
  } as unknown as WeeklyReportRecord;

  function withWorkspace(
    test: (tools: {
      ws: ReturnType<typeof createChatWorkspace>;
      schedule: Array<Record<string, any>>;
      save: () => void;
      validate: () => string;
    }) => void
  ) {
    const ws = createChatWorkspace({
      todayIso: '2026-12-08',
      athlete,
      activeReport: report,
      stepResults: new Map([['2026-12-07', ['Warmup, 15 min: 15m']]]),
      allReports: [report],
      liveRuns: [],
      races: [],
      memories: [],
    });
    const file = path.join(ws.dir, 'plan', 'schedule.json');
    const schedule = JSON.parse(fs.readFileSync(file, 'utf8'));
    try {
      test({
        ws,
        schedule,
        save: () => fs.writeFileSync(file, JSON.stringify(schedule)),
        validate: () => {
          try {
            return execFileSync(process.execPath, ['tools/validate.mjs'], { cwd: ws.dir, encoding: 'utf8' });
          } catch (err) {
            const { stdout, stderr } = err as { stdout: string; stderr: string };
            return `${stdout}${stderr}`;
          }
        },
      });
    } finally {
      ws.cleanup();
    }
  }

  it('shows steps and results, and an untouched plan is not a change', () => {
    withWorkspace(({ ws, schedule, validate }) => {
      assert.deepEqual(schedule[1].structure, toCoachStructure(structure, 'mi'));
      assert.deepEqual(schedule[0].stepResults, ['Warmup, 15 min: 15m']);
      assert.ok(!('stepResults' in schedule[1]));
      assert.deepEqual(ws.readChanges().workouts, []);
      assert.doesNotMatch(validate(), /structure/);
    });
  });

  it('stages edited steps as a change', () => {
    withWorkspace(({ ws, schedule, save }) => {
      schedule[1].structure.blocks[0].repeat = 4;
      save();
      const [change] = ws.readChanges().workouts;
      assert.equal(change.changeSummary, 'Updated workout steps');
      assert.equal(change.patch.structure?.blocks[0].repeat, 4);
      assert.equal(change.expectedPrevious?.structure?.blocks[0].repeat, 5);
    });
  });

  it('drops steps when the workout is no longer a run', () => {
    withWorkspace(({ ws, schedule, save }) => {
      schedule[1].workoutType = 'cross';
      save();
      assert.equal(ws.readChanges().workouts[0].patch.structure, undefined);
    });
  });

  it('moves a run to the treadmill, by time and heart rate only', () => {
    withWorkspace(({ ws, schedule, save, validate }) => {
      const day = schedule[1];
      day.treadmill = true;
      save();
      const errors = validate();
      assert.match(errors, /targetDistanceKm must be 0/);
      assert.match(errors, /can't have "meters" or "pace" on a treadmill run/);
      const [dropped] = ws.readChanges().workouts;
      assert.equal(dropped.patch.targetDistanceKm, 0, 'the distance goes even if the coach left it');
      assert.equal(dropped.patch.structure, undefined);

      day.targetDistanceKm = 0;
      day.targetHrZone = '165-175 bpm';
      const [work] = day.structure.blocks[0].steps;
      delete work.pace;
      work.hr = '165-175';
      work.speed = '92';
      save();
      assert.match(validate(), /"speed" must be a belt speed in mph/);
      work.speed = '8.7';
      work.incline = '1%';
      save();
      assert.match(validate(), /"incline" must be a percentage/);
      work.incline = 1;
      save();
      assert.match(validate(), /structure\.warmup needs the belt "speed" in mph on a treadmill run/);
      const { warmup, blocks, cooldown } = day.structure;
      for (const step of [warmup, ...blocks.flatMap((block: any) => block.steps), cooldown]) {
        if (step) step.speed ??= '5.5';
      }
      save();
      assert.doesNotMatch(validate(), /treadmill run|must be 0/);
      const steps = day.structure;
      delete day.structure;
      day.targetPaceDescription = 'Conversational';
      save();
      assert.match(validate(), /needs the belt speed in targetPaceDescription/);
      day.targetPaceDescription = '6.4 mph at 1%, conversational';
      save();
      assert.doesNotMatch(validate(), /treadmill run/);
      day.structure = steps;
      save();
      const [change] = ws.readChanges().workouts;
      assert.equal(change.patch.treadmill, true);
      const step = change.patch.structure?.blocks[0].steps[0];
      assert.equal(step?.maxHeartrate, 175);
      assert.equal((step?.minSpeedMps ?? 0).toFixed(2), '3.89');
      assert.equal(step?.inclinePercent, 1);
      assert.match(change.changeSummary, /moved to the treadmill/);

      day.workoutType = 'race';
      save();
      assert.match(validate(), /a race day can't have "treadmill"/);
      assert.equal(ws.readChanges().workouts[0].patch.treadmill, undefined);
    });
  });

  it('has the validator catch bad steps and steps that do not add up', () => {
    withWorkspace(({ schedule, save, validate }) => {
      schedule[1].structure.blocks[0].steps[0].pace = 'hard';
      save();
      assert.match(validate(), /steps\[0\] "pace" must be a range per mi/);
      schedule[1].structure = toCoachStructure(structure, 'mi');
      const [block] = schedule[1].structure.blocks;
      Object.assign(block.steps[0], { meters: 1200, seconds: undefined, pace: '6:30-6:40', split: 300 });
      block.optional = { repeat: 1 };
      save();
      const errors = validate();
      assert.match(errors, /give the "time" the whole step should take/);
      assert.match(errors, /"split" must be 200 or 400/);
      assert.match(errors, /optional "if" must say when/);
      // Numeric "time" fails cleanly instead of throwing.
      schedule[1].structure = toCoachStructure(structure, 'mi');
      Object.assign(schedule[1].structure.blocks[0].steps[0], { meters: 1200, seconds: undefined, pace: undefined, time: 290 });
      save();
      assert.match(validate(), /"time" must be the whole step's time/);
      schedule[1].structure = toCoachStructure(structure, 'mi');
      schedule[1].structure.blocks[0].repeat = 10;
      save();
      assert.match(validate(), /adds up to about 75 min but targetDurationMinutes is 50/);
    });
  });
});
