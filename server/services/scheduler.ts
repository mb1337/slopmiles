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
} from '../../shared/types.js';
import {
  getDataSource,
  getLiveRunsCache,
  getPushNotificationConfig,
  getScheduleConfig,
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

let activeTask: ScheduledTask | null = null;
let workoutReminderTask: ScheduledTask | null = null;
let workoutReminderCheckInFlight = false;
let activeJob: ActiveGenerationJob | null = null;
let lastCompletedJob: CompletedGenerationJob | null = null;
let activeReviewPromise: Promise<unknown> | null = null;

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
  activeReviewPromise = null;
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

function startBackgroundAutoAmend(job: QueuedAutoAmend): void {
  const runningJob = beginActiveJob('auto_amendment');
  console.log(`[scheduler] Auto-amending review ${job.reportId}: ${job.reason}`);
  const runPromise = (async () => {
    let outcome: Parameters<typeof finishActiveJob>[1] = { status: 'success' };
    try {
      const res = await amendWeeklyReviewReport({
        reportId: job.reportId,
        triggerType: 'scheduled',
        reason: job.reason,
        force: false,
        extendWindowToToday: false,
        autoTriggered: true,
        allowDemoFallback: job.allowDemoFallback,
        now: job.now,
        fetchRunsOverride: job.fetchRunsOverride,
      });
      outcome = {
        status: 'success',
        reportId: res.report.id,
        message: res.summary,
      };
      if (res.amended) {
        void notifyWeeklyReviewAmended({
          report: res.report,
          summary: res.summary,
        }).catch((pushErr) => {
          console.error('[push] Failed to send auto-amendment notification:', pushErr);
        });
      }
    } catch (err) {
      if (lastAutoAmendFingerprintByReportId.get(job.reportId) === job.fingerprint) {
        lastAutoAmendFingerprintByReportId.delete(job.reportId);
      }
      console.error('[scheduler] Auto-amendment failed:', err);
      outcome = {
        status: 'error',
        message: err instanceof Error ? err.message : String(err),
      };
    } finally {
      finishActiveJob(runningJob, outcome);
    }
  })();
  activeReviewPromise = runPromise;
}

function drainPendingAutoAmend(): void {
  if (activeJob || !pendingAutoAmend) return;
  const next = pendingAutoAmend;
  pendingAutoAmend = null;
  startBackgroundAutoAmend(next);
}

export async function waitForActiveReviewJob(): Promise<void> {
  while (activeReviewPromise) {
    await activeReviewPromise;
  }
}

export function buildCronExpression(cfg: ScheduleConfig): string {
  const minute = Math.max(0, Math.min(59, Math.floor(cfg.minute)));
  const hour = Math.max(0, Math.min(23, Math.floor(cfg.hour)));
  const dow = Math.max(0, Math.min(6, Math.floor(cfg.dayOfWeek)));
  return `${minute} ${hour} * * ${dow}`;
}

export function computeNextRunIso(cfg: ScheduleConfig): string | null {
  if (!cfg.enabled) return null;
  const now = new Date();
  const candidate = new Date(now);
  candidate.setSeconds(0, 0);
  candidate.setHours(cfg.hour, cfg.minute, 0, 0);

  const currentDow = candidate.getDay();
  let diffDays = (cfg.dayOfWeek - currentDow + 7) % 7;
  if (diffDays === 0 && candidate.getTime() <= now.getTime()) {
    diffDays = 7;
  }
  candidate.setDate(candidate.getDate() + diffDays);
  return candidate.toISOString();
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
      const runningJob = beginActiveJob(inferWeeklyReviewJobKind());
      console.log(`[scheduler] Triggering scheduled weekly Strava + Gemini review (${expr})`);
      const p = (async () => {
        let outcome: Parameters<typeof finishActiveJob>[1] = { status: 'success' };
        try {
          const res = await runWeeklyReviewJob({
            triggerType: 'scheduled',
            allowDemoFallback: true,
          });
          outcome = {
            status: 'success',
            reportId: res.report.id,
            assessmentId: res.assessment?.id,
          };
          void notifyWeeklyReviewCompleted({
            report: res.report,
            assessment: res.assessment,
            roadmap: res.roadmap,
            isInitialSetup: runningJob.kind === 'initial_assessment',
          }).catch((pushErr) => {
            console.error('[push] Failed to send scheduled review notification:', pushErr);
          });
        } catch (err) {
          console.error('[scheduler] Scheduled weekly review failed:', err);
          outcome = {
            status: 'error',
            message: err instanceof Error ? err.message : String(err),
          };
        } finally {
          finishActiveJob(runningJob, outcome);
        }
      })();
      activeReviewPromise = p;
      await p;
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
  const runningJob = beginActiveJob(inferWeeklyReviewJobKind());
  const p = runWeeklyReviewJob({
    triggerType,
    allowDemoFallback: opts?.allowDemoFallback ?? true,
    lookbackDaysOverride: opts?.lookbackDaysOverride,
    now: opts?.now,
    fetchRunsOverride: opts?.fetchRunsOverride,
  });
  activeReviewPromise = p;
  let outcome: Parameters<typeof finishActiveJob>[1] = { status: 'success' };
  try {
    const res = await p;
    outcome = {
      status: 'success',
      reportId: res.report.id,
      assessmentId: res.assessment?.id,
    };
    void notifyWeeklyReviewCompleted({
      report: res.report,
      assessment: res.assessment,
      roadmap: res.roadmap,
      isInitialSetup: runningJob.kind === 'initial_assessment',
    }).catch((pushErr) => {
      console.error('[push] Failed to send review completion notification:', pushErr);
    });
    return res;
  } catch (err) {
    outcome = {
      status: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
    throw err;
  } finally {
    finishActiveJob(runningJob, outcome);
  }
}

export async function runChatReviewAmendment(
  opts: Omit<Parameters<typeof amendWeeklyReviewReport>[0], 'triggerType' | 'force'>
): Promise<AmendReviewResult> {
  if (activeJob) {
    throw new Error('A weekly review is already in progress. Please wait a moment.');
  }
  const runningJob = beginActiveJob('amendment');
  const p = amendWeeklyReviewReport({
    ...opts,
    triggerType: 'manual',
    force: true,
  });
  activeReviewPromise = p;
  let outcome: Parameters<typeof finishActiveJob>[1] = { status: 'success' };
  try {
    const res = await p;
    outcome = {
      status: 'success',
      reportId: res.report.id,
      message: res.summary,
    };
    if (res.amended) {
      void notifyWeeklyReviewAmended({
        report: res.report,
        summary: res.summary,
      }).catch((pushErr) => {
        console.error('[push] Failed to send amendment notification:', pushErr);
      });
    }
    return res;
  } catch (err) {
    outcome = {
      status: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
    throw err;
  } finally {
    finishActiveJob(runningJob, outcome);
  }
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
  }).catch((err) => {
    console.error('[scheduler] Follow-up answers amendment failed:', err);
  });
  return true;
}

export function maybeTriggerAutoAmendmentForPreviousWeek(options?: {
  dataSource?: DataSourceMode;
  rawRecentRuns?: StravaRun[];
  now?: Date;
  fetchRunsOverride?: Parameters<typeof amendWeeklyReviewReport>[0]['fetchRunsOverride'];
}): { triggered: boolean; queued?: boolean; reportId?: string; reason?: string } {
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

  const job: QueuedAutoAmend = {
    reportId: latestReport.id,
    fingerprint: detection.fingerprint,
    reason: detection.reason,
    allowDemoFallback: latestReport.generatorMode === 'demo_fallback',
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
