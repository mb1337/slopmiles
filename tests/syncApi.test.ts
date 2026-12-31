import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import type { SyncPlannedWorkout, SyncRequest } from '../shared/sync.js';
import type { PlannedWorkout, WeeklyReportRecord } from '../shared/types.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-sync-api-test-'));
process.env.DATA_DIR = tmpDir;

// Seed a pre-migration legacy server DB with a weekly_report containing analysis_json plans
// and a race without updated_at, before importing server/db.ts, to prove lossless in-place migration.
{
  const seedDb = new DatabaseSync(path.join(tmpDir, 'slopmiles.db'));
  seedDb.exec(`
    CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE weekly_reports (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      amended_at TEXT,
      assessment_id TEXT,
      week_start_date TEXT NOT NULL,
      week_end_date TEXT NOT NULL,
      plan_start_date TEXT NOT NULL,
      plan_end_date TEXT NOT NULL,
      data_source TEXT NOT NULL,
      generator_mode TEXT NOT NULL,
      model_used TEXT NOT NULL,
      trigger_type TEXT NOT NULL,
      runs_count INTEGER NOT NULL,
      total_distance_km REAL NOT NULL,
      total_moving_seconds INTEGER NOT NULL,
      total_elevation_meters REAL NOT NULL,
      avg_heartrate REAL,
      runs_snapshot_json TEXT NOT NULL,
      analysis_json TEXT NOT NULL,
      plan_vdot_json TEXT
    );
    CREATE TABLE races (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      date TEXT NOT NULL,
      distance TEXT NOT NULL,
      goal_time TEXT,
      notes TEXT,
      created_at TEXT NOT NULL
    );
  `);
  const legacyPlan: PlannedWorkout[] = [
    {
      id: 'legacy-w1',
      date: '2026-12-28',
      dayOfWeek: 'Monday',
      title: 'Legacy Easy 45',
      workoutType: 'easy',
      targetDistanceKm: 8,
      targetDurationMinutes: 45,
      targetPaceDescription: 'Easy',
      targetHrZone: 'Z2',
      details: 'Relaxed aerobic miles',
      rationale: 'Base building',
    },
  ];
  seedDb
    .prepare(
      `INSERT INTO weekly_reports (
         id, created_at, week_start_date, week_end_date, plan_start_date, plan_end_date,
         data_source, generator_mode, model_used, trigger_type,
         runs_count, total_distance_km, total_moving_seconds, total_elevation_meters, avg_heartrate,
         runs_snapshot_json, analysis_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, NULL, '[]', ?)`
    )
    .run(
      'legacy-report-1',
      '2026-12-27T19:00:00.000Z',
      '2026-12-21',
      '2026-12-27',
      '2026-12-28',
      '2027-01-03',
      'apple_health',
      'codex_cli',
      'gpt-test',
      'scheduled',
      JSON.stringify({ reviewMarkdown: 'Solid legacy week.', plan: legacyPlan })
    );
  seedDb
    .prepare('INSERT INTO races (id, name, date, distance, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('legacy-race-1', 'Spring Half', '2027-04-10', 'Half Marathon', '2026-12-01T12:00:00.000Z');
  seedDb.close();
}

const db = await import('../server/db.js');
const { processDeltaSync, readSyncBlob, storeSyncBlob } = await import('../server/services/sync.js');
const { resolveShoeImagePath, saveShoeImageBuffer, sha256Hex } = await import('../server/services/shoeImages.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('in-place server migration and unified delta sync', () => {
  it('migrates legacy weekly_reports into planned_workouts and pulls from cursor 0', () => {
    const planned = db.listPlannedWorkouts();
    assert.equal(planned.length, 1);
    assert.equal(planned[0].id, 'legacy-w1');
    assert.equal(planned[0].reportId, 'legacy-report-1');
    assert.equal(planned[0].origin, 'coach');
    assert.equal(planned[0].workout.title, 'Legacy Easy 45');

    const initial = processDeltaSync({ cursor: 0, includeHealth: true } satisfies SyncRequest);
    assert.ok(initial.cursor >= 1);
    assert.equal(initial.upserts.plannedWorkouts.length, 1);
    assert.equal(initial.upserts.weeklyReviews.length, 1);
    assert.equal(initial.upserts.weeklyReviews[0].reviewMarkdown, 'Solid legacy week.');
    assert.equal(initial.upserts.races.length, 1);
    assert.equal(initial.upserts.races[0].updatedAt, '2026-12-01T12:00:00.000Z');
  });

  describe('bidirectional delta sync, conflicts, tombstones, and blobs', () => {
    beforeEach(() => {
      db.deleteAllUserData();
      db.saveDataSource('apple_health');
      db.saveScheduleConfig({ timezone: 'America/Chicago', dayOfWeek: 0 });
    });

    it('pushes client mutations, reflects them in Web API reports, and returns incremental deltas', () => {
      const t1 = '2026-12-31T10:00:00.000Z';
      const shoeId = 'shoe-pegasus-1';
      const workoutId = 'pw-mon-1';
      const plannedItem: SyncPlannedWorkout = {
        id: workoutId,
        date: '2027-01-04',
        reportId: null,
        dataSource: 'apple_health',
        origin: 'manual',
        workout: {
          id: workoutId,
          date: '2027-01-04',
          dayOfWeek: 'Monday',
          title: 'Threshold 2x15',
          workoutType: 'tempo',
          targetDistanceKm: 10,
          targetDurationMinutes: 50,
          targetPaceDescription: '4:15/km',
          targetHrZone: 'Z4',
          details: '2x15 min at threshold',
          rationale: '',
        },
        createdAt: t1,
        updatedAt: t1,
      };

      const res1 = processDeltaSync({
        cursor: 0,
        changes: {
          shoes: [
            {
              id: shoeId,
              name: 'Pegasus 41',
              brand: 'Nike',
              initialDistanceMeters: 0,
              isDefault: false,
              retired: false,
              hasImage: false,
              sortOrder: 0,
              createdAt: t1,
              updatedAt: t1,
            },
          ],
          plannedWorkouts: [plannedItem],
          savedWorkouts: [
            {
              id: 'sw-1',
              workout: { title: '8x400 Track', workoutType: 'intervals', track: true },
              createdAt: t1,
              updatedAt: t1,
            },
          ],
          settings: {
            themeColor: { value: 'grape', updatedAt: t1 },
          },
        },
      } satisfies SyncRequest);

      assert.equal(res1.conflicts.length, 0);
      assert.equal(db.getThemeColor(), 'grape');
      assert.equal(db.listShoes().length, 1);
      assert.equal(db.listSavedWorkouts().length, 1);
      assert.equal(db.listPlannedWorkouts().length, 1);
      // Web UI `listWeeklyReports` sees the standalone synced planned workout automatically.
      const reports = db.listWeeklyReports(10, 'apple_health');
      assert.equal(reports.length, 1);
      assert.equal(reports[0].analysis.plan[0].title, 'Threshold 2x15');

      // Incremental pull from res1.cursor returns nothing new.
      const emptyPull = processDeltaSync({ cursor: res1.cursor });
      assert.equal(emptyPull.upserts.plannedWorkouts.length, 0);
      assert.equal(emptyPull.upserts.shoes.length, 0);
      assert.equal(emptyPull.tombstones.length, 0);

      // Tombstone deletion removes the workout and cleans up the manual report container.
      const t2 = '2026-12-31T11:00:00.000Z';
      const afterDel = processDeltaSync({
        cursor: res1.cursor,
        changes: {
          tombstones: [{ entityType: 'planned_workout', entityId: workoutId, deletedAt: t2 }],
        },
      });
      assert.equal(db.listPlannedWorkouts().length, 0);
      assert.equal(db.listWeeklyReports(10, 'apple_health').length, 0);
      assert.ok(
        afterDel.tombstones.some(
          (t) => t.entityType === 'planned_workout' && t.entityId === workoutId
        )
      );
    });

    it('detects conflicts on coach-planned dates and supports dry-run check mode', () => {
      const coachReport: WeeklyReportRecord = {
        id: 'coach-rep-1',
        createdAt: '2026-12-31T08:00:00.000Z',
        weekStartDate: '2026-12-28',
        weekEndDate: '2027-01-03',
        planStartDate: '2027-01-04',
        planEndDate: '2027-01-10',
        dataSource: 'apple_health',
        generatorMode: 'claude_cli',
        modelUsed: 'claude',
        triggerType: 'scheduled',
        runsCount: 0,
        totalDistanceKm: 0,
        totalMovingSeconds: 0,
        totalElevationMeters: 0,
        avgHeartrate: null,
        runsSnapshot: [],
        analysis: {
          reviewMarkdown: 'Coach review',
          plan: [
            {
              id: 'coach-mon',
              date: '2027-01-04',
              dayOfWeek: 'Monday',
              title: 'Coach Easy 40',
              workoutType: 'easy',
              targetDistanceKm: 7,
              targetDurationMinutes: 40,
              targetPaceDescription: 'Easy',
              targetHrZone: 'Z2',
              details: 'Keep it easy',
              rationale: 'Recovery',
            },
          ],
        },
      };
      db.saveWeeklyReport(coachReport);

      const t = '2026-12-31T12:00:00.000Z';
      const incomingManual: SyncPlannedWorkout = {
        id: 'client-manual-mon',
        date: '2027-01-04',
        reportId: null,
        dataSource: 'apple_health',
        origin: 'manual',
        workout: {
          id: 'client-manual-mon',
          date: '2027-01-04',
          dayOfWeek: 'Monday',
          title: 'Manual 5K Tempo',
          workoutType: 'tempo',
          targetDistanceKm: 5,
          targetDurationMinutes: 25,
          targetPaceDescription: '',
          targetHrZone: '',
          details: '',
          rationale: '',
        },
        createdAt: t,
        updatedAt: t,
      };

      const dryRun = processDeltaSync({
        cursor: 0,
        check: true,
        changes: {
          plannedWorkouts: [incomingManual],
          races: [
            { id: 'race-check', name: 'Dry Run 5K', date: '2027-02-01', distance: '5K', createdAt: t },
          ],
        },
      });
      assert.equal(dryRun.conflicts.length, 1);
      assert.equal(dryRun.conflicts[0].resolution, 'server_kept');
      // Dry run must NOT commit the race.
      assert.equal(db.listRaces().length, 0);
    });

    const at = (day: number) => `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`;
    /** As Swift sends it: what is nil is left out. */
    const fromPhone = (id: string, date: string, updatedAt: string, more = {}) =>
      ({
        id,
        date,
        dataSource: 'apple_health',
        origin: 'manual',
        workout: { id, date, dayOfWeek: '', title: id, workoutType: 'easy', targetDistanceKm: 5, targetDurationMinutes: 30 },
        createdAt: updatedAt,
        updatedAt,
        ...more,
      }) as unknown as SyncPlannedWorkout;
    const plannedDays = () => Object.fromEntries(db.listPlannedWorkouts().map((item) => [item.id, item.date]));

    it('takes rows without the fields that Swift leaves out', () => {
      processDeltaSync({
        cursor: 0,
        changes: {
          plannedWorkouts: [fromPhone('a', '2027-01-04', at(1))],
          vdotEntries: [{ id: 'cleared', recordedAt: at(1), setBy: 'athlete' } as never],
        },
      });
      assert.deepEqual(plannedDays(), { a: '2027-01-04' });
      assert.equal(db.listWeeklyReports(10)[0].analysis.plan[0].details, '');
      assert.equal(db.listVdotHistory().length, 1);
    });

    it('keeps the newer of two workouts planned by hand on the same day, and says so', () => {
      processDeltaSync({
        cursor: 0,
        changes: { plannedWorkouts: [fromPhone('new', '2027-01-04', at(20)), fromPhone('old', '2027-01-05', at(1))] },
      });
      const plannedWorkouts = [fromPhone('p1', '2027-01-04', at(10)), fromPhone('p2', '2027-01-05', at(10))];
      const resolutions = (check: boolean) => {
        const res = processDeltaSync({ cursor: 0, check, changes: { plannedWorkouts } });
        assert.deepEqual(res.tombstones.map((t) => t.entityId), ['p1']);
        return res.conflicts.map((c) => [c.date, c.resolution]).sort();
      };
      const expected = [['2027-01-04', 'server_kept'], ['2027-01-05', 'client_applied']];
      assert.deepEqual(resolutions(true), expected);
      assert.deepEqual(plannedDays(), { new: '2027-01-04', old: '2027-01-05' });
      assert.deepEqual(resolutions(false), expected);
      assert.deepEqual(plannedDays(), { new: '2027-01-04', p2: '2027-01-05' });
    });

    it('swaps two days, and moves a workout to another week, without losing or doubling one', () => {
      processDeltaSync({
        cursor: 0,
        changes: { plannedWorkouts: [fromPhone('a', '2027-01-04', at(1)), fromPhone('b', '2027-01-05', at(1))] },
      });
      const reportId = db.listWeeklyReports(10)[0].id;
      processDeltaSync({
        cursor: 0,
        changes: { plannedWorkouts: [fromPhone('a', '2027-01-05', at(2)), fromPhone('b', '2027-01-04', at(2))] },
      });
      assert.deepEqual(plannedDays(), { a: '2027-01-05', b: '2027-01-04' });
      assert.deepEqual(db.listWeeklyReports(10).map((r) => r.id), [reportId]);

      processDeltaSync({ cursor: 0, changes: { plannedWorkouts: [fromPhone('a', '2027-01-13', at(3))] } });
      assert.deepEqual(plannedDays(), { a: '2027-01-13', b: '2027-01-04' });
      assert.deepEqual(
        db.listWeeklyReports(10).flatMap((r) => r.analysis.plan.map((w) => w.id)).sort(),
        ['a', 'b']
      );
    });

    it('does not bring back what was deleted here since, and tells the phone', () => {
      const race = { id: 'r', name: 'R', date: '2027-05-01', distance: '10K', createdAt: at(1), updatedAt: at(1) };
      const saved = { id: 's', workout: { title: 'S', workoutType: 'easy' as const }, createdAt: at(1), updatedAt: at(1) };
      const changes = { races: [race], savedWorkouts: [saved], plannedWorkouts: [fromPhone('a', '2027-01-04', at(1))] };
      processDeltaSync({ cursor: 0, changes });
      db.deleteRace('r');
      db.deleteSavedWorkout('s');
      db.deleteWeeklyReport(db.listWeeklyReports(10)[0].id);

      const again = processDeltaSync({ cursor: 0, changes });
      assert.equal(db.listRaces().length + db.listSavedWorkouts().length + db.listPlannedWorkouts().length, 0);
      assert.deepEqual(again.tombstones.map((t) => t.entityId).sort(), ['a', 'r', 's']);

      // One changed after that is wanted again.
      processDeltaSync({ cursor: 0, changes: { races: [{ ...race, updatedAt: '2099-01-01T00:00:00.000Z' }] } });
      assert.equal(db.listRaces().length, 1);
    });

    it('keeps a shoe that was worn after the phone deleted it, and its photo during a preview', () => {
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
      const shoe = db.saveShoe({ name: 'Worn' });
      const photo = saveShoeImageBuffer(shoe.id, jpeg);
      db.setShoeImageMeta(shoe.id, photo);
      db.setRunShoe('run', shoe.id);
      const deleteAt = (deletedAt: string, check: boolean) =>
        processDeltaSync({
          cursor: 0,
          check,
          changes: {
            tombstones: [
              { entityType: 'run_shoe', entityId: 'run', deletedAt },
              { entityType: 'shoe', entityId: shoe.id, deletedAt },
            ],
          },
        });
      deleteAt('2020-01-01T00:00:00.000Z', false);
      assert.equal(db.getRunShoeId('run'), shoe.id);

      deleteAt('2099-01-01T00:00:00.000Z', true);
      assert.ok(resolveShoeImagePath(photo.filename));
      deleteAt('2099-01-01T00:00:00.000Z', false);
      assert.equal(resolveShoeImagePath(photo.filename), null);
      assert.equal(db.listShoes().length, 0);
    });

    it('takes when a workout was last started without another change to it', () => {
      const saved = { id: 's', workout: { title: 'S', workoutType: 'easy' as const }, createdAt: at(1), updatedAt: at(1) };
      const send = (lastUsedAt: string) => processDeltaSync({ cursor: 0, changes: { savedWorkouts: [{ ...saved, lastUsedAt }] } });
      send(at(5));
      send(at(9));
      send(at(7));
      assert.equal(db.listSavedWorkouts()[0].lastUsedAt, at(9));
    });

    it('tells phones when the data of a health source was deleted', () => {
      db.upsertHealthDailyMetrics([{ date: '2026-12-01', restingHeartRate: 50 }], 'garmin');
      db.upsertHealthDailyMetrics([{ date: '2026-12-01', restingHeartRate: 50 }], 'apple_health');
      const { cursor } = processDeltaSync({ cursor: 0 });
      db.deleteAllGarminData();
      assert.deepEqual(
        processDeltaSync({ cursor }).tombstones.map((t) => [t.entityType, t.entityId]),
        [['daily_metrics', 'garmin:2026-12-01']]
      );
    });

    it('keeps a day to one workout when a stale row or moved manual workout collides with the server', () => {
      db.saveWeeklyReport({
        id: 'coach-wk',
        createdAt: at(1),
        weekStartDate: '2026-12-28',
        weekEndDate: '2027-01-03',
        planStartDate: '2027-01-04',
        planEndDate: '2027-01-10',
        dataSource: 'apple_health',
        generatorMode: 'codex',
        modelUsed: 'test',
        triggerType: 'manual',
        runsCount: 0,
        totalDistanceKm: 0,
        totalMovingSeconds: 0,
        totalElevationMeters: 0,
        avgHeartrate: null,
        runsSnapshot: [],
        analysis: {
          reviewMarkdown: 'ok',
          plan: [
            {
              id: 'coach-tue',
              dayOfWeek: 'Tuesday',
              date: '2027-01-05',
              title: 'Coach Tempo',
              workoutType: 'tempo',
              targetDistanceKm: 8,
              targetDurationMinutes: 40,
              targetPaceDescription: '',
              targetHrZone: '',
              details: '',
              rationale: '',
            },
          ],
        },
        planVdot: null,
      });
      processDeltaSync({
        cursor: 0,
        changes: {
          plannedWorkouts: [
            fromPhone('mon', '2027-01-04', at(10)),
            fromPhone('wed', '2027-01-06', at(1)),
          ],
        },
      });

      // Stale 'mon' (at(1) < server at(10)) must not hide 'mon' from 'extra' targeting 2027-01-04,
      // and moving known 'wed' (at(5)) onto 'coach-tue' must keep the coach workout, and 'wed' on its old day.
      const res = processDeltaSync({
        cursor: 0,
        changes: {
          plannedWorkouts: [
            fromPhone('mon', '2027-01-04', at(1)),
            fromPhone('extra', '2027-01-04', at(5)),
            fromPhone('wed', '2027-01-05', at(5)),
          ],
        },
      });
      assert.deepEqual(plannedDays(), { mon: '2027-01-04', 'coach-tue': '2027-01-05', wed: '2027-01-06' });
      assert.deepEqual(
        res.conflicts.map((c) => [c.entityId, c.date, c.resolution]).sort(),
        [
          ['extra', '2027-01-04', 'server_kept'],
          ['wed', '2027-01-05', 'server_kept'],
        ]
      );
      assert.deepEqual(res.tombstones.map((t) => t.entityId), ['extra']);
      // The phone takes a row that is no older than its own.
      const back = res.upserts.plannedWorkouts.find((w) => w.id === 'wed');
      assert.deepEqual([back?.date, back?.workout.date, back?.updatedAt], ['2027-01-06', '2027-01-06', at(5)]);
    });

    it('sends every move back that depends on one that lost its day', () => {
      processDeltaSync({
        cursor: 0,
        changes: {
          plannedWorkouts: [
            fromPhone('taken', '2027-01-04', at(20)),
            fromPhone('a', '2027-01-05', at(1)),
            fromPhone('b', '2027-01-06', at(1)),
          ],
        },
      });
      // 'a' can't have the 4th, so 'b' can't have the 5th, and each stays where it was.
      const changes = { plannedWorkouts: [fromPhone('b', '2027-01-05', at(6)), fromPhone('a', '2027-01-04', at(5))] };
      const res = processDeltaSync({ cursor: 0, changes });
      assert.deepEqual(plannedDays(), { taken: '2027-01-04', a: '2027-01-05', b: '2027-01-06' });
      assert.deepEqual(res.tombstones, []);
      assert.deepEqual(res.conflicts.map((c) => [c.entityId, c.resolution]).sort(), [['a', 'server_kept'], ['b', 'server_kept']]);
    });

    it('drops the coach\'s weekly totals once a synced edit changes the training, and moves it to its week', () => {
      const workout = { ...fromPhone('c', '2027-01-05', at(1)).workout, targetPaceDescription: '', targetHrZone: '', details: '', rationale: '' };
      const other = { ...workout, id: 'd', date: '2027-01-06' };
      db.saveWeeklyReport({
        id: 'coach-week', createdAt: at(1), weekStartDate: '2026-12-28', weekEndDate: '2027-01-03',
        planStartDate: '2027-01-04', planEndDate: '2027-01-10', dataSource: 'apple_health', generatorMode: 'codex',
        modelUsed: 'test', triggerType: 'manual', runsCount: 0, totalDistanceKm: 0, totalMovingSeconds: 0,
        totalElevationMeters: 0, avgHeartrate: null, runsSnapshot: [], planVdot: null,
        analysis: { reviewMarkdown: 'ok', nextWeekTargetMinutes: 240, plan: [workout, other] },
      });
      const send = (updatedAt: string, date: string, more = {}) => {
        const item = fromPhone('c', date, updatedAt, { reportId: 'coach-week' });
        processDeltaSync({ cursor: 0, changes: { plannedWorkouts: [{ ...item, workout: { ...item.workout, ...more } }] } });
        return db.getWeeklyReportById('coach-week')!.analysis;
      };
      assert.equal(send('2098-01-01T00:00:00.000Z', '2027-01-05', { completed: true }).nextWeekTargetMinutes, 240);
      assert.equal(send('2098-01-02T00:00:00.000Z', '2027-01-05', { targetDurationMinutes: 45 }).nextWeekTargetMinutes, undefined);
      assert.deepEqual(send('2098-01-03T00:00:00.000Z', '2027-01-16').plan.map((w) => w.id), ['d']);
      const moved = db.listWeeklyReports(10).find((r) => r.analysis.plan.some((w) => w.id === 'c'));
      assert.deepEqual([moved?.planStartDate, moved?.planEndDate], ['2027-01-11', '2027-01-17']);
    });

    it('keeps what only one side filled in of the profile when a phone first connects', () => {
      const ours = db.saveAthleteProfile({ name: 'Server Name', goalEvent: 'Spring half', strengthDaysPerWeek: 2, units: 'mi' });
      const phones = { ...ours, name: '', goalEvent: '', strengthDaysPerWeek: 0, units: 'km' as const, location: 'Denver' };
      const updatedAt = '2098-01-01T00:00:00.000Z';
      const send = (cursor: number, at: string) =>
        processDeltaSync({ cursor, changes: { settings: { athlete: { value: phones, updatedAt: at } } } });
      const res = send(0, updatedAt);
      const expected = { ...ours, units: 'km', location: 'Denver' };
      assert.deepEqual(db.getAthleteProfile(), expected);
      assert.deepEqual(res.upserts.settings?.athlete?.value, expected);
      assert.ok((res.upserts.settings?.athlete?.updatedAt ?? '') > updatedAt);

      // Once they're in sync, a blank field was cleared on purpose.
      send(res.cursor, '2099-01-01T00:00:00.000Z');
      assert.equal(db.getAthleteProfile().goalEvent, '');
    });

    it('keeps a client tombstone deletion time so a newer edit from another device still wins', () => {
      const race = { id: 'r1', name: 'Old', date: '2027-05-01', distance: '10K', createdAt: at(1), updatedAt: at(1) };
      const saved = { id: 's1', workout: { title: 'Old', workoutType: 'easy' as const }, createdAt: at(1), updatedAt: at(1) };
      const shoe = { id: 'sh1', name: 'Old Shoe', initialDistanceMeters: 0, isDefault: false, retired: false, hasImage: false, sortOrder: 0, createdAt: at(1), updatedAt: at(1) };
      const { cursor } = processDeltaSync({
        cursor: 0,
        changes: { races: [race], savedWorkouts: [saved], shoes: [shoe] },
      });

      // Device A deleted these offline at at(2), synced now.
      const del = processDeltaSync({
        cursor,
        changes: {
          tombstones: [
            { entityType: 'race', entityId: 'r1', deletedAt: at(2) },
            { entityType: 'saved_workout', entityId: 's1', deletedAt: at(2) },
            { entityType: 'shoe', entityId: 'sh1', deletedAt: at(2) },
          ],
        },
      });
      assert.deepEqual(
        del.tombstones.map((t) => [t.entityId, t.deletedAt]).sort(),
        [
          ['r1', at(2)],
          ['s1', at(2)],
          ['sh1', at(2)],
        ]
      );

      // Device B edited them offline at at(3) (after at(2)) and syncs afterwards.
      processDeltaSync({
        cursor,
        changes: {
          races: [{ ...race, name: 'New', updatedAt: at(3) }],
          savedWorkouts: [{ ...saved, workout: { title: 'New', workoutType: 'easy' as const }, updatedAt: at(3) }],
          shoes: [{ ...shoe, name: 'New Shoe', updatedAt: at(3) }],
        },
      });
      assert.deepEqual(db.listRaces().map((r) => r.name), ['New']);
      assert.deepEqual(db.listSavedWorkouts().map((s) => s.workout.title), ['New']);
      assert.deepEqual(db.listShoes().map((s) => s.name), ['New Shoe']);
    });

    it('stores and serves content-addressed shoe image blobs and links them by SHA-256 hash', () => {
      // Minimal valid JPEG header + bytes
      const jpegBytes = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9,
      ]);
      const hash = sha256Hex(jpegBytes);
      const t = '2026-12-31T12:00:00.000Z';

      processDeltaSync({
        cursor: 0,
        changes: {
          shoes: [
            {
              id: 'shoe-blob-1',
              name: 'Vaporfly',
              initialDistanceMeters: 0,
              isDefault: false,
              retired: false,
              hasImage: true,
              imageHash: hash,
              imageUpdatedAt: t,
              sortOrder: 0,
              createdAt: t,
              updatedAt: t,
            },
          ],
        },
      });

      const linked: string[] = [];
      const stored = storeSyncBlob(hash, jpegBytes, {
        onShoeImageLinked: (id) => linked.push(id),
      });
      assert.equal(stored.hash, hash);
      assert.deepEqual(linked, ['shoe-blob-1']);

      const loaded = readSyncBlob(hash);
      assert.ok(loaded);
      assert.equal(loaded.mime, 'image/jpeg');
      assert.deepEqual(loaded.buffer, jpegBytes);
      assert.equal(db.getShoeById('shoe-blob-1')?.imageHash, hash);

      // An edit by a phone that never got the photo keeps it, and removing it there removes it here.
      const file = db.getShoeImageMeta('shoe-blob-1')!.filename;
      const send = (updatedAt: string, more = {}) =>
        processDeltaSync({
          cursor: 0,
          changes: { shoes: [{ ...db.getShoeById('shoe-blob-1')!, hasImage: false, imageHash: undefined, imageUpdatedAt: undefined, updatedAt, ...more }] },
        });
      send('2098-01-01T00:00:00.000Z');
      assert.equal(db.getShoeById('shoe-blob-1')?.imageHash, hash);
      send('2099-01-01T00:00:00.000Z', { imageUpdatedAt: '2099-01-01T00:00:00.000Z' });
      assert.equal(db.getShoeById('shoe-blob-1')?.hasImage, false);
      assert.equal(resolveShoeImagePath(file), null);
    });

    it('signals resetRequired when server data was wiped after client cursor', () => {
      const before = processDeltaSync({ cursor: 0 });
      db.deleteAllUserData();
      const afterWipe = processDeltaSync({ cursor: before.cursor });
      assert.equal(afterWipe.resetRequired, true);
    });
  });
});
