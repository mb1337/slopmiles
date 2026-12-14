import type { StravaRun, UnitPreference } from '../../shared/types';
import { formatClock, formatPaceClock } from '../../shared/format';
import { runBreakdown, type BreakdownSection } from '../../shared/runBreakdown';

const TITLES: Record<BreakdownSection['kind'], string> = {
  segments: 'Segments',
  laps: 'Laps',
  splits: 'Splits',
};

/** The watch's segments or laps, and distance splits, as vertical tables. */
export function RunBreakdown({ run, units }: { run: StravaRun; units: UnitPreference }) {
  const sections = runBreakdown(run, units);
  if (!sections.length) return null;
  const corrected =
    run.correction &&
    (run.correction.overrides.distanceMeters !== undefined ||
      run.correction.overrides.movingTimeSeconds !== undefined);
  return (
    <>
      {sections.map((section) => (
        <BreakdownTable
          key={section.kind}
          title={`${corrected ? 'Original Watch ' : ''}${TITLES[section.kind]}`}
          section={section}
          units={units}
        />
      ))}
    </>
  );
}

function BreakdownTable({
  title,
  section,
  units,
}: {
  title: string;
  section: BreakdownSection;
  units: UnitPreference;
}) {
  const metersPerUnit = units === 'mi' ? 1609.344 : 1000;
  const speeds = section.rows.flatMap((r) => (r.speedMps && r.speedMps > 0 ? [r.speedMps] : []));
  // Scale bars from the full-length rows, so a short final kick doesn't flatten the rest.
  const fullSpeeds = section.rows.flatMap((r) =>
    r.speedMps && r.speedMps > 0 && (r.meters ?? 0) >= metersPerUnit / 2 ? [r.speedMps] : []
  );
  const scale = fullSpeeds.length >= 2 ? fullSpeeds : speeds;
  const scaleMax = Math.max(...scale);
  const scaleMin = Math.min(...scale);
  const hasHeartRate = section.rows.some((r) => r.heartRate && r.heartRate > 0);
  // Faster rows get longer bars; the slowest still shows a stub so every row reads as a bar.
  const barPct = (speed?: number) => {
    if (!speed || speed <= 0) return 0;
    if (scaleMax === scaleMin) return 100;
    const t = Math.min(1, Math.max(0, (speed - scaleMin) / (scaleMax - scaleMin)));
    return 28 + 72 * t;
  };
  const columns = hasHeartRate
    ? 'grid-cols-[1.25rem_3.25rem_2.75rem_2.75rem_minmax(2rem,1fr)_3rem]'
    : 'grid-cols-[1.25rem_3.25rem_2.75rem_2.75rem_minmax(2rem,1fr)]';

  return (
    <div className="mt-3.5" role="table" aria-label={title}>
      <div className="mb-1 text-[0.6875rem] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
        {title}
      </div>
      <div
        role="row"
        className={`grid ${columns} items-center gap-x-2.5 pb-1 text-[0.625rem] font-semibold uppercase tracking-wider text-stone-400 dark:text-stone-500`}
      >
        <span role="columnheader">#</span>
        <span role="columnheader" className="text-right">
          Time
        </span>
        <span role="columnheader" className="text-right">
          {units}
        </span>
        <span role="columnheader" className="text-right">
          /{units}
        </span>
        <span role="columnheader">
          <span className="sr-only">Relative pace</span>
        </span>
        {hasHeartRate && (
          <span role="columnheader" className="text-right">
            HR
          </span>
        )}
      </div>
      {section.rows.map((row) => {
        const pct = barPct(row.speedMps);
        const isFastest = scale.length > 1 && row.speedMps === scaleMax;
        return (
          <div
            key={row.n}
            role="row"
            className={`font-mono-num grid ${columns} items-center gap-x-2.5 border-t border-black/[0.05] py-[0.3125rem] text-[0.75rem] font-semibold text-slop-ink dark:border-white/[0.06]`}
          >
            <span role="cell" className="text-stone-400 dark:text-stone-500">
              {row.n}
            </span>
            <span role="cell" className="text-right">
              {formatClock(row.seconds)}
            </span>
            <span role="cell" className="text-right text-stone-500 dark:text-stone-400">
              {row.meters ? (row.meters / metersPerUnit).toFixed(2) : '—'}
            </span>
            <span role="cell" className="text-right font-bold">
              {row.speedMps ? formatPaceClock(row.speedMps, units) : '—'}
            </span>
            <span role="cell" aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-black/[0.04] dark:bg-white/[0.06]">
              <span
                className={`block h-full rounded-full bg-slop-accent ${isFastest ? '' : 'opacity-45'}`}
                style={{ width: `${pct}%` }}
              />
            </span>
            {hasHeartRate && (
              <span role="cell" className="text-right text-rose-600 dark:text-rose-400">
                {row.heartRate && row.heartRate > 0 ? `${Math.round(row.heartRate)}♥` : ''}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
