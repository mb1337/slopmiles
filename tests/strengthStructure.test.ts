import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type {
  AthleteProfile,
  PlannedWorkout,
  StrengthStructure,
  WeeklyReportRecord,
} from '../shared/types.js';
import {
  flattenStrengthStructure,
  parseCoachStrengthStructure,
  strengthStructuresEqual,
  toCoachStrengthStructure,
} from '../shared/workoutStructure.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-strength-struct-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');
db.saveCoachEnabled(true);
const { createChatWorkspace, createWeeklyReviewWorkspace } = await import(
  '../server/services/coachWorkspace.js'
);
const { applyCoachChatProposal } = await import('../server/services/coachChat.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const athlete: AthleteProfile = {
  name: 'Runner',
  runDaysPerWeek: 5,
  preferredLongRunDay: 'Sunday',
  units: 'mi',
  injuriesOrConstraints: '',
  coachingPhilosophy: '',
  strengthDaysPerWeek: 2,
  strengthEquipment: 'Dumbbells, bands',
  strengthNotes: 'Runner durability',
};

const sampleCoachStrength = {
  title: 'Runner Strength',
  activity: 'functional' as const,
  warmup: { name: 'Hip mobility', seconds: 300, description: 'Leg swings and slow lunges.' },
  blocks: [
    {
      repeat: 3,
      steps: [
        {
          purpose: 'work' as const,
          name: 'Split squat',
          reps: '10/leg',
          description: 'Weight on the front heel. Lower slowly, then drive up.',
        },
        { purpose: 'recovery' as const, seconds: 60 },
      ],
    },
    {
      repeat: 3,
      steps: [
        { purpose: 'work' as const, name: 'Side plank L', seconds: 45 },
        { purpose: 'work' as const, name: 'Side plank R', seconds: 45 },
        { purpose: 'recovery' as const, seconds: 30 },
      ],
    },
  ],
  cooldown: { name: 'Stretch', seconds: 180 },
};

describe('parseCoachStrengthStructure', () => {
  it('parses and round-trips a structured strength workout', () => {
    const parsed = parseCoachStrengthStructure(sampleCoachStrength);
    assert.ok(parsed);
    assert.equal(parsed.title, 'Runner Strength');
    assert.equal(parsed.activity, 'functional');
    assert.equal(parsed.warmup?.durationSeconds, 300);
    assert.equal(parsed.blocks[0].steps[0].name, 'Split squat');
    assert.equal(parsed.blocks[0].steps[0].reps, '10/leg');
    assert.equal(parsed.blocks[0].steps[0].durationSeconds, undefined);
    assert.equal(parsed.blocks[1].steps[0].durationSeconds, 45);
    assert.equal(parsed.blocks[1].steps[2].name, undefined);
    assert.equal(flattenStrengthStructure(parsed).length, 1 + 3 * 2 + 3 * 3 + 1);
    assert.deepEqual(toCoachStrengthStructure(parsed), sampleCoachStrength);
    assert.ok(strengthStructuresEqual(parsed, parseCoachStrengthStructure(toCoachStrengthStructure(parsed))!));
  });

  it('accepts numeric reps, full exercise names, and open-ended steps', () => {
    const parsed = parseCoachStrengthStructure({
      activity: 'traditional',
      blocks: [
        {
          repeat: 4,
          steps: [
            { purpose: 'work', name: 'Single-leg dumbbell Romanian deadlift', reps: 12 },
            { purpose: 'recovery' },
          ],
        },
      ],
    });
    assert.ok(parsed);
    assert.equal(parsed.blocks[0].steps[0].name, 'Single-leg dumbbell Romanian deadlift');
    assert.equal(parsed.blocks[0].steps[0].reps, '12');
    assert.equal(parsed.blocks[0].steps[1].durationSeconds, undefined);
  });

  it('rejects malformed strength structures', () => {
    const withStep = (step: object) => ({ blocks: [{ repeat: 3, steps: [step] }] });
    for (const bad of [
      null,
      '3 x 10 squats',
      { blocks: [] },
      { activity: 'yoga', blocks: [{ repeat: 3, steps: [{ purpose: 'work', name: 'Plank', seconds: 30 }] }] },
      { blocks: [{ repeat: 3, steps: [{ purpose: 'recovery', seconds: 60 }] }] },
      withStep({ purpose: 'work', seconds: 45 }), // missing name
      withStep({ purpose: 'work', name: '   ', seconds: 45 }),
      withStep({ purpose: 'work', name: 'x'.repeat(61), reps: '10' }),
      withStep({ purpose: 'work', name: 'Plank', seconds: 45, reps: '10' }),
      withStep({ purpose: 'work', name: 'Plank', seconds: 2 }),
      withStep({ purpose: 'work', name: 'Squat', reps: 0 }),
      withStep({ purpose: 'work', name: 'Squat', reps: 10.5 }),
      withStep({ purpose: 'work', name: 'Squat', reps: 'x'.repeat(21) }),
      withStep({ purpose: 'work', name: 'Squat', reps: '10', description: 'x'.repeat(201) }),
      {
        blocks: [
          {
            repeat: 3,
            steps: [
              { purpose: 'work', name: 'Squat', reps: '10' },
              { purpose: 'recovery', reps: '10' },
            ],
          },
        ],
      },
      {
        warmup: { name: 'Warmup', reps: '10' },
        blocks: [{ repeat: 1, steps: [{ purpose: 'work', name: 'Plank', seconds: 30 }] }],
      },
      {
        blocks: [{ repeat: 61, steps: [{ purpose: 'work', name: 'A', seconds: 10 }, { purpose: 'recovery', seconds: 10 }] }],
      },
    ]) {
      assert.equal(parseCoachStrengthStructure(bad), null, JSON.stringify(bad));
    }
  });
});

describe('strengthStructure in coach workspace and validator', () => {
  const strengthStructure: StrengthStructure = parseCoachStrengthStructure(sampleCoachStrength)!;
  const addonStructure: StrengthStructure = parseCoachStrengthStructure({
    title: 'Core Add-on',
    activity: 'core',
    blocks: [
      {
        repeat: 2,
        steps: [
          { purpose: 'work', name: 'Dead bug', reps: '10/side' },
          { purpose: 'recovery', seconds: 30 },
        ],
      },
    ],
  })!;

  function runValidate(cwd: string): string {
    try {
      return execFileSync(process.execPath, ['tools/validate.mjs'], { cwd, encoding: 'utf8' });
    } catch (err) {
      const { stdout, stderr } = err as { stdout: string; stderr: string };
      return `${stdout}${stderr}`;
    }
  }

  it('round-trips standalone and add-on strengthStructure in chat workspace and validates edits', () => {
    const plan: PlannedWorkout[] = [
      {
        id: 'w-str',
        dayOfWeek: 'Tuesday',
        date: '2026-12-08',
        title: 'Runner Strength',
        workoutType: 'strength',
        targetDistanceKm: 0,
        targetDurationMinutes: 30,
        targetPaceDescription: '',
        targetHrZone: '',
        details: '- 3 x 10/leg Bulgarian split squats\n- 3 x 45s side plank per side',
        strengthStructure,
        rationale: 'Single-leg stability.',
      },
      {
        id: 'w-run',
        dayOfWeek: 'Wednesday',
        date: '2026-12-09',
        title: 'Easy run',
        workoutType: 'easy',
        targetDistanceKm: 8,
        targetDurationMinutes: 45,
        targetPaceDescription: 'Easy',
        targetHrZone: 'Z2',
        details: '45 min easy.',
        strengthAddon: '- 2 x 10/side dead bugs',
        strengthStructure: addonStructure,
        rationale: 'Aerobic base plus core.',
      },
    ];
    const report = {
      id: 'rep-1',
      createdAt: '2026-12-06T18:00:00Z',
      weekStartDate: '2026-11-30',
      weekEndDate: '2026-12-06',
      planStartDate: '2026-12-08',
      planEndDate: '2026-12-09',
      dataSource: 'apple_health',
      runsSnapshot: [],
      analysis: { reviewMarkdown: '# Week', plan },
    } as unknown as WeeklyReportRecord;

    const ws = createChatWorkspace({
      todayIso: '2026-12-08',
      athlete,
      activeReport: report,
      allReports: [report],
      liveRuns: [],
      races: [],
      memories: [],
    });

    try {
      const schedPath = path.join(ws.dir, 'plan', 'schedule.json');
      const schedule = JSON.parse(fs.readFileSync(schedPath, 'utf8'));
      assert.deepEqual(schedule[0].strengthStructure, toCoachStrengthStructure(strengthStructure));
      assert.deepEqual(schedule[1].strengthStructure, toCoachStrengthStructure(addonStructure));
      assert.deepEqual(ws.readChanges().workouts, []);
      const okOutput = runValidate(ws.dir);
      assert.match(okOutput, /VALIDATION OK/);
      assert.doesNotMatch(okOutput, /strengthStructure/);

      // Editing strength steps stages a workout change with a clear summary
      schedule[0].strengthStructure.blocks[0].repeat = 4;
      fs.writeFileSync(schedPath, JSON.stringify(schedule));
      const [edited] = ws.readChanges().workouts;
      assert.equal(edited.changeSummary, 'Updated strength steps');
      assert.equal(edited.patch.strengthStructure?.blocks[0].repeat, 4);

      // Removing strength add-on markdown drops strengthStructure and fails validator if left behind
      fs.writeFileSync(path.join(ws.dir, 'plan', 'workouts', '2026-12-09.md'), '45 min easy.\n');
      const missingAddonOut = runValidate(ws.dir);
      assert.match(missingAddonOut, /"strengthStructure" is only for strength days or workouts with a "## Strength Add-on"/);
      const runChange = ws.readChanges().workouts.find((w) => w.date === '2026-12-09');
      assert.equal(runChange?.patch.strengthStructure, undefined);

      // Invalid strengthStructure fields are caught by validate.mjs
      delete schedule[1].strengthStructure;
      schedule[0].strengthStructure.activity = 'pilates';
      schedule[0].strengthStructure.blocks[0].steps[0].seconds = 30;
      fs.writeFileSync(schedPath, JSON.stringify(schedule));
      const badOut = runValidate(ws.dir);
      assert.match(badOut, /strengthStructure\.activity must be "traditional", "functional" or "core"/);
      assert.match(badOut, /takes "reps" or "seconds", not both/);

      // Missing strengthStructure on a strength day triggers CHECK guidance
      delete schedule[0].strengthStructure;
      fs.writeFileSync(schedPath, JSON.stringify(schedule));
      const checkOut = runValidate(ws.dir);
      assert.match(checkOut, /VALIDATION OK/);
      assert.match(checkOut, /CHECK: 2026-12-08 "Runner Strength" has strength work without a "strengthStructure"/);
    } finally {
      ws.cleanup();
    }
  });

  it('reads strengthStructure from review workspace outputs and applies chat proposals', async () => {
    const planDates = [
      { dayOfWeek: 'Monday', date: '2027-06-14' },
      { dayOfWeek: 'Tuesday', date: '2027-06-15' },
    ];
    const ws = createWeeklyReviewWorkspace({
      todayIso: '2027-06-13',
      timezone: 'America/Chicago',
      lookbackDays: 7,
      isInitialReview: false,
      athlete,
      runs: [],
      previousReports: [],
      races: [],
      memories: [],
      planDates,
      hasPlannedPreviousWeek: true,
    });

    try {
      fs.writeFileSync(path.join(ws.dir, 'output', 'review.md'), '# Good week\n\nSolid consistency.\n');
      fs.writeFileSync(path.join(ws.dir, 'output', 'questions.json'), '[]');
      fs.writeFileSync(
        path.join(ws.dir, 'output', 'schedule.json'),
        JSON.stringify([
          {
            date: '2027-06-14',
            dayOfWeek: 'Monday',
            title: 'Lower Strength',
            workoutType: 'strength',
            targetDurationMinutes: 30,
            targetDistanceKm: 0,
            strengthStructure: sampleCoachStrength,
            workoutFile: 'workouts/2027-06-14.md',
          },
          {
            date: '2027-06-15',
            dayOfWeek: 'Tuesday',
            title: 'Easy run',
            workoutType: 'easy',
            targetDurationMinutes: 40,
            targetDistanceKm: 6.5,
            strengthStructure: toCoachStrengthStructure(addonStructure),
            workoutFile: 'workouts/2027-06-15.md',
          },
        ])
      );
      fs.writeFileSync(
        path.join(ws.dir, 'output', 'workouts', '2027-06-14.md'),
        '- 3 x 10/leg split squats\n'
      );
      fs.writeFileSync(
        path.join(ws.dir, 'output', 'workouts', '2027-06-15.md'),
        '40 min easy.\n\n## Strength Add-on\n- 2 x 10/side dead bugs\n'
      );

      assert.match(runValidate(ws.dir), /VALIDATION OK/);
      const result = ws.readResult();
      assert.deepEqual(result.analysis.plan[0].strengthStructure, strengthStructure);
      assert.deepEqual(result.analysis.plan[1].strengthStructure, addonStructure);

      // Save report and test applying a chat proposal that updates strengthStructure
      const savedReport: WeeklyReportRecord = {
        id: 'rep-apply',
        createdAt: '2027-06-13T18:00:00Z',
        weekStartDate: '2027-06-07',
        weekEndDate: '2027-06-13',
        planStartDate: '2027-06-14',
        planEndDate: '2027-06-15',
        dataSource: 'apple_health',
        generatorMode: 'demo_fallback',
        modelUsed: 'test',
        triggerType: 'manual',
        runsCount: 0,
        totalDistanceKm: 0,
        totalMovingSeconds: 0,
        totalElevationMeters: 0,
        avgHeartrate: null,
        runsSnapshot: [],
        analysis: result.analysis,
      };
      db.saveDataSource('apple_health');
      db.saveWeeklyReport(savedReport);

      const session = db.createCoachChatSession('Strength tweaks');
      const updatedStrength: StrengthStructure = {
        ...strengthStructure,
        title: 'Heavy Lower',
        activity: 'traditional',
      };
      db.appendCoachChatMessage({
        id: 'msg-1',
        sessionId: session.id,
        role: 'assistant',
        content: 'Updated your strength session.',
        createdAt: new Date().toISOString(),
        actions: {
          proposal: {
            status: 'pending',
            reportId: savedReport.id,
            workouts: [
              {
                date: '2027-06-14',
                dayOfWeek: 'Monday',
                previousTitle: 'Lower Strength',
                newTitle: 'Heavy Lower',
                previousType: 'strength',
                newType: 'strength',
                previousDurationMinutes: 30,
                newDurationMinutes: 30,
                changeSummary: 'Updated strength steps',
                patch: {
                  title: 'Heavy Lower',
                  workoutType: 'strength',
                  targetDistanceKm: 0,
                  targetDurationMinutes: 30,
                  targetPaceDescription: '',
                  targetHrZone: '',
                  details: '- 3 x 10/leg split squats',
                  strengthAddon: '',
                  strengthStructure: updatedStrength,
                  rationale: '',
                },
              },
              {
                date: '2027-06-15',
                dayOfWeek: 'Tuesday',
                previousTitle: 'Easy run',
                newTitle: 'Easy run',
                previousType: 'easy',
                newType: 'easy',
                previousDurationMinutes: 40,
                newDurationMinutes: 40,
                changeSummary: 'Updated strength add-on',
                patch: {
                  title: 'Easy run',
                  workoutType: 'easy',
                  targetDistanceKm: 6.5,
                  targetDurationMinutes: 40,
                  targetPaceDescription: '',
                  targetHrZone: '',
                  details: '40 min easy.',
                  strengthAddon: '',
                  strengthStructure: addonStructure, // should be cleared when strengthAddon is removed
                  rationale: '',
                },
              },
            ],
          },
        },
      });

      const applied = await applyCoachChatProposal('msg-1');
      assert.deepEqual(applied.updatedReport?.analysis.plan[0].strengthStructure, updatedStrength);
      assert.equal(applied.updatedReport?.analysis.plan[1].strengthStructure, undefined);
    } finally {
      ws.cleanup();
    }
  });
});
