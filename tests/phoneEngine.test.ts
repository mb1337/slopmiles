import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { it } from 'node:test';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import vm from 'node:vm';
import { buildEngine, ENGINE_PATH } from '../scripts/build-ios-engine.js';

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
