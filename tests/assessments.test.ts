import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type {
  AssessmentRecord,
  AthleteProfile,
  PlannedWorkout,
  RaceEvent,
  WeeklyReportRecord,
} from '../shared/types.js';
import {
  createAssessmentWorkspace,
  createChatWorkspace,
  createWeeklyReviewWorkspace,
} from '../server/services/coachWorkspace.js';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-assessments-test-'));
process.env.DATA_DIR = tempDataDir;

const dbModule = await import('../server/db.js');
const reviewEngineModule = await import('../server/services/reviewEngine.js');

after(() => {
  dbModule.closeDb();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

function makeAthlete(): AthleteProfile {
  return {
    name: 'Test Runner',
    goalEvent: 'Chicago Marathon',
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

function makeRace(overrides: Partial<RaceEvent> = {}): RaceEvent {
  return {
    id: overrides.id ?? 'race-1',
    name: overrides.name ?? 'Chicago Marathon',
    date: overrides.date ?? '2026-12-06',
    distance: overrides.distance ?? 'Marathon',
    goalTime: overrides.goalTime,
    notes: overrides.notes,
    createdAt: overrides.createdAt ?? '2026-09-01T00:00:00Z',
  };
}

function makeAssessment(overrides: Partial<AssessmentRecord> = {}): AssessmentRecord {
  return {
    id: overrides.id ?? 'assess-1',
    createdAt: overrides.createdAt ?? '2026-12-06T12:00:00Z',
    windowStartDate: overrides.windowStartDate ?? '2026-09-14',
    windowEndDate: overrides.windowEndDate ?? '2026-12-06',
    lookbackDays: overrides.lookbackDays ?? 84,
    dataSource: overrides.dataSource ?? 'strava_api',
    generatorMode: overrides.generatorMode ?? 'antigravity_cli',
    modelUsed: overrides.modelUsed ?? 'gemini-4-neon-high',
    triggerType: overrides.triggerType ?? 'initial',
    triggerReason: overrides.triggerReason,
    raceId: overrides.raceId,
    raceName: overrides.raceName,
    runsCount: overrides.runsCount ?? 42,
    totalDistanceKm: overrides.totalDistanceKm ?? 420,
    totalMovingSeconds: overrides.totalMovingSeconds ?? 144000,
    totalElevationMeters: overrides.totalElevationMeters ?? 2500,
    avgHeartrate: overrides.avgHeartrate ?? 146,
    markdown: overrides.markdown ?? '# 12-Week Assessment\n\nStrong aerobic progression.',
  };
}

describe('assessment workspaces and triggers', () => {
  it('supports initial assessment + partial 4-day first plan workspace', () => {
    const partialDays = [
      { dayOfWeek: 'Thursday', date: '2026-12-03' },
      { dayOfWeek: 'Friday', date: '2026-12-04' },
      { dayOfWeek: 'Saturday', date: '2026-12-05' },
      { dayOfWeek: 'Sunday', date: '2026-12-06' },
    ];
    const ws = createWeeklyReviewWorkspace({
      todayIso: '2026-12-03',
      lookbackDays: 84,
      isInitialReview: true,
      athlete: makeAthlete(),
      runs: [],
      previousReports: [],
      races: [],
      memories: [],
      planDates: partialDays,
      isPartialFirstWeek: true,
    });

    try {
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'assessment.md')), true);
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'review.md')), false);

      const assessmentMd = '# Initial 12-Week Assessment\n\nSteady base across 12 weeks.';
      fs.writeFileSync(path.join(ws.dir, 'output', 'assessment.md'), assessmentMd, 'utf8');

      const schedule = partialDays.map((d, idx) => ({
        date: d.date,
        dayOfWeek: d.dayOfWeek,
        title: idx === 3 ? 'Long Run' : 'Easy Run',
        workoutType: idx === 3 ? 'long' : 'easy',
        targetDurationMinutes: idx === 3 ? 75 : 40,
        targetDistanceKm: idx === 3 ? 13 : 7,
        targetPaceDescription: '9:00 /mi',
        targetHrZone: 'Zone 2',
        rationale: 'Partial intro week.',
        workoutFile: `workouts/${d.date}.md`,
      }));
      fs.writeFileSync(
        path.join(ws.dir, 'output', 'schedule.json'),
        JSON.stringify(schedule, null, 2),
        'utf8'
      );
      for (const d of partialDays) {
        fs.writeFileSync(
          path.join(ws.dir, 'output', 'workouts', `${d.date}.md`),
          '## Warm-up\n5m walk\n\n## Main Set\nSteady easy effort.\n\n## Cool-down\n5m walk\n\n## Strength Add-on\n',
          'utf8'
        );
      }

      const out = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], {
        encoding: 'utf8',
      });
      assert.ok(out.includes('VALIDATION OK'));

      const result = ws.readResult();
      assert.equal(result.assessmentMarkdown, assessmentMd);
      assert.equal(result.analysis.reviewMarkdown, '');
      assert.equal(result.analysis.plan.length, 4);
      assert.equal(result.analysis.nextWeekTargetMinutes, 195);
    } finally {
      ws.cleanup();
    }
  });

  it('reads assessment_trigger.json from weekly review workspace and skips review.md when prior week had no plan', () => {
    const days = [
      { dayOfWeek: 'Monday', date: '2026-12-07' },
      { dayOfWeek: 'Tuesday', date: '2026-12-08' },
      { dayOfWeek: 'Wednesday', date: '2026-12-09' },
      { dayOfWeek: 'Thursday', date: '2026-12-10' },
      { dayOfWeek: 'Friday', date: '2026-12-11' },
      { dayOfWeek: 'Saturday', date: '2026-12-12' },
      { dayOfWeek: 'Sunday', date: '2026-12-13' },
    ];
    const ws = createWeeklyReviewWorkspace({
      todayIso: '2026-12-06',
      lookbackDays: 7,
      isInitialReview: false,
      hasPlannedPreviousWeek: false,
      previousPlanWorkouts: [],
      athlete: makeAthlete(),
      runs: [],
      previousReports: [],
      races: [makeRace()],
      memories: [],
      planDates: days,
    });

    try {
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'review.md')), false);
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'assessment_trigger.json')), true);

      const schedule = days.map((d) => ({
        date: d.date,
        dayOfWeek: d.dayOfWeek,
        title: 'Easy Run',
        workoutType: 'easy',
        targetDurationMinutes: 35,
        targetDistanceKm: 6,
        targetPaceDescription: '9:00 /mi',
        targetHrZone: 'Zone 2',
        rationale: 'Rebuild.',
        workoutFile: `workouts/${d.date}.md`,
      }));
      fs.writeFileSync(
        path.join(ws.dir, 'output', 'schedule.json'),
        JSON.stringify(schedule, null, 2),
        'utf8'
      );
      for (const d of days) {
        fs.writeFileSync(
          path.join(ws.dir, 'output', 'workouts', `${d.date}.md`),
          '## Warm-up\n5m\n\n## Main Set\nEasy\n\n## Cool-down\n5m\n\n## Strength Add-on\n',
          'utf8'
        );
      }
      fs.writeFileSync(
        path.join(ws.dir, 'output', 'assessment_trigger.json'),
        JSON.stringify({
          trigger: true,
          triggerType: 'post_race',
          lookbackWeeks: 12,
          reason: 'Completed Chicago Marathon',
          raceId: 'race-1',
        }),
        'utf8'
      );

      const out = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], {
        encoding: 'utf8',
      });
      assert.ok(out.includes('VALIDATION OK'));

      const result = ws.readResult();
      assert.equal(result.analysis.reviewMarkdown, '');
      assert.equal(result.assessmentTrigger?.triggerType, 'post_race');
      assert.equal(result.assessmentTrigger?.lookbackDays, 84);
      assert.equal(result.assessmentTrigger?.raceId, 'race-1');
    } finally {
      ws.cleanup();
    }
  });

  it('validates and reads standalone assessment workspace markdown', () => {
    const ws = createAssessmentWorkspace({
      todayIso: '2026-12-06',
      windowStartDate: '2026-09-14',
      windowEndDate: '2026-12-06',
      lookbackDays: 84,
      triggerType: 'manual',
      triggerReason: 'Evaluate marathon block',
      athlete: makeAthlete(),
      runs: [],
      previousReports: [],
      previousAssessments: [],
      races: [],
      memories: [],
    });

    try {
      const md = '# 12-Week Block Review\n\n## Aerobic Trend\n- HR dropped 5 bpm at easy pace.';
      fs.writeFileSync(path.join(ws.dir, 'output', 'assessment.md'), md, 'utf8');
      const out = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], {
        encoding: 'utf8',
      });
      assert.ok(out.includes('VALIDATION OK'));
      assert.equal(ws.readMarkdown(), md);
    } finally {
      ws.cleanup();
    }
  });

  it('parses trigger_assessment.json in Coach Chat workspace', () => {
    const ws = createChatWorkspace({
      todayIso: '2026-12-06',
      athlete: makeAthlete(),
      activeReport: null,
      allReports: [],
      assessments: [makeAssessment()],
      liveRuns: [],
      races: [],
      memories: [],
    });

    try {
      fs.writeFileSync(
        path.join(ws.dir, 'trigger_assessment.json'),
        JSON.stringify({
          trigger: true,
          lookbackWeeks: 16,
          triggerType: 'coach',
          reason: 'Review winter base build',
        }),
        'utf8'
      );
      const out = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], {
        encoding: 'utf8',
      });
      assert.ok(out.includes('VALIDATION OK'));

      const changes = ws.readChanges();
      assert.equal(changes.assessmentRequest?.lookbackDays, 112);
      assert.equal(changes.assessmentRequest?.triggerType, 'coach');
      assert.equal(changes.assessmentRequest?.reason, 'Review winter base build');
    } finally {
      ws.cleanup();
    }
  });
});

describe('automatic assessment detection', () => {
  it('identifies major races vs tune-up races accurately', () => {
    const athlete = makeAthlete();
    assert.equal(reviewEngineModule.isMajorRace(makeRace({ distance: 'Marathon' }), athlete), true);
    assert.equal(
      reviewEngineModule.isMajorRace(makeRace({ name: 'City Half', distance: 'Half Marathon' }), athlete),
      true
    );
    assert.equal(
      reviewEngineModule.isMajorRace(
        makeRace({ name: 'Local 5K', distance: '5K', goalTime: '19:30' }),
        athlete
      ),
      true
    );
    assert.equal(
      reviewEngineModule.isMajorRace(
        makeRace({ name: 'Local 5K', distance: '5K', notes: 'B-race tune-up' }),
        athlete
      ),
      false
    );
    assert.equal(
      reviewEngineModule.isMajorRace(
        makeRace({ name: 'Turkey Trot', distance: '5K' }),
        athlete
      ),
      false
    );
  });

  it('triggers post-race assessment after a completed big race and end-of-cycle after 12 weeks', () => {
    const athlete = makeAthlete();
    const marathon = makeRace({ id: 'race-mar', date: '2026-12-06', distance: 'Marathon' });

    const postRace = reviewEngineModule.detectAutomaticAssessmentTrigger({
      races: [marathon],
      athlete,
      reviewedWeekStart: '2026-11-30',
      reviewedWeekEnd: '2026-12-06',
      todayIso: '2026-12-06',
      previousAssessments: [makeAssessment({ windowEndDate: '2026-10-01' })],
      defaultLookbackDays: 84,
    });
    assert.equal(postRace?.triggerType, 'post_race');
    assert.equal(postRace?.race?.id, 'race-mar');

    // Does not double-trigger when already assessed
    const alreadyAssessed = reviewEngineModule.detectAutomaticAssessmentTrigger({
      races: [marathon],
      athlete,
      reviewedWeekStart: '2026-11-30',
      reviewedWeekEnd: '2026-12-06',
      todayIso: '2026-12-06',
      previousAssessments: [
        makeAssessment({ triggerType: 'post_race', raceId: 'race-mar', windowEndDate: '2026-12-06' }),
      ],
      defaultLookbackDays: 84,
    });
    assert.equal(alreadyAssessed, null);

    // Triggers end_of_cycle when >= 84 days since last assessment and no imminent major race
    const endOfCycle = reviewEngineModule.detectAutomaticAssessmentTrigger({
      races: [],
      athlete,
      reviewedWeekStart: '2026-11-30',
      reviewedWeekEnd: '2026-12-06',
      todayIso: '2026-12-06',
      previousAssessments: [makeAssessment({ windowEndDate: '2026-09-10' })],
      defaultLookbackDays: 84,
    });
    assert.equal(endOfCycle?.triggerType, 'end_of_cycle');

    // Defers end_of_cycle when a major race is within 14 days
    const deferredForRace = reviewEngineModule.detectAutomaticAssessmentTrigger({
      races: [makeRace({ id: 'upcoming-mar', date: '2026-12-14', distance: 'Marathon' })],
      athlete,
      reviewedWeekStart: '2026-11-30',
      reviewedWeekEnd: '2026-12-06',
      todayIso: '2026-12-06',
      previousAssessments: [makeAssessment({ windowEndDate: '2026-09-10' })],
      defaultLookbackDays: 84,
    });
    assert.equal(deferredForRace, null);
  });
});

describe('assessments SQLite persistence', () => {
  it('saves, lists, fetches, and deletes assessments while clearing weekly_reports links', () => {
    const assess = makeAssessment({ id: 'assess-db-1' });
    dbModule.saveAssessment(assess);

    const fetched = dbModule.getAssessmentById('assess-db-1');
    assert.equal(fetched?.id, 'assess-db-1');
    assert.equal(fetched?.markdown, assess.markdown);

    const report: WeeklyReportRecord = {
      id: 'rep-linked-1',
      createdAt: '2026-12-06T12:00:00Z',
      assessmentId: 'assess-db-1',
      weekStartDate: '2026-09-14',
      weekEndDate: '2026-12-06',
      planStartDate: '2026-12-07',
      planEndDate: '2026-12-13',
      dataSource: 'strava_api',
      generatorMode: 'antigravity_cli',
      modelUsed: 'gemini-4-neon-high',
      triggerType: 'manual',
      runsCount: 42,
      totalDistanceKm: 420,
      totalMovingSeconds: 144000,
      totalElevationMeters: 2500,
      avgHeartrate: 146,
      runsSnapshot: [],
      analysis: {
        reviewMarkdown: '',
        plan: [] as PlannedWorkout[],
      },
    };
    dbModule.saveWeeklyReport(report);
    assert.equal(dbModule.getWeeklyReportById('rep-linked-1')?.assessmentId, 'assess-db-1');

    const listed = dbModule.listAssessments(10, 'strava_api');
    assert.equal(listed.length, 1);

    assert.equal(dbModule.deleteAssessment('assess-db-1'), true);
    assert.equal(dbModule.getAssessmentById('assess-db-1'), null);
    assert.equal(dbModule.getWeeklyReportById('rep-linked-1')?.assessmentId, undefined);
  });
});
