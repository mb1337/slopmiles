import type {
  PlannedWorkout,
  PushNotificationCategory,
  UnitPreference,
  WeeklyReportRecord,
} from '../../shared/types.js';
import { workoutPlaceLabel } from '../../shared/courses.js';
import { dayWorkouts } from '../../shared/doubles.js';
import { formatDistance, formatMinutes } from '../../shared/format.js';
import { addDaysIso } from '../../shared/trainingWeeks.js';
import {
  formatScheduledTime12h,
  hasScheduledWorkoutActivity,
  hasSeparateStrengthAddon,
  isWorkoutSettled,
  parseScheduledTimeMinutes,
  resolveWorkoutScheduledTime,
} from '../../shared/workoutUtils.js';
import {
  getAthleteProfile,
  getDataSource,
  getDefaultWorkoutTimes,
  getPushNotificationConfig,
  listWeeklyReports,
} from '../db.js';

/** When to remind about a workout and what to say. The server sends these, and the iPhone app shows them itself when it has no server. */

export interface PushNotificationPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  category: PushNotificationCategory;
  icon?: string;
  timestamp: number;
}

const formatDistanceLabel = (km: number, units: UnitPreference) => formatDistance(km, units, 1);
const formatDurationMinutes = (totalMinutes: number) => formatMinutes(totalMinutes, false);

function formatLeadTimePhrase(leadMinutes: number, timeLabel: string, isTomorrow: boolean): string {
  if (leadMinutes <= 0) return 'Scheduled now';
  if (leadMinutes === 1440) {
    return timeLabel ? `Tomorrow at ${timeLabel}` : 'In 24 hours';
  }
  if (leadMinutes < 60) {
    return `Starts in ${leadMinutes} min`;
  }
  if (leadMinutes % 60 === 0) {
    const hrs = leadMinutes / 60;
    return isTomorrow && timeLabel
      ? `Tomorrow at ${timeLabel}`
      : `Starts in ${hrs} ${hrs === 1 ? 'hr' : 'hrs'}`;
  }
  const hrs = Math.floor(leadMinutes / 60);
  const mins = leadMinutes % 60;
  return `Starts in ${hrs}h ${mins}m`;
}

export function computeWorkoutReminderTrigger(params: {
  workoutDateIso: string;
  scheduledTime: string;
  leadMinutes: number;
}): { triggerDateIso: string; triggerMinuteOfDay: number } | null {
  const scheduledMinutes = parseScheduledTimeMinutes(params.scheduledTime);
  if (scheduledMinutes === null) return null;
  const safeLead = Math.max(0, Math.min(1440, Math.round(params.leadMinutes)));
  const rawTriggerMinutes = scheduledMinutes - safeLead;
  const dayShift = Math.floor(rawTriggerMinutes / 1440);
  const triggerDateIso = addDaysIso(params.workoutDateIso, dayShift);
  const triggerMinuteOfDay = ((rawTriggerMinutes % 1440) + 1440) % 1440;
  return { triggerDateIso, triggerMinuteOfDay };
}

/** What is planned on a date: nothing, a workout, or two runs. */
export function findPlannedWorkoutsForDate(reports: WeeklyReportRecord[], dateIso: string): PlannedWorkout[] {
  for (const report of reports) {
    const match = report.analysis?.plan?.find((w) => w.date === dateIso);
    if (match) return dayWorkouts(match);
  }
  return [];
}

export function isWorkoutEligibleForReminder(
  workout: PlannedWorkout | null
): workout is PlannedWorkout {
  if (!workout) return false;
  // Skip pure rest days without strength add-on
  if (!hasScheduledWorkoutActivity(workout)) {
    return false;
  }
  // Nothing is left once everything is done or skipped. On rest days with a strength add-on, strength is
  // the only active task.
  return !isWorkoutSettled(workout);
}

export function buildWorkoutReminderNotification(params: {
  workout: PlannedWorkout;
  dateIso: string;
  scheduledTime: string;
  leadMinutes: number;
  todayIso?: string;
  units: UnitPreference;
  now?: Date;
  isSecondRun?: boolean;
}): PushNotificationPayload {
  const { workout, dateIso, scheduledTime, leadMinutes, units } = params;
  const isTomorrow = Boolean(params.todayIso && dateIso > params.todayIso);
  const timeLabel = formatScheduledTime12h(scheduledTime);
  const dayPrefix = isTomorrow ? "Tomorrow's" : "Today's";
  const prefix =
    workout.workoutType === 'race'
      ? isTomorrow
        ? 'Race Tomorrow'
        : 'Race Day'
      : workout.workoutType === 'strength' || workout.workoutType === 'rest'
        ? `${dayPrefix} Strength`
        : `${dayPrefix} Workout`;

  const title = timeLabel ? `${prefix} (${timeLabel}): ${workout.title}` : `${prefix}: ${workout.title}`;

  const parts: string[] = [formatLeadTimePhrase(leadMinutes, timeLabel, isTomorrow)];
  if (workout.targetDurationMinutes > 0) {
    parts.push(formatDurationMinutes(workout.targetDurationMinutes));
  }
  const place = workoutPlaceLabel(workout);
  if (place) parts.push(place);
  if (
    workout.targetDistanceKm > 0 &&
    workout.workoutType !== 'strength' &&
    workout.workoutType !== 'rest'
  ) {
    parts.push(formatDistanceLabel(workout.targetDistanceKm, units));
  }
  if (workout.targetHrZone?.trim() && workout.workoutType !== 'rest') {
    parts.push(workout.targetHrZone.trim());
  } else if (workout.targetPaceDescription?.trim() && workout.workoutType !== 'rest') {
    parts.push(workout.targetPaceDescription.trim());
  }
  if (hasSeparateStrengthAddon(workout)) {
    parts.push('+ Strength');
  } else if (workout.workoutType === 'rest' && workout.strengthAddon?.trim()) {
    parts.push(workout.strengthAddon.trim().slice(0, 90));
  }

  return {
    title,
    body: parts.join(' · '),
    url: `/?date=${encodeURIComponent(dateIso)}`,
    // By its own ID for a second run, so it doesn't replace the day's first.
    tag: `slopmiles-workout-${dateIso}${params.isSecondRun ? `-${workout.id}` : ''}`,
    category: 'workout',
    timestamp: (params.now ?? new Date()).getTime(),
  };
}

export interface UpcomingReminder {
  /** Local date and minute of the day to show it. */
  date: string;
  minuteOfDay: number;
  notification: PushNotificationPayload;
}

/** The reminders of the next days, for a device that schedules them itself. */
export function listUpcomingReminders(todayIso: string, days = 14): UpcomingReminder[] {
  const config = getPushNotificationConfig();
  if (!config.workoutsEnabled) return [];
  const reports = listWeeklyReports(-1, getDataSource());
  const defaultTimes = getDefaultWorkoutTimes();
  const units = getAthleteProfile().units;
  const reminders: UpcomingReminder[] = [];
  for (let offset = 0; offset < days; offset++) {
    const dateIso = addDaysIso(todayIso, offset);
    for (const [index, workout] of findPlannedWorkoutsForDate(reports, dateIso).entries()) {
      if (!isWorkoutEligibleForReminder(workout)) continue;
      const scheduledTime = resolveWorkoutScheduledTime(workout, defaultTimes);
      const leadMinutes = config.workoutLeadMinutes;
      const trigger =
        scheduledTime &&
        computeWorkoutReminderTrigger({ workoutDateIso: dateIso, scheduledTime, leadMinutes });
      if (!scheduledTime || !trigger) continue;
      reminders.push({
        date: trigger.triggerDateIso,
        minuteOfDay: trigger.triggerMinuteOfDay,
        notification: buildWorkoutReminderNotification({
          workout,
          dateIso,
          scheduledTime,
          leadMinutes,
          // It's read when it shows.
          todayIso: trigger.triggerDateIso,
          units,
          isSecondRun: index > 0,
        }),
      });
    }
  }
  return reminders;
}
