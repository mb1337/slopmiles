import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  AppSettings,
  AssessmentRecord,
  RaceEvent,
  StravaRun,
  WeeklyReportRecord,
} from '../shared/types.js';
import {
  applyWorkoutPatchesToReports,
  buildOfflineCurrentWeekSnapshot,
  coalesceWorkoutPatch,
  createOfflineCacheStore,
  parseOfflineSnapshot,
  parsePendingWorkoutQueue,
  type StorageLike,
} from '../src/lib/offlineCache.js';

function createMemoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

function makeSettings(): AppSettings {
  return {
    dataSource: 'strava_api',
    aiProvider: 'antigravity_cli',
    themeColor: 'tangerine',
    themeMode: 'system',
    agyModel: 'gemini-4-neon-medium',
    agyChatModel: 'gemini-4-neon-low',
    agyCliPath: '/usr/local/bin/agy',
    stravaConnected: true,
    stravaClientIdSet: true,
    stravaClientSecretSet: true,
    stravaRefreshTokenSet: true,
    athlete: {
      name: 'Matt',
      units: 'mi',
      experienceLevel: 'intermediate',
      weeklyDaysAvailable: 5,
      longRunDay: 'Sunday',
    },
    schedule: {
      enabled: true,
      dayOfWeek: 0,
      hour: 19,
      minute: 0,
      timezone: 'America/Chicago',
    },
  };
}

function makeReport(
  id: string,
  weekStartDate: string,
  weekEndDate: string,
  planStartDate: string,
  planEndDate: string,
  assessmentId?: string
): WeeklyReportRecord {
  return {
    id,
    createdAt: `${weekEndDate}T23:00:00Z`,
    trigger: 'scheduled',
    dataSource: 'strava_api',
    generatorMode: 'antigravity_cli',
    modelUsed: 'gemini-4-neon-medium',
    weekStartDate,
    weekEndDate,
    planStartDate,
    planEndDate,
    assessmentId,
    summary: {
      totalDistanceMeters: 48000,
      totalMovingTimeSeconds: 15000,
      totalElevationGainMeters: 250,
      runCount: 4,
      averagePaceSecPerKm: 312,
      longestRunMeters: 16000,
      averageHeartrate: 148,
    },
    runs: [],
    analysis: {
      headline: `Report ${id}`,
      reviewMarkdown: 'Solid week.',
      plan: [
        {
          id: `${id}-w1`,
          date: planStartDate,
          dayOfWeek: 'Monday',
          title: 'Easy Aerobic Run',
          workoutType: 'easy',
          targetDistanceKm: 8,
          targetDurationMinutes: 48,
          targetPaceDescription: '9:30/mi',
          targetHrZone: 'Zone 2',
          details: 'Relaxed effort.',
          rationale: 'Aerobic maintenance.',
          completed: false,
          strengthAddon: '15 min core & hips',
          strengthCompleted: false,
        },
      ],
    },
  };
}

function makeRun(id: string, dateIso: string): StravaRun {
  return {
    id,
    name: `Run ${id}`,
    sportType: 'Run',
    startDate: `${dateIso}T13:00:00Z`,
    startDateLocal: `${dateIso}T07:00:00Z`,
    distanceMeters: 8047,
    movingTimeSeconds: 2700,
    elapsedTimeSeconds: 2750,
    totalElevationGainMeters: 30,
    averageSpeedMps: 8047 / 2700,
    source: 'strava_api',
  };
}

describe('offlineCache', () => {
  it('snapshots only the current week reports, nearby runs, linked assessments, and upcoming races', () => {
    const settings = makeSettings();
    const oldReport = makeReport(
      'rep-old',
      '2026-10-12',
      '2026-10-18',
      '2026-10-19',
      '2026-10-25',
      'assess-old'
    );
    const currentReport = makeReport(
      'rep-current',
      '2026-11-30',
      '2026-12-06',
      '2026-12-07',
      '2026-12-13',
      'assess-current'
    );

    const assessments: AssessmentRecord[] = [
      {
        id: 'assess-old',
        createdAt: '2026-10-18T19:00:00Z',
        trigger: 'manual',
        dataSource: 'strava_api',
        generatorMode: 'antigravity_cli',
        modelUsed: 'gemini-4-neon-medium',
        windowStartDate: '2026-09-01',
        windowEndDate: '2026-10-18',
        lookbackDays: 48,
        runCount: 20,
        totalDistanceMeters: 160000,
        headline: 'Old Assessment',
        assessmentMarkdown: 'Old markdown',
        keyFindings: [],
        weeklyVolumeTrend: [],
      },
      {
        id: 'assess-current',
        createdAt: '2026-12-06T19:00:00Z',
        trigger: 'scheduled',
        dataSource: 'strava_api',
        generatorMode: 'antigravity_cli',
        modelUsed: 'gemini-4-neon-medium',
        windowStartDate: '2026-10-20',
        windowEndDate: '2026-12-06',
        lookbackDays: 48,
        runCount: 25,
        totalDistanceMeters: 210000,
        headline: 'Current Assessment',
        assessmentMarkdown: 'Current markdown',
        keyFindings: [],
        weeklyVolumeTrend: [],
      },
    ];

    const runs = [
      makeRun('run-old', '2026-10-15'),
      makeRun('run-prev-week', '2026-12-03'),
      makeRun('run-this-week', '2026-12-07'),
    ];

    const races: RaceEvent[] = [
      {
        id: 'race-past',
        name: 'October 5K',
        date: '2026-10-10',
        distance: '5K',
        createdAt: '2026-09-01T00:00:00Z',
      },
      {
        id: 'race-upcoming',
        name: 'Spring Half',
        date: '2027-04-10',
        distance: 'Half Marathon',
        createdAt: '2026-11-01T00:00:00Z',
      },
    ];

    const snapshot = buildOfflineCurrentWeekSnapshot({
      settings,
      reports: [currentReport, oldReport],
      assessments,
      persistedRuns: runs,
      races,
      liveSync: {
        source: 'strava_api',
        fetchedAt: '2026-12-07T18:00:00Z',
        fromCache: false,
        runs,
      },
      todayIso: '2026-12-07',
      authRequired: true,
      savedAt: '2026-12-07T18:05:00Z',
    });

    assert.equal(snapshot.weekStartDate, '2026-12-07');
    assert.equal(snapshot.weekEndDate, '2026-12-13');
    assert.deepEqual(
      snapshot.reports.map((r) => r.id),
      ['rep-current']
    );
    assert.deepEqual(
      snapshot.runs.map((r) => r.id).sort(),
      ['run-prev-week', 'run-this-week']
    );
    assert.deepEqual(
      snapshot.assessments.map((a) => a.id),
      ['assess-current']
    );
    assert.deepEqual(
      snapshot.races.map((r) => r.id),
      ['race-upcoming']
    );
  });

  it('coalesces queued offline workout/strength toggles and applies them to reports', () => {
    let queue = coalesceWorkoutPatch([], {
      reportId: 'rep-current',
      workoutId: 'rep-current-w1',
      completed: true,
      queuedAt: '2026-12-07T19:00:00Z',
    });
    queue = coalesceWorkoutPatch(queue, {
      reportId: 'rep-current',
      workoutId: 'rep-current-w1',
      strengthCompleted: true,
      queuedAt: '2026-12-07T19:01:00Z',
    });
    queue = coalesceWorkoutPatch(queue, {
      reportId: 'rep-current',
      workoutId: 'rep-current-w1',
      completed: false,
      queuedAt: '2026-12-07T19:02:00Z',
    });

    assert.equal(queue.length, 1);
    assert.deepEqual(queue[0], {
      reportId: 'rep-current',
      workoutId: 'rep-current-w1',
      completed: false,
      strengthCompleted: true,
      queuedAt: '2026-12-07T19:02:00Z',
    });

    const report = makeReport('rep-current', '2026-11-30', '2026-12-06', '2026-12-07', '2026-12-13');
    // A stale offline toggle must not undo a run that has since synced.
    report.analysis.plan[0].completed = true;
    const patched = applyWorkoutPatchesToReports([report], queue);
    assert.equal(patched[0].analysis.plan[0].completed, true);
    assert.equal(patched[0].analysis.plan[0].strengthCompleted, true);
    // Original report remains untouched
    assert.equal(report.analysis.plan[0].strengthCompleted, false);
  });

  it('round-trips snapshot & queue through storage and ignores corrupt JSON safely', () => {
    const storage = createMemoryStorage();
    const store = createOfflineCacheStore(() => storage);
    const settings = makeSettings();
    const report = makeReport('rep-1', '2026-11-30', '2026-12-06', '2026-12-07', '2026-12-13');
    const snapshot = buildOfflineCurrentWeekSnapshot({
      settings,
      reports: [report],
      assessments: [],
      persistedRuns: [],
      races: [],
      liveSync: null,
      todayIso: '2026-12-07',
      authRequired: true,
      savedAt: '2026-12-07T18:05:00Z',
    });

    assert.equal(store.saveSnapshot(snapshot), true);
    assert.equal(store.loadSnapshot()?.savedAt, '2026-12-07T18:05:00Z');

    store.enqueuePatch({
      reportId: 'rep-1',
      workoutId: 'rep-1-w1',
      completed: true,
      queuedAt: '2026-12-07T18:10:00Z',
    });
    assert.equal(store.loadQueue().length, 1);

    store.clearAll();
    assert.equal(store.loadSnapshot(), null);
    assert.deepEqual(store.loadQueue(), []);

    assert.equal(parseOfflineSnapshot('{bad json'), null);
    assert.deepEqual(parsePendingWorkoutQueue('{bad json'), []);
  });
});
