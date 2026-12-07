import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { AthleteProfile, PlannedWorkout, WeeklyReportRecord } from '../shared/types.js';
import {
  createWeeklyReviewWorkspace,
  parseWorkoutMarkdown,
  serializeWorkoutMarkdown,
} from '../server/services/coachWorkspace.js';

function makeAthlete(): AthleteProfile {
  return {
    name: 'Test Runner',
    goalEvent: 'Half Marathon',
    runDaysPerWeek: 5,
    preferredLongRunDay: 'Sunday',
    units: 'mi',
    injuriesOrConstraints: '',
    coachingPhilosophy: 'Direct and practical.',
    strengthDaysPerWeek: 0,
    strengthEquipment: '',
    strengthNotes: '',
  };
}

function makeSevenDays() {
  return [
    { dayOfWeek: 'Monday', date: '2026-12-07' },
    { dayOfWeek: 'Tuesday', date: '2026-12-08' },
    { dayOfWeek: 'Wednesday', date: '2026-12-09' },
    { dayOfWeek: 'Thursday', date: '2026-12-10' },
    { dayOfWeek: 'Friday', date: '2026-12-11' },
    { dayOfWeek: 'Saturday', date: '2026-12-12' },
    { dayOfWeek: 'Sunday', date: '2026-12-13' },
  ];
}

function makePlan(): PlannedWorkout[] {
  return makeSevenDays().map((d, idx) => ({
    id: `w-${idx}`,
    dayOfWeek: d.dayOfWeek,
    date: d.date,
    title: idx === 0 ? 'Rest' : idx === 6 ? 'Long Run' : 'Easy Run',
    workoutType: idx === 0 ? 'rest' : idx === 6 ? 'long' : 'easy',
    targetDistanceKm: idx === 0 ? 0 : idx === 6 ? 16 : 8,
    targetDurationMinutes: idx === 0 ? 0 : idx === 6 ? 90 : 45,
    targetPaceDescription: idx === 0 ? 'Rest' : '9:00 /mi',
    targetHrZone: idx === 0 ? 'Recovery' : 'Zone 2',
    details: idx === 0 ? 'Full rest.' : 'Steady aerobic miles.',
    strengthAddon: '',
    rationale: 'Build base.',
    completed: false,
  }));
}

describe('weekly review workspace single-markdown output', () => {
  it('writes output/review.md, validates with validate.mjs, and parses reviewMarkdown back', () => {
    const days = makeSevenDays();
    const workspace = createWeeklyReviewWorkspace({
      todayIso: '2026-12-06',
      lookbackDays: 7,
      isInitialReview: false,
      athlete: makeAthlete(),
      runs: [],
      previousReports: [],
      races: [],
      memories: [],
      nextSevenDays: days,
    });

    try {
      assert.equal(fs.existsSync(path.join(workspace.dir, 'output', 'review.md')), true);
      assert.equal(fs.existsSync(path.join(workspace.dir, 'output', 'review.json')), false);

      const reviewMd =
        '# Clean Base Week\n\nSolid consistency across 4 runs.\n\n## Next Week\n- Keep easy days relaxed.';
      fs.writeFileSync(path.join(workspace.dir, 'output', 'review.md'), reviewMd, 'utf8');

      const schedule = days.map((d, i) => ({
        date: d.date,
        dayOfWeek: d.dayOfWeek,
        title: i === 0 ? 'Rest' : 'Easy Run',
        workoutType: i === 0 ? 'rest' : 'easy',
        targetDurationMinutes: i === 0 ? 0 : 40,
        targetDistanceKm: i === 0 ? 0 : 7,
        targetPaceDescription: i === 0 ? 'Rest' : '9:00 /mi',
        targetHrZone: i === 0 ? 'Recovery' : 'Zone 2',
        rationale: 'Steady base.',
        workoutFile: `workouts/${d.date}.md`,
      }));
      fs.writeFileSync(
        path.join(workspace.dir, 'output', 'schedule.json'),
        JSON.stringify(schedule, null, 2),
        'utf8'
      );

      for (const [idx, d] of days.entries()) {
        fs.writeFileSync(
          path.join(workspace.dir, 'output', 'workouts', `${d.date}.md`),
          idx === 1
            ? '## Warm-up\n10 min easy\n\n## Main Set\n20 min tempo\n\n## Cool-down\n10 min easy\n\n## Strength Add-on\n- Split squats 3x10'
            : 'Easy running on flat terrain.',
          'utf8'
        );
      }

      const validateOut = execFileSync(
        process.execPath,
        [path.join(workspace.dir, 'tools', 'validate.mjs')],
        { encoding: 'utf8' }
      );
      assert.ok(validateOut.includes('VALIDATION OK'));

      const analysis = workspace.readAnalysis();
      assert.equal(analysis.reviewMarkdown, reviewMd);
      assert.equal(analysis.nextWeekTargetMinutes, 240);
      assert.equal(analysis.nextWeekTargetDistanceKm, 42);
      assert.equal(analysis.plan.length, 7);
      assert.equal(analysis.plan[0].details, 'Easy running on flat terrain.');
      assert.equal(analysis.plan[0].strengthAddon, '');
      assert.equal(
        analysis.plan[1].details,
        '## Warm-up\n10 min easy\n\n## Main Set\n20 min tempo\n\n## Cool-down\n10 min easy'
      );
      assert.equal(analysis.plan[1].strengthAddon, '- Split squats 3x10');
    } finally {
      workspace.cleanup();
    }
  });

  it('pre-seeds output/review.md in amend mode with the base report markdown', () => {
    const days = makeSevenDays();
    const baseReport: WeeklyReportRecord = {
      id: 'rep-1',
      createdAt: '2026-12-06T01:00:00Z',
      weekStartDate: '2026-11-30',
      weekEndDate: '2026-12-06',
      planStartDate: '2026-12-07',
      planEndDate: '2026-12-13',
      dataSource: 'strava_api',
      generatorMode: 'antigravity_cli',
      modelUsed: 'gemini-4-neon-high',
      triggerType: 'scheduled',
      runsCount: 4,
      totalDistanceKm: 35,
      totalMovingSeconds: 12000,
      totalElevationMeters: 200,
      avgHeartrate: 145,
      runsSnapshot: [],
      analysis: {
        reviewMarkdown: '# Original Review\n\nInitial takeaway.',
        nextWeekTargetMinutes: 315,
        nextWeekTargetDistanceKm: 56,
        plan: makePlan(),
      },
    };

    const workspace = createWeeklyReviewWorkspace({
      todayIso: '2026-12-06',
      lookbackDays: 7,
      isInitialReview: false,
      athlete: makeAthlete(),
      runs: [],
      previousReports: [baseReport],
      races: [],
      memories: [],
      nextSevenDays: days,
      amendment: {
        baseReport,
        sinceIso: '2026-12-06T01:00:00Z',
        extendedWeekEndDate: '2026-12-06',
        addedRuns: [],
        updatedRuns: [],
        addedOrUpdatedMemories: [],
        addedRaces: [],
        addedOrUpdatedCorrections: [],
        athleteProfileUpdated: false,
        otherContextUpdated: true,
      },
    });

    try {
      const preseeded = fs.readFileSync(
        path.join(workspace.dir, 'output', 'review.md'),
        'utf8'
      );
      assert.equal(preseeded.trim(), '# Original Review\n\nInitial takeaway.');
    } finally {
      workspace.cleanup();
    }
  });

  it('round-trips free-form workout markdown and preserves coach-authored headings', () => {
    const structured = [
      '### Warm-up',
      '15 min easy + 4 x 15s strides',
      '',
      '### Main Set',
      '3 x 10 min @ threshold',
      '',
      '### Cool-down',
      '10 min easy',
    ].join('\n');

    const withAddon = serializeWorkoutMarkdown({
      details: structured,
      strengthAddon: '- Split squats 3x10\n- Planks 3x45s',
    });
    const parsedWithAddon = parseWorkoutMarkdown(withAddon);
    assert.equal(parsedWithAddon.details, structured);
    assert.equal(parsedWithAddon.strengthAddon, '- Split squats 3x10\n- Planks 3x45s');

    // Dedicated strength day with a `## Strength` heading must stay in `details`
    const strengthDay = '## Strength\n- RDLs 3x10\n- Calf raises 3x15';
    const parsedStrength = parseWorkoutMarkdown(strengthDay);
    assert.equal(parsedStrength.details, strengthDay);
    assert.equal(parsedStrength.strengthAddon, '');

    // Simple prose workout with no headings
    const simple = serializeWorkoutMarkdown({ details: '40 min easy run.', strengthAddon: '' });
    assert.equal(simple, '40 min easy run.\n');
    assert.deepEqual(parseWorkoutMarkdown(simple), {
      details: '40 min easy run.',
      strengthAddon: '',
    });
  });
});
