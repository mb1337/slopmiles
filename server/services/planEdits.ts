/** Saving the plans the athlete writes by hand. What a change means is in shared/planEditing.ts. */
import { applyPlanDayChanges, type PlanDayChange } from '../../shared/planEditing.js';
import {
  addDaysIso,
  buildTrainingWeeks,
  getWeekStartDow,
  getWeekStartForDate,
} from '../../shared/trainingWeeks.js';
import type { WeeklyReportRecord } from '../../shared/types.js';
import { getLocalDateIso } from '../../shared/workoutUtils.js';
import {
  deleteWeeklyReport,
  getCurrentVdot,
  getDataSource,
  getDefaultWorkoutTimes,
  getScheduleConfig,
  listCourses,
  listWeeklyReports,
  REPORT_LIST_LIMIT,
  saveWeeklyReport,
  withTransaction,
} from '../db.js';
import { syncMatchedRunsToReports } from './runSync.js';

/** A week the athlete planned by hand: a report without a review, so every client can show it. */
export const isHandBuilt = (report: Pick<WeeklyReportRecord, 'generatorMode'>): boolean =>
  report.generatorMode === 'manual';

/**
 * Changes days of the plan, all of them or none. A change goes into the plan the week already has, so
 * a week never has two that hide each other, and the first workout of a week without one starts it.
 */
export function changePlanDays(changes: readonly PlanDayChange[], newId: () => string): void {
  withTransaction(() => {
    const dataSource = getDataSource();
    const { dayOfWeek, timezone } = getScheduleConfig();
    const weekStartDow = getWeekStartDow(dayOfWeek);
    const reports = new Map(
      listWeeklyReports(REPORT_LIST_LIMIT, dataSource).map((report) => [report.id, report])
    );
    // The same weeks that the clients show.
    const weeks = buildTrainingWeeks({
      reports: [...reports.values()],
      runs: [],
      runsAreAuthoritative: true,
      todayIso: getLocalDateIso(new Date(), timezone),
      reviewDayOfWeek: dayOfWeek,
      timezone,
    });
    const days = new Map(weeks.flatMap((week) => week.days.map((day) => [day.date, day] as const)));
    const planOfWeek = new Map(weeks.map((week) => [week.startDate, week.planReport?.id]));

    const result = applyPlanDayChanges(changes, {
      planned: (date) => days.get(date)?.workout ?? null,
      courses: listCourses(),
      defaultTimes: getDefaultWorkoutTimes(),
      newId,
    });

    const changed = new Set<string>();
    for (const [date, workout] of result) {
      // Out of every plan, or an older one would show through.
      for (const [id, report] of reports) {
        if (!report.analysis.plan.some((planned) => planned.date === date)) continue;
        const { nextWeekTargetMinutes: _m, nextWeekTargetDistanceKm: _km, ...analysis } = report.analysis;
        reports.set(id, {
          ...report,
          // The coach's totals no longer hold; without them the clients add up the days.
          analysis: { ...analysis, plan: analysis.plan.filter((planned) => planned.date !== date) },
        });
        changed.add(id);
      }
      if (!workout) continue;
      const weekStart = getWeekStartForDate(date, weekStartDow);
      const planId = days.get(date)?.workoutReportId ?? planOfWeek.get(weekStart);
      let report = planId ? reports.get(planId) : undefined;
      if (!report) {
        report = newHandBuiltWeek(newId(), weekStart, dataSource);
        planOfWeek.set(weekStart, report.id);
      }
      const { nextWeekTargetMinutes: _m, nextWeekTargetDistanceKm: _km, ...analysis } = report.analysis;
      reports.set(report.id, {
        ...report,
        planStartDate: date < report.planStartDate ? date : report.planStartDate,
        planEndDate: date > report.planEndDate ? date : report.planEndDate,
        analysis: {
          ...analysis,
          plan: [...analysis.plan, workout].sort((a, b) => a.date.localeCompare(b.date)),
        },
      });
      changed.add(report.id);
    }

    for (const id of changed) {
      const report = reports.get(id);
      if (!report) continue;
      if (isHandBuilt(report) && report.analysis.plan.length === 0) deleteWeeklyReport(id);
      else saveWeeklyReport(report);
    }
    // Today's run may already be there.
    syncMatchedRunsToReports({ dataSource, timezone });
  });
}

function newHandBuiltWeek(
  id: string,
  weekStart: string,
  dataSource: WeeklyReportRecord['dataSource']
): WeeklyReportRecord {
  return {
    id,
    createdAt: new Date().toISOString(),
    weekStartDate: addDaysIso(weekStart, -7),
    weekEndDate: addDaysIso(weekStart, -1),
    planStartDate: weekStart,
    planEndDate: addDaysIso(weekStart, 6),
    dataSource,
    generatorMode: 'manual',
    modelUsed: '',
    triggerType: 'manual',
    runsCount: 0,
    totalDistanceKm: 0,
    totalMovingSeconds: 0,
    totalElevationMeters: 0,
    avgHeartrate: null,
    runsSnapshot: [],
    analysis: { reviewMarkdown: '', plan: [] },
    planVdot: getCurrentVdot(),
  };
}
