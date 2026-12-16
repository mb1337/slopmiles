import crypto from 'node:crypto';
import cron, { type ScheduledTask } from 'node-cron';
import type {
  ActiveGenerationJob,
  ActiveGenerationJobKind,
  CompletedGenerationJob,
  DataSourceMode,
  ScheduleConfig,
  SchedulerStatus,
  StravaRun,
  WeeklyReportRecord,
} from '../../shared/types.js';
import {
  appendSchedulerLog,
  getDataSource,
  getLiveRunsCache,
  getPushNotificationConfig,
  getScheduleConfig,
  hasPushTargets,
  listRunCorrections,
  listSchedulerLogs,
  listWeeklyReports,
} from '../db.js';
import {
  notifyWeeklyReviewAmended,
  notifyWeeklyReviewCompleted,
  runScheduledWorkoutReminderCheck,
} from './pushNotifications.js';
import {
  amendWeeklyReviewReport,
  detectPreviousWeekDataChanges,
  runWeeklyReviewJob,
  type AmendReviewResult,
  type WeeklyReviewJobResult,
} from './reviewEngine.js';
import { isDecisionsConfigured } from './decisions.js';
import { scoreRunEditImpact } from './runDecisions.js';

let activeTask: ScheduledTask | null = null;
let workoutReminderTask: ScheduledTask | null = null;
let workoutReminderCheckInFlight = false;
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
  drainPendingAutoAmend();
}

function inferWeeklyReviewJobKind(): 'initial_assessment' | 'weekly_review' {
  return listWeeklyReports(1, getDataSource()).length === 0
    ? 'initial_assessment'
    : 'weekly_review';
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
  void notifyWeeklyReviewAmended({
    report: res.report,
    summary: res.summary,
  }).catch((pushErr) => {
    console.error(`[push] Failed to send ${label} notification:`, pushErr);
  });
}

function startBackgroundAutoAmend(job: QueuedAutoAmend): void {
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

function drainPendingAutoAmend(): void {
  if (activeJob || !pendingAutoAmend) return;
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

export function refreshWeeklyScheduler(): void {
  if (activeTask) {
    activeTask.stop();
    activeTask = null;
  }

  const cfg = getScheduleConfig();
  if (!cfg.enabled) {
    console.log('[scheduler] Weekly automatic review is disabled.');
    refreshWorkoutReminderScheduler();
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
      if (activeJob) {
        console.log('[scheduler] Skipping overlapping scheduled run.');
        return;
      }
      console.log(`[scheduler] Triggering scheduled weekly review (${expr})`);
      try {
        await runTrackedJob(
          inferWeeklyReviewJobKind(),
          (setKind) =>
            runWeeklyReviewJob({
              triggerType: 'scheduled',
              allowDemoFallback: false,
              onPhaseChange: setKind,
            }),
          {
            summarizeSuccess: (res) => ({
              reportId: res.report.id,
              assessmentId: res.assessment?.id,
            }),
            onSuccess: (res, job) => notifyReviewDone(res, job, 'scheduled review'),
            onError: (err) => console.error('[scheduler] Scheduled weekly review failed:', err),
          }
        );
      } catch {
        // Error already logged and recorded
      }
    },
    options
  );

  console.log(`[scheduler] Scheduled weekly review: "${expr}" (${cfg.timezone || 'system TZ'})`);
  refreshWorkoutReminderScheduler();
}

export function stopWeeklyScheduler(): void {
  if (activeTask) {
    activeTask.stop();
    activeTask = null;
  }
  if (workoutReminderTask) {
    workoutReminderTask.stop();
    workoutReminderTask = null;
  }
}

export function resetSchedulerRunState(): void {
  lastCompletedJob = null;
  pendingAutoAmend = null;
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
      onSuccess: (res, job) => notifyReviewDone(res, job, 'review completion'),
    }
  );
}

export async function runChatReviewAmendment(
  opts: Omit<Parameters<typeof amendWeeklyReviewReport>[0], 'triggerType' | 'force'>
): Promise<AmendReviewResult> {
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
  if (activeJob) return false;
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
  updatedRuns: StravaRun[]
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
  rawRecentRuns?: StravaRun[];
  now?: Date;
  fetchRunsOverride?: Parameters<typeof amendWeeklyReviewReport>[0]['fetchRunsOverride'];
}): Promise<{ triggered: boolean; queued?: boolean; reportId?: string; reason?: string }> {
  const dataSource = options?.dataSource ?? getDataSource();
  const latestReport = listWeeklyReports(1, dataSource)[0] ?? null;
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
