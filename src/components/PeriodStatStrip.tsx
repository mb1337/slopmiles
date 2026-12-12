import type { UnitPreference } from '../../shared/types';
import { formatDistance, formatElevation, formatPace } from '../lib/format';

interface PeriodStatStripProps {
  runsCount: number;
  totalDistanceKm: number;
  avgSpeedMps: number;
  totalElevationMeters: number;
  avgHeartrate: number | null;
  units: UnitPreference;
}

export function PeriodStatStrip({
  runsCount,
  totalDistanceKm,
  avgSpeedMps,
  totalElevationMeters,
  avgHeartrate,
  units,
}: PeriodStatStripProps) {
  return (
    <div className="grid shrink-0 grid-cols-4 gap-3 border-t border-black/[0.07] pt-3 text-xs dark:border-white/[0.08] sm:gap-6 sm:border-l sm:border-t-0 sm:pl-6 sm:pt-0">
      <div className="min-w-0">
        <div className="text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">
          Distance
        </div>
        <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-slop-ink sm:text-sm">
          {formatDistance(totalDistanceKm, units)}
        </div>
        <div className="text-[0.6875rem] text-stone-500 dark:text-stone-400">
          {runsCount} {runsCount === 1 ? 'run' : 'runs'}
        </div>
      </div>
      <div className="min-w-0">
        <div className="text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">
          Avg Pace
        </div>
        <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-slop-ink sm:text-sm">
          {formatPace(avgSpeedMps, units)}
        </div>
      </div>
      <div className="min-w-0">
        <div className="text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">
          Elevation
        </div>
        <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-slop-ink sm:text-sm">
          +{formatElevation(totalElevationMeters, units)}
        </div>
      </div>
      <div className="min-w-0">
        <div className="text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">
          Avg HR
        </div>
        <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-slop-ink sm:text-sm">
          {avgHeartrate ? `${Math.round(avgHeartrate)} bpm` : '—'}
        </div>
      </div>
    </div>
  );
}
