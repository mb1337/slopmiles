import crypto from 'node:crypto';
import cron, { type ScheduledTask } from 'node-cron';
import type {
  ActiveGenerationJob,
  ActiveGenerationJobKind,
  CompletedGenerationJob,
  DataSourceMode,
  ScheduleConfig,
  SchedulerStatus,
  SyncedRun,
  WeeklyReportRecord,
} from '../../shared/types.js';
import {
  appendSchedulerLog,
  getAiProvider,
  getDataSource,
  getGarminStatus,
  getLatestCoachReport,
  getLiveRunsCache,
  getPushNotificationConfig,
  getScheduleConfig,
  hasPushTargets,
  isCoachEnabled,
  listRunCorrections,
  listSchedulerLogs,
  markUnread,
} from '../db.js';
import { syncGarminInbound } from './garminSync.js';
import {
  notifyWeeklyReviewAmended,
  notifyWeeklyReviewCompleted,
  notifyWeeklyReviewDelayed,
  runScheduledWorkoutReminderCheck,
} from './pushNotifications.js';
import {
  amendWeeklyReviewReport,
  detectPreviousWeekDataChanges,
  runWeeklyReviewJob,
  type AmendReviewResult,
  type WeeklyReviewJobResult,
} from './reviewEngine.js';
import { syncLiveRuns } from './runSync.js';
import { assertCoachEnabled } from './coachSwitch.js';
import { isDecisionsConfigured } from './decisions.js';
import { scoreRunEditImpact } from './runDecisions.js';
import { CoachUsageLimitError, formatResetTime, getActiveUsageLimit } from './usageLimits.js';

let activeTask: ScheduledTask | null = null;
let workoutReminderTask: ScheduledTask | null = null;
let garminSyncTask: ScheduledTask | null = null;
let workoutReminderCheckInFlight = false;
let garminBackgroundSyncInFlight = false;
let activeJob: ActiveGenerationJob | null = null;
let lastCompletedJob: CompletedGenerationJob | null = null;

function beginActiveJob(kind: ActiveGenerationJobKind): ActiveGenerationJob {
  const job: ActiveGenerationJob = {
    id: crypto.randomUUID(),
    kind,
    startedAt: new Date().toISOString(),
  };
  activeJob = job;
  return job;
}

function finishActiveJob(
  job: ActiveGenerationJob,
  outcome: {
    status: 'success' | 'error';
    message?: string;
    reportId?: string;
    assessmentId?: string;
  }
): void {
  lastCompletedJob = {
    id: job.id,
    kind: job.kind,
    startedAt: job.startedAt,
    finishedAt: new Date().toISOString(),
    status: outcome.status,
    ...(outcome.message ? { message: outcome.message } : {}),
    ...(outcome.reportId ? { reportId: outcome.reportId } : {}),
    ...(outcome.assessmentId ? { assessmentId: outcome.assessmentId } : {}),
  };
  if (activeJob?.id === job.id) {
    activeJob = null;
  }
  drainPendingJobs();
}

function inferWeeklyReviewJobKind(): 'initial_assessment' | 'weekly_review' {
  return getLatestCoachReport(getDataSource()) ? 'weekly_review' : 'initial_assessment';
}

interface QueuedAutoAmend {
  reportId: string;
  fingerprint: string;
  reason: string;
  allowDemoFallback: boolean;
  now?: Date;
  fetchRunsOverride?: Parameters<typeof amendWeeklyReviewReport>[0]['fetchRunsOverride'];
}

let pendingAutoAmend: QueuedAutoAmend | null = null;
/** When the schedule fired for a review that is waiting for an amendment to finish. */
let pendingScheduledReviewAt: Date | null = null;
const lastAutoAmendFingerprintByReportId = new Map<string, string>();

async function runTrackedJob<T>(
  kind: ActiveGenerationJobKind,
  run: (setKind: (nextKind: ActiveGenerationJobKind) => void) => Promise<T>,
  opts: {
    summarizeSuccess: (res: T, job: ActiveGenerationJob) => Omit<Parameters<typeof finishActiveJob>[1], 'status'>;
    onSuccess?: (res: T, job: ActiveGenerationJob) => void;
    onError?: (err: unknown) => void;
  }
): Promise<T> {
  const runningJob = beginActiveJob(kind);
  const setKind = (nextKind: ActiveGenerationJobKind) => {
    runningJob.kind = nextKind;
    if (activeJob?.id === runningJob.id) {
      activeJob = { ...runningJob };
    }
  };
  let outcome: Parameters<typeof finishActiveJob>[1] = { status: 'success' };
  try {
    const res = await run(setKind);
    outcome = { status: 'success', ...opts.summarizeSuccess(res, runningJob) };
    opts.onSuccess?.(res, runningJob);
    return res;
  } catch (err) {
    opts.onError?.(err);
    outcome = {
      status: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
    throw err;
  } finally {
    finishActiveJob(runningJob, outcome);
  }
}

function notifyReviewDone(res: WeeklyReviewJobResult, job: ActiveGenerationJob, label: string): void {
  // A run that amended the review already planning its week only notifies when it changed it.
  if (res.amendment) {
    notifyAmendmentDone({ report: res.report, ...res.amendment }, label);
    return;
  }
  // A first plan comes without a review, so there is nothing to read in it.
  if (res.report.analysis.reviewMarkdown?.trim()) markUnread('weekly_reports', res.report.id);
  if (res.assessment) markUnread('assessments', res.assessment.id);
  void notifyWeeklyReviewCompleted({
    report: res.report,
    assessment: res.assessment,
    roadmap: res.roadmap,
    isInitialSetup: job.kind === 'initial_assessment',
  }).catch((pushErr) => {
    console.error(`[push] Failed to send ${label} notification:`, pushErr);
  });
}

function notifyAmendmentDone(res: AmendReviewResult, label: string): void {
  if (!res.amended) return;
  if (res.report.analysis.reviewMarkdown?.trim()) markUnread('weekly_reports', res.report.id);
  void notifyWeeklyReviewAmended({
    report: res.report,
    summary: res.summary,
  }).catch((pushErr) => {
    console.error(`[push] Failed to send ${label} notification:`, pushErr);
  });
}

function startBackgroundAutoAmend(job: QueuedAutoAmend): void {
  if (!isCoachEnabled()) return;
  console.log(`[scheduler] Auto-amending review ${job.reportId}: ${job.reason}`);
  void runTrackedJob(
    'auto_amendment',
    () =>
      amendWeeklyReviewReport({
        reportId: job.reportId,
        triggerType: 'scheduled',
        reason: job.reason,
        force: false,
        extendWindowToToday: false,
        autoTriggered: true,
        allowDemoFallback: job.allowDemoFallback,
        now: job.now,
        fetchRunsOverride: job.fetchRunsOverride,
      }),
    {
      summarizeSuccess: (res) => ({ reportId: res.report.id, message: res.summary }),
      onSuccess: (res) => notifyAmendmentDone(res, 'auto-amendment'),
      onError: (err) => {
        if (lastAutoAmendFingerprintByReportId.get(job.reportId) === job.fingerprint) {
          lastAutoAmendFingerprintByReportId.delete(job.reportId);
        }
        console.error('[scheduler] Auto-amendment failed:', err);
      },
    }
  ).catch(() => {
    // Error already logged and recorded in finishActiveJob
  });
}

function drainPendingJobs(): void {
  if (activeJob) return;
  // The review goes first. A waiting amendment starts when it finishes.
  if (pendingScheduledReviewAt) {
    const scheduledAt = pendingScheduledReviewAt;
    pendingScheduledReviewAt = null;
    console.log('[scheduler] Running the scheduled weekly review that waited for an amendment.');
    void runScheduledWeeklyReview(scheduledAt);
    return;
  }
  if (!pendingAutoAmend) return;
  const next = pendingAutoAmend;
  pendingAutoAmend = null;
  startBackgroundAutoAmend(next);
}

export function buildCronExpression(cfg: ScheduleConfig): string {
  const minute = Math.max(0, Math.min(59, Math.floor(cfg.minute)));
  const hour = Math.max(0, Math.min(23, Math.floor(cfg.hour)));
  const dow = Math.max(0, Math.min(6, Math.floor(cfg.dayOfWeek)));
  return `${minute} ${hour} * * ${dow}`;
}

export function computeNextRunIso(cfg: ScheduleConfig): string | null {
  if (!cfg.enabled) return null;
  const expr = buildCronExpression(cfg);
  const options: { timezone?: string } = {};
  if (cfg.timezone) {
    options.timezone = cfg.timezone;
  }
  const probe = cron.createTask(expr, () => {}, options);
  try {
    return probe.getNextRuns(1)[0]?.toISOString() ?? null;
  } finally {
    probe.destroy();
  }
}

export function refreshWorkoutReminderScheduler(): void {
  if (workoutReminderTask) {
    workoutReminderTask.stop();
    workoutReminderTask = null;
  }

  const pushCfg = getPushNotificationConfig();
  if (!pushCfg.workoutsEnabled) {
    console.log('[push] Workout reminder notifications are disabled.');
    return;
  }
  if (!hasPushTargets()) {
    return;
  }

  const schedule = getScheduleConfig();
  const options: { timezone?: string } = {};
  if (schedule.timezone) {
    options.timezone = schedule.timezone;
  }

  // Check every minute against each workout's scheduledTime minus workoutLeadMinutes
  workoutReminderTask = cron.schedule(
    '* * * * *',
    async () => {
      if (workoutReminderCheckInFlight) return;
      workoutReminderCheckInFlight = true;
      try {
        const res = await runScheduledWorkoutReminderCheck();
        if (res.sent) {
          console.log(`[push] Sent scheduled workout reminder for ${res.sentDates.join(', ')}.`);
        }
      } catch (err) {
        console.error('[push] Scheduled workout reminder check failed:', err);
      } finally {
        workoutReminderCheckInFlight = false;
      }
    },
    options
  );

  console.log(
    `[push] Scheduled relative workout reminders (${pushCfg.workoutLeadMinutes}m before scheduled time, ${schedule.timezone || 'system TZ'})`
  );
}

export function refreshGarminSyncScheduler(): void {
  if (garminSyncTask) {
    garminSyncTask.stop();
    garminSyncTask = null;
  }
  if (getDataSource() !== 'garmin' || !getGarminStatus().connected) {
    return;
  }

  const schedule = getScheduleConfig();
  const options: { timezone?: string } = {};
  if (schedule.timezone) {
    options.timezone = schedule.timezone;
  }

  // Gentle background sync every 30 minutes while Garmin is active and connected.
  garminSyncTask = cron.schedule(
    '*/30 * * * *',
    async () => {
      if (garminBackgroundSyncInFlight) return;
      if (getDataSource() !== 'garmin' || !getGarminStatus().connected) return;
      garminBackgroundSyncInFlight = true;
      try {
        await syncGarminInbound();
        const state = await syncLiveRuns({ force: false });
        await maybeTriggerAutoAmendmentForPreviousWeek({
          dataSource: 'garmin',
          rawRecentRuns: state.runs,
        });
      } catch (err) {
        console.error('[garmin] Background sync failed:', err);
      } finally {
        garminBackgroundSyncInFlight = false;
      }
    },
    options
  );
  console.log('[garmin] Scheduled background Garmin Connect sync (every 30 minutes).');
}

export function refreshWeeklyScheduler(): void {
  if (activeTask) {
    activeTask.stop();
    activeTask = null;
  }

  const cfg = getScheduleConfig();
  if (!cfg.enabled) {
    clearUsageLimitRetry();
    pendingAutoAmend = null;
    pendingScheduledReviewAt = null;
    console.log('[scheduler] The AI coach is off, so there is no weekly review.');
    refreshWorkoutReminderScheduler();
    refreshGarminSyncScheduler();
    return;
  }

  const expr = buildCronExpression(cfg);
  const options: { timezone?: string } = {};
  if (cfg.timezone) {
    options.timezone = cfg.timezone;
  }

  activeTask = cron.schedule(
    expr,
    async () => {
      console.log(`[scheduler] Triggering scheduled weekly review (${expr})`);
      await triggerScheduledWeeklyReview(new Date());
    },
    options
  );

  console.log(`[scheduler] Scheduled weekly review: "${expr}" (${cfg.timezone || 'system TZ'})`);
  refreshWorkoutReminderScheduler();
  refreshGarminSyncScheduler();
}

/**
 * Called when the schedule fires. A review already running covers this one, but an amendment only
 * updates an earlier review, so the scheduled one waits for it instead of being skipped for a week.
 */
export async function triggerScheduledWeeklyReview(scheduledAt: Date): Promise<void> {
  if (!isCoachEnabled()) return;
  if (activeJob?.kind === 'amendment' || activeJob?.kind === 'auto_amendment') {
    pendingScheduledReviewAt = scheduledAt;
    console.log('[scheduler] An amendment is running; the scheduled weekly review runs after it.');
    return;
  }
  if (activeJob) {
    console.log('[scheduler] Skipping overlapping scheduled run.');
    return;
  }
  await runScheduledWeeklyReview(scheduledAt);
}

/**
 * Runs the scheduled review. `scheduledAt` is when the schedule fired; a retry passes the same time so
 * it reviews the same week and plans the same one, even after midnight.
 */
async function runScheduledWeeklyReview(
  scheduledAt: Date,
  options?: { isUsageLimitRetry?: boolean }
): Promise<void> {
  if (!isCoachEnabled()) return;
  try {
    await runTrackedJob(
      inferWeeklyReviewJobKind(),
      (setKind) =>
        runWeeklyReviewJob({
          triggerType: 'scheduled',
          allowDemoFallback: false,
          now: scheduledAt,
          onPhaseChange: setKind,
        }),
      {
        summarizeSuccess: (res) => ({
          reportId: res.report.id,
          assessmentId: res.assessment?.id,
        }),
        onSuccess: (res, job) => {
          clearUsageLimitRetry();
          notifyReviewDone(res, job, 'scheduled review');
        },
        onError: (err) => {
          console.error('[scheduler] Scheduled weekly review failed:', err);
          if (err instanceof CoachUsageLimitError) {
            handleScheduledReviewUsageLimit(err, scheduledAt, new Date(), {
              allowRetry: !options?.isUsageLimitRetry,
            });
          }
        },
      }
    );
  } catch {
    // Error already logged and recorded
  }
}

/** A scheduled review that failed on a usage limit runs once more when the limit resets. */
let usageLimitRetry: { timer: ReturnType<typeof setTimeout>; retryAt: string } | null = null;
/** Past this the next week's review is closer than the retry would be, so the athlete runs it. */
const MAX_USAGE_LIMIT_RETRY_DELAY_MS = 18 * 60 * 60 * 1000;
/** Waits this long past the reset, which providers round to the minute. */
const USAGE_LIMIT_RETRY_MARGIN_MS = 60 * 1000;
const BUSY_RETRY_DELAY_MS = 10 * 60 * 1000;
const MAX_BUSY_RETRY_DEFERRALS = 6;

function clearUsageLimitRetry(): void {
  if (usageLimitRetry) clearTimeout(usageLimitRetry.timer);
  usageLimitRetry = null;
}

function scheduleUsageLimitRetry(
  delayMs: number,
  scheduledAt: Date,
  now = new Date(),
  busyDeferrals = 0
): string {
  clearUsageLimitRetry();
  const retryAt = new Date(now.getTime() + delayMs).toISOString();
  const timer = setTimeout(() => {
    usageLimitRetry = null;
    void retryScheduledReviewAfterUsageLimit(scheduledAt, busyDeferrals);
  }, delayMs);
  timer.unref?.();
  usageLimitRetry = { timer, retryAt };
  return retryAt;
}

export function handleScheduledReviewUsageLimit(
  err: CoachUsageLimitError,
  scheduledAt: Date,
  now: Date = new Date(),
  options?: { allowRetry?: boolean }
): { retryAt: string | null } {
  // This failure is the latest word on the limit: a retry an earlier one set is replaced.
  clearUsageLimitRetry();
  const allowRetry = options?.allowRetry ?? true;
  const resetMs = err.resetAt ? Date.parse(err.resetAt) : Number.NaN;
  const delayMs = resetMs - now.getTime() + USAGE_LIMIT_RETRY_MARGIN_MS;
  const retryAt =
    allowRetry && Number.isFinite(delayMs) && delayMs <= MAX_USAGE_LIMIT_RETRY_DELAY_MS
      ? scheduleUsageLimitRetry(Math.max(delayMs, USAGE_LIMIT_RETRY_MARGIN_MS), scheduledAt, now)
      : null;
  const timezone = getScheduleConfig().timezone;
  const nextStep = retryAt
    ? `SlopMiles will try again ${formatResetTime(new Date(retryAt), timezone, now, { preposition: true })}.`
    : 'Run the review from Reviews once the limit resets.';
  appendSchedulerLog({
    id: crypto.randomUUID(),
    timestamp: now.toISOString(),
    triggerType: 'scheduled',
    status: 'error',
    message: `Weekly review delayed: ${err.message} ${nextStep}`,
  });
  void notifyWeeklyReviewDelayed({ reason: err.message.split('. ')[0], nextStep }).catch((pushErr) => {
    console.error('[push] Failed to send review delay notification:', pushErr);
  });
  return { retryAt };
}

async function retryScheduledReviewAfterUsageLimit(scheduledAt: Date, busyDeferrals = 0): Promise<void> {
  if (!isCoachEnabled()) return;
  // The athlete may have run it already, once the limit lifted.
  const latest = getLatestCoachReport(getDataSource());
  if (latest && Date.parse(latest.createdAt) > scheduledAt.getTime()) {
    console.log('[scheduler] Skipping the usage-limit retry: a review was made since.');
    return;
  }
  if (activeJob) {
    if (busyDeferrals < MAX_BUSY_RETRY_DEFERRALS) {
      scheduleUsageLimitRetry(BUSY_RETRY_DELAY_MS, scheduledAt, new Date(), busyDeferrals + 1);
    } else {
      console.log('[scheduler] Giving up on usage-limit retry after repeated busy deferrals.');
    }
    return;
  }
  console.log('[scheduler] Retrying the scheduled weekly review after its usage limit reset.');
  await runScheduledWeeklyReview(scheduledAt, { isUsageLimitRetry: true });
}

export function getUsageLimitRetryAt(): string | null {
  return usageLimitRetry?.retryAt ?? null;
}

export function stopWeeklyScheduler(): void {
  clearUsageLimitRetry();
  pendingAutoAmend = null;
  pendingScheduledReviewAt = null;
  if (activeTask) {
    activeTask.stop();
    activeTask = null;
  }
  if (workoutReminderTask) {
    workoutReminderTask.stop();
    workoutReminderTask = null;
  }
  if (garminSyncTask) {
    garminSyncTask.stop();
    garminSyncTask = null;
  }
}

export function resetSchedulerRunState(): void {
  clearUsageLimitRetry();
  lastCompletedJob = null;
  pendingAutoAmend = null;
  pendingScheduledReviewAt = null;
  lastAutoAmendFingerprintByReportId.clear();
}

export function getSchedulerStatus(): SchedulerStatus {
  const cfg = getScheduleConfig();
  return {
    cronExpression: buildCronExpression(cfg),
    enabled: cfg.enabled,
    nextRunIso: computeNextRunIso(cfg),
    isRunningNow: Boolean(activeJob),
    activeJob,
    lastCompletedJob,
    usageLimitRetryAt: getUsageLimitRetryAt(),
    recentLogs: listSchedulerLogs(20),
  };
}

export async function runManualOrWebhookReview(
  triggerType: 'manual' | 'webhook',
  opts?: {
    allowDemoFallback?: boolean;
    lookbackDaysOverride?: number;
    now?: Date;
    fetchRunsOverride?: NonNullable<Parameters<typeof runWeeklyReviewJob>[0]>['fetchRunsOverride'];
  }
): Promise<WeeklyReviewJobResult> {
  assertCoachEnabled();
  if (activeJob) {
    throw new Error('A review or assessment is already in progress. Please wait a moment.');
  }
  return runTrackedJob(
    inferWeeklyReviewJobKind(),
    (setKind) =>
      runWeeklyReviewJob({
        triggerType,
        allowDemoFallback: opts?.allowDemoFallback ?? false,
        lookbackDaysOverride: opts?.lookbackDaysOverride,
        now: opts?.now,
        fetchRunsOverride: opts?.fetchRunsOverride,
        onPhaseChange: setKind,
      }),
    {
      summarizeSuccess: (res) => ({
        reportId: res.report.id,
        assessmentId: res.assessment?.id,
      }),
      onSuccess: (res, job) => {
        clearUsageLimitRetry();
        notifyReviewDone(res, job, 'review completion');
      },
    }
  );
}

export async function runChatReviewAmendment(
  opts: Omit<Parameters<typeof amendWeeklyReviewReport>[0], 'triggerType' | 'force'>
): Promise<AmendReviewResult> {
  assertCoachEnabled();
  if (activeJob) {
    throw new Error('A weekly review is already in progress. Please wait a moment.');
  }
  return runTrackedJob(
    'amendment',
    () =>
      amendWeeklyReviewReport({
        ...opts,
        triggerType: 'manual',
        force: true,
      }),
    {
      summarizeSuccess: (res) => ({ reportId: res.report.id, message: res.summary }),
      onSuccess: (res) => notifyAmendmentDone(res, 'amendment'),
    }
  );
}

/**
 * Starts an amendment in the background so the coach can react to the athlete's answers
 * to its follow-up questions. Returns false if another job is running.
 */
export function startFollowUpAnswersAmendment(opts: {
  reportId: string;
  allowDemoFallback: boolean;
}): boolean {
  if (activeJob || !isCoachEnabled()) return false;
  void runChatReviewAmendment({
    reportId: opts.reportId,
    reason: "The athlete answered the coach's follow-up questions (see context/follow_up.json).",
    requestSource: 'follow_up_answers',
    allowDemoFallback: opts.allowDemoFallback,
    extendWindowToToday: false,
  }).catch((err) => {
    console.error('[scheduler] Follow-up answers amendment failed:', err);
  });
  return true;
}

/** Edits less likely than this to change the coaching don't rewrite the review. */
const MIN_RUN_EDIT_IMPACT = 0.3;

/**
 * Whether edits to already reviewed runs are worth rewriting the review for. Without the Decisions
 * API, or when it fails, every edit is.
 */
async function areRunEditsWorthAmending(
  report: WeeklyReportRecord,
  updatedRuns: SyncedRun[]
): Promise<boolean> {
  if (!isDecisionsConfigured()) return true;
  try {
    const { value, cached } = await scoreRunEditImpact(report.runsSnapshot, updatedRuns);
    const worthAmending = value >= MIN_RUN_EDIT_IMPACT;
    const likelihood = `${Math.round(value * 100)}% likely to change the coaching`;
    console.log(
      `[scheduler] Run edits for review ${report.id}: ${likelihood}; ${worthAmending ? 'amending' : 'keeping the review'}.`
    );
    if (!worthAmending && !cached) {
      appendSchedulerLog({
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        triggerType: 'scheduled',
        status: 'success',
        message: `Kept the ${report.weekStartDate}–${report.weekEndDate} review after ${updatedRuns.length} run ${updatedRuns.length === 1 ? 'edit' : 'edits'} (${likelihood}).`,
        reportId: report.id,
      });
    }
    return worthAmending;
  } catch (err) {
    console.warn(
      '[scheduler] Could not judge run edits, so amending the review:',
      err instanceof Error ? err.message : err
    );
    return true;
  }
}

export async function maybeTriggerAutoAmendmentForPreviousWeek(options?: {
  dataSource?: DataSourceMode;
  rawRecentRuns?: SyncedRun[];
  now?: Date;
  fetchRunsOverride?: Parameters<typeof amendWeeklyReviewReport>[0]['fetchRunsOverride'];
}): Promise<{ triggered: boolean; queued?: boolean; reportId?: string; reason?: string }> {
  const dataSource = options?.dataSource ?? getDataSource();
  if (!isCoachEnabled()) return { triggered: false };
  const latestReport = getLatestCoachReport(dataSource);
  if (!latestReport || !latestReport.analysis.reviewMarkdown?.trim()) {
    return { triggered: false };
  }

  let rawRecentRuns = options?.rawRecentRuns;
  if (!rawRecentRuns) {
    const cached = getLiveRunsCache();
    rawRecentRuns = cached && cached.source === dataSource ? cached.runs : [];
  }

  const schedule = getScheduleConfig();
  const detection = detectPreviousWeekDataChanges({
    report: latestReport,
    rawRecentRuns,
    runCorrections: listRunCorrections(),
    timezone: schedule.timezone,
  });

  if (!detection.hasChanges) {
    return { triggered: false };
  }

  // It would fail the same way. Left unrecorded, the next sync after the reset picks these changes up.
  if (getActiveUsageLimit(getAiProvider())) {
    return { triggered: false, reason: 'The coach is waiting for its usage limit to reset.' };
  }

  if (lastAutoAmendFingerprintByReportId.get(latestReport.id) === detection.fingerprint) {
    return { triggered: false };
  }
  lastAutoAmendFingerprintByReportId.set(latestReport.id, detection.fingerprint);

  // New runs always count. Edits alone might be trivial.
  if (
    detection.addedRuns.length === 0 &&
    !(await areRunEditsWorthAmending(latestReport, detection.updatedRuns))
  ) {
    return { triggered: false };
  }
  // A later sync found different changes while this one was being judged, and handles them all.
  if (lastAutoAmendFingerprintByReportId.get(latestReport.id) !== detection.fingerprint) {
    return { triggered: false };
  }
  if (!isCoachEnabled()) {
    lastAutoAmendFingerprintByReportId.delete(latestReport.id);
    return { triggered: false };
  }

  const job: QueuedAutoAmend = {
    reportId: latestReport.id,
    fingerprint: detection.fingerprint,
    reason: detection.reason,
    allowDemoFallback: false,
    now: options?.now,
    fetchRunsOverride: options?.fetchRunsOverride,
  };

  if (activeJob) {
    pendingAutoAmend = job;
    console.log(`[scheduler] Queued auto-amendment for review ${latestReport.id}: ${detection.reason}`);
    return {
      triggered: true,
      queued: true,
      reportId: latestReport.id,
      reason: detection.reason,
    };
  }

  startBackgroundAutoAmend(job);
  return {
    triggered: true,
    queued: false,
    reportId: latestReport.id,
    reason: detection.reason,
  };
}
