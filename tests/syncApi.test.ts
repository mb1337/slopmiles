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
const { sha256Hex } = await import('../server/services/shoeImages.js');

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
    });

    it('signals resetRequired when server data was wiped after client cursor', () => {
      const before = processDeltaSync({ cursor: 0 });
      db.deleteAllUserData();
      const afterWipe = processDeltaSync({ cursor: before.cursor });
      assert.equal(afterWipe.resetRequired, true);
    });
  });
});
