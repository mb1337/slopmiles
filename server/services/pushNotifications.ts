import type {
  AssessmentRecord,
  DataSourceMode,
  MacrocycleRoadmap,
  PlannedWorkout,
  PushNotificationCategory,
  PushTestResult,
  UnitPreference,
  WeeklyReportRecord,
} from '../../shared/types.js';
import { chatNotificationTag } from '../../shared/chatSessions.js';
import { workoutPlaceLabel } from '../../shared/courses.js';
import { formatDistance, formatMinutes } from '../../shared/format.js';
import { getPwaIconPaths } from '../../shared/pwaIcons.js';
import { addDaysIso, diffDaysIso } from '../../shared/trainingWeeks.js';
import {
  formatScheduledTime12h,
  getLocalDateAndMinuteOfDay,
  hasScheduledWorkoutActivity,
  hasSeparateStrengthAddon,
  isWorkoutFullyComplete,
  parseScheduledTimeMinutes,
  resolveWorkoutScheduledTime,
} from '../../shared/workoutUtils.js';
import { parseUserAgent } from './auth.js';
import {
  deleteApnsDeviceById,
  deletePushSubscriptionById,
  getAthleteProfile,
  getCoachChatMessageById,
  getCoachChatSessionById,
  getDataSource,
  getDefaultWorkoutTimes,
  getPushNotificationConfig,
  getScheduleConfig,
  getThemeColor,
  hasPushTargets,
  hasSentWorkoutPush,
  listApnsDevices,
  listPushSubscriptions,
  listWeeklyReports,
  markSentWorkoutPush,
  recordApnsDeliveryResult,
  recordPushDeliveryResult,
  stripMarkdownForPreview,
  updateApnsDeviceEnvironment,
  type StoredApnsDevice,
  type StoredPushSubscription,
} from '../db.js';
import { sendApnsNotification, type ApnsTransport } from './apns.js';
import { sendWebPushMessage, type FetchLike } from './webPush.js';

export interface PushNotificationPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  category: PushNotificationCategory;
  icon?: string;
  timestamp: number;
}

const REMINDER_GRACE_WINDOW_MINUTES = 15;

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

function formatShortIsoRange(startIso: string, endIso: string): string {
  try {
    const fmt = (iso: string) =>
      new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      });
    return `${fmt(startIso)}–${fmt(endIso)}`;
  } catch {
    return `${startIso}–${endIso}`;
  }
}

export { getLocalDateAndMinuteOfDay };

function computeWorkoutReminderTrigger(params: {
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

function isWithinReminderTriggerWindow(params: {
  nowDateIso: string;
  nowMinuteOfDay: number;
  triggerDateIso: string;
  triggerMinuteOfDay: number;
  graceMinutes?: number;
}): boolean {
  const grace = params.graceMinutes ?? REMINDER_GRACE_WINDOW_MINUTES;
  const deltaMinutes =
    diffDaysIso(params.nowDateIso, params.triggerDateIso) * 1440 +
    (params.nowMinuteOfDay - params.triggerMinuteOfDay);
  return deltaMinutes >= 0 && deltaMinutes <= grace;
}

export function describePushDeviceLabel(
  userAgent?: string | null,
  isStandalone?: boolean
): string {
  const { os, browser } = parseUserAgent(userAgent);
  const device = os || 'Device';
  return isStandalone ? `${device} · ${browser} PWA` : `${device} · ${browser}`;
}

function findPlannedWorkoutForDate(
  reports: WeeklyReportRecord[],
  dateIso: string
): PlannedWorkout | null {
  for (const report of reports) {
    const match = report.analysis?.plan?.find((w) => w.date === dateIso);
    if (match) return match;
  }
  return null;
}

export function isWorkoutEligibleForReminder(
  workout: PlannedWorkout | null
): workout is PlannedWorkout {
  if (!workout) return false;
  // Skip pure rest days without strength add-on
  if (!hasScheduledWorkoutActivity(workout)) {
    return false;
  }
  // On rest days with a strength add-on, strength is the only active task
  // (rest completion itself only flips after midnight).
  if (workout.workoutType === 'rest') {
    return !workout.strengthCompleted;
  }
  // Skip workouts that are already fully completed (run + optional strength)
  if (isWorkoutFullyComplete(workout)) {
    return false;
  }
  return true;
}

export function buildWorkoutReminderNotification(params: {
  workout: PlannedWorkout;
  dateIso: string;
  scheduledTime: string;
  leadMinutes: number;
  todayIso?: string;
  units: UnitPreference;
  now?: Date;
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
    tag: `slopmiles-workout-${dateIso}`,
    category: 'workout',
    timestamp: (params.now ?? new Date()).getTime(),
  };
}

export function buildWeeklyReviewNotification(params: {
  report: WeeklyReportRecord;
  units: UnitPreference;
  amended?: boolean;
  summary?: string;
  now?: Date;
}): PushNotificationPayload {
  const { report, units, amended, summary } = params;
  const hasReview = Boolean(report.analysis.reviewMarkdown?.trim());

  if (amended) {
    return {
      title: 'Weekly Review Updated',
      body:
        summary?.trim() ||
        'Your weekly coaching review and training plan were updated with your latest runs.',
      url: hasReview ? '/reviews' : '/',
      tag: `slopmiles-review-${report.id}`,
      category: 'weekly_review',
      timestamp: (params.now ?? new Date()).getTime(),
    };
  }

  const planRange = formatShortIsoRange(report.planStartDate, report.planEndDate);
  const runsLabel = `${report.runsCount} ${report.runsCount === 1 ? 'run' : 'runs'}`;
  const distLabel = formatDistanceLabel(report.totalDistanceKm, units);

  const title = hasReview ? 'Weekly Review Ready' : 'New Weekly Plan Ready';
  const pendingQuestions = hasReview
    ? (report.analysis.followUpQuestions ?? []).filter((q) => !q.answer?.trim()).length
    : 0;
  const body = hasReview
    ? `${runsLabel} (${distLabel}) reviewed. Your ${planRange} plan is ready.${
        pendingQuestions > 0
          ? ` Your coach has ${pendingQuestions === 1 ? 'a question' : `${pendingQuestions} questions`} for you.`
          : ''
      }`
    : `Your ${planRange} training plan is ready. Tap to view your schedule.`;

  return {
    title,
    body,
    url: hasReview ? '/reviews' : '/',
    tag: `slopmiles-review-${report.id}`,
    category: 'weekly_review',
    timestamp: (params.now ?? new Date()).getTime(),
  };
}

export function buildAssessmentNotification(params: {
  assessment: AssessmentRecord;
  roadmap?: MacrocycleRoadmap;
  units: UnitPreference;
  includesFirstPlan?: boolean;
  now?: Date;
}): PushNotificationPayload {
  const { assessment, roadmap, units, includesFirstPlan } = params;
  const isInitial = assessment.triggerType === 'initial';
  const weeks = Math.max(1, Math.round(assessment.lookbackDays / 7));
  const runsLabel = `${assessment.runsCount} ${assessment.runsCount === 1 ? 'run' : 'runs'}`;
  const distLabel = formatDistanceLabel(assessment.totalDistanceKm, units);

  const title = isInitial ? 'Initial Assessment Ready' : 'Training Assessment Ready';
  const extras: string[] = [];
  if (roadmap?.title) {
    extras.push(`"${roadmap.title}" roadmap`);
  }
  if (includesFirstPlan) {
    extras.push('first weekly plan');
  }
  const suffix = extras.length > 0 ? ` · ${extras.join(' & ')} ready.` : ' is ready to view.';

  return {
    title,
    body: `${weeks}w review (${runsLabel}, ${distLabel})${suffix}`,
    url: `/roadmap?assessment=${encodeURIComponent(assessment.id)}`,
    tag: `slopmiles-assessment-${assessment.id}`,
    category: 'assessment',
    timestamp: (params.now ?? new Date()).getTime(),
  };
}

/** Which devices a push goes to: every device, or the one with this endpoint or id. */
export interface PushTarget {
  endpoint?: string;
  id?: string;
}

export async function broadcastPushNotification(
  payload: PushNotificationPayload,
  options?: {
    /** @deprecated Use `target: { endpoint }`. */
    targetEndpoint?: string;
    target?: PushTarget;
    ttlSeconds?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    topic?: string;
    fetchImpl?: FetchLike;
    apnsTransport?: ApnsTransport;
  }
): Promise<PushTestResult> {
  const target: PushTarget | undefined =
    options?.target ?? (options?.targetEndpoint ? { endpoint: options.targetEndpoint } : undefined);
  const matches = (id: string, endpoint: string) =>
    !target || (target.id ? target.id === id : target.endpoint === endpoint);

  const webTargets: StoredPushSubscription[] = listPushSubscriptions().filter((s) =>
    matches(s.id, s.endpoint)
  );
  const apnsTargets: StoredApnsDevice[] = listApnsDevices().filter((d) =>
    matches(d.id, `apns:${d.id}`)
  );

  if (webTargets.length === 0 && apnsTargets.length === 0) {
    return {
      ok: false,
      sent: 0,
      failed: 0,
      removed: 0,
      error: target
        ? 'This device is not currently subscribed to push notifications.'
        : 'No devices are subscribed to push notifications.',
    };
  }

  const enrichedPayload: PushNotificationPayload = {
    ...payload,
    icon: payload.icon || getPwaIconPaths(getThemeColor()).icon192,
  };
  const ttlSeconds = options?.ttlSeconds ?? 86_400;
  const urgency = options?.urgency ?? 'normal';

  let sent = 0;
  let failed = 0;
  let removed = 0;
  let firstError: string | undefined;
  const noteFailure = (error?: string) => {
    failed += 1;
    if (!firstError && error) firstError = error;
  };

  const webDeliveries = webTargets.map(async (sub) => {
    const res = await sendWebPushMessage(sub, enrichedPayload, {
      ttlSeconds,
      urgency,
      topic: options?.topic,
      fetchImpl: options?.fetchImpl,
    });

    if (res.ok) {
      sent += 1;
      recordPushDeliveryResult(sub.id, { ok: true });
      return;
    }

    noteFailure(res.error);
    if (res.expired) {
      deletePushSubscriptionById(sub.id);
      removed += 1;
      console.log(
        `[push] Removed expired push subscription (${sub.label}, HTTP ${res.statusCode}).`
      );
    } else {
      recordPushDeliveryResult(sub.id, { ok: false, error: res.error });
      console.warn(
        `[push] Failed to deliver ${payload.category} push to ${sub.label}: ${res.error}`
      );
    }
  });

  const apnsDeliveries = apnsTargets.map(async (device) => {
    const res = await sendApnsNotification(device, payload, {
      ttlSeconds,
      urgency,
      transport: options?.apnsTransport,
    });
    if (res.environment) {
      updateApnsDeviceEnvironment(device.id, res.environment);
    }

    if (res.ok) {
      sent += 1;
      recordApnsDeliveryResult(device.id, { ok: true });
      return;
    }

    noteFailure(res.error);
    if (res.expired) {
      deleteApnsDeviceById(device.id);
      removed += 1;
      console.log(
        `[push] Removed unregistered iOS device (${device.label}, ${res.reason ?? `HTTP ${res.statusCode}`}).`
      );
    } else {
      recordApnsDeliveryResult(device.id, { ok: false, error: res.error });
      console.warn(
        `[push] Failed to deliver ${payload.category} push to ${device.label}: ${res.error}`
      );
    }
  });

  await Promise.all([...webDeliveries, ...apnsDeliveries]);

  return {
    ok: sent > 0,
    sent,
    failed,
    removed,
    ...(sent === 0 && firstError ? { error: firstError } : {}),
  };
}

export async function notifyWeeklyReviewCompleted(params: {
  report: WeeklyReportRecord;
  assessment?: AssessmentRecord;
  roadmap?: MacrocycleRoadmap;
  isInitialSetup?: boolean;
  fetchImpl?: FetchLike;
  apnsTransport?: ApnsTransport;
}): Promise<void> {
  const config = getPushNotificationConfig();
  if (!hasPushTargets()) return;
  const units = getAthleteProfile().units;

  const isInitialSetup =
    params.isInitialSetup ??
    Boolean(params.assessment && !params.report.analysis.reviewMarkdown?.trim());

  const send = (payload: PushNotificationPayload, topic: string) =>
    broadcastPushNotification(payload, {
      ttlSeconds: 86_400,
      urgency: 'normal',
      topic,
      fetchImpl: params.fetchImpl,
      apnsTransport: params.apnsTransport,
    });

  if (isInitialSetup) {
    if (params.assessment && config.assessmentsEnabled) {
      await send(
        buildAssessmentNotification({
          assessment: params.assessment,
          roadmap: params.roadmap,
          units,
          includesFirstPlan: true,
        }),
        'assessment-ready'
      );
      return;
    }
    if (config.weeklyReviewsEnabled) {
      await send(buildWeeklyReviewNotification({ report: params.report, units }), 'weekly-review-ready');
    }
    return;
  }

  if (config.weeklyReviewsEnabled) {
    await send(buildWeeklyReviewNotification({ report: params.report, units }), 'weekly-review-ready');
  }

  if (params.assessment && config.assessmentsEnabled) {
    await send(
      buildAssessmentNotification({
        assessment: params.assessment,
        roadmap: params.roadmap,
        units,
      }),
      'assessment-ready'
    );
  }
}

export async function notifyWeeklyReviewAmended(params: {
  report: WeeklyReportRecord;
  summary?: string;
  fetchImpl?: FetchLike;
  apnsTransport?: ApnsTransport;
}): Promise<void> {
  const config = getPushNotificationConfig();
  if (!config.weeklyReviewsEnabled) return;
  if (!hasPushTargets()) return;
  const units = getAthleteProfile().units;

  const payload = buildWeeklyReviewNotification({
    report: params.report,
    units,
    amended: true,
    summary: params.summary,
  });
  await broadcastPushNotification(payload, {
    ttlSeconds: 86_400,
    urgency: 'normal',
    topic: 'weekly-review-ready',
    fetchImpl: params.fetchImpl,
    apnsTransport: params.apnsTransport,
  });
}

/** The scheduled review could not run because the coach's usage limit was reached. */
export async function notifyWeeklyReviewDelayed(params: {
  reason: string;
  nextStep: string;
  fetchImpl?: FetchLike;
  apnsTransport?: ApnsTransport;
}): Promise<void> {
  const config = getPushNotificationConfig();
  if (!config.weeklyReviewsEnabled) return;
  if (!hasPushTargets()) return;
  await broadcastPushNotification(
    {
      title: 'Weekly Review Delayed',
      body: `${params.reason}. ${params.nextStep}`,
      url: '/reviews',
      tag: 'slopmiles-review-delayed',
      category: 'weekly_review',
      timestamp: Date.now(),
    },
    {
      ttlSeconds: 86_400,
      urgency: 'normal',
      topic: 'weekly-review-delayed',
      fetchImpl: params.fetchImpl,
      apnsTransport: params.apnsTransport,
    }
  );
}

/** How long a client that has the chat open gets to report a reply as read before it is announced. */
const CHAT_REPLY_READ_GRACE_MS = 5_000;
/** About as much as a phone shows of an expanded notification. */
const MAX_CHAT_REPLY_BODY_CHARS = 240;

/** Tells the athlete about a coach reply, unless it has been read (or the chat is gone) by now. */
export async function notifyChatReplyIfUnread(params: {
  sessionId: string;
  messageId: string;
  fetchImpl?: FetchLike;
  apnsTransport?: ApnsTransport;
}): Promise<void> {
  if (!getPushNotificationConfig().chatRepliesEnabled) return;
  if (!hasPushTargets()) return;
  const message = getCoachChatMessageById(params.messageId);
  if (!message || !getCoachChatSessionById(params.sessionId)?.unread) return;

  const text = stripMarkdownForPreview(message.content);
  await broadcastPushNotification(
    {
      title: 'Your Coach Replied',
      body:
        text.length > MAX_CHAT_REPLY_BODY_CHARS
          ? `${text.slice(0, MAX_CHAT_REPLY_BODY_CHARS - 1).trimEnd()}…`
          : text || 'Tap to read the reply.',
      url: `/chat?session=${encodeURIComponent(params.sessionId)}`,
      tag: chatNotificationTag(params.sessionId),
      category: 'chat',
      timestamp: new Date(message.createdAt).getTime(),
    },
    {
      ttlSeconds: 86_400,
      urgency: 'high',
      topic: params.sessionId,
      fetchImpl: params.fetchImpl,
      apnsTransport: params.apnsTransport,
    }
  );
}

export function scheduleChatReplyNotification(params: { sessionId: string; messageId: string }): void {
  setTimeout(() => {
    notifyChatReplyIfUnread(params).catch((err) => {
      console.error('[push] Failed to send chat reply notification:', err);
    });
  }, CHAT_REPLY_READ_GRACE_MS).unref();
}

export interface WorkoutReminderCheckResult {
  sent: boolean;
  sentDates: string[];
  reason:
    | 'sent'
    | 'disabled'
    | 'no_subscriptions'
    | 'no_due_workout'
    | 'already_sent'
    | 'delivery_failed';
  dateIso: string;
  delivery?: PushTestResult;
}

export async function runScheduledWorkoutReminderCheck(options?: {
  now?: Date;
  dataSource?: DataSourceMode;
  force?: boolean;
  fetchImpl?: FetchLike;
  apnsTransport?: ApnsTransport;
}): Promise<WorkoutReminderCheckResult> {
  const now = options?.now ?? new Date();
  const schedule = getScheduleConfig();
  const { dateIso: todayIso, minuteOfDay: nowMinuteOfDay } = getLocalDateAndMinuteOfDay(
    now,
    schedule.timezone
  );
  const config = getPushNotificationConfig();

  if (!options?.force && !config.workoutsEnabled) {
    return { sent: false, sentDates: [], reason: 'disabled', dateIso: todayIso };
  }
  if (!hasPushTargets()) {
    return { sent: false, sentDates: [], reason: 'no_subscriptions', dateIso: todayIso };
  }

  const dataSource = options?.dataSource ?? getDataSource();
  const defaultWorkoutTimes = getDefaultWorkoutTimes();
  const reports = listWeeklyReports(8, dataSource);
  const units = getAthleteProfile().units;

  // Check both today and tomorrow so reminders that cross midnight (e.g., 12h or 24h before
  // an early morning run) fire accurately on the previous evening.
  const candidateDates = [todayIso, addDaysIso(todayIso, 1)];
  const sentDates: string[] = [];
  let sawAlreadySent = false;
  let sawFailure = false;
  let lastDelivery: PushTestResult | undefined;

  for (const candidateDate of candidateDates) {
    const workout = findPlannedWorkoutForDate(reports, candidateDate);
    if (!isWorkoutEligibleForReminder(workout)) continue;

    const scheduledTime = resolveWorkoutScheduledTime(workout, defaultWorkoutTimes);
    if (!scheduledTime) continue;

    const trigger = computeWorkoutReminderTrigger({
      workoutDateIso: candidateDate,
      scheduledTime,
      leadMinutes: config.workoutLeadMinutes,
    });
    if (!trigger) continue;

    const isDue =
      (options?.force && candidateDate === todayIso) ||
      isWithinReminderTriggerWindow({
        nowDateIso: todayIso,
        nowMinuteOfDay,
        triggerDateIso: trigger.triggerDateIso,
        triggerMinuteOfDay: trigger.triggerMinuteOfDay,
      });

    if (!isDue) continue;

    const dedupKey = `${workout.id || candidateDate}@${candidateDate}@${scheduledTime}#${config.workoutLeadMinutes}`;
    if (!options?.force && hasSentWorkoutPush(dataSource, dedupKey)) {
      sawAlreadySent = true;
      continue;
    }

    const payload = buildWorkoutReminderNotification({
      workout,
      dateIso: candidateDate,
      scheduledTime,
      leadMinutes: config.workoutLeadMinutes,
      todayIso,
      units,
      now,
    });

    const delivery = await broadcastPushNotification(payload, {
      ttlSeconds: Math.max(900, Math.min(12 * 3600, Math.max(config.workoutLeadMinutes, 60) * 60)),
      urgency: 'normal',
      topic: `workout-${candidateDate}`,
      fetchImpl: options?.fetchImpl,
      apnsTransport: options?.apnsTransport,
    });
    lastDelivery = delivery;

    if (delivery.sent > 0) {
      markSentWorkoutPush(dataSource, dedupKey, candidateDate);
      sentDates.push(candidateDate);
    } else {
      sawFailure = true;
    }
  }

  if (sentDates.length > 0) {
    return {
      sent: true,
      sentDates,
      reason: 'sent',
      dateIso: todayIso,
      delivery: lastDelivery,
    };
  }
  if (sawFailure) {
    return {
      sent: false,
      sentDates: [],
      reason: 'delivery_failed',
      dateIso: todayIso,
      delivery: lastDelivery,
    };
  }
  if (sawAlreadySent) {
    return { sent: false, sentDates: [], reason: 'already_sent', dateIso: todayIso };
  }
  return { sent: false, sentDates: [], reason: 'no_due_workout', dateIso: todayIso };
}

export async function sendTestPushNotification(options?: {
  endpoint?: string;
  /** A device id from `GET /api/push/status` (what the native app sends). */
  id?: string;
  fetchImpl?: FetchLike;
  apnsTransport?: ApnsTransport;
}): Promise<PushTestResult> {
  const payload: PushNotificationPayload = {
    title: 'SlopMiles Push Notifications',
    body: 'Notifications are active on this device for workouts, weekly reviews, assessments, and coach replies.',
    url: '/settings/notifications',
    tag: 'slopmiles-test',
    category: 'test',
    timestamp: Date.now(),
  };
  const target = options?.id
    ? { id: options.id }
    : options?.endpoint
      ? { endpoint: options.endpoint }
      : undefined;
  return broadcastPushNotification(payload, {
    target,
    ttlSeconds: 300,
    urgency: 'high',
    topic: 'slopmiles-test',
    fetchImpl: options?.fetchImpl,
    apnsTransport: options?.apnsTransport,
  });
}
