import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PlannedWorkout, SyncedRun } from '../shared/types.js';
import type { TrainingDay } from '../shared/trainingWeeks.js';
import { DayDetailContent } from '../src/components/DayDetailPanel.js';

const run: SyncedRun = {
  id: 'run-1',
  name: 'Morning Run',
  sportType: 'Run',
  startDate: '2026-12-14T13:00:00Z',
  distanceMeters: 8200,
  movingTimeSeconds: 2650,
  elapsedTimeSeconds: 2700,
  totalElevationGainMeters: 42,
  averageSpeedMps: 8200 / 2650,
  source: 'apple_health',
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
};

/** The note buttons shown for a day, in order. */
function noteButtons(patch: Partial<TrainingDay>, canSave = true): string[] {
  const day: TrainingDay = {
    date: '2026-12-14',
    dayOfWeek: 'Monday',
    isToday: false,
    isPast: true,
    isFuture: false,
    workout,
    workoutReportId: 'report-1',
    runs: [],
    races: [],
    adHocStrength: [],
    loggedDistanceMeters: 0,
    loggedMovingSeconds: 0,
    ...patch,
  };
  const html = renderToStaticMarkup(
    createElement(DayDetailContent, {
      day,
      units: 'km',
      onToggleWorkout: () => {},
      onToggleStrength: () => {},
      ...(canSave ? { onSaveWorkoutNotes: async () => {}, onSaveRunNote: async () => {} } : {}),
    })
  );
  return [...html.matchAll(/(Add Notes|Add notes? ?[a-z ]*|Edit notes)<\/button>/g)].map(([, label]) => label);
}

describe('note buttons in the day details', () => {
  it('offers one note: on the run once one is logged, on the workout before that', () => {
    assert.deepEqual(noteButtons({}), ['Add notes for your coach']);
    assert.deepEqual(noteButtons({ runs: [run] }), ['Add note']);
    assert.deepEqual(noteButtons({ workout: undefined, workoutReportId: undefined, runs: [run] }), ['Add note']);
  });

  it('offers notes in the menu of a workout planned for today until it is done or skipped', () => {
    const today = { isToday: true, isPast: false };
    assert.deepEqual(noteButtons(today), ['Add Notes']);
    assert.deepEqual(noteButtons({ ...today, workout: { ...workout, completed: true } }), ['Add notes for your coach']);
    assert.deepEqual(noteButtons({ ...today, workout: { ...workout, skipped: ['main'] } }), ['Add notes for your coach']);
  });

  it('keeps notes already written on the workout editable after a run syncs', () => {
    const noted = { ...workout, athleteNotes: 'Calf was tight' };
    assert.deepEqual(noteButtons({ workout: noted, runs: [run] }), ['Edit notes', 'Add note']);
  });

  it('offers none on future days or when notes cannot be saved', () => {
    assert.deepEqual(noteButtons({ isPast: false, isFuture: true }), []);
    assert.deepEqual(noteButtons({ runs: [run] }, false), []);
  });
});
