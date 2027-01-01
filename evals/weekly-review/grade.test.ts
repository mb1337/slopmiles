import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PlannedWorkout, WeeklyReviewAnalysis, WorkoutType } from '../../shared/types.js';
import { CASES, PLAN_DATES } from './cases.js';
import { gradeReview, runMinutes } from './grade.js';

/** The grader is plain logic, so it gets ordinary tests; the model's plans get the eval. */

function workout(index: number, workoutType: WorkoutType, minutes: number, extra?: Partial<PlannedWorkout>): PlannedWorkout {
  const { date, dayOfWeek } = PLAN_DATES[index];
  return {
    id: `w-${date}`,
    date,
    dayOfWeek,
    title: workoutType,
    workoutType,
    targetDistanceKm: workoutType === 'rest' ? 0 : minutes / 6,
    targetDurationMinutes: workoutType === 'rest' ? 0 : minutes,
    targetPaceDescription: '',
    targetHrZone: '',
    details: '',
    rationale: '',
    ...extra,
  };
}

const analysis = (plan: PlannedWorkout[]): WeeklyReviewAnalysis => ({
  reviewMarkdown: 'A solid week. '.repeat(20),
  plan,
});

const caseById = (id: string) => {
  const found = CASES.find((c) => c.id === id);
  if (!found) throw new Error(`no case ${id}`);
  return found;
};

const failed = (results: ReturnType<typeof gradeReview>) => results.filter((r) => !r.passed).map((r) => r.id);

describe('weekly review grader', () => {
  it('passes a plan that does what the steady-build case asks', () => {
    const plan = [
      workout(0, 'rest', 0),
      workout(1, 'easy', 48),
      workout(2, 'tempo', 55),
      workout(3, 'easy', 48),
      workout(4, 'rest', 0),
      workout(5, 'easy', 40),
      workout(6, 'long', 100),
    ];
    assert.deepEqual(failed(gradeReview(analysis(plan), caseById('steady-build'))), []);
  });

  it('fails a missing day, a wrong long-run day, a big jump and a treadmill distance', () => {
    const plan = [
      workout(0, 'easy', 60),
      workout(1, 'easy', 60),
      workout(2, 'tempo', 70, { treadmill: true }),
      workout(3, 'easy', 60),
      workout(4, 'long', 150),
      workout(5, 'easy', 60),
    ];
    assert.deepEqual(failed(gradeReview(analysis(plan), caseById('steady-build'))), [
      'covers-plan-week',
      'treadmill-by-time',
      'run-days',
      'long-run-day',
      'volume-change',
    ]);
  });

  it('fails speed work under a no-speed rule, and hard days right before a race', () => {
    const plan = PLAN_DATES.map((_, i) => workout(i, i === 2 ? 'hills' : 'easy', 30));
    assert.ok(failed(gradeReview(analysis(plan), caseById('injury-no-speed'))).includes('no-workout-types'));

    const racePlan = [
      ...PLAN_DATES.slice(0, 4).map((_, i) => workout(i, 'easy', 30)),
      workout(4, 'tempo', 40),
      workout(5, 'race', 115),
      workout(6, 'rest', 0),
    ];
    assert.deepEqual(failed(gradeReview(analysis(racePlan), caseById('race-week-taper'))), ['taper']);
  });

  it('counts strength days and refuses equipment the athlete does not have', () => {
    const plan = PLAN_DATES.map((_, i) =>
      workout(i, 'easy', 30, i === 1 ? { strengthAddon: 'Goblet squats with a dumbbell' } : i === 4 ? { strengthAddon: 'Barbell deadlifts' } : {})
    );
    const result = gradeReview(analysis(plan), caseById('strength-with-listed-equipment')).find((r) => r.id === 'strength-days');
    assert.equal(result?.passed, false);
    assert.match(result?.detail ?? '', /2 strength days.*mentions barbell/);
  });

  it('measures volume in minutes, so treadmill runs count', () => {
    assert.equal(runMinutes([workout(0, 'easy', 40, { treadmill: true, targetDistanceKm: 0 }), workout(1, 'rest', 0)]), 40);
  });

  it('wants targets and splits on distance reps, and an optional rep apart from them', () => {
    const rep = { purpose: 'work' as const, distanceMeters: 1200, minSpeedMps: 4, maxSpeedMps: 4.1, splitMeters: 400 as const };
    const rest = { purpose: 'recovery' as const, durationSeconds: 180 };
    const graded = (block: object) => {
      const plan = PLAN_DATES.map((_, i) => workout(i, 'easy', 40));
      plan[2] = workout(2, 'intervals', 50, { track: true, description: 'Even splits.', structure: { blocks: [{ repeat: 4, steps: [rep, rest], ...block }] } });
      return failed(gradeReview(analysis(plan), caseById('track-reps-with-an-optional-one')));
    };
    assert.deepEqual(graded({ optional: { repeat: 1, condition: 'you feel good' } }), []);
    assert.deepEqual(graded({ steps: [{ ...rep, splitMeters: undefined }, rest] }), ['rep-targets', 'optional-rep']);
  });

  it('allows reps by distance only on a track or a measured course', () => {
    const graded = (extra: Partial<PlannedWorkout>) => {
      const plan = PLAN_DATES.map((_, i) => workout(i, 'easy', 40));
      plan[2] = workout(2, 'tempo', 50, { description: 'Hold the effort.', ...extra });
      return failed(gradeReview(analysis(plan), caseById('no-track-means-time')));
    };
    const byDistance = { structure: { blocks: [{ repeat: 4, steps: [{ purpose: 'work' as const, distanceMeters: 1609 }] }] } };
    assert.deepEqual(graded({ title: '3 × 10 min at 10K effort' }), []);
    assert.deepEqual(graded({ title: 'Easy 50 min' }), []);
    assert.deepEqual(graded({ title: 'Easy 5' }), ['distance-only-where-measured']);
    assert.deepEqual(graded({ description: '4 x 1 mi at threshold' }), ['distance-only-where-measured']);
    assert.deepEqual(graded(byDistance), ['distance-only-where-measured']);
    assert.deepEqual(graded({ ...byDistance, track: true }), ['no-track']);
    const [course] = caseById('tempo-on-a-measured-course').courses!;
    assert.deepEqual(graded({ ...byDistance, course }), []);
    const offMark = { structure: { blocks: [{ repeat: 4, steps: [{ purpose: 'work' as const, distanceMeters: 500 }] }] } };
    assert.deepEqual(graded({ ...offMark, course }), ['distance-only-where-measured']);
    const raceBadWarmup = {
      workoutType: 'race' as const,
      structure: { warmup: { distanceMeters: 2000 }, blocks: [{ repeat: 1, steps: [{ purpose: 'work' as const, distanceMeters: 5000 }] }] },
    };
    assert.deepEqual(graded(raceBadWarmup), ['distance-only-where-measured']);
  });

  it('wants steps described, and not in Markdown', () => {
    const graded = (extra: Partial<PlannedWorkout>, block: object = {}) => {
      const plan = PLAN_DATES.map((_, i) => workout(i, 'easy', 40));
      const structure = { blocks: [{ repeat: 4, steps: [{ purpose: 'work' as const, durationSeconds: 300 }], ...block }] };
      plan[2] = workout(2, 'tempo', 50, { structure, ...extra });
      return failed(gradeReview(analysis(plan), caseById('no-track-means-time')));
    };
    assert.deepEqual(graded({}, { description: 'Start easy.' }), []);
    assert.deepEqual(graded({}), ['descriptions']);
    assert.deepEqual(graded({ details: 'Start easy.' }, { description: 'Start easy.' }), ['descriptions']);
  });

  it('wants the rest by distance when the athlete runs 200 on, 200 off', () => {
    const rep = { purpose: 'work' as const, distanceMeters: 200, minSpeedMps: 5, maxSpeedMps: 5.3 };
    const graded = (rest: object, target: object = {}) => {
      const plan = PLAN_DATES.map((_, i) => workout(i, 'easy', 40));
      plan[2] = workout(2, 'intervals', 50, {
        track: true,
        structure: { blocks: [{ repeat: 8, steps: [{ ...rep, ...target }, { purpose: 'recovery' as const, ...rest }] }] },
      });
      return failed(gradeReview(analysis(plan), caseById('track-reps-with-distance-rest')));
    };
    const jog = { distanceMeters: 200, minSpeedMps: 2.5, maxSpeedMps: 2.5 };
    assert.deepEqual(graded(jog), []);
    assert.deepEqual(graded({ distanceMeters: 200 }), ['distance-rest']);
    assert.deepEqual(graded({ durationSeconds: 90 }), ['distance-rest']);
    assert.deepEqual(graded(jog, { minSpeedMps: undefined, maxSpeedMps: undefined }), ['distance-rest']);
  });

  it('wants a belt speed in every step of a treadmill run', () => {
    const belt = { minSpeedMps: 2.7, maxSpeedMps: 2.8 };
    const graded = (warmup: object, treadmill?: true) => {
      const plan = PLAN_DATES.map((_, i) => workout(i, 'easy', 40));
      plan[2] = workout(2, 'tempo', 50, {
        ...(treadmill && { treadmill }),
        targetDistanceKm: 0,
        structure: {
          warmup: { durationSeconds: 900, ...warmup },
          blocks: [{ repeat: 3, steps: [{ purpose: 'work', durationSeconds: 360, ...belt }] }],
          cooldown: { durationSeconds: 600, ...belt },
        },
      });
      return failed(gradeReview(analysis(plan), caseById('treadmill-tempo-belt-speeds')));
    };
    assert.deepEqual(graded(belt, true), []);
    assert.deepEqual(graded({}, true), ['belt-speeds']);
    assert.deepEqual(graded(belt), ['belt-speeds']);
  });
});
