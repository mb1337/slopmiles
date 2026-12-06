import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PlannedWorkout, StravaRun, WeeklyReportRecord } from '../shared/types.js';
import {
  addDaysIso,
  buildTrainingWeeks,
  getDefaultDayDateForWeek,
  getDefaultTrainingWeekId,
  getWeekStartDow,
  getWeekStartForDate,
} from '../shared/trainingWeeks.js';

function makePlanForWeek(weekStartDate: string): PlannedWorkout[] {
  const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  return dayNames.map((dayOfWeek, i) => ({
    id: `w-${weekStartDate}-${i}`,
    dayOfWeek,
    date: addDaysIso(weekStartDate, i),
    title: i === 6 ? 'Long Run' : i === 0 ? 'Rest' : 'Easy Run',
    workoutType: i === 6 ? 'long' : i === 0 ? 'rest' : 'easy',
    targetDistanceKm: i === 0 ? 0 : 8,
    targetDurationMinutes: i === 0 ? 0 : 45,
    targetPaceDescription: '9:00 /mi',
    targetHrZone: 'Zone 2',
    warmup: '5m walk',
    mainSet: 'Steady run',
    cooldown: '5m walk',
    rationale: 'Build base',
    completed: false,
  }));
}

function makeReport(overrides: Partial<WeeklyReportRecord>): WeeklyReportRecord {
  const planStartDate = overrides.planStartDate ?? '2026-12-07';
  const planEndDate = overrides.planEndDate ?? addDaysIso(planStartDate, 6);
  return {
    id: overrides.id ?? `rep-${planStartDate}`,
    createdAt: overrides.createdAt ?? `${planStartDate}T01:00:00Z`,
    weekStartDate: overrides.weekStartDate ?? addDaysIso(planStartDate, -7),
    weekEndDate: overrides.weekEndDate ?? addDaysIso(planStartDate, -1),
    planStartDate,
    planEndDate,
    dataSource: overrides.dataSource ?? 'strava_api',
    generatorMode: 'antigravity_cli',
    modelUsed: 'gemini-4-neon-high',
    triggerType: 'scheduled',
    runsCount: 4,
    totalDistanceKm: 40,
    totalMovingSeconds: 14400,
    totalElevationMeters: 250,
    avgHeartrate: 148,
    runsSnapshot: overrides.runsSnapshot ?? [],
    analysis: {
      headline: `Plan for ${planStartDate}`,
      executiveSummary: 'Good week.',
      readinessScore: 84,
      loadStatus: 'optimal',
      weeklyVolumeAssessment: 'Solid volume.',
      intensityDistribution: '80/20',
      highlights: ['Consistent'],
      watchouts: ['None'],
      recoveryRecommendations: ['Sleep well'],
      nextWeekFocus: 'Aerobic durability',
      nextWeekTargetMinutes: 270,
      nextWeekTargetDistanceKm: 48,
      coachSignoff: 'Keep rolling.',
      plan: makePlanForWeek(planStartDate),
    },
    ...overrides,
  };
}

function makeRun(overrides: Partial<StravaRun>): StravaRun {
  return {
    id: overrides.id ?? 'run-1',
    name: overrides.name ?? 'Morning Run',
    sportType: 'Run',
    startDate: overrides.startDate ?? '2026-12-02T13:00:00Z',
    startDateLocal: overrides.startDateLocal,
    distanceMeters: overrides.distanceMeters ?? 8047,
    movingTimeSeconds: overrides.movingTimeSeconds ?? 2700,
    elapsedTimeSeconds: overrides.elapsedTimeSeconds ?? 2760,
    totalElevationGainMeters: overrides.totalElevationGainMeters ?? 55,
    averageSpeedMps: overrides.averageSpeedMps ?? 8047 / 2700,
    averageHeartrate: overrides.averageHeartrate ?? 145,
    source: overrides.source ?? 'strava_api',
  };
}

describe('trainingWeeks utilities', () => {
  it('aligns training weeks to the day after reviewDayOfWeek', () => {
    // Sunday (0) review -> Monday (1) week start
    assert.equal(getWeekStartDow(0), 1);
    // Saturday 2026-12-05 belongs to week starting Monday 2026-11-30
    assert.equal(getWeekStartForDate('2026-12-05', 1), '2026-11-30');
    // Sunday 2026-12-06 also belongs to week starting Monday 2026-11-30
    assert.equal(getWeekStartForDate('2026-12-06', 1), '2026-11-30');
    // Monday 2026-12-07 starts its own week
    assert.equal(getWeekStartForDate('2026-12-07', 1), '2026-12-07');
  });

  it('builds contiguous weeks covering past runs, current week, and upcoming plan', () => {
    const repNextWeek = makeReport({
      id: 'rep-next',
      weekStartDate: '2026-11-16',
      weekEndDate: '2026-12-04',
      planStartDate: '2026-12-07',
      planEndDate: '2026-12-13',
      createdAt: '2026-12-05T02:00:00Z',
    });

    const runs = [
      makeRun({ id: 'r-this-week', startDate: '2026-12-03T14:00:00Z', movingTimeSeconds: 3000 }),
      makeRun({ id: 'r-last-week', startDate: '2026-11-25T14:00:00Z', movingTimeSeconds: 2400 }),
      makeRun({
        id: 'r-demo-ignored',
        source: 'demo',
        startDate: '2026-12-04T14:00:00Z',
        movingTimeSeconds: 1800,
      }),
    ];

    const weeks = buildTrainingWeeks({
      reports: [repNextWeek],
      runs,
      todayIso: '2026-12-05',
      reviewDayOfWeek: 0,
      timezone: 'America/Chicago',
      dataSource: 'strava_api',
    });

    // Weeks: Dec 7-13, Nov 30-Dec 6, Nov 23-29, Nov 16-22 (newest first)
    assert.deepEqual(
      weeks.map((w) => w.startDate),
      ['2026-12-07', '2026-11-30', '2026-11-23', '2026-11-16']
    );

    const upcoming = weeks[0];
    assert.equal(upcoming.isFutureWeek, true);
    assert.equal(upcoming.planReport?.id, 'rep-next');
    assert.equal(upcoming.reviewReport, null);
    assert.equal(upcoming.reviewRelationship, null);
    assert.equal(upcoming.stats.runsCount, 0);
    assert.equal(upcoming.stats.targetMinutes, 270);

    const thisWeek = weeks[1];
    assert.equal(thisWeek.isCurrentWeek, true);
    assert.equal(thisWeek.planReport, null);
    assert.equal(thisWeek.reviewReport?.id, 'rep-next');
    assert.equal(thisWeek.reviewRelationship, 'week_review');
    assert.equal(thisWeek.stats.runsCount, 1);
    assert.equal(thisWeek.stats.totalMovingSeconds, 3000);
    const thu = thisWeek.days.find((d) => d.date === '2026-12-03');
    assert.equal(thu?.runs.length, 1);
    assert.equal(thu?.runs[0].id, 'r-this-week');

    // Default week prefers upcoming active plan when current week has no plan
    assert.equal(getDefaultTrainingWeekId(weeks, '2026-12-05'), '2026-12-07');

    // For past week, default day picks the latest day with a logged run
    const lastWeek = weeks[2];
    assert.equal(getDefaultDayDateForWeek(lastWeek, '2026-12-05'), '2026-11-25');
  });

  it('shows review only on weeks it reviewed, not on the upcoming plan week', () => {
    const repForNov30Plan = makeReport({
      id: 'rep-plan-nov30',
      weekStartDate: '2026-11-23',
      weekEndDate: '2026-11-29',
      planStartDate: '2026-11-30',
      planEndDate: '2026-12-06',
      createdAt: '2026-11-29T23:00:00Z',
    });

    const repReviewingNov30 = makeReport({
      id: 'rep-review-nov30',
      weekStartDate: '2026-11-30',
      weekEndDate: '2026-12-06',
      planStartDate: '2026-12-07',
      planEndDate: '2026-12-13',
      createdAt: '2026-12-06T23:00:00Z',
    });

    const weeks = buildTrainingWeeks({
      reports: [repForNov30Plan, repReviewingNov30],
      runs: [],
      todayIso: '2026-12-08',
      reviewDayOfWeek: 0,
      timezone: 'America/Chicago',
      dataSource: 'strava_api',
    });

    const nov30Week = weeks.find((w) => w.startDate === '2026-11-30');
    assert.ok(nov30Week);
    assert.equal(nov30Week.planReport?.id, 'rep-plan-nov30');
    assert.equal(nov30Week.reviewReport?.id, 'rep-review-nov30');
    assert.equal(nov30Week.reviewRelationship, 'week_review');

    // Current/upcoming plan week (Dec 7-13) has not been reviewed yet -> reviewReport is null
    assert.equal(getDefaultTrainingWeekId(weeks, '2026-12-08'), '2026-12-07');
    const currentWeek = weeks.find((w) => w.startDate === '2026-12-07')!;
    assert.equal(currentWeek.planReport?.id, 'rep-review-nov30');
    assert.equal(currentWeek.reviewReport, null);
    assert.equal(getDefaultDayDateForWeek(currentWeek, '2026-12-08'), '2026-12-08');
  });

  it('tracks per-day workoutReportId and sums partial-week target minutes accurately', () => {
    // Mid-week plan starting Thursday Dec 3 through Wednesday Dec 9 (4 days in Nov 30 week, 3 days in Dec 7 week)
    const midWeekPlan: PlannedWorkout[] = [
      { ...makePlanForWeek('2026-11-30')[3], id: 'mw-1', date: '2026-12-03', dayOfWeek: 'Thursday', workoutType: 'easy', targetDurationMinutes: 40 },
      { ...makePlanForWeek('2026-11-30')[4], id: 'mw-2', date: '2026-12-04', dayOfWeek: 'Friday', workoutType: 'tempo', targetDurationMinutes: 50 },
      { ...makePlanForWeek('2026-11-30')[5], id: 'mw-3', date: '2026-12-05', dayOfWeek: 'Saturday', workoutType: 'rest', targetDurationMinutes: 0 },
      { ...makePlanForWeek('2026-11-30')[6], id: 'mw-4', date: '2026-12-06', dayOfWeek: 'Sunday', workoutType: 'long', targetDurationMinutes: 90 },
      { ...makePlanForWeek('2026-12-07')[0], id: 'mw-5', date: '2026-12-07', dayOfWeek: 'Monday', workoutType: 'rest', targetDurationMinutes: 0 },
      { ...makePlanForWeek('2026-12-07')[1], id: 'mw-6', date: '2026-12-08', dayOfWeek: 'Tuesday', workoutType: 'easy', targetDurationMinutes: 45 },
      { ...makePlanForWeek('2026-12-07')[2], id: 'mw-7', date: '2026-12-09', dayOfWeek: 'Wednesday', workoutType: 'easy', targetDurationMinutes: 35 },
    ];
    const midWeekReport = makeReport({
      id: 'rep-midweek',
      planStartDate: '2026-12-03',
      planEndDate: '2026-12-09',
      analysis: {
        ...makeReport({}).analysis,
        nextWeekTargetMinutes: 260,
        plan: midWeekPlan,
      },
    });

    const weeks = buildTrainingWeeks({
      reports: [midWeekReport],
      runs: [],
      todayIso: '2026-12-03',
      reviewDayOfWeek: 0,
      timezone: 'America/Chicago',
      dataSource: 'strava_api',
      runsAreAuthoritative: true,
    });

    const nov30Week = weeks.find((w) => w.startDate === '2026-11-30')!;
    const dec7Week = weeks.find((w) => w.startDate === '2026-12-07')!;

    // Partial week targets sum only days actually present in each week (40+50+90=180, 45+35=80)
    assert.equal(nov30Week.stats.targetMinutes, 180);
    assert.equal(dec7Week.stats.targetMinutes, 80);

    // Per-day workoutReportId matches owning report on planned days, null on unplanned days
    assert.equal(nov30Week.days.find((d) => d.date === '2026-12-02')?.workoutReportId, null);
    assert.equal(nov30Week.days.find((d) => d.date === '2026-12-03')?.workoutReportId, 'rep-midweek');
    assert.equal(dec7Week.days.find((d) => d.date === '2026-12-08')?.workoutReportId, 'rep-midweek');

    // Upcoming future week default day skips leading Rest day (Mon Dec 7) and selects Tue Dec 8
    assert.equal(getDefaultDayDateForWeek(dec7Week, '2026-12-03'), '2026-12-08');
  });

  it('does not resurrect deleted runs from report snapshots when runsAreAuthoritative is true', () => {
    const deletedRun = makeRun({ id: 'deleted-on-strava', startDate: '2026-12-02T14:00:00Z' });
    const rep = makeReport({
      id: 'rep-with-deleted',
      weekStartDate: '2026-11-30',
      weekEndDate: '2026-12-06',
      planStartDate: '2026-12-07',
      planEndDate: '2026-12-13',
      runsSnapshot: [deletedRun],
    });

    const weeks = buildTrainingWeeks({
      reports: [rep],
      runs: [],
      todayIso: '2026-12-05',
      reviewDayOfWeek: 0,
      timezone: 'America/Chicago',
      dataSource: 'strava_api',
      runsAreAuthoritative: true,
    });

    const nov30Week = weeks.find((w) => w.startDate === '2026-11-30')!;
    assert.equal(nov30Week.runs.length, 0);
  });
});
