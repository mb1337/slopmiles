import type {
  PlannedWorkout,
  RunCorrectionFields,
  StravaRun,
  UnitPreference,
  WeeklyReportRecord,
} from '../../shared/types.js';
import {
  formatDistance,
  formatDistanceFromMeters,
  formatDuration,
  formatElevation,
  formatMinutes,
  formatPace,
} from '../../shared/format.js';
import { splitsForUnits } from '../../shared/runBreakdown.js';
import { formatVdotSummary } from '../../shared/vdot.js';
import { isRunWorkoutType } from '../../shared/workoutUtils.js';
import { WORKOUT_EFFORT_LABELS, type WorkoutEffort } from '../../shared/workoutEffort.js';
import { getAthleteProfile, getSyncedRunById } from '../db.js';
import { getHeartRateProfile } from './appleHealth.js';
import { askDecision, isDecisionsConfigured } from './decisions.js';

const MAX_TEXT_CHARS = 1_000;
const MAX_SPLITS = 40;

const clip = (text: string | undefined) => (text ?? '').trim().slice(0, MAX_TEXT_CHARS);
const bpm = (value: number | undefined) => (value ? `${Math.round(value)} bpm` : '');

function runFacts(run: StravaRun, units: UnitPreference): [label: string, value: string][] {
  return [
    ['Activity type', run.sportType],
    ['Distance', formatDistanceFromMeters(run.distanceMeters, units, 2)],
    ['Moving time', formatDuration(run.movingTimeSeconds)],
    ['Average pace', run.averageSpeedMps > 0 ? formatPace(run.averageSpeedMps, units) : ''],
    ['Elevation gain', formatElevation(run.totalElevationGainMeters, units)],
    ['Average heart rate', bpm(run.averageHeartrate)],
    ['Max heart rate', bpm(run.maxHeartrate)],
    ['Perceived exertion (1-10)', run.perceivedExertion ? String(run.perceivedExertion) : ''],
    ['Description', clip(run.description)],
  ];
}

const describeOverrides = (overrides: RunCorrectionFields | undefined) =>
  Object.keys(overrides ?? {}).join(', ');

/** Each edited run with only the facts that changed since the review was written. */
export function describeRunEdits(
  snapshot: StravaRun[],
  updatedRuns: StravaRun[],
  units: UnitPreference
): string {
  const previousById = new Map(snapshot.map((run) => [run.id, run]));
  return updatedRuns
    .map((run) => {
      const previous = previousById.get(run.id);
      const before = new Map(previous ? runFacts(previous, units) : []);
      const changes = runFacts(run, units)
        .filter(([label, value]) => before.get(label) !== value)
        .map(([label, value]) => `- ${label}: ${before.get(label) || '(none)'} -> ${value || '(none)'}`);
      const reason = clip(run.correction?.reason);
      if (reason !== clip(previous?.correction?.reason)) {
        changes.push(
          `- Correction note: ${reason || '(removed)'}${
            run.correction ? ` (corrects: ${describeOverrides(run.correction.overrides) || 'nothing'})` : ''
          }`
        );
      }
      return [
        `Run on ${(run.startDateLocal ?? run.startDate).slice(0, 10)}, ${formatDistanceFromMeters(run.distanceMeters, units)} in ${formatDuration(run.movingTimeSeconds)}. Changes:`,
        ...(changes.length > 0 ? changes : ['- Only tiny differences, too small to show']),
      ].join('\n');
    })
    .join('\n\n');
}

/** How likely it is (0–1) that edits to already reviewed runs would change the coaching. */
export function scoreRunEditImpact(snapshot: StravaRun[], updatedRuns: StravaRun[]) {
  return askDecision(describeRunEdits(snapshot, updatedRuns, getAthleteProfile().units), {
    type: 'noul',
    instructions:
      "A running coach already reviewed the athlete's week and planned the next one. Since then these runs were edited. Would the edits change the coach's review or plan?",
    criteria: {
      true_description:
        'They reveal something that matters to training: pain, injury, illness, fatigue, a very different effort, a race or hard workout, or a meaningful change in distance, time, pace, or heart rate.',
      false_description:
        'They are cosmetic or trivial: typos, wording, emoji, gear, weather or scenery remarks, or small differences in distance, time, elevation, or heart rate.',
    },
  });
}

/** The plan and the run side by side, as text. */
export function describeWorkoutAndRun(options: {
  workout: PlannedWorkout;
  run: StravaRun;
  units: UnitPreference;
  vdotSummary?: string;
  heartRateZones?: string;
}): string {
  const { workout, run, units } = options;
  const lines = (facts: [string, string | undefined][]) =>
    facts.filter(([, value]) => value?.trim()).map(([label, value]) => `- ${label}: ${value?.trim()}`);
  const splits = (splitsForUnits(run, units) ?? []).slice(0, MAX_SPLITS);
  const athlete = lines([
    ['VDOT', options.vdotSummary],
    ['Heart-rate zones', options.heartRateZones],
  ]);

  return [
    'PLANNED WORKOUT',
    ...lines([
      ['Type', workout.workoutType],
      ['Title', workout.title],
      ['Duration', workout.targetDurationMinutes > 0 ? formatMinutes(workout.targetDurationMinutes) : ''],
      ['Distance', workout.targetDistanceKm > 0 ? formatDistance(workout.targetDistanceKm, units) : ''],
      ['Pace', workout.targetPaceDescription],
      ['Heart rate', workout.targetHrZone],
      ['Details', clip(workout.details)],
    ]),
    '',
    'COMPLETED RUN',
    ...lines([
      ...runFacts(run, units),
      ['Temperature', run.health?.temperatureC !== undefined ? `${Math.round(run.health.temperatureC)} C` : ''],
      [
        'Minutes in heart-rate zones 1-5',
        run.health?.hrZoneSeconds?.map((seconds) => Math.round(seconds / 60)).join(', '),
      ],
      ['Athlete notes', clip(run.notes?.map((note) => note.content).join('\n'))],
    ]),
    ...(splits.length > 0
      ? [
          '- Splits:',
          ...splits.map(
            (split) =>
              `  ${split.splitNumber}. ${formatPace(split.averageSpeedMps, units)}${
                split.averageHeartrate ? `, ${bpm(split.averageHeartrate)}` : ''
              }`
          ),
        ]
      : []),
    ...(athlete.length > 0 ? ['', 'ATHLETE', ...athlete] : []),
  ].join('\n');
}

/** Scores a matched run's effort against its plan. Null when scoring is off or there is no match. */
export async function scoreWorkoutEffort(
  report: WeeklyReportRecord,
  workout: PlannedWorkout
): Promise<WorkoutEffort | null> {
  const runId = workout.matchedRun?.runId;
  if (!isDecisionsConfigured() || !runId || !isRunWorkoutType(workout.workoutType)) return null;
  const run = getSyncedRunById(runId, report.dataSource);
  if (!run) return null;

  // Without Apple Health data the zones are only a guess, so leave them out.
  const profile = getHeartRateProfile(workout.date);
  const heartRateZones =
    profile.maxHrSource === 'default'
      ? undefined
      : profile.zones.map((z) => `Z${z.zone} ${z.label} ${z.minBpm}-${z.maxBpm}`).join(', ');

  const { value, confidence } = await askDecision(
    describeWorkoutAndRun({
      workout,
      run,
      units: getAthleteProfile().units,
      vdotSummary: report.planVdot ? formatVdotSummary(report.planVdot) : undefined,
      heartRateZones,
    }),
    {
      type: 'score',
      instructions:
        'How hard was the completed run compared with the effort the planned workout asked for? Judge intensity from heart rate, pace, splits, and how the athlete felt, allowing for hills and heat. Ignore whether it was longer or shorter than planned unless that changed how hard it was.',
      criteria: WORKOUT_EFFORT_LABELS,
    }
  );
  return { score: value, confidence };
}
