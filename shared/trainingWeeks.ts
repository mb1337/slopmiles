import { allWorkouts, dayWorkouts } from './doubles.js';
import { sharesHistory } from './dataSources.js';
import type {
  AdHocStrength,
  DataSourceMode,
  PlannedWorkout,
  RaceEvent,
  SyncedRun,
  WeeklyReportRecord,
} from './types.js';
import {
  computeRunStats,
  getRunLocalDateIso,
  isCompletableWorkout,
  isRunWorkoutType,
  isPartSkipped,
  isWorkoutCompleted,
  withRestDayCompletion,
} from './workoutUtils.js';

const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export interface TrainingDay {
  date: string; // YYYY-MM-DD
  dayOfWeek: string; // Monday..Sunday
  isToday: boolean;
  isPast: boolean;
  isFuture: boolean;
  workout: PlannedWorkout | null;
  workoutReportId: string | null;
  runs: SyncedRun[];
  races: RaceEvent[];
  /** Strength done that day that is on no plan. */
  adHocStrength: AdHocStrength[];
  loggedMovingSeconds: number;
  loggedDistanceMeters: number;
}

export interface TrainingWeekStats {
  runsCount: number;
  totalDistanceKm: number;
  totalMovingSeconds: number;
  totalElevationMeters: number;
  avgHeartrate: number | null;
  avgSpeedMps: number;
  targetMinutes: number;
  /**
   * Moving time logged inside the plan's span for this week (first → last planned day).
   * Equals totalMovingSeconds when the plan covers the whole week; smaller for a plan
   * that starts or ends mid-week, so progress compares against a like-for-like target.
   */
  planWindowMovingSeconds: number;
}

export interface TrainingWeek {
  id: string; // startDate (YYYY-MM-DD)
  startDate: string;
  endDate: string;
  isCurrentWeek: boolean;
  isPastWeek: boolean;
  isFutureWeek: boolean;
  days: TrainingDay[];
  runs: SyncedRun[];
  planReport: WeeklyReportRecord | null;
  reviewReport: WeeklyReportRecord | null;
  reviewRelationship: 'week_review' | null;
  stats: TrainingWeekStats;
}

export const DEFAULT_MIN_PARTIAL_FIRST_WEEK_DAYS = 3;

export function hasWeeklyReview(report: WeeklyReportRecord | null | undefined): boolean {
  return Boolean(report?.analysis?.reviewMarkdown?.trim());
}

/**
 * Computes the calendar dates for an athlete's very first training plan.
 * If enough days remain in the current training week (default >= 3 days, inclusive of today),
 * returns the remaining days of the current week (a partial week if < 7 days, or full week if today is week start).
 * Otherwise, starts cleanly on the next full 7-day training week.
 */
export function getFirstPlanDates(
  reviewDayOfWeek: number,
  todayIso: string,
  minPartialDays = DEFAULT_MIN_PARTIAL_FIRST_WEEK_DAYS
): {
  dates: Array<{ dayOfWeek: string; date: string }>;
  isPartialWeek: boolean;
  weekStartDate: string;
  weekEndDate: string;
} {
  const weekStartDow = getWeekStartDow(reviewDayOfWeek);
  const currentWeekStart = getWeekStartForDate(todayIso, weekStartDow);
  const currentWeekEnd = addDaysIso(currentWeekStart, 6);
  const remainingDays = diffDaysIso(currentWeekEnd, todayIso) + 1;
  const clampedMin = Math.max(1, Math.min(7, Math.floor(minPartialDays)));

  if (remainingDays >= clampedMin) {
    const dates: Array<{ dayOfWeek: string; date: string }> = [];
    for (let i = 0; i < remainingDays; i++) {
      const date = addDaysIso(todayIso, i);
      dates.push({ dayOfWeek: getDayOfWeekName(date), date });
    }
    return {
      dates,
      isPartialWeek: remainingDays < 7,
      weekStartDate: currentWeekStart,
      weekEndDate: currentWeekEnd,
    };
  }

  const nextWeekStart = addDaysIso(currentWeekEnd, 1);
  const nextWeekEnd = addDaysIso(nextWeekStart, 6);
  const dates: Array<{ dayOfWeek: string; date: string }> = [];
  for (let i = 0; i < 7; i++) {
    const date = addDaysIso(nextWeekStart, i);
    dates.push({ dayOfWeek: getDayOfWeekName(date), date });
  }
  return {
    dates,
    isPartialWeek: false,
    weekStartDate: nextWeekStart,
    weekEndDate: nextWeekEnd,
  };
}

export function addDaysIso(dateIso: string, deltaDays: number): string {
  const dt = new Date(`${dateIso}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export function diffDaysIso(laterIso: string, earlierIso: string): number {
  const a = new Date(`${laterIso}T12:00:00Z`).getTime();
  const b = new Date(`${earlierIso}T12:00:00Z`).getTime();
  return Math.round((a - b) / 86400_000);
}

export function getDayOfWeekName(dateIso: string): string {
  const dt = new Date(`${dateIso}T12:00:00Z`);
  return DAY_NAMES[dt.getUTCDay()] ?? 'Monday';
}

/**
 * Given a review day of week (0 = Sunday .. 6 = Saturday), the training week starts
 * the day after the review (e.g. Sunday review -> Monday start).
 */
export function getWeekStartDow(reviewDayOfWeek: number): number {
  const normalized = ((Math.floor(reviewDayOfWeek) % 7) + 7) % 7;
  return (normalized + 1) % 7;
}

export function getWeekStartForDate(dateIso: string, weekStartDow: number): string {
  const dt = new Date(`${dateIso}T12:00:00Z`);
  const dow = dt.getUTCDay();
  const offset = (dow - weekStartDow + 7) % 7;
  dt.setUTCDate(dt.getUTCDate() - offset);
  return dt.toISOString().slice(0, 10);
}

export function getPlanTargetMinutes(report: WeeklyReportRecord | null): number {
  if (!report) return 0;
  if (
    typeof report.analysis.nextWeekTargetMinutes === 'number' &&
    report.analysis.nextWeekTargetMinutes > 0
  ) {
    return report.analysis.nextWeekTargetMinutes;
  }
  return allWorkouts(report.analysis.plan)
    .filter((w) => isRunWorkoutType(w.workoutType))
    .reduce((acc, w) => acc + (w.targetDurationMinutes || 0), 0);
}

export function mergeRunsById(primary: SyncedRun[], secondary: SyncedRun[]): SyncedRun[] {
  const byId = new Map<string, SyncedRun>();
  for (const run of primary) {
    byId.set(run.id, run);
  }
  for (const run of secondary) {
    if (!byId.has(run.id)) {
      byId.set(run.id, run);
    }
  }
  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.startDate).getTime() - new Date(a.startDate).getTime()
  );
}

export interface BuildTrainingWeeksOptions {
  reports: WeeklyReportRecord[];
  runs: SyncedRun[];
  races?: RaceEvent[];
  adHocStrength?: AdHocStrength[];
  todayIso: string;
  reviewDayOfWeek: number;
  timezone?: string;
  dataSource?: DataSourceMode;
  /**
   * When true, `runs` comes from the reconciled `synced_runs` table and is treated as authoritative
   * (preventing deleted runs from being resurrected out of historical `report.runsSnapshot`).
   */
  runsAreAuthoritative?: boolean;
  /** Keep one upcoming week visible to plan ahead before anything is on it. */
  showsNextWeek?: boolean;
}

export function buildTrainingWeeks(options: BuildTrainingWeeksOptions): TrainingWeek[] {
  const {
    todayIso,
    reviewDayOfWeek,
    timezone,
    dataSource,
    runsAreAuthoritative = false,
    showsNextWeek = false,
  } = options;
  const weekStartDow = getWeekStartDow(reviewDayOfWeek);

  const filteredReports = dataSource
    ? options.reports.filter((r) => sharesHistory(r.dataSource, dataSource))
    : options.reports;

  // Sort newest first by createdAt
  const sortedReports = filteredReports.toSorted(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );

  const explicitRuns = dataSource
    ? options.runs.filter((r) => r.source === dataSource)
    : options.runs;

  let sourceRuns: SyncedRun[];
  if (runsAreAuthoritative) {
    sourceRuns = mergeRunsById(explicitRuns, []);
  } else {
    const snapshotRuns: SyncedRun[] = [];
    for (const rep of sortedReports) {
      for (const run of rep.runsSnapshot ?? []) {
        snapshotRuns.push(run);
      }
    }
    sourceRuns = mergeRunsById(explicitRuns, snapshotRuns);
  }

  // Index runs by local calendar date
  const runsByDate = new Map<string, SyncedRun[]>();
  let earliestDate = todayIso;
  let latestDate = todayIso;

  const trackDate = (iso?: string) => {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
    if (iso < earliestDate) earliestDate = iso;
    if (iso > latestDate) latestDate = iso;
  };

  for (const run of sourceRuns) {
    const localDate =
      getRunLocalDateIso(run.startDate, timezone, run.startDateLocal) ||
      run.startDate.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate)) continue;
    trackDate(localDate);
    const list = runsByDate.get(localDate);
    if (list) {
      list.push(run);
    } else {
      runsByDate.set(localDate, [run]);
    }
  }

  for (const rep of sortedReports) {
    trackDate(rep.planStartDate);
    trackDate(rep.planEndDate);
    if (hasWeeklyReview(rep) && diffDaysIso(rep.weekEndDate, rep.weekStartDate) <= 13) {
      trackDate(rep.weekStartDate);
      trackDate(rep.weekEndDate);
    }
  }

  // Index races by date
  const racesByDate = new Map<string, RaceEvent[]>();
  for (const race of options.races ?? []) {
    const list = racesByDate.get(race.date);
    if (list) {
      list.push(race);
    } else {
      racesByDate.set(race.date, [race]);
    }
  }

  const strengthByDate = Map.groupBy(options.adHocStrength ?? [], ({ date }) => date);
  for (const date of strengthByDate.keys()) trackDate(date);

  // Index workouts by date (newest report wins for a given date)
  const workoutByDate = new Map<string, { workout: PlannedWorkout; report: WeeklyReportRecord }>();
  for (const rep of sortedReports) {
    for (const workout of rep.analysis.plan ?? []) {
      if (!workoutByDate.has(workout.date)) {
        workoutByDate.set(workout.date, { workout, report: rep });
      }
    }
  }

  // Once the next week has a plan, the one after it can be planned.
  if (showsNextWeek) {
    const latestPlanStart = sortedReports.reduce(
      (max, r) => (r.planStartDate > max ? r.planStartDate : max),
      todayIso
    );
    trackDate(addDaysIso(latestPlanStart, 7));
  }

  const firstWeekStart = getWeekStartForDate(earliestDate, weekStartDow);
  const lastWeekStart = getWeekStartForDate(latestDate, weekStartDow);

  const pickPlanReport = (
    candidates: WeeklyReportRecord[],
    startDate: string,
    endDate: string
  ): WeeklyReportRecord | null => {
    const exact = candidates.find((r) => r.planStartDate === startDate);
    if (exact) return exact;
    let best: WeeklyReportRecord | null = null;
    let bestOverlap = 0;
    for (const rep of candidates) {
      const overlap = (rep.analysis.plan ?? []).filter(
        (w) => w.date >= startDate && w.date <= endDate
      ).length;
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = rep;
      }
    }
    return best;
  };
  const coachReports = sortedReports.filter((r) => r.generatorMode !== 'manual');

  const weeks: TrainingWeek[] = [];
  // Build newest week first
  let cursor = lastWeekStart;
  let guard = 0;
  while (cursor >= firstWeekStart && guard < 260) {
    guard++;
    const startDate = cursor;
    const endDate = addDaysIso(startDate, 6);

    // Prefer a coach-generated report over a trimmed hand-built stub for the same week.
    const planReport =
      pickPlanReport(coachReports, startDate, endDate) ??
      pickPlanReport(sortedReports, startDate, endDate);

    // Build 7 consecutive calendar days
    const days: TrainingDay[] = [];
    const weekRuns: SyncedRun[] = [];
    let daysFromPrimaryPlanReport = 0;
    let totalPlannedDaysInWeek = 0;
    for (let i = 0; i < 7; i++) {
      const date = addDaysIso(startDate, i);
      const dayRuns = runsByDate.get(date) ?? [];
      weekRuns.push(...dayRuns);
      const primaryWorkout = planReport?.analysis.plan.find((w) => w.date === date) ?? null;
      const fallbackEntry = primaryWorkout ? null : (workoutByDate.get(date) ?? null);
      const planWorkout = primaryWorkout ?? fallbackEntry?.workout ?? null;
      const workoutReportId = primaryWorkout
        ? (planReport?.id ?? null)
        : (fallbackEntry?.report.id ?? null);

      if (planWorkout) {
        totalPlannedDaysInWeek++;
        if (primaryWorkout) daysFromPrimaryPlanReport++;
      }

      const loggedMovingSeconds = dayRuns.reduce((sum, r) => sum + r.movingTimeSeconds, 0);
      const loggedDistanceMeters = dayRuns.reduce((sum, r) => sum + r.distanceMeters, 0);

      days.push({
        date,
        dayOfWeek: getDayOfWeekName(date),
        isToday: date === todayIso,
        isPast: date < todayIso,
        isFuture: date > todayIso,
        workout: planWorkout && withRestDayCompletion(planWorkout, todayIso),
        workoutReportId,
        runs: dayRuns,
        races: racesByDate.get(date) ?? [],
        adHocStrength: (strengthByDate.get(date) ?? []).toSorted((a, b) => a.startDate.localeCompare(b.startDate)),
        loggedMovingSeconds,
        loggedDistanceMeters,
      });
    }

    weekRuns.sort((a, b) => new Date(b.startDate).getTime() - new Date(a.startDate).getTime());

    // Weekly reviews only apply to weeks that actually had a plan, and come from a
    // subsequent report with non-empty reviewMarkdown covering this week.
    const postWeekReview = planReport
      ? (sortedReports.find(
          (r) =>
            r.id !== planReport.id &&
            hasWeeklyReview(r) &&
            r.weekEndDate >= startDate &&
            r.weekEndDate <= endDate
        ) ?? null)
      : null;

    const reviewReport: WeeklyReportRecord | null = postWeekReview;
    const reviewRelationship: TrainingWeek['reviewRelationship'] = postWeekReview
      ? 'week_review'
      : null;

    const {
      totalDistanceKm,
      totalMovingSeconds,
      totalElevationMeters,
      avgHeartrate,
      avgSpeedMps,
    } = computeRunStats(weekRuns);

    // Only use the report's full nextWeekTargetMinutes when the report's entire plan fits in this week;
    // for partial boundary weeks, sum only the run workout targets actually present in this week.
    const fullPlanFitsWeek =
      Boolean(planReport) &&
      daysFromPrimaryPlanReport === (planReport?.analysis.plan.length ?? 0) &&
      totalPlannedDaysInWeek === daysFromPrimaryPlanReport;
    const targetMinutes = fullPlanFitsWeek
      ? getPlanTargetMinutes(planReport)
      : days.reduce(
          (acc, d) =>
            dayWorkouts(d.workout).reduce(
              (sum, w) => (isRunWorkoutType(w.workoutType) ? sum + (w.targetDurationMinutes || 0) : sum),
              acc
            ),
          0
        );

    const plannedDates = days.filter((d) => d.workout).map((d) => d.date);
    const planWindowMovingSeconds =
      plannedDates.length === 0
        ? totalMovingSeconds
        : days
            .filter(
              (d) => d.date >= plannedDates[0] && d.date <= plannedDates[plannedDates.length - 1]
            )
            .reduce((acc, d) => acc + d.loggedMovingSeconds, 0);

    weeks.push({
      id: startDate,
      startDate,
      endDate,
      isCurrentWeek: startDate <= todayIso && endDate >= todayIso,
      isPastWeek: endDate < todayIso,
      isFutureWeek: startDate > todayIso,
      days,
      runs: weekRuns,
      planReport,
      reviewReport,
      reviewRelationship,
      stats: {
        runsCount: weekRuns.length,
        totalDistanceKm,
        totalMovingSeconds,
        totalElevationMeters,
        avgHeartrate,
        avgSpeedMps,
        targetMinutes,
        planWindowMovingSeconds,
      },
    });

    cursor = addDaysIso(cursor, -7);
  }

  return weeks;
}

/**
 * Every planned workout of the current week is done and nothing has reviewed the week yet, so
 * Training offers to run the review and plan next week now instead of waiting for the schedule.
 * The review it starts attaches to this week, which turns the offer off again.
 */
export function isWeekReadyForEarlyReview(week: TrainingWeek): boolean {
  if (!week.isCurrentWeek || !week.planReport || week.reviewReport) return false;
  const workouts = week.days.flatMap((d) => dayWorkouts(d.workout)).filter(isCompletableWorkout);
  return workouts.length > 0 && workouts.every((w) => isWorkoutCompleted(w) || isPartSkipped(w, 'main'));
}

export function getDefaultTrainingWeekId(weeks: TrainingWeek[], todayIso: string): string | null {
  if (weeks.length === 0) return null;
  const current = weeks.find((w) => w.isCurrentWeek);
  if (current?.planReport) return current.id;

  // If an upcoming plan week already exists (e.g. generated on Saturday/Sunday for Monday),
  // prefer that active upcoming plan week so the athlete immediately sees their next plan. One made
  // by hand is just planning ahead.
  const upcomingWithPlan = [...weeks]
    .filter((w) => w.startDate > todayIso && w.planReport && w.planReport.generatorMode !== 'manual')
    .sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
  if (upcomingWithPlan) return upcomingWithPlan.id;

  if (current) return current.id;
  return weeks[0].id;
}

export function getDefaultDayDateForWeek(week: TrainingWeek, todayIso: string): string {
  const todayDay = week.days.find((d) => d.date === todayIso);
  if (todayDay) return todayDay.date;

  if (week.isFutureWeek && week.planReport) {
    const nextActiveIncomplete = week.days.find(
      (d) =>
        dayWorkouts(d.workout).some(
          (w) => !w.completed && !isPartSkipped(w, 'main') && w.workoutType !== 'rest'
        )
    );
    if (nextActiveIncomplete) return nextActiveIncomplete.date;
    const nextIncomplete = week.days.find((d) => d.workout && !d.workout.completed);
    return nextIncomplete?.date ?? week.days[0].date;
  }

  // For past weeks, highlight the latest day with a logged run so the drill-down shows rich data right away
  for (let i = week.days.length - 1; i >= 0; i--) {
    if (week.days[i].runs.length > 0) {
      return week.days[i].date;
    }
  }
  const firstPlanned = week.days.find((d) => d.workout && d.workout.workoutType !== 'rest');
  return firstPlanned?.date ?? week.days[0].date;
}
