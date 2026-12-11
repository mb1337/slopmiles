import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import path from 'node:path';
import type { AthleteProfile, StravaRun } from '../shared/types.js';
import { createChatWorkspace } from '../server/services/coachWorkspace.js';

const athlete = (units: 'mi' | 'km'): AthleteProfile => ({
  name: 'Matt',
  goalEvent: 'Half Marathon',
  runDaysPerWeek: 5,
  preferredLongRunDay: 'Sunday',
  units,
  injuriesOrConstraints: '',
  coachingPhilosophy: '80/20 polarized',
  strengthDaysPerWeek: 0,
  strengthEquipment: '',
  strengthNotes: '',
});

const raceRun: StravaRun = {
  id: 'run-5k-race',
  name: 'Turkey Trot 5K',
  sportType: 'Run',
  startDate: '2026-11-26T14:00:00Z',
  startDateLocal: '2026-11-26T08:00:00Z',
  distanceMeters: 5000,
  movingTimeSeconds: 1190,
  elapsedTimeSeconds: 1197,
  totalElevationGainMeters: 10,
  averageSpeedMps: 5000 / 1190,
  source: 'strava_api',
};

function withWorkspace(units: 'mi' | 'km', fn: (vdot: (...args: string[]) => string) => void) {
  const ws = createChatWorkspace({
    todayIso: '2026-12-06',
    timezone: 'America/Chicago',
    athlete: athlete(units),
    activeReport: null,
    allReports: [],
    liveRuns: [raceRun],
    races: [],
    memories: [],
  });
  try {
    const tool = path.join(ws.dir, 'tools', 'vdot.mjs');
    fn((...args) => execFileSync(process.execPath, [tool, ...args], { encoding: 'utf8', stdio: 'pipe' }));
    assert.match(fs.readFileSync(path.join(ws.dir, 'INSTRUCTIONS.md'), 'utf8'), /node tools\/vdot\.mjs/);
  } finally {
    ws.cleanup();
  }
}

describe('tools/vdot.mjs', () => {
  it('matches Daniels table values for a race result', () => {
    withWorkspace('mi', (vdot) => {
      const out = vdot('--distance', '5k', '--time', '19:57');
      assert.match(out, /VDOT: 50\.0/);
      assert.match(out, /T Threshold:\s+6:51\/mi/);
      assert.match(out, /Marathon:\s+3:10:4\d/);
    });
  });

  it('projects a single distance and round-trips race times', () => {
    withWorkspace('mi', (vdot) => {
      assert.match(vdot('--distance', 'marathon', '--time', '3:10:49', '--predict', '5k'), /: 19:5[67] /);
      assert.match(vdot('--vdot', '50', '--predict', 'half'), /1:31:3\d/);
    });
  });

  it('reads logged runs with moving or elapsed time', () => {
    withWorkspace('mi', (vdot) => {
      assert.match(vdot('--run', 'run-5k-race'), /Using 3\.11 mi in 19:50 \(moving time; elapsed was 19:57/);
      assert.match(vdot('--run', 'run-5k-race', '--elapsed'), /VDOT: 50\.0/);
      assert.throws(() => vdot('--run', 'nope'), /No run with id "nope"/);
    });
  });

  it('infers VDOT from a zone pace and honors km units', () => {
    withWorkspace('km', (vdot) => {
      const out = vdot('--pace', '6:51/mi', '--zone', 'T');
      assert.match(out, /VDOT: 50\.0/);
      assert.match(out, /T Threshold:\s+4:1[56]\/km/);
    });
  });

  it('rejects bad input with usage', () => {
    withWorkspace('mi', (vdot) => {
      assert.throws(() => vdot('--distance', 'banana', '--time', '20:00'), /Unrecognized distance/);
      assert.throws(() => vdot('--pace', '7:00'), /requires --zone/);
      assert.throws(() => vdot('--distance', '5k', '--time', '9:00'), /outside the supported/);
    });
  });
});
