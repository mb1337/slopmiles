import cron, { type ScheduledTask } from 'node-cron';
import type {
  AssessmentRecord,
  AssessmentTriggerType,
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
let isRunningNow = false;
let activeReviewPromise: Promise<unknown> | null = null;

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
  isRunningNow = true;
  console.log(`[scheduler] Auto-amending review ${job.reportId}: ${job.reason}`);
  const runPromise = (async () => {
    try {
      await amendWeeklyReviewReport({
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
    } catch (err) {
      console.error('[scheduler] Auto-amendment failed:', err);
    } finally {
      isRunningNow = false;
      activeReviewPromise = null;
      drainPendingAutoAmend();
    }
  })();
  activeReviewPromise = runPromise;
}

function drainPendingAutoAmend(): void {
  if (isRunningNow || !pendingAutoAmend) return;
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
      if (isRunningNow) {
        console.log('[scheduler] Skipping overlapping scheduled run.');
        return;
      }
      isRunningNow = true;
      console.log(`[scheduler] Triggering scheduled weekly Strava + Gemini review (${expr})`);
      const p = (async () => {
        try {
          await runWeeklyReviewJob({ triggerType: 'scheduled', allowDemoFallback: true });
        } catch (err) {
          console.error('[scheduler] Scheduled weekly review failed:', err);
        } finally {
          isRunningNow = false;
          activeReviewPromise = null;
          drainPendingAutoAmend();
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
    isRunningNow,
    recentLogs: listSchedulerLogs(20),
  };
}

export async function runManualOrWebhookReview(
  triggerType: 'manual' | 'webhook',
  opts?: { allowDemoFallback?: boolean; lookbackDaysOverride?: number }
): Promise<WeeklyReviewJobResult> {
  if (isRunningNow) {
    throw new Error('A review or assessment is already in progress. Please wait a moment.');
  }
  isRunningNow = true;
  const p = runWeeklyReviewJob({
    triggerType,
    allowDemoFallback: opts?.allowDemoFallback ?? true,
    lookbackDaysOverride: opts?.lookbackDaysOverride,
  });
  activeReviewPromise = p;
  try {
    return await p;
  } finally {
    isRunningNow = false;
    activeReviewPromise = null;
    drainPendingAutoAmend();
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
  if (isRunningNow) {
    throw new Error('A review or assessment is already in progress. Please wait a moment.');
  }
  isRunningNow = true;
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
  try {
    return await p;
  } finally {
    isRunningNow = false;
    activeReviewPromise = null;
    drainPendingAutoAmend();
  }
}

export async function runChatReviewAmendment(opts: {
  reportId: string;
  reason?: string;
  allowDemoFallback?: boolean;
  now?: Date;
  fetchRunsOverride?: Parameters<typeof amendWeeklyReviewReport>[0]['fetchRunsOverride'];
}): Promise<AmendReviewResult> {
  if (isRunningNow) {
    throw new Error('A weekly review is already in progress. Please wait a moment.');
  }
  isRunningNow = true;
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
  try {
    return await p;
  } finally {
    isRunningNow = false;
    activeReviewPromise = null;
    drainPendingAutoAmend();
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

  if (isRunningNow) {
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
