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
  ScheduledAssessment,
  StravaRun,
  WeeklyReportRecord,
} from '../shared/types.js';
import { computeCurrentAssessmentPeriod } from '../shared/assessmentPeriod.js';
import {
  createAssessmentWorkspace,
  createChatWorkspace,
  createWeeklyReviewWorkspace,
} from '../server/services/coachWorkspace.js';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-assessments-test-'));
process.env.DATA_DIR = tempDataDir;

const dbModule = await import('../server/db.js');
const reviewEngineModule = await import('../server/services/reviewEngine.js');
const coachChatModule = await import('../server/services/coachChat.js');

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

function makeScheduled(overrides: Partial<ScheduledAssessment> = {}): ScheduledAssessment {
  return {
    scheduledDate: overrides.scheduledDate ?? '2027-02-28',
    lookbackDays: overrides.lookbackDays ?? 84,
    reason: overrides.reason ?? 'End of 12-week winter base block',
    raceId: overrides.raceId,
    raceName: overrides.raceName,
    source: overrides.source ?? 'initial_assessment',
    updatedAt: overrides.updatedAt ?? '2026-12-06T12:00:00Z',
  };
}

describe('assessment workspaces and scheduling', () => {
  it('supports initial assessment + partial 4-day first plan + scheduling the next assessment', () => {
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
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'next_assessment.json')), true);
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'roadmap.json')), true);
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'review.md')), false);

      const assessmentMd = '# Initial 12-Week Assessment\n\nSteady base across 12 weeks.';
      fs.writeFileSync(path.join(ws.dir, 'output', 'assessment.md'), assessmentMd, 'utf8');
      fs.writeFileSync(
        path.join(ws.dir, 'output', 'next_assessment.json'),
        JSON.stringify({
          scheduledDate: '2027-02-21',
          lookbackWeeks: 12,
          reason: 'Post-race debrief after Spring Half',
          raceId: 'race-spring',
        }),
        'utf8'
      );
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
      assert.equal(result.roadmapDraft?.phases.length, 2);
      assert.equal(result.analysis.reviewMarkdown, '');
      assert.equal(result.analysis.plan.length, 4);
      assert.equal(result.analysis.nextWeekTargetMinutes, 195);
      assert.equal(result.nextAssessment?.scheduledDate, '2027-02-21');
      assert.equal(result.nextAssessment?.lookbackDays, 84);
      assert.equal(result.nextAssessment?.raceId, 'race-spring');
    } finally {
      ws.cleanup();
    }
  });

  it('pre-populates next_assessment.json in weekly review workspace and detects coach schedule updates', () => {
    const days = [
      { dayOfWeek: 'Monday', date: '2026-12-07' },
      { dayOfWeek: 'Tuesday', date: '2026-12-08' },
      { dayOfWeek: 'Wednesday', date: '2026-12-09' },
      { dayOfWeek: 'Thursday', date: '2026-12-10' },
      { dayOfWeek: 'Friday', date: '2026-12-11' },
      { dayOfWeek: 'Saturday', date: '2026-12-12' },
      { dayOfWeek: 'Sunday', date: '2026-12-13' },
    ];
    const existingScheduled = makeScheduled({
      scheduledDate: '2027-02-28',
      lookbackDays: 84,
      reason: 'Original winter block review',
    });

    const ws = createWeeklyReviewWorkspace({
      todayIso: '2026-12-06',
      lookbackDays: 7,
      isInitialReview: false,
      hasPlannedPreviousWeek: false,
      previousPlanWorkouts: [],
      scheduledAssessment: existingScheduled,
      athlete: makeAthlete(),
      runs: [],
      previousReports: [],
      races: [makeRace()],
      memories: [],
      planDates: days,
    });

    try {
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'review.md')), false);
      assert.equal(fs.existsSync(path.join(ws.dir, 'output', 'next_assessment.json')), true);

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

      // Unchanged next_assessment.json -> no update reported
      const unchanged = ws.readResult();
      assert.equal(unchanged.scheduledAssessmentUpdate, undefined);

      // Coach changes scheduled assessment during weekly review
      fs.writeFileSync(
        path.join(ws.dir, 'output', 'next_assessment.json'),
        JSON.stringify({
          scheduledDate: '2026-12-06',
          lookbackWeeks: 12,
          reason: 'Completed Chicago Marathon — evaluate full build',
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
      assert.equal(result.scheduledAssessmentUpdate?.scheduledDate, '2026-12-06');
      assert.equal(result.scheduledAssessmentUpdate?.lookbackDays, 84);
      assert.equal(result.scheduledAssessmentUpdate?.raceId, 'race-1');
    } finally {
      ws.cleanup();
    }
  });

  it('validates and reads scheduled assessment workspace markdown and next_assessment.json', () => {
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
      const md = '# 12-Week Block Review\n\n## Aerobic Trend\n- HR dropped 5 bpm at easy pace.';
      fs.writeFileSync(path.join(ws.dir, 'output', 'assessment.md'), md, 'utf8');
      fs.writeFileSync(
        path.join(ws.dir, 'output', 'next_assessment.json'),
        JSON.stringify({
          scheduledDate: '2027-02-28',
          lookbackWeeks: 12,
          reason: 'End of winter base cycle',
          raceId: null,
        }),
        'utf8'
      );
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
      assert.equal(res.nextAssessment?.scheduledDate, '2027-02-28');
      assert.equal(res.nextAssessment?.lookbackDays, 84);
    } finally {
      ws.cleanup();
    }
  });

  it('parses scheduled_assessment.json changes in Coach Chat workspace', () => {
    const currentScheduled = makeScheduled({
      scheduledDate: '2027-02-28',
      lookbackDays: 84,
      reason: 'Original block review',
    });
    const ws = createChatWorkspace({
      todayIso: '2026-12-06',
      athlete: makeAthlete(),
      activeReport: null,
      allReports: [],
      assessments: [makeAssessment()],
      scheduledAssessment: currentScheduled,
      liveRuns: [],
      races: [makeRace({ id: 'race-half', name: 'Spring Half', date: '2027-01-31', distance: 'Half Marathon' })],
      memories: [],
    });

    try {
      assert.equal(fs.existsSync(path.join(ws.dir, 'scheduled_assessment.json')), true);
      assert.equal(fs.existsSync(path.join(ws.dir, 'trigger_assessment.json')), false);

      // Unchanged -> no proposal
      assert.equal(ws.readChanges().scheduledAssessment, undefined);

      // Coach updates scheduled_assessment.json
      fs.writeFileSync(
        path.join(ws.dir, 'scheduled_assessment.json'),
        JSON.stringify({
          scheduledDate: '2027-01-31',
          lookbackWeeks: 8,
          reason: 'Review build after Spring Half',
          raceId: 'race-half',
        }),
        'utf8'
      );
      const out = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], {
        encoding: 'utf8',
      });
      assert.ok(out.includes('VALIDATION OK'));

      const changes = ws.readChanges();
      assert.equal(changes.scheduledAssessment?.scheduledDate, '2027-01-31');
      assert.equal(changes.scheduledAssessment?.previousScheduledDate, '2027-02-28');
      assert.equal(changes.scheduledAssessment?.lookbackDays, 56);
      assert.equal(changes.scheduledAssessment?.raceId, 'race-half');
      assert.equal(changes.scheduledAssessment?.raceName, 'Spring Half');
      assert.equal(changes.scheduledAssessment?.reason, 'Review build after Spring Half');
    } finally {
      ws.cleanup();
    }
  });
});

describe('default next assessment computation', () => {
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

  it('schedules after an upcoming major race aligned to the review day, or defaults to lookbackDays out', () => {
    const athlete = makeAthlete();
    const schedule = makeSchedule({ dayOfWeek: 0, assessmentLookbackDays: 84 });

    // Saturday marathon -> aligns to Sunday the next day
    const saturdayRace = makeRace({ id: 'race-sat', name: 'Spring Marathon', date: '2027-02-13', distance: 'Marathon' });
    const raceScheduled = reviewEngineModule.computeDefaultNextAssessment({
      todayIso: '2026-12-06',
      races: [saturdayRace],
      athlete,
      schedule,
      source: 'initial_assessment',
    });
    assert.equal(raceScheduled.scheduledDate, '2027-02-14'); // Sunday
    assert.equal(raceScheduled.raceId, 'race-sat');
    assert.equal(raceScheduled.raceName, 'Spring Marathon');

    // No major race -> 12 weeks from Sunday 2026-12-06 -> Sunday 2027-02-28
    const defaultScheduled = reviewEngineModule.computeDefaultNextAssessment({
      todayIso: '2026-12-06',
      races: [],
      athlete,
      schedule,
      source: 'initial_assessment',
    });
    assert.equal(defaultScheduled.scheduledDate, '2027-02-28');
    assert.equal(defaultScheduled.lookbackDays, 84);
    assert.equal(defaultScheduled.raceId, undefined);
  });
});

describe('assessments and scheduled assessment SQLite persistence', () => {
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

  it('persists scheduled assessment per data source and applies coach chat reschedule proposals', async () => {
    dbModule.saveDataSource('demo');
    dbModule.saveScheduledAssessment(
      makeScheduled({ scheduledDate: '2027-02-28', reason: 'Demo block check-in' }),
      'demo'
    );
    dbModule.saveScheduledAssessment(
      makeScheduled({ scheduledDate: '2027-03-14', reason: 'Strava block check-in' }),
      'strava_api'
    );

    assert.equal(dbModule.getScheduledAssessment('demo')?.scheduledDate, '2027-02-28');
    assert.equal(dbModule.getScheduledAssessment('strava_api')?.scheduledDate, '2027-03-14');

    // Stage a chat proposal to reschedule demo's assessment and apply it
    const session = dbModule.createCoachChatSession('Reschedule Assessment');
    const msg = dbModule.appendCoachChatMessage({
      id: 'chat-resched-1',
      sessionId: session.id,
      role: 'assistant',
      content: 'I staged moving your next assessment to 2027-01-17.',
      createdAt: '2026-12-06T12:00:00Z',
      actions: {
        proposal: {
          status: 'pending',
          scheduledAssessment: {
            scheduledDate: '2027-01-17',
            lookbackDays: 56,
            reason: 'Mid-block check-in before half marathon',
            previousScheduledDate: '2027-02-28',
            previousLookbackDays: 84,
            previousReason: 'Demo block check-in',
            changeSummary: 'Date 2027-02-28 → 2027-01-17 · window 12w → 8w',
          },
        },
      },
    });

    const applied = await coachChatModule.applyCoachChatProposal(msg.id);
    assert.equal(applied.scheduledAssessment?.scheduledDate, '2027-01-17');
    assert.equal(applied.scheduledAssessment?.lookbackDays, 56);
    assert.equal(applied.scheduledAssessment?.source, 'coach_chat');
    assert.equal(dbModule.getScheduledAssessment('demo')?.scheduledDate, '2027-01-17');
    // Strava schedule untouched
    assert.equal(dbModule.getScheduledAssessment('strava_api')?.scheduledDate, '2027-03-14');
  });
});

describe('computeCurrentAssessmentPeriod', () => {
  function makeRun(overrides: Partial<StravaRun> & { id: string; startDate: string }): StravaRun {
    return {
      name: 'Easy Run',
      sportType: 'Run',
      distanceMeters: 8000,
      movingTimeSeconds: 2400,
      elapsedTimeSeconds: 2450,
      totalElevationGainMeters: 80,
      averageSpeedMps: 8000 / 2400,
      averageHeartrate: 145,
      source: 'strava_api',
      ...overrides,
    };
  }

  it('computes elapsed days, remaining days, and run stats since the latest assessment', () => {
    const latest = makeAssessment({
      windowStartDate: '2026-09-14',
      windowEndDate: '2026-12-06',
      lookbackDays: 84,
    });
    const scheduled = makeScheduled({
      scheduledDate: '2027-02-28',
      lookbackDays: 84,
    });
    const runs: StravaRun[] = [
      // Prior period — excluded
      makeRun({ id: 'r-old', startDate: '2026-12-06T14:00:00Z', startDateLocal: '2026-12-06T08:00:00' }),
      // Current period — included
      makeRun({
        id: 'r-1',
        startDate: '2026-12-07T14:00:00Z',
        startDateLocal: '2026-12-07T08:00:00',
        distanceMeters: 10000,
        movingTimeSeconds: 3000,
        totalElevationGainMeters: 100,
        averageHeartrate: 140,
      }),
      makeRun({
        id: 'r-2',
        startDate: '2027-01-17T14:00:00Z',
        startDateLocal: '2027-01-17T08:00:00',
        distanceMeters: 14000,
        movingTimeSeconds: 4200,
        totalElevationGainMeters: 150,
        averageHeartrate: 150,
      }),
      // Wrong dataSource — excluded
      makeRun({
        id: 'r-demo',
        startDate: '2026-12-10T14:00:00Z',
        startDateLocal: '2026-12-10T08:00:00',
        source: 'demo',
      }),
      // Future date beyond todayIso — excluded
      makeRun({
        id: 'r-future',
        startDate: '2027-01-18T14:00:00Z',
        startDateLocal: '2027-01-18T08:00:00',
      }),
    ];

    const period = computeCurrentAssessmentPeriod({
      scheduledAssessment: scheduled,
      latestAssessment: latest,
      runs,
      todayIso: '2027-01-17',
      timezone: 'America/Chicago',
      dataSource: 'strava_api',
    });

    assert.equal(period.periodStartDate, '2026-12-07');
    assert.equal(period.scheduledDate, '2027-02-28');
    assert.equal(period.totalDays, 84);
    assert.equal(period.elapsedDays, 42);
    assert.equal(period.daysUntil, 42);
    assert.equal(period.progressPct, 50);
    assert.equal(period.stats.runsCount, 2);
    assert.equal(period.stats.totalDistanceKm, 24);
    assert.equal(period.stats.totalMovingSeconds, 7200);
    assert.equal(period.stats.totalElevationMeters, 250);
    assert.equal(period.stats.avgHeartrate, 145);
    assert.ok(Math.abs(period.stats.avgSpeedMps - 24000 / 7200) < 0.001);
  });

  it('starts at 0% on the day the latest assessment completed and clamps to 100% when overdue', () => {
    const latest = makeAssessment({ windowEndDate: '2026-12-06' });
    const scheduled = makeScheduled({ scheduledDate: '2027-01-17', lookbackDays: 84 });

    const dayZero = computeCurrentAssessmentPeriod({
      scheduledAssessment: scheduled,
      latestAssessment: latest,
      runs: [
        makeRun({
          id: 'r-today',
          startDate: '2026-12-06T14:00:00Z',
          startDateLocal: '2026-12-06T08:00:00',
        }),
      ],
      todayIso: '2026-12-06',
      dataSource: 'strava_api',
    });
    assert.equal(dayZero.totalDays, 42);
    assert.equal(dayZero.elapsedDays, 0);
    assert.equal(dayZero.daysUntil, 42);
    assert.equal(dayZero.progressPct, 0);
    assert.equal(dayZero.stats.runsCount, 0);

    const overdue = computeCurrentAssessmentPeriod({
      scheduledAssessment: scheduled,
      latestAssessment: latest,
      runs: [
        makeRun({
          id: 'r-late',
          startDate: '2027-01-19T14:00:00Z',
          startDateLocal: '2027-01-19T08:00:00',
        }),
      ],
      todayIso: '2027-01-19',
      dataSource: 'strava_api',
    });
    assert.equal(overdue.elapsedDays, 42);
    assert.equal(overdue.daysUntil, -2);
    assert.equal(overdue.progressPct, 100);
    assert.equal(overdue.stats.runsCount, 1);
  });

  it('falls back to scheduled lookbackDays when no prior assessment exists', () => {
    const scheduled = makeScheduled({ scheduledDate: '2027-02-28', lookbackDays: 56 });
    const period = computeCurrentAssessmentPeriod({
      scheduledAssessment: scheduled,
      latestAssessment: null,
      runs: [],
      todayIso: '2027-01-31',
      dataSource: 'strava_api',
    });

    assert.equal(period.periodStartDate, '2027-01-04');
    assert.equal(period.totalDays, 56);
    assert.equal(period.elapsedDays, 28);
    assert.equal(period.daysUntil, 28);
    assert.equal(period.progressPct, 50);
  });
});
