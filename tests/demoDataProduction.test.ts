import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type {
  AssessmentRecord,
  MacrocycleRoadmap,
  StravaRun,
  WeeklyReportRecord,
} from '../shared/types.js';
import { dataSourceLabel } from '../shared/dataSources.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-demo-prod-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');
const demoData = await import('../server/services/demoData.js');
const reviewEngine = await import('../server/services/reviewEngine.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function withNodeEnv<T>(env: string | undefined, fn: () => T | Promise<T>): Promise<T> {
  const prev = process.env.NODE_ENV;
  if (env === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = env;
  }
  try {
    return await fn();
  } finally {
    if (prev === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = prev;
    }
  }
}

function makeRun(id: string, source: 'strava_api' | 'demo'): StravaRun {
  return {
    id,
    name: `Run ${id}`,
    sportType: 'Run',
    startDate: '2026-12-08T13:00:00Z',
    startDateLocal: '2026-12-08T07:00:00Z',
    distanceMeters: 8047,
    movingTimeSeconds: 2700,
    elapsedTimeSeconds: 2750,
    totalElevationGainMeters: 35,
    averageSpeedMps: 8047 / 2700,
    averageHeartrate: 145,
    source,
  };
}

function makeReport(id: string, dataSource: 'strava_api' | 'demo'): WeeklyReportRecord {
  return {
    id,
    createdAt: '2026-12-08T14:00:00Z',
    weekStartDate: '2026-12-01',
    weekEndDate: '2026-12-07',
    planStartDate: '2026-12-08',
    planEndDate: '2026-12-14',
    dataSource,
    generatorMode: 'codex_cli',
    modelUsed: 'gpt-5',
    triggerType: 'manual',
    totalDistanceKm: 40,
    totalMovingSeconds: 14400,
    totalElevationMeters: 200,
    avgHeartrate: 145,
    runsCount: 4,
    runsSnapshot: [],
    analysis: {
      reviewMarkdown: 'Solid week.',
      nextWeekTargetMinutes: 250,
      plan: [],
    },
  };
}

function makeAssessment(id: string, dataSource: 'strava_api' | 'demo'): AssessmentRecord {
  return {
    id,
    createdAt: '2026-12-08T14:00:00Z',
    dataSource,
    generatorMode: 'codex_cli',
    modelUsed: 'gpt-5',
    triggerType: 'initial',
    lookbackDays: 56,
    windowStartDate: '2026-10-13',
    windowEndDate: '2026-12-07',
    totalDistanceKm: 200,
    totalMovingSeconds: 72000,
    totalElevationMeters: 1200,
    avgHeartrate: 145,
    runsCount: 24,
    markdown: '# Assessment',
  };
}

function makeRoadmap(id: string, dataSource: 'strava_api' | 'demo'): MacrocycleRoadmap {
  return {
    id,
    createdAt: '2026-12-08T14:00:00Z',
    dataSource,
    generatorMode: 'codex_cli',
    modelUsed: 'gpt-5',
    title: 'Spring Block',
    summary: 'Build aerobic base.',
    startDate: '2026-12-08',
    endDate: '2027-03-07',
    phases: [],
  };
}

describe('demo data availability in production', () => {
  it('disables demo availability, defaults to strava_api, and blocks saving or fetching demo data in production', async () => {
    assert.equal(demoData.isDemoDataAvailable(), true);
    assert.equal(db.getAppSettings().demoDataAvailable, true);
    assert.equal(db.getDataSource(), 'demo');
    assert.ok(demoData.getDemoRuns(7).length > 0);

    await withNodeEnv('production', async () => {
      assert.equal(demoData.isDemoDataAvailable(), false);
      assert.equal(db.getDataSource(), 'strava_api');
      assert.equal(db.getAppSettings().dataSource, 'strava_api');
      assert.equal(db.getAppSettings().demoDataAvailable, false);

      assert.throws(() => demoData.getDemoRuns(7), /not available in production/i);
      assert.throws(() => db.saveDataSource('demo'), /not available in production/i);
      await assert.rejects(
        () => reviewEngine.fetchRunsForSource('demo', 7),
        /not available in production/i
      );
    });
  });

  it('ignores persisted demo source, cache, runs, reports, assessments, and roadmaps in production', async () => {
    // Seed demo and Strava records while running in test/dev mode
    db.saveDataSource('demo');
    db.upsertSyncedRuns(
      [makeRun('demo-run-1', 'demo'), makeRun('strava-run-1', 'strava_api')],
      { timezone: 'America/Chicago' }
    );
    db.saveLiveRunsCache({
      source: 'demo',
      lookbackDays: 7,
      fetchedAt: '2026-12-08T15:00:00Z',
      runs: [makeRun('demo-run-1', 'demo')],
    });
    db.saveWeeklyReport(makeReport('rep-demo', 'demo'));
    db.saveWeeklyReport(makeReport('rep-strava', 'strava_api'));
    db.saveAssessment(makeAssessment('assess-demo', 'demo'));
    db.saveAssessment(makeAssessment('assess-strava', 'strava_api'));
    db.saveRoadmap(makeRoadmap('road-demo', 'demo'));
    db.saveRoadmap(makeRoadmap('road-strava', 'strava_api'));

    assert.equal(db.getDataSource(), 'demo');
    assert.equal(db.listSyncedRuns({ source: 'demo' }).length, 1);
    assert.equal(reviewEngine.getLiveRunsWithCorrections()?.source, 'demo');
    assert.equal(db.listWeeklyReports(20).length, 2);
    assert.ok(db.getWeeklyReportById('rep-demo'));

    await withNodeEnv('production', () => {
      // Stored data_source = 'demo' falls back to 'strava_api'
      assert.equal(db.getDataSource(), 'strava_api');

      // Demo runs and cached demo sync are hidden
      assert.deepEqual(db.listSyncedRuns({ source: 'demo' }), []);
      assert.equal(db.listSyncedRuns().map((r) => r.id).join(','), 'strava-run-1');
      assert.equal(reviewEngine.getLiveRunsWithCorrections(), null);

      // Demo reports, assessments, and roadmaps are excluded from list and by-ID queries
      assert.deepEqual(
        db.listWeeklyReports(20).map((r) => r.id),
        ['rep-strava']
      );
      assert.deepEqual(db.listWeeklyReports(20, 'demo'), []);
      assert.equal(db.getWeeklyReportById('rep-demo'), null);
      assert.equal(db.getWeeklyReportById('rep-strava')?.id, 'rep-strava');

      assert.deepEqual(
        db.listAssessments(20).map((a) => a.id),
        ['assess-strava']
      );
      assert.deepEqual(db.listAssessments(20, 'demo'), []);
      assert.equal(db.getAssessmentById('assess-demo'), null);
      assert.equal(db.getAssessmentById('assess-strava')?.id, 'assess-strava');

      assert.deepEqual(
        db.listRoadmaps(20).map((r) => r.id),
        ['road-strava']
      );
      assert.deepEqual(db.listRoadmaps(20, 'demo'), []);
      assert.equal(db.getRoadmapById('road-demo'), null);
      assert.equal(db.getRoadmapById('road-strava')?.id, 'road-strava');
    });
  });

  it('does not label an unknown/unloaded dataSource as Demo', () => {
    assert.equal(dataSourceLabel('demo'), 'Demo');
    assert.equal(dataSourceLabel('strava_api'), 'Strava');
    assert.equal(dataSourceLabel('apple_health'), 'Apple Health');
    assert.equal(dataSourceLabel(undefined), 'Strava');
    assert.equal(dataSourceLabel(null), 'Strava');
  });
});
