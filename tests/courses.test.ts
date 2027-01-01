import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { AthleteProfile, MeasuredCourse, PlannedWorkout, WeeklyReportRecord } from '../shared/types.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-courses-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');
const { createChatWorkspace } = await import('../server/services/coachWorkspace.js');
const { courseShape, isCourseDistance, parseCoordinates, parseCourseFields } = await import('../shared/courses.js');
const { addDaysIso } = await import('../shared/trainingWeeks.js');
const { getLocalDateIso } = await import('../shared/workoutUtils.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** A point this many meters north and east of a made-up place. */
const at = (north: number, east = 0) => ({
  latitude: 40 + north / 111_195,
  longitude: -90 + east / (111_195 * Math.cos((40 * Math.PI) / 180)),
});

const stamps = { createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };
/** 1 km one way, marked at 400 m. */
const path1k: MeasuredCourse = {
  id: 'path', name: 'River Path', distanceMeters: 1000, start: at(0), end: at(990), splits: [{ meters: 400, ...at(400) }],
  notes: 'Flat, busy after 9', ...stamps,
};
/** A 1200 m loop, marked at 500 m. */
const loop: MeasuredCourse = {
  id: 'loop', name: 'Park Loop', distanceMeters: 1200, start: at(0), end: at(5), splits: [{ meters: 500, ...at(300, 200) }], ...stamps,
};

/** A 400 m track: its 200 m line is across from the start. */
const track: MeasuredCourse = {
  id: 'track', name: 'High School', track: true, distanceMeters: 400, start: at(0), end: at(0),
  splits: [{ meters: 200, ...at(112) }], notes: 'Closed on game nights', ...stamps,
};

describe('measured courses', () => {
  it('fits steps to the marks, over laps of a loop and turns of a one-way course', () => {
    const fits = (course: MeasuredCourse, lengths: number[]) =>
      lengths.filter((meters) => isCourseDistance(courseShape(course), meters));
    // Loop: 500 and 700 between the marks, 1200 a lap, and any of those with more laps.
    assert.deepEqual(fits(loop, [400, 500, 700, 800, 1200, 1700, 2000, 2400]), [500, 700, 1200, 1700, 2400]);
    // One way: 400, 600 and 1000 between the marks, then back from an end.
    assert.deepEqual(fits(path1k, [300, 400, 600, 800, 1000, 1200, 1500, 1600, 2000]), [400, 600, 800, 1000, 1200, 1600, 2000]);
    assert.ok(isCourseDistance({ distanceMeters: 1609.3, loop: false, splits: [] }, 1609), 'a rounded mile');
  });

  it('refuses points and distances that cannot be right', () => {
    const error = (change: object) => {
      const parsed = parseCourseFields({ ...path1k, ...change });
      return parsed.ok ? '' : parsed.error;
    };
    assert.equal(error({}), '');
    assert.match(error({ distanceMeters: 800 }), /start and end are 990 m apart/);
    assert.match(error({ end: { latitude: 95, longitude: 0 } }), /end point/);
    assert.match(error({ splits: [{ meters: 1000, ...at(990) }] }), /at least 50 m apart/);
    assert.match(error({ splits: [{ meters: 400, ...at(700) }] }), /start and 400 m split are 700 m apart/);
    assert.deepEqual(parseCoordinates('41.88032, -87.62345'), { latitude: 41.88032, longitude: -87.62345 });
    assert.deepEqual(parseCoordinates('41.88032° N, 87.62345° W'), { latitude: 41.88032, longitude: -87.62345 });
    assert.deepEqual(parseCoordinates('33.8688° S, 151.2093° E'), { latitude: -33.8688, longitude: 151.2093 });
    assert.equal(parseCoordinates('-41.88° N, 87.62° W'), null);
    assert.equal(parseCoordinates('41.88'), null);
  });

  it('saves a track by its start and 200 m lines', () => {
    const { start, name, notes } = track;
    const parsed = parseCourseFields({ name, notes, track: true, start, splits: [at(112)] });
    assert.ok(parsed.ok);
    db.saveCourse({ id: 'track', ...parsed.course, ...stamps });
    const [saved] = db.listCourses();
    assert.equal(saved.track, true);
    assert.equal(saved.distanceMeters, 400);
    assert.deepEqual(saved.end, saved.start);
    assert.equal(saved.splits[0].meters, 200);
    db.deleteCourse('track');

    const error = (body: object) => {
      const result = parseCourseFields({ name, track: true, start, ...body });
      return result.ok ? '' : result.error;
    };
    assert.match(error({}), /200 m line/);
    assert.match(error({ splits: [at(3)] }), /same place/);
    assert.match(error({ splits: [at(400)] }), /400 m apart/);
  });

  const today = getLocalDateIso(new Date(), db.getScheduleConfig().timezone);
  const run = (offset: number, extra: Partial<PlannedWorkout> = {}): PlannedWorkout => ({
    id: `w${offset}`, date: addDaysIso(today, offset), dayOfWeek: 'Tuesday', title: 'Reps', workoutType: 'intervals',
    targetDistanceKm: 8, targetDurationMinutes: 40, targetPaceDescription: '', targetHrZone: '', details: 'Run them.',
    rationale: '', ...extra,
  });
  const report = (plan: PlannedWorkout[]) =>
    ({
      id: 'r1', createdAt: '2026-12-06T12:00:00Z', weekStartDate: addDaysIso(today, -8), weekEndDate: addDaysIso(today, -2),
      planStartDate: addDaysIso(today, -1), planEndDate: addDaysIso(today, 5), dataSource: 'apple_health',
      generatorMode: 'codex_cli', modelUsed: 'test', triggerType: 'manual', runsCount: 0, totalDistanceKm: 0,
      totalMovingSeconds: 0, totalElevationMeters: 0, avgHeartrate: null, runsSnapshot: [],
      analysis: { reviewMarkdown: '# Week', nextWeekTargetMinutes: 0, nextWeekTargetDistanceKm: 0, plan },
    }) as unknown as WeeklyReportRecord;

  it('gives upcoming runs a corrected course, and lets them keep a deleted one', () => {
    db.saveCourse(path1k);
    const { id, name, distanceMeters, start, end, splits } = path1k;
    const course = { id, name, distanceMeters, start, end, splits };
    db.saveWeeklyReport(report([run(-1, { course }), run(0, { course, completed: true }), run(1, { course }), run(2)]));
    db.saveCourse({ ...path1k, distanceMeters: 1005 });
    const lengths = () => db.getWeeklyReportById('r1')!.analysis.plan.map((w) => w.course?.distanceMeters);
    assert.deepEqual(lengths(), [1000, 1000, 1005, undefined]);
    assert.equal(db.deleteCourse('path'), true);
    assert.deepEqual(db.listCourses(), []);
    assert.deepEqual(lengths(), [1000, 1000, 1005, undefined]);
  });

  function withWorkspace(
    plan: PlannedWorkout[],
    test: (tools: {
      dir: string;
      day: Record<string, any>;
      validate: () => string;
      changes: () => ReturnType<ReturnType<typeof createChatWorkspace>['readChanges']>['workouts'];
    }) => void
  ) {
    const active = report(plan);
    const ws = createChatWorkspace({
      todayIso: today,
      athlete: { name: 'Test', units: 'mi', coachingPhilosophy: '' } as unknown as AthleteProfile,
      activeReport: active, allReports: [active], liveRuns: [], races: [], memories: [], courses: [path1k, loop, track],
    });
    const file = path.join(ws.dir, 'plan', 'schedule.json');
    const schedule = JSON.parse(fs.readFileSync(file, 'utf8'));
    const save = () => fs.writeFileSync(file, JSON.stringify(schedule));
    try {
      test({
        dir: ws.dir,
        day: schedule[0],
        validate: () => {
          save();
          try {
            return execFileSync(process.execPath, ['tools/validate.mjs'], { cwd: ws.dir, encoding: 'utf8' });
          } catch (err) {
            const { stdout, stderr } = err as { stdout: string; stderr: string };
            return `${stdout}${stderr}`;
          }
        },
        changes: () => (save(), ws.readChanges().workouts),
      });
    } finally {
      ws.cleanup();
    }
  }

  const reps = (meters: number, time: string, repeat = 6) => ({
    warmup: { seconds: 720 },
    blocks: [{ repeat, steps: [{ purpose: 'work', meters, time }, { purpose: 'recovery', seconds: 90 }] }],
    cooldown: { seconds: 480 },
  });

  it('lets the coach plan by distance on a track or course only', () => {
    withWorkspace([run(0)], ({ day, validate, changes }) => {
      day.structure = reps(400, '1:36-1:40');
      assert.match(validate(), /isn't on a track or measured course; use "seconds"/);
      assert.equal(changes()[0]?.patch.structure, undefined);

      day.track = true;
      assert.match(validate(), /VALIDATION OK/);
      assert.equal(changes()[0].patch.track, true);
      assert.equal(changes()[0].patch.structure?.blocks[0].steps[0].distanceMeters, 400);
      assert.match(changes()[0].changeSummary, /moved to the track/);

      day.course = 'path';
      assert.match(validate(), /keep only one of "track", "course"/);
      delete day.track;
      assert.match(validate(), /VALIDATION OK/);
      assert.deepEqual(changes()[0].patch.course?.end, path1k.end, 'the plan gets the points for the watch');
      assert.match(changes()[0].changeSummary, /moved to River Path/);

      day.structure = reps(500, '2:00-2:05');
      assert.match(validate(), /of 500 m doesn't start and end at marks of "River Path" \(one way, marks at 0, 400, 1000 m\)/);
      assert.equal(changes()[0].patch.structure, undefined);

      day.course = 'High School';
      assert.match(validate(), /is a track; set "track": true/);

      day.course = 'nowhere';
      assert.match(validate(), /must be the id of a course in courses\.json/);
      assert.deepEqual(changes(), [], 'without the course or its steps, nothing is left to change');
    });
  });

  it('runs a race by its distance anywhere, with the rest of the session by time', () => {
    withWorkspace([run(0)], ({ day, validate, changes }) => {
      day.workoutType = 'race';
      day.structure = { warmup: { seconds: 900 }, blocks: [{ repeat: 1, steps: [{ purpose: 'work', meters: 5000, time: '20:30-21:00', split: 400 }] }] };
      assert.match(validate(), /"split" is only for a track/);
      assert.equal(changes()[0]?.patch.structure, undefined);

      day.structure = { warmup: { seconds: 900 }, blocks: [{ repeat: 1, steps: [{ purpose: 'work', meters: 5000, time: '20:30-21:00' }] }], cooldown: { seconds: 300 } };
      assert.match(validate(), /VALIDATION OK/);
      assert.equal(changes()[0].patch.structure?.blocks[0].steps[0].distanceMeters, 5000);
      day.structure.warmup = { meters: 3000 };
      assert.match(validate(), /structure\.warmup goes by "meters"/);
    });
  });

  it('keeps the zone of steps the coach leaves alone, and drops it from a step with another target', () => {
    const structure = {
      warmup: { durationSeconds: 600, minHeartrate: 120, maxHeartrate: 140, targetZone: 'hrZ2' as const },
      blocks: [
        { repeat: 1, steps: [{ purpose: 'work' as const, durationSeconds: 1200, minSpeedMps: 3.7345236, maxSpeedMps: 3.9160019, targetZone: 'paceT' as const }] },
      ],
    };
    withWorkspace([run(0, { structure })], ({ day, changes }) => {
      assert.deepEqual(changes(), []);
      day.title = 'Cruise';
      assert.deepEqual(changes()[0].patch.structure, structure);
      day.structure.blocks[0].steps[0].pace = '7:30-7:40';
      assert.equal(changes()[0].patch.structure?.blocks[0].steps[0].targetZone, undefined);
    });
  });

  it('leaves days planned before the rule alone, but validates them if replanned, and blocks removed courses', () => {
    const structure = { blocks: [{ repeat: 6, steps: [{ purpose: 'work' as const, distanceMeters: 800, minSpeedMps: 4, maxSpeedMps: 4.1 }] }] };
    withWorkspace([run(0, { structure })], ({ dir, day, validate, changes }) => {
      assert.deepEqual(changes(), []);
      assert.doesNotMatch(validate(), /isn't on a track/);
      const text = fs.readFileSync(path.join(dir, 'courses.json'), 'utf8');
      assert.match(text, /River Path[\s\S]*Flat, busy after 9/);
      assert.doesNotMatch(text, /latitude|longitude|-90|High School/);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'tracks.json'), 'utf8')), [
        { name: 'High School', notes: 'Closed on game nights' },
      ]);

      // Replanning the legacy day with new off-mark steps is validated normally.
      day.course = 'path';
      day.structure = reps(500, '2:00-2:05');
      assert.match(validate(), /of 500 m doesn't start and end at marks/);
      assert.equal(changes()[0]?.patch.structure, undefined);
    });

    // A removed course stays on its untouched day, but can't be assigned to a different day.
    const removedCourse = { id: 'old', name: 'Old Stretch', distanceMeters: 1000, start: at(0), end: at(990), splits: [] };
    const active = report([run(0, { course: removedCourse }), run(1)]);
    const ws = createChatWorkspace({
      todayIso: today,
      athlete: { name: 'Test', units: 'mi', coachingPhilosophy: '' } as unknown as AthleteProfile,
      activeReport: active, allReports: [active], liveRuns: [], races: [], memories: [], courses: [],
    });
    try {
      const file = path.join(ws.dir, 'plan', 'schedule.json');
      const schedule = JSON.parse(fs.readFileSync(file, 'utf8'));
      const runValidate = () => {
        fs.writeFileSync(file, JSON.stringify(schedule));
        try {
          return execFileSync(process.execPath, ['tools/validate.mjs'], { cwd: ws.dir, encoding: 'utf8' });
        } catch (err) {
          const { stdout, stderr } = err as { stdout: string; stderr: string };
          return `${stdout}${stderr}`;
        }
      };
      assert.match(runValidate(), /VALIDATION OK/);
      schedule[1].course = 'old';
      assert.match(runValidate(), /was removed/);
      assert.equal(ws.readChanges().workouts.find((w) => w.date === schedule[1].date)?.patch.course, undefined);
    } finally {
      ws.cleanup();
    }
  });
});
