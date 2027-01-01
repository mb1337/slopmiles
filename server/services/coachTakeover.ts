/** What happens to the weeks the athlete planned by hand once the coach plans. */
import { allWorkouts } from '../../shared/doubles.js';
import { isDeepStrictEqual } from 'node:util';
import { isHandBuilt } from '../../shared/planEditing.js';
import { withoutZoneRanges } from '../../shared/targetZones.js';
import type { PlannedWorkout, WeeklyReportRecord } from '../../shared/types.js';
import { isPlanDone, plannedWorkoutTemplate, strengthAddonTemplate } from '../../shared/workoutFiles.js';
import { MAX_SAVED_WORKOUTS } from '../../shared/workoutTemplates.js';
import { getLocalDateIso, isRunWorkoutType } from '../../shared/workoutUtils.js';
import {
  deleteWeeklyReport,
  getDataSource,
  getScheduleConfig,
  listSavedWorkouts,
  listWeeklyReports,
  saveSavedWorkout,
  saveWeeklyReport,
  withTransaction,
} from '../db.js';

/**
 * Saves a plan that the coach wrote. It replaces what the athlete had planned by hand on its days,
 * which would hide it otherwise. A workout they already did stays, in the coach's plan.
 */
export function saveCoachPlan(report: WeeklyReportRecord): WeeklyReportRecord {
  return withTransaction(() => {
    const isCovered = (date: string) => date >= report.planStartDate && date <= report.planEndDate;
    const done = new Map<string, PlannedWorkout>();
    for (const week of listWeeklyReports(-1, report.dataSource)) {
      if (!isHandBuilt(week) || !week.analysis.plan.some(({ date }) => isCovered(date))) continue;
      for (const workout of week.analysis.plan) {
        if (isCovered(workout.date) && isPlanDone({ workout }) && !done.has(workout.date)) {
          done.set(workout.date, workout);
        }
      }
      const plan = week.analysis.plan
        .filter(({ date }) => !isCovered(date))
        .sort((a, b) => a.date.localeCompare(b.date));
      if (plan.length === 0) deleteWeeklyReport(week.id);
      else
        saveWeeklyReport({
          ...week,
          planStartDate: plan[0].date,
          planEndDate: plan[plan.length - 1].date,
          analysis: { ...week.analysis, plan },
        });
    }
    const mergedPlan =
      done.size === 0
        ? report.analysis.plan
        : [
            ...report.analysis.plan.map((workout) => done.get(workout.date) ?? workout),
            ...[...done.entries()]
              .filter(([date]) => !report.analysis.plan.some((workout) => workout.date === date))
              .map(([, workout]) => workout),
          ].sort((a, b) => a.date.localeCompare(b.date));
    const mergedRunMinutes = allWorkouts(mergedPlan).reduce(
      (sum, workout) => (isRunWorkoutType(workout.workoutType) ? sum + (workout.targetDurationMinutes || 0) : sum),
      0
    );
    const saved: WeeklyReportRecord =
      done.size === 0
        ? report
        : {
            ...report,
            planStartDate: mergedPlan[0]?.date ?? report.planStartDate,
            planEndDate: mergedPlan[mergedPlan.length - 1]?.date ?? report.planEndDate,
            analysis: {
              ...report.analysis,
              ...(report.analysis.nextWeekTargetMinutes !== undefined
                ? { nextWeekTargetMinutes: mergedRunMinutes }
                : {}),
              plan: mergedPlan,
            },
          };
    saveWeeklyReport(saved);
    return saved;
  });
}

/**
 * Saves the workouts the athlete planned by hand from today on to their library, before the coach
 * replaces them. Ones that the library has already are left out.
 */
export function saveHandBuiltWorkouts(newId: () => string): void {
  const todayIso = getLocalDateIso(new Date(), getScheduleConfig().timezone);
  const library = listSavedWorkouts();
  const known = library.map(({ workout }) => workout);
  const nowIso = new Date().toISOString();
  const planned = listWeeklyReports(-1, getDataSource())
    .filter(isHandBuilt)
    .flatMap((week) => week.analysis.plan)
    .filter((workout) => workout.date >= todayIso)
    .sort((a, b) => a.date.localeCompare(b.date));
  for (const workout of planned) {
    for (const planned of [plannedWorkoutTemplate(workout), strengthAddonTemplate(workout)]) {
      if (!planned || known.length >= MAX_SAVED_WORKOUTS) continue;
      const template = withoutZoneRanges(planned);
      if (known.some((saved) => isDeepStrictEqual(saved, template))) continue;
      known.push(template);
      saveSavedWorkout({ id: newId(), workout: template, createdAt: nowIso, updatedAt: nowIso });
    }
  }
}
