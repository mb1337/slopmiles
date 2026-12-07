import crypto from 'node:crypto';
import cron, { type ScheduledTask } from 'node-cron';
import type {
  ActiveGenerationJob,
  ActiveGenerationJobKind,
  AssessmentRecord,
  AssessmentTriggerType,
  CompletedGenerationJob,
  DataSourceMode,
  RaceEvent,
  ScheduleConfig,
  SchedulerStatus,
  StravaRun,
} from '../../shared/types.js';
import {
  getDataSource,
  getLiveRunsCache,
  getScheduleConfig,
  listRunCorrections,
  listSchedulerLogs,
  listWeeklyReports,
} from '../db.js';
import {
  amendWeeklyReviewReport,
  detectPreviousWeekDataChanges,
  runAssessmentJob,
  runWeeklyReviewJob,
  type AmendReviewResult,
  type WeeklyReviewJobResult,
} from './reviewEngine.js';

let activeTask: ScheduledTask | null = null;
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
    } catch (err) {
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

export function refreshWeeklyScheduler(): void {
  if (activeTask) {
    activeTask.stop();
    activeTask = null;
  }

  const cfg = getScheduleConfig();
  if (!cfg.enabled) {
    console.log('[scheduler] Weekly automatic review is disabled.');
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
}

export function stopWeeklyScheduler(): void {
  if (activeTask) {
    activeTask.stop();
    activeTask = null;
  }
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

export async function runManualOrCoachAssessment(opts?: {
  triggerType?: AssessmentTriggerType;
  reason?: string;
  race?: RaceEvent;
  lookbackDaysOverride?: number;
  allowDemoFallback?: boolean;
  now?: Date;
  fetchRunsOverride?: NonNullable<Parameters<typeof runAssessmentJob>[0]>['fetchRunsOverride'];
}): Promise<AssessmentRecord> {
  if (activeJob) {
    throw new Error('A review or assessment is already in progress. Please wait a moment.');
  }
  const runningJob = beginActiveJob('assessment');
  const p = runAssessmentJob({
    triggerType: opts?.triggerType ?? 'manual',
    reason: opts?.reason,
    race: opts?.race,
    lookbackDaysOverride: opts?.lookbackDaysOverride,
    allowDemoFallback: opts?.allowDemoFallback ?? true,
    now: opts?.now,
    fetchRunsOverride: opts?.fetchRunsOverride,
  });
  activeReviewPromise = p;
  let outcome: Parameters<typeof finishActiveJob>[1] = { status: 'success' };
  try {
    const assessment = await p;
    outcome = {
      status: 'success',
      assessmentId: assessment.id,
    };
    return assessment;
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

export async function runChatReviewAmendment(opts: {
  reportId: string;
  reason?: string;
  allowDemoFallback?: boolean;
  now?: Date;
  fetchRunsOverride?: Parameters<typeof amendWeeklyReviewReport>[0]['fetchRunsOverride'];
}): Promise<AmendReviewResult> {
  if (activeJob) {
    throw new Error('A weekly review is already in progress. Please wait a moment.');
  }
  const runningJob = beginActiveJob('amendment');
  const p = amendWeeklyReviewReport({
    reportId: opts.reportId,
    triggerType: 'manual',
    reason: opts.reason,
    force: true,
    allowDemoFallback: opts.allowDemoFallback ?? true,
    now: opts.now,
    fetchRunsOverride: opts.fetchRunsOverride,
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
