import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import type { PlannedWorkout, WeeklyReportRecord, WorkoutTemplate } from '../shared/types.js';
import { plannedWorkoutTemplate, readWorkoutFile, WorkoutFileError, writeWorkoutFile } from '../shared/workoutFiles.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-plan-editing-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');
const { trainingRoutes, TrainingRequestError } = await import('../server/trainingRoutes.js');
const { addDaysIso, getWeekStartDow, getWeekStartForDate } = await import('../shared/trainingWeeks.js');
const { getLocalDateIso } = await import('../shared/workoutUtils.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

let nextId = 0;
const routes = trainingRoutes({ newId: () => `id-${++nextId}` });
const changeDays = async (...days: unknown[]): Promise<WeeklyReportRecord[]> => {
  const route = routes.find(({ method, path: p }) => method === 'put' && p === '/api/plan-days');
  assert.ok(route);
  const { body } = await route.handle({ params: {}, query: {}, body: { days } });
  return (body as { reports: WeeklyReportRecord[] }).reports;
};
const rejects = (message: RegExp, ...days: unknown[]) =>
  assert.rejects(
    changeDays(...days),
    (err) => err instanceof TrainingRequestError && err.status === 400 && message.test(err.message)
  );

const TIMEZONE = 'America/New_York';
const today = getLocalDateIso(new Date(), TIMEZONE);
const week = getWeekStartForDate(addDaysIso(today, 7), getWeekStartDow(0));
const [mon, tue, wed, thu] = [0, 1, 2, 3].map((n) => addDaysIso(week, n));

const easy: WorkoutTemplate = { title: 'Easy 40', workoutType: 'easy', targetDurationMinutes: 40 };
const long: WorkoutTemplate = { title: 'Long', workoutType: 'long', targetDurationMinutes: 90 };
const lift: WorkoutTemplate = {
  title: 'Lift',
  workoutType: 'strength',
  strengthStructure: { blocks: [{ repeat: 3, steps: [{ purpose: 'work', name: 'Squat', reps: '8' }] }] },
};

const planned = (id: string, date: string, extra: Partial<PlannedWorkout> = {}): PlannedWorkout => ({
  id,
  date,
  dayOfWeek: '',
  title: id,
  workoutType: 'easy',
  targetDistanceKm: 0,
  targetDurationMinutes: 45,
  targetPaceDescription: '',
  targetHrZone: '',
  details: 'Relaxed',
  rationale: 'Because',
  ...extra,
});

function saveCoachPlan(id: string, plan: PlannedWorkout[], createdAt = new Date().toISOString()) {
  db.saveWeeklyReport({
    id,
    createdAt,
    weekStartDate: addDaysIso(plan[0].date, -7),
    weekEndDate: addDaysIso(plan[0].date, -1),
    planStartDate: plan[0].date,
    planEndDate: plan[plan.length - 1].date,
    dataSource: 'apple_health',
    generatorMode: 'codex_cli',
    modelUsed: 'm',
    triggerType: 'scheduled',
    runsCount: 0,
    totalDistanceKm: 0,
    totalMovingSeconds: 0,
    totalElevationMeters: 0,
    avgHeartrate: null,
    runsSnapshot: [],
    analysis: { reviewMarkdown: 'Good week', nextWeekTargetMinutes: 300, plan },
  });
}

describe('planning by hand', () => {
  beforeEach(() => {
    db.deleteAllUserData();
    db.saveScheduleConfig({ timezone: TIMEZONE, dayOfWeek: 0 });
    db.saveDataSource('apple_health');
  });

  it('plans a second run beside the first, which changes, moves and goes by itself', async () => {
    const jog: WorkoutTemplate = { title: 'Jog', workoutType: 'easy', targetDurationMinutes: 25 };
    const day = (reports: WeeklyReportRecord[], date: string) => reports.flatMap((r) => r.analysis.plan).find((w) => w.date === date);
    let first = day(await changeDays({ date: mon, workout: easy, strength: lift }, { date: tue, workout: long }), mon)!;
    first = day(await changeDays({ date: mon, secondRun: jog }), mon)!;
    assert.deepEqual([first.title, first.strengthAddon, first.secondRun?.title, first.secondRun?.scheduledTime], ['Easy 40', 'Lift', 'Jog', '17:00']);
    const secondId = first.secondRun!.id;

    // A new version keeps its ID, and a change to the first run leaves it alone.
    first = day(await changeDays({ date: mon, secondRun: { ...jog, title: 'Jog 2' }, editing: secondId }), mon)!;
    first = day(await changeDays({ date: mon, workout: { ...easy, title: 'Easy 2' }, editing: first.id }), mon)!;
    assert.deepEqual([first.title, first.strengthAddon, first.secondRun?.title, first.secondRun?.id], ['Easy 2', 'Lift', 'Jog 2', secondId]);

    // Checked off, timed and skipped by its own ID.
    const report = db.listWeeklyReports(1)[0];
    const second = (patch: object) =>
      db.updateWorkoutCompletion(report.id, secondId, patch)!.analysis.plan.find((w) => w.date === mon)!;
    assert.deepEqual(second({ skip: { main: true } }).secondRun?.skipped, ['main']);
    assert.equal(second({ skip: { main: false }, scheduledTime: '18:30' }).skipped, undefined);
    assert.equal(day(db.listWeeklyReports(1), mon)!.secondRun!.scheduledTime, '18:30');

    // The days trade places with all they have, and a copy starts over.
    let reports = await changeDays({ date: wed, from: mon }, { date: mon, clear: true });
    assert.deepEqual([day(reports, mon), day(reports, wed)!.secondRun!.id, day(reports, wed)!.secondRun!.date], [undefined, secondId, wed]);
    reports = await changeDays({ date: thu, from: wed });
    assert.equal(day(reports, thu)!.secondRun!.title, 'Jog 2');
    assert.notEqual(day(reports, thu)!.secondRun!.id, secondId);

    // Without the first run, the second is the day's.
    first = day(await changeDays({ date: wed, workout: null }), wed)!;
    assert.deepEqual([first.id, first.strengthAddon, first.secondRun], [secondId, 'Lift', undefined]);
    assert.equal(day(await changeDays({ date: thu, secondRun: null }), thu)!.secondRun, undefined);
    await rejects(/must be a run/, { date: thu, secondRun: lift });
  });

  it('adds a second run once the first is done, and not to one that is done itself', async () => {
    const reports = await changeDays({ date: mon, workout: easy });
    const [{ id }] = reports[0].analysis.plan;
    db.updateWorkoutCompletion(reports[0].id, id, { completed: true });
    const [{ secondRun, completed }] = (await changeDays({ date: mon, secondRun: easy }))[0].analysis.plan;
    assert.equal(completed, true);
    db.updateWorkoutCompletion(reports[0].id, secondRun!.id, { completed: true });
    await rejects(/already done/, { date: mon, secondRun: null });
  });

  it('builds a week, moves and swaps days, and ends with nothing when it is cleared', async () => {
    let [report, ...others] = await changeDays({ date: mon, workout: easy }, { date: wed, workout: long });
    assert.equal(others.length, 0);
    assert.equal(report.generatorMode, 'manual');
    assert.deepEqual([report.planStartDate, report.planEndDate], [week, addDaysIso(week, 6)]);
    const [first, second] = report.analysis.plan;
    db.updateWorkoutCompletion(report.id, first.id, { athleteNotes: 'With Sam' });

    // Two days trade places, keeping their identity and notes.
    [report] = await changeDays({ date: mon, from: wed }, { date: wed, from: mon });
    assert.deepEqual(
      report.analysis.plan.map((w) => [w.date, w.id, w.athleteNotes]),
      [
        [mon, second.id, undefined],
        [wed, first.id, 'With Sam'],
      ]
    );
    // A copy is a workout of its own.
    [report] = await changeDays({ date: thu, from: wed });
    const copy = report.analysis.plan.find((w) => w.date === thu);
    assert.equal(copy?.title, 'Easy 40');
    assert.notEqual(copy?.id, first.id);
    assert.equal(copy?.athleteNotes, undefined);

    // Copying a standalone structured strength workout keeps its exercises and strips completion.
    [report] = await changeDays({ date: mon, workout: lift });
    const origStrength = report.analysis.plan.find((w) => w.date === mon)!;
    db.updateWorkoutCompletion(report.id, origStrength.id, { completed: true });
    [report] = await changeDays({ date: tue, from: mon });
    const copiedStrength = report.analysis.plan.find((w) => w.date === tue);
    assert.equal(copiedStrength?.workoutType, 'strength');
    assert.deepEqual(copiedStrength?.strengthStructure, lift.strengthStructure);
    assert.notEqual(copiedStrength?.id, origStrength.id);
    assert.equal(copiedStrength?.completed, undefined);

    // Adding strength to a completed run while copying it elsewhere never duplicates ID or completion,
    // and copying one cleared day to two targets gives each its own ID.
    [report] = await changeDays({ date: wed, workout: easy }, { date: thu, clear: true });
    const wedRun = report.analysis.plan.find((w) => w.date === wed)!;
    db.updateWorkoutCompletion(report.id, wedRun.id, { completed: true });
    [report] = await changeDays(
      { date: wed, strength: lift },
      { date: thu, from: wed }
    );
    const wedAfter = report.analysis.plan.find((w) => w.date === wed)!;
    const thuAfter = report.analysis.plan.find((w) => w.date === thu)!;
    assert.equal(wedAfter.id, wedRun.id);
    assert.notEqual(thuAfter.id, wedRun.id);
    assert.equal(thuAfter.completed, undefined);

    const fri = addDaysIso(mon, 4);
    [report] = await changeDays(
      { date: thu, clear: true },
      { date: fri, from: thu },
      { date: addDaysIso(mon, 5), from: thu }
    );
    const dupA = report.analysis.plan.find((w) => w.date === fri)!;
    const dupB = report.analysis.plan.find((w) => w.date === addDaysIso(mon, 5))!;
    assert.notEqual(dupA.id, dupB.id);

    assert.deepEqual(
      await changeDays(
        ...[tue, fri, addDaysIso(mon, 5)].map((date) => ({ date, clear: true }))
      ).then((reports) => reports[0]?.analysis.plan.map((w) => w.date)),
      [mon, wed]
    );
  });

  it('saves a zone by name, and works it out when the workout is planned or copied', async () => {
    const setVdot = (value: number) =>
      db.saveCurrentVdot({ value, source: 'manual', detail: 'Test', effortDate: today }, { setBy: 'athlete' });
    const step = (report: WeeklyReportRecord[], date: string) =>
      report.flatMap(({ analysis }) => analysis.plan).find((workout) => workout.date === date)?.structure?.blocks[0].steps[0];
    setVdot(50);
    // As an editor sends one that was already on a day.
    const put = routes.find(({ method, path: p }) => method === 'put' && p === '/api/saved-workouts/:id');
    const { body } = await put!.handle({
      params: { id: 'tempo' },
      query: {},
      body: {
        workout: {
          title: 'Tempo',
          workoutType: 'tempo',
          structure: {
            blocks: [
              { repeat: 1, steps: [{ purpose: 'work', distanceMeters: 5000, minSpeedMps: 3, maxSpeedMps: 3.1, targetZone: 'paceT' }] },
            ],
          },
        },
      },
    });
    const [{ workout }] = (body as { workouts: { workout: WorkoutTemplate }[] }).workouts;
    assert.deepEqual(workout.structure?.blocks[0].steps[0], { purpose: 'work', distanceMeters: 5000, targetZone: 'paceT' });

    const before = step(await changeDays({ date: mon, workout }), mon);
    assert.equal(before?.targetZone, 'paceT');
    assert.ok(before.minSpeedMps && before.maxSpeedMps && before.minSpeedMps < before.maxSpeedMps);

    setVdot(55);
    const plan = await changeDays({ date: tue, workout }, { date: wed, from: mon });
    // The plan stays as it was made; what is added now goes by the new VDOT, also as a copy.
    assert.deepEqual(step(plan, mon), before);
    assert.ok(step(plan, tue)!.minSpeedMps! > before.minSpeedMps);
    assert.deepEqual(step(plan, wed), step(plan, tue));
    // Editing something else of a planned workout, or moving it, doesn't change its pace either.
    const moved = await changeDays({ date: thu, from: mon }, { date: mon, clear: true });
    assert.deepEqual(step(moved, thu), before);
    const planned = moved.flatMap(({ analysis }) => analysis.plan).find(({ date }) => date === thu)!;
    const edited = plannedWorkoutTemplate(planned)!;
    assert.deepEqual(step(await changeDays({ date: thu, workout: { ...edited, title: 'Renamed' }, editing: planned.id }), thu), before);

    // A range in percent of VO2max goes by the VDOT too: threshold is 83 to 88%.
    const own = { ...workout, structure: { blocks: [{ repeat: 1, steps: [{ purpose: 'work', distanceMeters: 5000, targetZone: 'vo2max:83-88' }] }] } };
    const byPercent = step(await changeDays({ date: mon, workout: own }), mon);
    assert.deepEqual({ ...byPercent, targetZone: 'paceT' }, step(plan, tue));

    // Nothing to work a heart rate zone out from yet.
    const unknown = { ...workout, structure: { blocks: [{ repeat: 1, steps: [{ purpose: 'work', durationSeconds: 600, targetZone: 'hrZ2' }] }] } };
    assert.deepEqual(step(await changeDays({ date: mon, workout: unknown }), mon), unknown.structure.blocks[0].steps[0]);
  });

  it('keeps strength next to a run, whichever comes first', async () => {
    let [report] = await changeDays({ date: mon, workout: lift });
    [report] = await changeDays({ date: mon, workout: easy });
    assert.equal(report.analysis.plan[0].workoutType, 'easy');
    assert.equal(report.analysis.plan[0].strengthAddon, 'Lift');
    assert.ok(report.analysis.plan[0].strengthStructure);
    [report] = await changeDays({ date: mon, workout: null });
    assert.equal(report.analysis.plan[0].workoutType, 'strength');
    [report] = await changeDays({ date: tue, workout: easy, strength: lift });
    [report] = await changeDays({ date: tue, strength: null });
    const day = report.analysis.plan.find((w) => w.date === tue);
    assert.deepEqual([day?.title, day?.strengthAddon, day?.strengthStructure], ['Easy 40', '', undefined]);
  });

  it("changes the coach's plan in place, and an older plan never shows through a cleared day", async () => {
    saveCoachPlan('old', [planned('old-tue', tue)], '2026-01-01T00:00:00.000Z');
    saveCoachPlan('coach', [planned('c-tue', tue), planned('c-wed', wed)]);
    // The coach's plan begins on Tuesday; Monday joins it, so no second plan hides it.
    let reports = await changeDays({ date: mon, workout: easy }, { date: tue, clear: true });
    assert.deepEqual(reports.map((r) => r.id).sort(), ['coach', 'old']);
    const coach = reports.find((r) => r.id === 'coach');
    assert.deepEqual(coach?.analysis.plan.map((w) => w.date), [mon, wed]);
    assert.equal(coach?.analysis.reviewMarkdown, 'Good week');
    assert.equal(coach?.analysis.nextWeekTargetMinutes, undefined);
    assert.deepEqual(reports.find((r) => r.id === 'old')?.analysis.plan, []);

    reports = await changeDays({ date: wed, workout: { ...easy, title: 'Shorter' }, editing: 'c-wed' });
    const edited = reports.find((r) => r.id === 'coach')?.analysis.plan.find((w) => w.date === wed);
    assert.deepEqual([edited?.id, edited?.title, edited?.rationale], ['c-wed', 'Shorter', '']);
  });

  it('changes nothing when one of the days is wrong', async () => {
    const before = await changeDays({ date: mon, workout: easy });
    await rejects(/over/, { date: tue, workout: easy }, { date: addDaysIso(today, -1), workout: easy });
    await rejects(/only once/, { date: tue, workout: easy }, { date: tue, clear: true });
    await rejects(/date/, { date: '2026-02-31', workout: easy });
    await rejects(/title/, { date: tue, workout: { workoutType: 'easy' } });
    await rejects(/strength workout/, { date: tue, workout: lift, strength: lift });
    saveCoachPlan('done', [planned('done', wed, { completed: true, completionSource: 'synced_run' })]);
    await rejects(/already done/, { date: tue, workout: easy }, { date: wed, from: mon });
    assert.deepEqual(db.listWeeklyReports().filter((r) => r.id !== 'done'), before);
  });

  it('lets runs be checked off by hand only while none arrive', async () => {
    const [report] = await changeDays({ date: mon, workout: easy }, { date: tue, workout: easy });
    const [first, second] = report.analysis.plan;
    const check = (id: string, completed: boolean) =>
      db.updateWorkoutCompletion(report.id, id, { completed })?.analysis.plan.find((w) => w.id === id)?.completed;
    assert.equal(check(first.id, true), true);
    db.upsertHealthDailyMetrics([{ date: today, steps: 1 }]);
    assert.ok(!check(second.id, true));
    assert.equal(check(first.id, false), false);
  });
});

describe('workout files', () => {
  // ios/SlopMilesTests reads the same cases, so a file means the same on the iPhone and on the web.
  const cases = JSON.parse(
    fs.readFileSync(new URL('./fixtures/workout-files/cases.json', import.meta.url), 'utf8')
  ) as Array<{ name: string; file: unknown; reads: unknown }>;
  for (const { name, file, reads } of cases) {
    it(`${reads ? 'reads' : 'refuses'} ${name}`, () => {
      const read = () => readWorkoutFile(JSON.stringify(file));
      if (reads) assert.deepEqual(JSON.parse(writeWorkoutFile(read())), reads);
      else assert.throws(read, WorkoutFileError);
    });
  }
});
