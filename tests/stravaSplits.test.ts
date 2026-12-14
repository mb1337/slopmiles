import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const { normalizeStravaActivity } = await import('../server/services/strava.js');

const base = {
  id: 1,
  name: 'Morning Run',
  sport_type: 'Run',
  start_date: '2026-12-08T12:00:00Z',
  distance: 3540,
  moving_time: 1192,
  elapsed_time: 1200,
  total_elevation_gain: 36,
  average_speed: 2.97,
};

describe('Strava splits', () => {
  it('keeps per-kilometer and per-mile splits', () => {
    const run = normalizeStravaActivity({
      ...base,
      splits_metric: [{ split: 1, distance: 1000, elapsed_time: 328, average_speed: 3.05, average_heartrate: 123 }],
      splits_standard: [{ split: 1, distance: 1609.3, elapsed_time: 537, average_speed: 3.0 }],
    });
    assert.equal(run.splits?.[0].distanceMeters, 1000);
    assert.equal(run.splits?.[0].averageHeartrate, 123);
    assert.equal(run.mileSplits?.[0].distanceMeters, 1609.3);
    assert.equal(run.mileSplits?.[0].elapsedSeconds, 537);
  });

  it('omits mile splits from summary activities', () => {
    const run = normalizeStravaActivity(base);
    assert.equal(run.splits, undefined);
    assert.equal('mileSplits' in run, false);
  });
});
