import cron, { type ScheduledTask } from 'node-cron';
import type { ScheduleConfig, SchedulerStatus } from '../../shared/types.js';
import { getScheduleConfig, listSchedulerLogs } from '../db.js';
import { runWeeklyReviewJob } from './reviewEngine.js';

let activeTask: ScheduledTask | null = null;
let isRunningNow = false;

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
      try {
        await runWeeklyReviewJob({ triggerType: 'scheduled', allowDemoFallback: true });
      } catch (err) {
        console.error('[scheduler] Scheduled weekly review failed:', err);
      } finally {
        isRunningNow = false;
      }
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
) {
  if (isRunningNow) {
    throw new Error('A weekly review is already in progress. Please wait a moment.');
  }
  isRunningNow = true;
  try {
    return await runWeeklyReviewJob({
      triggerType,
      allowDemoFallback: opts?.allowDemoFallback ?? true,
      lookbackDaysOverride: opts?.lookbackDaysOverride,
    });
  } finally {
    isRunningNow = false;
  }
}
