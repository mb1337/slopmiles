import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { StravaRun } from '../shared/types.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-runs-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');
const { backfillRunHistory } = await import('../server/services/reviewEngine.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeRun(overrides: Partial<StravaRun>): StravaRun {
  return {
    id: overrides.id ?? 'strava-101',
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
    source: overrides.source ?? 'strava_api',
    ...overrides,
  };
}

describe('synced_runs SQLite persistence', () => {
  it('reconciles only after reaching the end of Strava activity pages', async (t) => {
    db.saveStravaTokens({
      accessToken: 'test-access-token',
      refreshToken: 'test-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      athleteName: null,
      athleteId: null,
    });
    const recentDate = new Date(Date.now() - 24 * 3600_000).toISOString();
    const olderDate = new Date(Date.now() - 100 * 24 * 3600_000).toISOString();
    db.upsertSyncedRuns([makeRun({ id: 'after-original-page-limit', startDate: olderDate, startDateLocal: olderDate })]);
    const pages: number[] = [];
    let failLaterPage = true;
    t.mock.method(globalThis, 'fetch', async (input: string) => {
      const url = new URL(input);
      if (url.pathname !== '/api/v3/athlete/activities') return new Response(null, { status: 404 });
      const page = Number(url.searchParams.get('page'));
      const perPage = Number(url.searchParams.get('per_page'));
      pages.push(page);
      if (failLaterPage && page === 4) return new Response('Rate limited', { status: 429 });
      if (page > 6) return Response.json([]);
      if (page === 6) {
        return Response.json([{
          id: 'after-original-page-limit',
          name: 'Old run from Strava',
          sport_type: 'Run',
          start_date: olderDate,
        }]);
      }
      return Response.json(
        Array.from({ length: perPage }, (_, idx) => ({
          id: `ride-${page}-${idx}`,
          name: 'Bike ride',
          sport_type: 'Ride',
          start_date: recentDate,
        }))
      );
    });

    await assert.rejects(backfillRunHistory({ days: 365, source: 'strava_api' }), /429/);
    assert.deepEqual(pages, [1, 2, 3, 4]);
    assert.equal(db.getSyncedRunById('after-original-page-limit', 'strava_api')?.name, 'Morning Easy Run');

    pages.length = 0;
    failLaterPage = false;
    await backfillRunHistory({ days: 365, source: 'strava_api' });
    assert.deepEqual(pages, [1, 2, 3, 4, 5, 6]);
    assert.equal(db.getSyncedRunById('after-original-page-limit', 'strava_api')?.name, 'Old run from Strava');
    db.reconcileSyncedRunsInWindow([], { source: 'strava_api', windowStartIso: olderDate });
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

    db.upsertSyncedRuns([detailed], { timezone: 'America/Chicago', sourceOverride: 'strava_api' });

    // Later summary sync omits splits and description, updates name
    const summaryUpdate = makeRun({
      id: 'run-preserve-1',
      name: 'Tempo Intervals (Renamed)',
      description: undefined,
      splits: undefined,
    });
    db.upsertSyncedRuns([summaryUpdate], { timezone: 'America/Chicago', sourceOverride: 'strava_api' });

    const stored = db.getSyncedRunById('run-preserve-1', 'strava_api');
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
          source: 'strava_api',
        }),
        makeRun({
          id: 'run-nov',
          startDate: '2026-11-28T13:00:00Z',
          startDateLocal: '2026-11-28T07:00:00Z',
          distanceMeters: 10000,
          source: 'strava_api',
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

    const novStrava = db.listSyncedRuns({
      source: 'strava_api',
      startDate: '2026-11-23',
      endDate: '2026-11-29',
    });
    assert.equal(novStrava.length, 1);
    assert.equal(novStrava[0].id, 'run-nov');
    assert.equal(novStrava[0].distanceMeters, 9000);
    assert.equal(novStrava[0].correction?.original.distanceMeters, 10000);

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
          source: 'strava_api',
        }),
        makeRun({
          id: 'run-in-window-kept',
          startDate: '2026-12-03T12:00:00Z',
          startDateLocal: '2026-12-03T06:00:00Z',
          source: 'strava_api',
        }),
        makeRun({
          id: 'run-in-window-deleted',
          startDate: '2026-12-04T12:00:00Z',
          startDateLocal: '2026-12-04T06:00:00Z',
          source: 'strava_api',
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
          source: 'strava_api',
        }),
      ],
      {
        source: 'strava_api',
        windowStartIso: '2026-12-01T00:00:00Z',
        timezone: 'America/Chicago',
      }
    );

    assert.deepEqual(result.deletedIds, ['run-in-window-deleted']);
    assert.ok(db.getSyncedRunById('run-old-preserved', 'strava_api'));
    assert.ok(db.getSyncedRunById('run-in-window-kept', 'strava_api'));
    assert.equal(db.getSyncedRunById('run-in-window-deleted', 'strava_api'), null);
  });
});
