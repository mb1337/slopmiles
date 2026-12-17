import type { PlannedWorkout, UnitPreference } from '../../shared/types';
import type { SessionTotals } from '../../shared/workoutSession';
import {
  formatDistance,
  formatDistanceFromMeters,
  formatDuration,
  formatMinutes,
  formatPace,
} from '../lib/format';

const REDUNDANT_REST_LABEL_RE = /^(rest(\s+day)?|recovery|n\/?a|none|-+)$/i;

export function isMeaningfulMetricLabel(workout: PlannedWorkout, value?: string): boolean {
  const trimmed = value?.trim();
  if (!trimmed) return false;
  return workout.workoutType !== 'rest' || !REDUNDANT_REST_LABEL_RE.test(trimmed);
}

export function hasWorkoutTargets(workout: PlannedWorkout): boolean {
  return (
    workout.targetDurationMinutes > 0 ||
    workout.targetDistanceKm > 0 ||
    isMeaningfulMetricLabel(workout, workout.targetPaceDescription) ||
    isMeaningfulMetricLabel(workout, workout.targetHrZone)
  );
}

/**
 * A target such as "Z2 (133–147 bpm)". When it doesn't fit on one line, the part in parentheses
 * moves to the next line whole, and ranges never break at their dash.
 */
function PlannedTarget({ target }: { target: string }) {
  const unbroken = target.replace(/–/g, '\u2060–\u2060');
  const [, value, note] = /^(.*\S)\s+(\(.+\))$/.exec(unbroken) ?? [];
  if (!note) return unbroken;
  return (
    <>
      {value} <span className="inline-block">{note}</span>
    </>
  );
}

/** The workout's targets next to what its matched run, or several runs combined, recorded. */
export function PlanVsActual({
  workout,
  session,
  units,
}: {
  workout: PlannedWorkout;
  session: SessionTotals;
  units: UnitPreference;
}) {
  const heartRate = session.averageHeartrate ?? 0;
  const rows: { label: string; planned: string | null; actual: string | null }[] = [
    {
      label: 'Duration',
      planned: workout.targetDurationMinutes > 0 ? formatMinutes(workout.targetDurationMinutes) : null,
      actual: session.movingTimeSeconds > 0 ? formatDuration(session.movingTimeSeconds) : null,
    },
    {
      label: 'Distance',
      planned: workout.targetDistanceKm > 0 ? `~${formatDistance(workout.targetDistanceKm, units)}` : null,
      actual: session.distanceMeters > 0 ? formatDistanceFromMeters(session.distanceMeters, units) : null,
    },
    {
      label: 'Pace',
      planned: isMeaningfulMetricLabel(workout, workout.targetPaceDescription)
        ? workout.targetPaceDescription.trim()
        : null,
      actual: session.averageSpeedMps > 0 ? formatPace(session.averageSpeedMps, units) : null,
    },
    {
      label: 'Heart rate',
      planned: isMeaningfulMetricLabel(workout, workout.targetHrZone) ? workout.targetHrZone.trim() : null,
      actual: heartRate > 0 ? `${Math.round(heartRate)} bpm` : null,
    },
  ].filter((row) => row.planned || row.actual);

  return (
    <table className="w-full max-w-xl table-fixed border-y border-black/[0.07] text-left text-xs dark:border-white/[0.08] sm:text-sm">
      <caption className="sr-only">Planned targets compared with what was recorded</caption>
      <thead>
        <tr className="text-[0.6875rem] uppercase tracking-wider">
          <td className="w-24 sm:w-32" />
          <th scope="col" className="py-2 pr-3 font-medium text-stone-500 dark:text-stone-400">
            Planned
          </th>
          <th scope="col" className="w-20 py-2 font-bold text-emerald-700 dark:text-emerald-400 sm:w-40">
            Actual
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-black/[0.06] border-t border-black/[0.06] dark:divide-white/[0.08] dark:border-white/[0.08]">
        {rows.map(({ label, planned, actual }) => (
          <tr key={label} className="align-baseline">
            <th scope="row" className="py-2 pr-3 text-xs font-medium text-stone-500 dark:text-stone-400">
              {label}
            </th>
            <td className="font-mono-num break-words py-2 pr-3 font-semibold text-stone-700 dark:text-stone-300">
              <PlannedTarget target={planned ?? '—'} />
            </td>
            <td className="font-mono-num break-words py-2 font-bold text-slop-ink">{actual ?? '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
