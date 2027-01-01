import type {
  PlannedWorkout,
  RunCorrectionFields,
  SyncedRun,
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
import { hasCorrectedDistance, isTreadmillRun } from '../../shared/runCorrections.js';
import { formatVdotSummary } from '../../shared/vdot.js';
import { combineRuns } from '../../shared/workoutSession.js';
import type { WorkoutComparison } from '../../shared/workoutComparison.js';
import { workoutInstructions } from '../../shared/workoutOutline.js';
import { isRunWorkoutType } from '../../shared/workoutUtils.js';
import { WORKOUT_EFFORT_LABELS, type WorkoutEffort } from '../../shared/workoutEffort.js';
import { getAthleteProfile } from '../db.js';
import { getHeartRateProfile } from './appleHealth.js';
import { askDecision, isDecisionsConfigured } from './decisions.js';
import { compareWorkout, describeComparison, loadSessionRuns } from './workoutComparison.js';

const MAX_TEXT_CHARS = 1_000;
const MAX_SPLITS = 40;

const clip = (text: string | undefined) => (text ?? '').trim().slice(0, MAX_TEXT_CHARS);
const bpm = (value: number | undefined) => (value ? `${Math.round(value)} bpm` : '');

function runFacts(run: SyncedRun, units: UnitPreference): [label: string, value: string][] {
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
  snapshot: SyncedRun[],
  updatedRuns: SyncedRun[],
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
export function scoreRunEditImpact(snapshot: SyncedRun[], updatedRuns: SyncedRun[]) {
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

type Fact = [label: string, value: string | undefined];

const TREADMILL_UNRELIABLE = new Set(['Distance', 'Average pace', 'Elevation gain']);
const TREADMILL_CORRECTED_UNRELIABLE = new Set(['Elevation gain']);

const factLines = (facts: Fact[]) =>
  facts.filter(([, value]) => value?.trim()).map(([label, value]) => `- ${label}: ${value?.trim()}`);

/**
 * One recording's facts and splits, leaving out watch distance and pace on an uncorrected treadmill run:
 * one planned on a treadmill, or recorded indoors.
 */
function describeRun(run: SyncedRun, units: UnitPreference, workout: PlannedWorkout): string[] {
  const treadmill = isTreadmillRun(run, workout);
  const splits = treadmill ? [] : (splitsForUnits(run, units) ?? []).slice(0, MAX_SPLITS);
  const facts = runFacts(run, units);
  const unreliable =
    treadmill && hasCorrectedDistance(run) ? TREADMILL_CORRECTED_UNRELIABLE : TREADMILL_UNRELIABLE;
  return [
    ...factLines([
      ...(treadmill ? facts.filter(([label]) => !unreliable.has(label)) : facts),
      // The plan already says so when the run was planned on a treadmill.
      ['Where', treadmill && !workout.treadmill ? 'Indoors, on a treadmill' : ''],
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
  ];
}

/** Several recordings as one session: the totals, then each run in order. */
function describeSession(runs: SyncedRun[], units: UnitPreference, workout: PlannedWorkout): string[] {
  const totals = combineRuns(runs);
  const trustDistance = runs.every((run) => !isTreadmillRun(run, workout) || hasCorrectedDistance(run));
  return [
    `COMPLETED SESSION (recorded as ${runs.length} runs, gaps between them not counted)`,
    ...factLines([
      ['Distance', trustDistance ? formatDistanceFromMeters(totals.distanceMeters, units, 2) : ''],
      ['Moving time', formatDuration(totals.movingTimeSeconds)],
      ['Average pace', totals.averageSpeedMps > 0 && trustDistance ? formatPace(totals.averageSpeedMps, units) : ''],
      ['Average heart rate', bpm(totals.averageHeartrate)],
    ]),
    ...runs.flatMap((run, idx) => [
      '',
      `RUN ${idx + 1} OF ${runs.length}`,
      ...factLines([['Name', clip(run.name)]]),
      ...describeRun(run, units, workout),
    ]),
  ];
}

/** The plan and the completed run or runs side by side, as text. */
export function describeWorkoutAndRuns(options: {
  workout: PlannedWorkout;
  /** In the order they were run. */
  runs: SyncedRun[];
  units: UnitPreference;
  comparison?: WorkoutComparison | null;
  vdotSummary?: string;
  heartRateZones?: string;
}): string {
  const { workout, runs, units } = options;
  const athlete = factLines([
    ['VDOT', options.vdotSummary],
    ['Heart-rate zones', options.heartRateZones],
  ]);

  return [
    'PLANNED WORKOUT',
    ...factLines([
      ['Type', `${workout.workoutType}${workout.treadmill ? ', on a treadmill' : ''}`],
      ['Title', workout.title],
      ['Duration', workout.targetDurationMinutes > 0 ? formatMinutes(workout.targetDurationMinutes) : ''],
      ['Distance', workout.targetDistanceKm > 0 ? formatDistance(workout.targetDistanceKm, units) : ''],
      ['Pace', workout.targetPaceDescription],
      ['Heart rate', workout.targetHrZone],
      ['Details', clip(workoutInstructions(workout, units))],
    ]),
    '',
    ...(runs.length === 1
      ? ['COMPLETED RUN', ...describeRun(runs[0], units, workout)]
      : describeSession(runs, units, workout)),
    ...(options.comparison
      ? ['', 'EACH PLANNED PART AND WHAT WAS RUN', ...describeComparison(options.comparison, units).map((line) => `- ${line}`)]
      : []),
    ...(athlete.length > 0 ? ['', 'ATHLETE', ...athlete] : []),
  ].join('\n');
}

function effortInstructions(runCount: number, hasParts: boolean): string {
  const judging =
    'Judge intensity from heart rate, pace, splits, and how the athlete felt, allowing for hills and heat. Ignore whether it was longer or shorter than planned unless that changed how hard it was.';
  if (hasParts) {
    return `How hard was the completed workout compared with the effort the plan asked for? The plan has separate parts, listed last with what was run for each. Judge mainly by the hard parts: their pace or heart rate against the target, and how many were done. The warmup, recoveries, and cooldown only matter if they were run hard, and whole-run averages mix easy and hard running, so don't compare those with the target. ${judging}`;
  }
  return runCount === 1
    ? `How hard was the completed run compared with the effort the planned workout asked for? ${judging}`
    : `The athlete recorded this workout as several runs, listed in the order they were run, such as a warmup, the main effort, and a cooldown. How hard was the whole session compared with the effort the planned workout asked for? Work out which part of the workout each run was and compare it with what the plan asked of that part, rather than judging by the combined averages. ${judging}`;
}

/** Scores a workout's matched runs against its plan. Null when scoring is off or a run is missing. */
export async function scoreWorkoutEffort(
  report: WeeklyReportRecord,
  workout: PlannedWorkout
): Promise<WorkoutEffort | null> {
  if (!isDecisionsConfigured() || !isRunWorkoutType(workout.workoutType)) return null;
  const runs = loadSessionRuns(workout, report.dataSource);
  if (runs.length === 0) return null;
  const comparison = compareWorkout(workout, report.dataSource, runs);

  // Without watch data the zones are only a guess, so leave them out.
  const profile = getHeartRateProfile(
    workout.date,
    runs[0].source === 'garmin' ? 'garmin' : 'apple_health'
  );
  const heartRateZones =
    profile.maxHrSource === 'default' && !profile.appleZoneStarts
      ? undefined
      : profile.zones.map((z) => `Z${z.zone} ${z.label} ${z.minBpm}-${z.maxBpm}`).join(', ');

  const { value, confidence } = await askDecision(
    describeWorkoutAndRuns({
      workout,
      runs,
      units: getAthleteProfile().units,
      comparison,
      vdotSummary: report.planVdot ? formatVdotSummary(report.planVdot) : undefined,
      heartRateZones,
    }),
    {
      type: 'score',
      instructions: effortInstructions(runs.length, comparison !== null),
      criteria: WORKOUT_EFFORT_LABELS,
    }
  );
  return { score: value, confidence };
}
