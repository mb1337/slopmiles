import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { it } from 'node:test';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import vm from 'node:vm';
import { buildEngine, ENGINE_PATH } from '../scripts/build-ios-engine.js';
import type { TrainingExport, TrainingImportResult } from '../server/db.js';
import { addDaysIso } from '../shared/trainingWeeks.js';
import { getLocalDateIso } from '../shared/workoutUtils.js';

/** Runs the engine the way the iPhone app does, on a database in memory. */
export function loadEngine(script: string) {
  const db = new DatabaseSync(':memory:');
  db.exec("ATTACH ':memory:' AS health");
  const statements: StatementSync[] = [];
  let changes = 0;
  const slopmilesNative = {
    log: () => {},
    uuid: () => crypto.randomUUID(),
    exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => {
      const statement = db.prepare(sql);
      return statements.push(statement) - 1;
    },
    columns: (id: number) => statements[id].columns().map(({ name }) => name),
    step: (id: number, values: SQLInputValue[], limit: number) => {
      if (limit === 0) {
        changes = Number(statements[id].run(...values).changes);
        return [];
      }
      const rows = statements[id].all(...values).map((row) => Object.values(row));
      return limit < 0 ? rows : rows.slice(0, limit);
    },
    changes: () => changes,
    saveShoePhoto: (id: string) => [`${id}.jpg`, 'image/jpeg'],
    removeShoePhoto: () => {},
  };
  const context = vm.createContext({ slopmilesNative });
  vm.runInContext(`${script}\nglobalThis.SlopMilesEngine = SlopMilesEngine;`, context);
  const engine = context.SlopMilesEngine as {
    handle(
      method: string,
      path: string,
      query: string,
      body: string | null,
      answer: (status: number, isText: boolean, body: string) => void
    ): void;
  };
  const request = (method: string, path: string, body?: unknown) =>
    new Promise<{ status: number; isText: boolean; body: string }>((resolve) => {
      const [name, query] = path.split('?');
      engine.handle(
        method,
        name,
        JSON.stringify(Object.fromEntries(new URLSearchParams(query))),
        body === undefined ? null : JSON.stringify(body),
        (status, isText, text) => resolve({ status, isText, body: text })
      );
    });
  return { db, request };
}

it("keeps the iPhone app's engine up to date and able to run", async () => {
  const script = await buildEngine();
  assert.ok(
    fs.readFileSync(ENGINE_PATH, 'utf8') === script,
    'ios/SlopMiles/Engine/engine.js is out of date. Run `npm run engine:ios`.'
  );
  const { db, request } = loadEngine(script);
  const settings = await request('GET', '/api/settings');
  assert.equal(settings.status, 200, settings.body);
  assert.equal(JSON.parse(settings.body).dataSource, 'apple_health');
  const tables = (schema: string) =>
    db
      .prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table'`)
      .all()
      .map(({ name }) => String(name));
  // What Apple Health can give again stays out of the phone's backups.
  assert.deepEqual(tables('health').sort(), ['health_daily_metrics', 'health_workouts', 'synced_runs']);
  assert.ok(!tables('main').some((name) => tables('health').includes(name)));
});

it('moves training from the iPhone to a server and back, all or nothing, as often as it takes', async () => {
  // The server is this process, on the test's database.
  const server = await import('../server/db.js');
  const { trainingRoutes, TrainingRequestError } = await import('../server/trainingRoutes.js');
  const routes = trainingRoutes({ newId: () => crypto.randomUUID() });
  const send = async (body: unknown, query = {}) => {
    const route = routes.find(({ method, path }) => method === 'post' && path === '/api/import')!;
    return (await route.handle({ params: {}, query, body })).body as TrainingImportResult;
  };
  const script = await buildEngine();
  const phone = loadEngine(script).request;
  const ask = async (method: string, path: string, body?: unknown, engine = phone) => {
    const answer = await engine(method, path, body);
    assert.ok(answer.status < 300, `${method} ${path}: ${answer.body}`);
    return JSON.parse(answer.body);
  };

  const today = getLocalDateIso(new Date(), 'America/Chicago');
  const easy = (title: string) => ({ workout: { title, workoutType: 'easy', targetDurationMinutes: 30 } });
  await ask('PUT', '/api/settings', {
    schedule: { timezone: 'America/Chicago' },
    athlete: { name: 'Sam', units: 'km' },
  });
  const plan = await ask('PUT', '/api/plan-days', {
    days: [
      { date: addDaysIso(today, 14), ...easy('Phone A') },
      { date: addDaysIso(today, 28), ...easy('Phone B') },
    ],
  });
  assert.equal(plan.reports.length, 2);
  const [race] = (await ask('POST', '/api/races', { name: '10K', date: today, distance: '10K' })).races;
  const [shoe] = (await ask('POST', '/api/shoes', { name: 'Daily' })).shoes;
  await ask('PUT', '/api/runs/run-1/shoe', { shoeId: shoe.id });
  await ask('POST', '/api/runs/run-1/notes', { content: 'Felt good' });
  await ask('PUT', '/api/vdot', { value: 50, source: 'manual', detail: 'Mine', effortDate: today });
  const sent = (await ask('GET', '/api/export')) as TrainingExport;
  const counts = { shoes: 1, runShoes: 1, courses: 0, races: 1, runNotes: 1, runCorrections: 0, vdot: 1, weeks: 2 };
  assert.deepEqual(sent.counts, counts);

  // The server has a plan of its own for one of the weeks, and settings it was given.
  const mine = sent.data.weeks.find((row) => String(row.analysis_json).includes('Phone A'))!;
  server.saveThemeColor('cobalt');
  const [report] = plan.reports.filter((r: { id: string }) => r.id === mine.id);
  server.saveWeeklyReport({ ...report, id: 'servers-own', analysis: { reviewMarkdown: '', plan: [] } });

  const damaged = structuredClone(sent);
  damaged.data.weeks[1].analysis_json = '{}';
  await assert.rejects(send(damaged), TrainingRequestError);
  const badNull = structuredClone(sent);
  badNull.data.weeks[1].unread = null;
  await assert.rejects(send(badNull), TrainingRequestError);
  const badRunsJson = structuredClone(sent);
  badRunsJson.data.weeks[1].runs_snapshot_json = '{}';
  await assert.rejects(send(badRunsJson), TrainingRequestError);
  const newer = structuredClone(sent);
  newer.data.weeks[1].from_the_future = 'x';
  await assert.rejects(send(newer), /newer SlopMiles/);
  const check = await send(sent, { check: '1' });
  assert.deepEqual(server.listRaces(), [], 'nothing was stored by a refused or a checked import');
  assert.deepEqual(server.listShoes(), []);
  assert.notEqual(server.getAthleteProfile().name, 'Sam');

  // Historical synced_health strength completions survive import when target has no health_workouts yet.
  const withStrength = structuredClone(sent);
  const targetWeek = withStrength.data.weeks.find((row) => row.id !== mine.id)!;
  const parsedAnalysis = JSON.parse(String(targetWeek.analysis_json));
  parsedAnalysis.plan.push({
    ...parsedAnalysis.plan[0],
    id: 'completed-strength-day',
    date: addDaysIso(today, 29),
    strengthAddon: 'Core',
    strengthCompleted: true,
    strengthCompletionSource: 'synced_health',
    matchedStrength: {
      workoutId: 'hk-strength-1',
      activityType: 'functional_strength',
      durationSeconds: 1800,
      startDate: `${addDaysIso(today, 29)}T12:00:00Z`,
    },
  });
  targetWeek.analysis_json = JSON.stringify(parsedAnalysis);

  const result = await send(withStrength);
  assert.deepEqual(result, { counts, kept: {}, keptWeeks: [mine.plan_start_date] });
  assert.deepEqual(check, result);
  const importedWeek = server.getWeeklyReportById(String(targetWeek.id));
  const importedStrength = importedWeek?.analysis.plan.find((w) => w.id === 'completed-strength-day');
  assert.equal(importedStrength?.strengthCompleted, true);
  assert.equal(importedStrength?.strengthCompletionSource, 'synced_health');
  // Nor does the next change to the plan take them away.
  const { changePlanDays } = await import('../server/services/planEdits.js');
  changePlanDays([{ date: addDaysIso(today, 60), workout: easy('Later').workout }] as never, () => 'later');
  const kept = server.getWeeklyReportById(String(targetWeek.id))?.analysis.plan;
  assert.equal(kept?.find((w) => w.id === 'completed-strength-day')?.strengthCompleted, true);
  changePlanDays([{ date: addDaysIso(today, 60), clear: true }], () => 'later');
  // The answer got lost, so the phone sends it again.
  assert.deepEqual(await send(withStrength), result);
  // Changing only strengthAddon on a shared week ID still surfaces in keptWeeks.
  const changedAddon = structuredClone(withStrength);
  const changedWeek = changedAddon.data.weeks.find((row) => row.id === targetWeek.id)!;
  const changedAnalysis = JSON.parse(String(changedWeek.analysis_json));
  changedAnalysis.plan[1].strengthAddon = 'Different strength';
  changedWeek.analysis_json = JSON.stringify(changedAnalysis);
  assert.ok((await send(changedAddon, { check: '1' })).keptWeeks.includes(String(targetWeek.plan_start_date)));
  assert.deepEqual(server.listWeeklyReports().map(({ id }) => id).sort(), [
    ...sent.data.weeks.map(({ id }) => id).filter((id) => id !== mine.id), 'servers-own',
  ].sort());
  assert.deepEqual(server.listRaces().map(({ id }) => id), [race.id]);
  assert.equal(server.getRunShoeId('run-1'), shoe.id);
  assert.equal(server.listRunNotes('run-1')[0].content, 'Felt good');
  assert.equal(server.getCurrentVdot()?.value, 50);
  assert.equal(server.getAthleteProfile().name, 'Sam');
  assert.equal(server.getThemeColor(), 'cobalt');

  // And back to a phone with nothing on it, where some of it changes.
  const back = loadEngine(script).request;
  const copy = JSON.parse(JSON.stringify(server.exportTraining())) as TrainingExport;
  assert.deepEqual((await ask('POST', '/api/import', copy, back)).counts, copy.counts);
  assert.equal((await ask('GET', '/api/settings', undefined, back)).themeColor, 'cobalt');
  const again = (await ask('GET', '/api/export', undefined, back)) as TrainingExport;
  assert.deepEqual(again.data, copy.data);
  await ask('PUT', `/api/shoes/${shoe.id}`, { name: 'Daily, renamed' }, back);
  await ask('PUT', `/api/races/${race.id}`, { ...race, finishTime: '45:00' }, back);
  await ask('PUT', '/api/plan-days', { days: [{ date: addDaysIso(today, 28), ...easy('Changed') }] }, back);
  const later = await send(await ask('GET', '/api/export', undefined, back));
  assert.deepEqual(later.kept, {});
  assert.equal(later.keptWeeks.length, 1, 'the week that changed stays as the server has it');
  assert.equal(server.listShoes()[0].name, 'Daily, renamed');
  assert.equal(server.listRaces()[0].finishTime, '45:00');
});
