import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HealthLap, SyncedRun } from '../shared/types.js';
import { lapsForUnits, runBreakdown } from '../shared/runBreakdown.js';
import { formatClock, formatPace, formatPaceClock } from '../shared/format.js';

const lap = (index: number, unit: 'mi' | 'km' | undefined, kind: HealthLap['kind'] = 'segment'): HealthLap => ({
  index,
  kind,
  ...(unit ? { unit } : {}),
  startOffsetSeconds: 0,
  durationSeconds: 300,
  distanceMeters: unit === 'mi' ? 1609.3 : 1000,
  averageSpeedMps: 3,
});

const split = (n: number, meters: number) => ({ splitNumber: n, distanceMeters: meters, elapsedSeconds: 300, averageSpeedMps: 3 });

function run(extra: Partial<SyncedRun>): SyncedRun {
  return {
    id: 'r',
    name: 'Run',
    sportType: 'Run',
    startDate: '2026-12-13T14:00:00Z',
    distanceMeters: 3500,
    movingTimeSeconds: 1200,
    elapsedTimeSeconds: 1200,
    totalElevationGainMeters: 0,
    averageSpeedMps: 3,
    source: 'apple_health',
    splits: [split(1, 1000), split(2, 1000)],
    mileSplits: [split(1, 1609.3), split(2, 1609.3)],
    ...extra,
  };
}

const health = (laps: HealthLap[]) => ({ activityType: 'running', hasSeries: true, laps }) as SyncedRun['health'];

describe('run breakdown', () => {
  it('shows the segment series in the athlete units instead of splits', () => {
    const r = run({ health: health([lap(1, 'km'), lap(2, 'km'), lap(1, 'mi'), lap(2, 'mi')]) });
    const mi = runBreakdown(r, 'mi');
    assert.deepEqual(mi.map((s) => s.kind), ['segments']);
    assert.ok(mi[0].rows.every((row) => row.meters === 1609.3));
    assert.ok(runBreakdown(r, 'km')[0].rows.every((row) => row.meters === 1000));
  });

  it('falls back to the other segment series', () => {
    const laps = lapsForUnits(health([lap(1, 'km'), lap(2, 'km')]), 'mi');
    assert.equal(laps?.length, 2);
    assert.equal(laps?.[0].unit, 'km');
  });

  it('shows splits in the athlete units when there are no segments', () => {
    const [mi] = runBreakdown(run({}), 'mi');
    assert.equal(mi.kind, 'splits');
    assert.equal(mi.rows[0].meters, 1609.3);
    const [km] = runBreakdown(run({}), 'km');
    assert.equal(km.rows[0].meters, 1000);
    const [fallback] = runBreakdown(run({ mileSplits: undefined }), 'mi');
    assert.equal(fallback.rows[0].meters, 1000);
  });

  it('keeps splits alongside manual laps', () => {
    const sections = runBreakdown(run({ health: health([lap(1, undefined, 'lap'), lap(2, undefined, 'lap')]) }), 'mi');
    assert.deepEqual(sections.map((s) => s.kind), ['laps', 'splits']);
  });

  it('formats clocks and unitless paces', () => {
    assert.equal(formatClock(328), '5:28');
    assert.equal(formatClock(3725), '1:02:05');
    assert.equal(formatPaceClock(1609.344 / 533, 'mi'), '8:53');
    assert.equal(formatPace(1609.344 / 533, 'mi'), '8:53 /mi');
  });
});
