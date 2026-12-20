import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import type { SyncedRun } from '../shared/types.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-runs-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeRun(overrides: Partial<SyncedRun>): SyncedRun {
  return {
    id: overrides.id ?? 'run-101',
    name: overrides.name ?? 'Morning Easy Run',
    sportType: overrides.sportType ?? 'Run',
    startDate: overrides.startDate ?? '2026-11-20T13:30:00Z',
    startDateLocal: overrides.startDateLocal ?? '2026-11-20T07:30:00Z',
    distanceMeters: overrides.distanceMeters ?? 8047,
    movingTimeSeconds: overrides.movingTimeSeconds ?? 2700,
    elapsedTimeSeconds: overrides.elapsedTimeSeconds ?? 2760,
    totalElevationGainMeters: overrides.totalElevationGainMeters ?? 42,
    averageSpeedMps: overrides.averageSpeedMps ?? 8047 / 2700,
    averageHeartrate: overrides.averageHeartrate ?? 144,
    source: overrides.source ?? 'apple_health',
    ...overrides,
  };
}

describe('synced_runs SQLite persistence', () => {
  it('removes imported Strava data but keeps plans, shoe mileage and completions', () => {
    const LEGACY = 'strava_api' as never;
    const stravaRun = makeRun({ id: '987654', startDate: '2026-11-23T13:30:00Z', startDateLocal: '2026-11-23T07:30:00Z' });
    const healthRun = makeRun({ id: 'HK-KEEP', source: 'apple_health', startDate: '2026-11-24T13:30:00Z' });
    db.upsertSyncedRuns([stravaRun], { timezone: 'America/Chicago', sourceOverride: LEGACY });
    db.upsertSyncedRuns([healthRun], { timezone: 'America/Chicago' });
    const shoe = db.saveShoe({ name: 'Daily trainer', initialDistanceMeters: 1000 });
    db.setRunShoe(stravaRun.id, shoe.id);
    db.saveRunCorrection({
      runId: stravaRun.id,
      reason: 'GPS',
      overrides: { distanceMeters: 8000 },
      source: 'manual',
      createdAt: '2026-11-24T00:00:00Z',
      updatedAt: '2026-11-24T00:00:00Z',
    });
    db.saveRunNote({
      id: 'note-1',
      runId: stravaRun.id,
      content: 'Windy',
      source: 'manual',
      createdAt: '2026-11-24T00:00:00Z',
      updatedAt: '2026-11-24T00:00:00Z',
    });
    const workout = {
      dayOfWeek: 'Monday', title: 'Easy', workoutType: 'easy' as const, targetDistanceKm: 8,
      targetDurationMinutes: 45, targetPaceDescription: 'Easy', targetHrZone: '', details: '', rationale: '',
    };
    const matched = {
      runId: stravaRun.id, name: stravaRun.name, sportType: 'Run', startDate: stravaRun.startDate,
      distanceMeters: 8047, movingTimeSeconds: 2700, averageSpeedMps: 3,
    };
    db.saveWeeklyReport({
      id: 'strava-era-review',
      createdAt: '2026-11-22T19:00:00Z',
      weekStartDate: '2026-11-16',
      weekEndDate: '2026-11-22',
      planStartDate: '2026-11-23',
      planEndDate: '2026-11-29',
      dataSource: LEGACY,
      generatorMode: 'demo_fallback',
      modelUsed: 'test',
      triggerType: 'manual',
      runsCount: 1,
      totalDistanceKm: 8,
      totalMovingSeconds: 2700,
      totalElevationMeters: 42,
      avgHeartrate: 144,
      runsSnapshot: [{ ...stravaRun, source: LEGACY }],
      analysis: {
        reviewMarkdown: 'Good week.',
        plan: [
          { ...workout, id: 'mon', date: '2026-11-23', completed: true, completionSource: 'synced_run', matchedRun: matched, matchedRuns: [matched] },
          { ...workout, id: 'tue', date: '2026-11-24' },
        ],
      },
    });
    const raw = new DatabaseSync(path.join(tmpDir, 'slopmiles.db'));
    const setKv = raw.prepare(
      "INSERT OR REPLACE INTO kv_store (key, value, updated_at) VALUES (?, ?, '2026-11-24T00:00:00Z')"
    );
    setKv.run('strava_tokens', JSON.stringify({ accessToken: 'a', refreshToken: 'r', expiresAt: 0 }));
    setKv.run('strava_webhook', JSON.stringify({ subscriptionId: 1 }));
    setKv.run('secrets', JSON.stringify({ stravaClientId: '1', stravaClientSecret: 's' }));
    setKv.run('data_source', JSON.stringify('strava_api'));

    db.removeStravaData();

    assert.equal(db.getSyncedRunById(stravaRun.id, LEGACY), null);
    assert.deepEqual(db.listSyncedRuns({ source: 'apple_health' }).map((r) => r.id), ['HK-KEEP']);
    assert.equal(db.listRunCorrections().some((c) => c.runId === stravaRun.id), false);
    assert.equal(db.listRunNotes().some((n) => n.runId === stravaRun.id), false);
    assert.equal(db.listShoes().find((s) => s.id === shoe.id)?.initialDistanceMeters, 9000);
    const review = db.getWeeklyReportById('strava-era-review');
    assert.equal(review?.dataSource, 'apple_health');
    assert.deepEqual(review?.runsSnapshot, []);
    const [mon, tue] = review?.analysis.plan ?? [];
    assert.equal(mon.completed, true);
    assert.equal(mon.completionSource, 'manual');
    assert.equal(mon.matchedRun, undefined);
    assert.equal(mon.matchedRuns, undefined);
    assert.equal(tue.completed, undefined);
    assert.equal(db.getDataSource(), 'apple_health');
    const leftover = raw
      .prepare("SELECT key FROM kv_store WHERE key IN ('strava_tokens', 'strava_webhook', 'secrets')")
      .all();
    assert.deepEqual(leftover, []);
    raw.close();

    // Nothing left to find: a second pass changes nothing.
    db.removeStravaData();
    assert.equal(db.listShoes().find((s) => s.id === shoe.id)?.initialDistanceMeters, 9000);
    db.deleteAllUserData();
  });

  it('persists synced runs and preserves enriched splits/description on summary-only updates', () => {
    const detailed = makeRun({
      id: 'run-preserve-1',
      name: 'Tempo Intervals',
      description: 'Felt strong on reps 1-3',
      splits: [
        { splitNumber: 1, distanceMeters: 1609, elapsedSeconds: 510, averageSpeedMps: 3.15, averageHeartrate: 152 },
        { splitNumber: 2, distanceMeters: 1609, elapsedSeconds: 440, averageSpeedMps: 3.65, averageHeartrate: 171 },
      ],
    });

    db.upsertSyncedRuns([detailed], { timezone: 'America/Chicago', sourceOverride: 'apple_health' });

    // Later summary sync omits splits and description, updates name
    const summaryUpdate = makeRun({
      id: 'run-preserve-1',
      name: 'Tempo Intervals (Renamed)',
      description: undefined,
      splits: undefined,
    });
    db.upsertSyncedRuns([summaryUpdate], { timezone: 'America/Chicago', sourceOverride: 'apple_health' });

    const stored = db.getSyncedRunById('run-preserve-1', 'apple_health');
    assert.ok(stored);
    assert.equal(stored.name, 'Tempo Intervals (Renamed)');
    assert.equal(stored.description, 'Felt strong on reps 1-3');
    assert.equal(stored.splits?.length, 2);
  });

  it('filters persisted runs by source and local_date range, and overlays corrections', () => {
    db.upsertSyncedRuns(
      [
        makeRun({
          id: 'run-oct',
          startDate: '2026-10-15T13:00:00Z',
          startDateLocal: '2026-10-15T08:00:00Z',
          distanceMeters: 6000,
          source: 'apple_health',
        }),
        makeRun({
          id: 'run-nov',
          startDate: '2026-11-28T13:00:00Z',
          startDateLocal: '2026-11-28T07:00:00Z',
          distanceMeters: 10000,
          source: 'apple_health',
        }),
        makeRun({
          id: 'run-demo',
          startDate: '2026-11-28T13:00:00Z',
          startDateLocal: '2026-11-28T07:00:00Z',
          source: 'demo',
        }),
      ],
      { timezone: 'America/Chicago' }
    );

    db.saveRunCorrection({
      runId: 'run-nov',
      reason: 'GPS glitch added extra 1 km',
      overrides: { distanceMeters: 9000 },
      source: 'manual',
      createdAt: '2026-11-29T00:00:00Z',
      updatedAt: '2026-11-29T00:00:00Z',
    });

    const novHealth = db.listSyncedRuns({
      source: 'apple_health',
      startDate: '2026-11-23',
      endDate: '2026-11-29',
    });
    assert.equal(novHealth.length, 1);
    assert.equal(novHealth[0].id, 'run-nov');
    assert.equal(novHealth[0].distanceMeters, 9000);
    assert.equal(novHealth[0].correction?.original.distanceMeters, 10000);

    const demoRuns = db.listSyncedRuns({ source: 'demo' });
    assert.equal(demoRuns.length, 1);
    assert.equal(demoRuns[0].id, 'run-demo');
  });

  it('reconciles deleted runs inside a fetched window while preserving older runs', () => {
    db.upsertSyncedRuns(
      [
        makeRun({
          id: 'run-old-preserved',
          startDate: '2026-10-01T12:00:00Z',
          startDateLocal: '2026-10-01T07:00:00Z',
          source: 'apple_health',
        }),
        makeRun({
          id: 'run-in-window-kept',
          startDate: '2026-12-03T12:00:00Z',
          startDateLocal: '2026-12-03T06:00:00Z',
          source: 'apple_health',
        }),
        makeRun({
          id: 'run-in-window-deleted',
          startDate: '2026-12-04T12:00:00Z',
          startDateLocal: '2026-12-04T06:00:00Z',
          source: 'apple_health',
        }),
      ],
      { timezone: 'America/Chicago' }
    );

    const result = db.reconcileSyncedRunsInWindow(
      [
        makeRun({
          id: 'run-in-window-kept',
          startDate: '2026-12-03T12:00:00Z',
          startDateLocal: '2026-12-03T06:00:00Z',
          source: 'apple_health',
        }),
      ],
      {
        source: 'apple_health',
        windowStartIso: '2026-12-01T00:00:00Z',
        timezone: 'America/Chicago',
      }
    );

    assert.deepEqual(result.deletedIds, ['run-in-window-deleted']);
    assert.ok(db.getSyncedRunById('run-old-preserved', 'apple_health'));
    assert.ok(db.getSyncedRunById('run-in-window-kept', 'apple_health'));
    assert.equal(db.getSyncedRunById('run-in-window-deleted', 'apple_health'), null);
  });
});
