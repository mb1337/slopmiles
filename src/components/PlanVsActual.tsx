import { hasCorrectedDistance, isTreadmillRun } from '../../shared/runCorrections';
import type { MatchedSyncedRun, PlannedWorkout, SyncedRun, UnitPreference } from '../../shared/types';
import {
  comparisonRows,
  type ComparisonRow,
  type WorkoutComparison,
} from '../../shared/workoutComparison';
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

/**
 * The workout's targets next to what its matched run, or several runs combined, recorded. A
 * structured workout compares each part instead of the overall pace, which mixes easy and hard.
 */
export function PlanVsActual({
  workout,
  session,
  comparison,
  runs = [],
  units,
}: {
  workout: PlannedWorkout;
  session: SessionTotals;
  /** Null when the planned parts couldn't be found in the runs. */
  comparison?: WorkoutComparison | null;
  /** The runs in `session`, to tell which were on a treadmill and which have a corrected distance. */
  runs?: ReadonlyArray<SyncedRun | MatchedSyncedRun>;
  units: UnitPreference;
}) {
  const heartRate = session.averageHeartrate ?? 0;
  const paceCue = isMeaningfulMetricLabel(workout, workout.targetPaceDescription)
    ? workout.targetPaceDescription.trim()
    : null;
  const targets: ComparisonRow[] = [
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
      planned: paceCue,
      actual: session.averageSpeedMps > 0 ? formatPace(session.averageSpeedMps, units) : null,
    },
    {
      label: 'Heart rate',
      planned: isMeaningfulMetricLabel(workout, workout.targetHrZone) ? workout.targetHrZone.trim() : null,
      actual: heartRate > 0 ? `${Math.round(heartRate)} bpm` : null,
    },
  ];
  // Planned on a treadmill, or recorded indoors even on a day planned outside.
  const treadmillRuns = runs.filter((run) => isTreadmillRun(run, workout));
  const onTreadmill = Boolean(workout.treadmill) || treadmillRuns.length > 0;
  // Watch distance and pace on a treadmill are guesses, unless the athlete entered each treadmill distance.
  const hideTreadmillDistance =
    onTreadmill && !(treadmillRuns.length > 0 && treadmillRuns.every((run) => hasCorrectedDistance(run)));
  const wholeRunRows = hideTreadmillDistance
    ? targets.map((row) => (row.label === 'Distance' || row.label === 'Pace' ? { ...row, actual: null } : row))
    : targets;
  const rows = (
    workout.structure
      ? [
          ...wholeRunRows.filter(({ label }) => label === 'Duration' || label === 'Distance'),
          ...(comparison ? comparisonRows(comparison, units, paceCue) : []),
        ]
      : wholeRunRows
  ).filter((row) => row.planned || row.actual);

  const hasPaceTarget = Boolean(
    paceCue ||
      workout.structure?.blocks.some((b) =>
        b.steps.some((s) => s.purpose === 'work' && (s.minSpeedMps || s.maxSpeedMps))
      )
  );

  return (
    <>
      <table className="w-full max-w-xl table-fixed text-left text-sm">
        <caption className="sr-only">Planned targets compared with what was recorded</caption>
        <thead>
          <tr className="text-xs">
            <td className="w-24" />
            <th scope="col" className="pb-1.5 pr-3 font-medium text-stone-500 dark:text-stone-400">
              Planned
            </th>
            <th
              scope="col"
              className={`${workout.structure ? 'w-28' : 'w-20'} pb-1.5 font-bold text-emerald-700 dark:text-emerald-400 sm:w-32`}
            >
              Actual
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-black/[0.06] border-t border-black/[0.06] dark:divide-white/[0.08] dark:border-white/[0.08]">
          {rows.map(({ label, planned, actual, note }, idx) => (
            <tr key={idx} className="align-baseline">
              <th scope="row" className="py-2 pr-3 text-xs font-medium text-stone-500 dark:text-stone-400">
                {label}
              </th>
              <td className="font-mono-num break-words py-2 pr-3 font-semibold text-stone-700 dark:text-stone-300">
                <PlannedTarget target={planned ?? '—'} />
              </td>
              <td className="font-mono-num break-words py-2 font-bold text-slop-ink">
                {actual ?? '—'}
                {note && (
                  <span className="block font-sans text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">{note}</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {workout.structure && (comparison === null || comparison?.estimated) && (
        <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
          {comparison === null
            ? `The planned parts couldn't be told apart in this run, so ${onTreadmill || !hasPaceTarget ? "they aren't" : "pace isn't"} compared.`
            : 'Some parts were worked out from changes in your pace.'}
        </p>
      )}
    </>
  );
}
