import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PlannedWorkout, StravaRun } from '../shared/types.js';
import type { TrainingDay } from '../shared/trainingWeeks.js';
import { toMatchedSyncedRun } from '../shared/workoutUtils.js';
import { DayDetailContent } from '../src/components/DayDetailPanel.js';

const run: StravaRun = {
  id: 'run-1',
  name: 'Morning Run',
  sportType: 'Run',
  startDate: '2026-12-14T13:00:00Z',
  startDateLocal: '2026-12-14T07:04:00Z',
  distanceMeters: 8200,
  movingTimeSeconds: 2650,
  elapsedTimeSeconds: 2700,
  totalElevationGainMeters: 42,
  averageSpeedMps: 8200 / 2650,
  averageHeartrate: 141.6,
  source: 'strava_api',
};

const workout: PlannedWorkout = {
  id: 'w-1',
  dayOfWeek: 'Monday',
  date: '2026-12-14',
  title: 'Easy Run',
  workoutType: 'easy',
  targetDistanceKm: 8,
  targetDurationMinutes: 45,
  targetPaceDescription: 'Conversational',
  targetHrZone: 'Zone 2',
  details: '',
  rationale: '',
  completed: true,
  completionSource: 'synced_run',
  matchedRun: toMatchedSyncedRun(run),
};

function render(planned: PlannedWorkout, runs: StravaRun[]): string {
  const day: TrainingDay = {
    date: '2026-12-14',
    dayOfWeek: 'Monday',
    isToday: false,
    isPast: true,
    isFuture: false,
    workout: planned,
    workoutReportId: 'report-1',
    runs,
    races: [],
    loggedDistanceMeters: runs.reduce((sum, r) => sum + r.distanceMeters, 0),
    loggedMovingSeconds: runs.reduce((sum, r) => sum + r.movingTimeSeconds, 0),
  };
  return renderToStaticMarkup(
    createElement(DayDetailContent, {
      day,
      units: 'km',
      timezone: 'America/New_York',
      onToggleWorkout: () => {},
      onToggleStrength: () => {},
    })
  );
}

/** The comparison table's body as rows of cell text. */
function tableRows(html: string): string[][] {
  const body = /<tbody[^>]*>(.*?)<\/tbody>/s.exec(html)?.[1] ?? '';
  return [...body.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map(([, row]) =>
    [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs)].map(([, cell]) => cell)
  );
}

describe('planned vs actual', () => {
  it('lines up each target with the matched run and does not repeat the run metrics below', () => {
    const html = render(workout, [run]);
    assert.deepEqual(tableRows(html), [
      ['Duration', '45 min', '44m 10s'],
      ['Distance', '~8.0 km', '8.2 km'],
      ['Pace', 'Conversational', '5:23 /km'],
      ['Heart rate', 'Zone 2', '142 bpm'],
    ]);
    assert.doesNotMatch(html, /Moving Time/);
    assert.match(html, /\+42 m/);
  });

  it('dashes a side with no value and drops rows empty on both', () => {
    const { averageHeartrate: _hr, ...noHr } = run;
    assert.deepEqual(
      tableRows(render({ ...workout, targetPaceDescription: '', targetHrZone: '' }, [noHr])).slice(2),
      [['Pace', '—', '5:23 /km']]
    );
    assert.deepEqual(tableRows(render(workout, [noHr]))[3], ['Heart rate', 'Zone 2', '—']);
  });

  it('uses the loaded run over the plan summary, and the summary when the run is not loaded', () => {
    assert.equal(tableRows(render(workout, [{ ...run, distanceMeters: 9000 }]))[1][2], '9.0 km');
    assert.equal(tableRows(render(workout, []))[1][2], '8.2 km');
  });

  it("replaces the scheduled time with the run's own start time", () => {
    const scheduled = { ...workout, scheduledTime: '19:30' };
    const html = render(scheduled, [run]);
    assert.doesNotMatch(html, /7:30 PM/);
    assert.match(html, /Started 7:04 AM/);
    // Without the run's own clock, the athlete's time zone.
    const { startDateLocal: _local, ...noLocal } = run;
    assert.match(render(scheduled, [noLocal]), /Started 8:00 AM/);

    const { matchedRun: _matched, ...open } = scheduled;
    assert.match(render(open, []), /7:30 PM/);
  });

  it('keeps the run metrics on runs that are not compared', () => {
    const { matchedRun: _matched, ...unmatched } = workout;
    const html = render(unmatched, [run]);
    assert.doesNotMatch(html, /<table/);
    assert.match(html, /Moving Time/);
    assert.match(render(workout, [run, { ...run, id: 'run-2' }]), /Moving Time/);
  });

  it('adds up every run of the workout, marks each one, and keeps their own metrics', () => {
    const warmup: StravaRun = {
      ...run,
      id: 'warmup',
      name: 'Warmup',
      startDate: '2026-12-14T12:30:00Z',
      distanceMeters: 2000,
      movingTimeSeconds: 800,
      averageSpeedMps: 2.5,
      averageHeartrate: undefined,
    };
    const session = {
      ...workout,
      matchedRuns: [toMatchedSyncedRun(warmup), toMatchedSyncedRun(run)],
    };
    const html = render(session, [run, warmup]);
    assert.deepEqual(
      tableRows(html).map((row) => row[2]),
      ['57m 30s', '10.2 km', '5:38 /km', '142 bpm']
    );
    assert.equal(html.match(/Matched to Plan/g)?.length, 2);
    assert.equal(html.match(/Moving Time/g)?.length, 2);
    // The plan's summaries stand in for runs that aren't loaded.
    assert.equal(tableRows(render(session, [run]))[1][2], '10.2 km');
  });
});
