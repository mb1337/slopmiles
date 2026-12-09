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
  ScheduleConfig,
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

function makeSchedule(overrides: Partial<ScheduleConfig> = {}): ScheduleConfig {
  return {
    enabled: true,
    dayOfWeek: overrides.dayOfWeek ?? 0, // Sunday
    hour: overrides.hour ?? 19,
    minute: overrides.minute ?? 0,
    timezone: overrides.timezone ?? 'America/Chicago',
    lookbackDays: overrides.lookbackDays ?? 7,
    assessmentLookbackDays: overrides.assessmentLookbackDays ?? 84,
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

describe('assessment workspaces (end-of-macrocycle model, no separate assessment date)', () => {
  it('supports initial assessment + partial 4-day first plan + macrocycle roadmap without next_assessment.json', () => {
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
      races: [makeRace({ id: 'race-spring', name: 'Spring Half', date: '2027-02-20', distance: 'Half Marathon' })],
      memories: [],
      planDates: partialDays,
      isPartialFirstWeek: true,
    });

    try {
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'assessment.md')), true);
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'roadmap.json')), true);
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'next_assessment.json')), false);
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'review.md')), false);

      const assessmentMd = '# Initial 12-Week Assessment\n\nSteady base across 12 weeks.';
      fs.writeFileSync(path.join(ws.dir, 'output', 'assessment.md'), assessmentMd, 'utf8');
      fs.writeFileSync(
        path.join(ws.dir, 'output', 'roadmap.json'),
        JSON.stringify({
          title: 'Spring Half Marathon Build',
          summary: '12-week progressive build toward Spring Half.',
          startDate: '2026-12-03',
          endDate: '2027-02-21',
          goalRaceId: 'race-spring',
          phases: [
            {
              id: 'phase-1',
              name: 'Aerobic Base',
              phaseType: 'base',
              startDate: '2026-12-03',
              endDate: '2027-01-10',
              weeksCount: 6,
              targetWeeklyMinutesMin: 210,
              targetWeeklyMinutesMax: 250,
              focus: 'Consistent easy volume.',
              keyWorkouts: ['Easy runs + strides'],
              details: 'Build durability first.',
            },
            {
              id: 'phase-2',
              name: 'Half Marathon Build & Taper',
              phaseType: 'build',
              startDate: '2027-01-11',
              endDate: '2027-02-21',
              weeksCount: 6,
              targetWeeklyMinutesMin: 240,
              targetWeeklyMinutesMax: 280,
              focus: 'Threshold + race pace specificity.',
              keyWorkouts: ['3x10 min threshold'],
              details: 'Taper final 10 days.',
            },
          ],
        }),
        'utf8'
      );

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
          '5m walk, then steady easy effort, finish with 5m walk.',
          'utf8'
        );
      }

      const out = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], {
        encoding: 'utf8',
      });
      assert.ok(out.includes('VALIDATION OK'));

      const result = ws.readResult();
      assert.equal(result.assessmentMarkdown, assessmentMd);
      assert.equal(result.roadmapDraft?.title, 'Spring Half Marathon Build');
      assert.equal(result.roadmapDraft?.goalRaceName, 'Spring Half');
      assert.equal(result.roadmapDraft?.endDate, '2027-02-21');
      assert.equal(result.roadmapDraft?.phases.length, 2);
      assert.equal(result.analysis.reviewMarkdown, '');
      assert.equal(result.analysis.plan.length, 4);
      assert.equal(result.analysis.nextWeekTargetMinutes, 195);
    } finally {
      ws.cleanup();
    }
  });

  it('omits next_assessment.json in ordinary weekly review workspaces', () => {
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
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'next_assessment.json')), false);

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
          'Easy aerobic run.',
          'utf8'
        );
      }

      const out = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], {
        encoding: 'utf8',
      });
      assert.ok(out.includes('VALIDATION OK'));

      const result = ws.readResult();
      assert.equal(result.analysis.reviewMarkdown, '');
      assert.equal(result.analysis.plan.length, 7);
    } finally {
      ws.cleanup();
    }
  });

  it('validates and reads end-of-cycle assessment workspace markdown and next roadmap', () => {
    const ws = createAssessmentWorkspace({
      todayIso: '2026-12-06',
      windowStartDate: '2026-09-14',
      windowEndDate: '2026-12-06',
      lookbackDays: 84,
      triggerReason: 'Evaluate marathon block',
      athlete: makeAthlete(),
      runs: [],
      previousReports: [],
      previousAssessments: [],
      races: [],
      memories: [],
    });

    try {
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'next_assessment.json')), false);

      const md = '# 12-Week Block Review\n\n## Aerobic Trend\n- HR dropped 5 bpm at easy pace.';
      fs.writeFileSync(path.join(ws.dir, 'output', 'assessment.md'), md, 'utf8');

      // Roadmap ending on or before todayIso should fail validation
      fs.writeFileSync(
        path.join(ws.dir, 'output', 'roadmap.json'),
        JSON.stringify({
          title: 'Invalid Past Roadmap',
          summary: 'Ends too early.',
          startDate: '2026-12-01',
          endDate: '2026-12-06',
          goalRaceId: null,
          phases: [
            {
              id: 'phase-1',
              name: 'Base',
              phaseType: 'base',
              startDate: '2026-12-01',
              endDate: '2026-12-06',
              weeksCount: 1,
              targetWeeklyMinutesMin: 200,
              targetWeeklyMinutesMax: 240,
              focus: 'Easy volume.',
              keyWorkouts: ['Easy runs'],
              details: 'Keep easy.',
            },
          ],
        }),
        'utf8'
      );
      assert.throws(
        () =>
          execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], {
            encoding: 'utf8',
            stdio: 'pipe',
          }),
        /strictly after 2026-12-06/i
      );

      // Valid future macrocycle roadmap passes validation
      fs.writeFileSync(
        path.join(ws.dir, 'output', 'roadmap.json'),
        JSON.stringify({
          title: 'Winter Base Macrocycle',
          summary: '12-week aerobic foundation.',
          startDate: '2026-12-07',
          endDate: '2027-02-28',
          goalRaceId: null,
          phases: [
            {
              id: 'phase-1',
              name: 'Aerobic Base',
              phaseType: 'base',
              startDate: '2026-12-07',
              endDate: '2027-02-28',
              weeksCount: 12,
              targetWeeklyMinutesMin: 240,
              targetWeeklyMinutesMax: 290,
              focus: 'Steady aerobic mileage.',
              keyWorkouts: ['Long run up to 105m'],
              details: 'Keep 80%+ easy.',
            },
          ],
        }),
        'utf8'
      );
      const out = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], {
        encoding: 'utf8',
      });
      assert.ok(out.includes('VALIDATION OK'));
      const res = ws.readResult();
      assert.equal(res.markdown, md);
      assert.equal(res.roadmapDraft?.title, 'Winter Base Macrocycle');
      assert.equal(res.roadmapDraft?.endDate, '2027-02-28');
    } finally {
      ws.cleanup();
    }
  });

  it('exposes roadmap.json without any scheduled_assessment.json in Coach Chat workspace', () => {
    const ws = createChatWorkspace({
      todayIso: '2026-12-06',
      athlete: makeAthlete(),
      activeReport: null,
      allReports: [],
      assessments: [makeAssessment()],
      liveRuns: [],
      races: [makeRace({ id: 'race-half', name: 'Spring Half', date: '2027-01-31', distance: 'Half Marathon' })],
      memories: [],
    });

    try {
      assert.equal(fs.existsSync(path.join(ws.dir, 'roadmap.json')), true);
      assert.equal(fs.existsSync(path.join(ws.dir, 'scheduled_assessment.json')), false);
      assert.equal(fs.existsSync(path.join(ws.dir, 'trigger_assessment.json')), false);
    } finally {
      ws.cleanup();
    }
  });
});

describe('default macrocycle end date computation', () => {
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

  it('ends after an upcoming major race aligned to the review day, or defaults to lookbackDays out', () => {
    const athlete = makeAthlete();
    const schedule = makeSchedule({ dayOfWeek: 0, assessmentLookbackDays: 84 });

    // Saturday marathon -> aligns to Sunday the next day
    const saturdayRace = makeRace({ id: 'race-sat', name: 'Spring Marathon', date: '2027-02-13', distance: 'Marathon' });
    const raceEndDate = reviewEngineModule.computeDefaultRoadmapEndDate({
      todayIso: '2026-12-06',
      startDate: '2026-12-07',
      races: [saturdayRace],
      athlete,
      schedule,
    });
    assert.equal(raceEndDate, '2027-02-14'); // Sunday

    // No major race -> 12 weeks from Sunday 2026-12-06 -> Sunday 2027-02-28
    const defaultEndDate = reviewEngineModule.computeDefaultRoadmapEndDate({
      todayIso: '2026-12-06',
      startDate: '2026-12-07',
      races: [],
      athlete,
      schedule,
    });
    assert.equal(defaultEndDate, '2027-02-28');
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
