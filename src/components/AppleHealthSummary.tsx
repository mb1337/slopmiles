import { HeartPulse, Smartphone } from 'lucide-react';
import type { AppleHealthStatus } from '../../shared/types';
import { formatShortDate, formatTimeAgo } from '../lib/format';

/** Read-only Apple Health status: the iOS app turns it on and uploads the data. */
export function AppleHealthSummary({
  status,
  active,
}: {
  status: AppleHealthStatus | undefined;
  active: boolean;
}) {
  const stats: Array<[string, string]> = status
    ? [
        ['Workouts', String(status.workoutsCount)],
        ['Runs', String(status.runsCount)],
        ['Days of metrics', String(status.dailyMetricsCount)],
      ]
    : [];
  return (
    <div className="mt-5 space-y-3 rounded-xl border border-black/[0.08] bg-slop-panel/60 p-4 dark:border-white/[0.1]">
      <div className="flex items-center gap-2">
        <HeartPulse className="h-4 w-4 text-rose-500" />
        <span className="font-display text-sm font-bold text-slop-ink">Apple Health</span>
        {active && (
          <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300">
            Replacing Strava
          </span>
        )}
      </div>
      <p className="text-xs text-stone-600 dark:text-stone-400">
        The SlopMiles iOS app uploads your Apple Watch workouts, heart rate, running dynamics,
        sleep, HRV and other daily metrics. While Apple Health is active it replaces Strava, and
        your coach gets extra tools for the richer data. Turn it on or off in the iOS app under
        Settings → Connection.
      </p>
      {status?.hasData && (
        <>
          <div className="grid grid-cols-3 gap-2">
            {stats.map(([label, value]) => (
              <div key={label} className="rounded-lg bg-slop-panel px-3 py-2">
                <div className="text-[10px] font-bold tracking-wide text-stone-500 uppercase">
                  {label}
                </div>
                <div className="font-mono-num text-base font-bold text-slop-ink">{value}</div>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-stone-400">
            {status.lastSyncAt && <span>Last upload {formatTimeAgo(status.lastSyncAt)}</span>}
            {status.earliestWorkoutDate && status.latestWorkoutDate && (
              <span>
                Workouts {formatShortDate(status.earliestWorkoutDate)} –{' '}
                {formatShortDate(status.latestWorkoutDate)}
              </span>
            )}
            {status.deviceLabel && (
              <span className="inline-flex items-center gap-1">
                <Smartphone className="h-3 w-3" />
                {status.deviceLabel}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
