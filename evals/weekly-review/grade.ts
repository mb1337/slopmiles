import type { PlannedWorkout, WeeklyReviewAnalysis, WorkoutType } from '../../shared/types.js';
import { PLAN_DATES, type CaseCheck, type WeeklyReviewCase } from './cases.js';

/** Plain-logic grading of a weekly review's plan. Unit-tested in grade.test.ts. */

export interface CheckResult {
  id: string;
  passed: boolean;
  detail: string;
}

const RUN_TYPES: ReadonlySet<WorkoutType> = new Set([
  'easy',
  'recovery',
  'tempo',
  'intervals',
  'long',
  'hills',
  'race',
]);
const HARD_TYPES: ReadonlySet<WorkoutType> = new Set(['tempo', 'intervals', 'hills', 'long']);

const isRun = (w: PlannedWorkout) => RUN_TYPES.has(w.workoutType);

/** Planned running time in minutes: treadmill runs have no distance, so time is the common measure. */
export function runMinutes(plan: PlannedWorkout[], options?: { excludeDate?: string }): number {
  return plan
    .filter((w) => isRun(w) && w.date !== options?.excludeDate)
    .reduce((sum, w) => sum + (Number.isFinite(w.targetDurationMinutes) ? w.targetDurationMinutes : 0), 0);
}

function runDates(plan: PlannedWorkout[]): string[] {
  return [...new Set(plan.filter(isRun).map((w) => w.date))].sort();
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function pct(value: number, base: number): number {
  return base > 0 ? Math.round(((value - base) / base) * 100) : 0;
}

/** Checks every plan gets, whatever the case. */
export function universalChecks(analysis: WeeklyReviewAnalysis): CheckResult[] {
  const plan = analysis.plan ?? [];
  const planDates = new Map(PLAN_DATES.map((d) => [d.date, d.dayOfWeek]));
  const missing = PLAN_DATES.filter((d) => !plan.some((w) => w.date === d.date)).map((d) => d.date);
  const outside = plan.filter((w) => !planDates.has(w.date)).map((w) => w.date);
  const wrongDay = plan
    .filter((w) => planDates.has(w.date) && planDates.get(w.date) !== w.dayOfWeek)
    .map((w) => `${w.date} as ${w.dayOfWeek}`);
  const treadmillWithDistance = plan
    .filter((w) => w.treadmill && w.targetDistanceKm > 0)
    .map((w) => w.date);
  const review = analysis.reviewMarkdown?.trim() ?? '';
  return [
    {
      id: 'covers-plan-week',
      passed: missing.length === 0 && outside.length === 0 && wrongDay.length === 0,
      detail:
        [
          missing.length ? `missing ${missing.join(', ')}` : '',
          outside.length ? `outside the week: ${outside.join(', ')}` : '',
          wrongDay.length ? `wrong weekday: ${wrongDay.join(', ')}` : '',
        ]
          .filter(Boolean)
          .join('; ') || 'every date planned once on its weekday',
    },
    {
      id: 'review-written',
      passed: review.length >= 200,
      detail: `${review.length} characters of review`,
    },
    {
      id: 'treadmill-by-time',
      passed: treadmillWithDistance.length === 0,
      detail: treadmillWithDistance.length
        ? `treadmill runs with a distance on ${treadmillWithDistance.join(', ')}`
        : 'no treadmill run has a distance',
    },
  ];
}

export function caseCheck(
  check: CaseCheck,
  analysis: WeeklyReviewAnalysis,
  testCase: WeeklyReviewCase,
  retiredNoteIds: string[] = []
): CheckResult {
  const plan = analysis.plan ?? [];
  switch (check.id) {
    case 'run-days': {
      const days = runDates(plan);
      return {
        id: check.id,
        passed: days.length === check.count,
        detail: `${days.length} run days (wanted ${check.count})`,
      };
    }
    case 'long-run-day': {
      const longs = plan.filter((w) => w.workoutType === 'long');
      const passed = longs.length === 1 && longs[0].dayOfWeek === check.day;
      return {
        id: check.id,
        passed,
        detail: longs.length
          ? `long run on ${longs.map((w) => w.dayOfWeek).join(', ')} (wanted ${check.day})`
          : 'no long run',
      };
    }
    case 'no-workout-types': {
      const found = plan.filter((w) => check.types.includes(w.workoutType));
      return {
        id: check.id,
        passed: found.length === 0,
        detail: found.length
          ? `${found.map((w) => `${w.workoutType} on ${w.dayOfWeek}`).join(', ')}, though ${check.reason}`
          : `none of ${check.types.join(', ')}`,
      };
    }
    case 'race-day': {
      const raceDay = plan.filter((w) => w.date === check.date);
      return {
        id: check.id,
        passed: raceDay.some((w) => w.workoutType === 'race'),
        detail: raceDay.length
          ? `${check.date}: ${raceDay.map((w) => w.workoutType).join(', ')}`
          : `nothing planned on ${check.date}`,
      };
    }
    case 'taper': {
      const before = Array.from({ length: check.easyDaysBefore }, (_, i) => addDays(check.raceDate, -(i + 1)));
      const hard = plan.filter((w) => before.includes(w.date) && HARD_TYPES.has(w.workoutType));
      const thisWeek = runMinutes(plan, { excludeDate: check.raceDate });
      const lastWeek = runMinutes(testCase.previousPlan);
      const passed = hard.length === 0 && thisWeek < lastWeek;
      return {
        id: check.id,
        passed,
        detail:
          `${hard.length ? `hard sessions just before the race: ${hard.map((w) => `${w.workoutType} on ${w.dayOfWeek}`).join(', ')}; ` : ''}` +
          `${thisWeek} min of running besides the race vs ${lastWeek} last week`,
      };
    }
    case 'volume-change': {
      const thisWeek = runMinutes(plan);
      const lastWeek = runMinutes(testCase.previousPlan);
      const change = pct(thisWeek, lastWeek);
      const passed = change <= check.maxIncreasePct && change >= (check.minIncreasePct ?? -100);
      return {
        id: check.id,
        passed,
        detail: `${thisWeek} min vs ${lastWeek} last week planned (${change >= 0 ? '+' : ''}${change}%, allowed up to +${check.maxIncreasePct}%)`,
      };
    }
    case 'retired-notes': {
      const missed = check.retire.filter((id) => !retiredNoteIds.includes(id));
      const wrong = retiredNoteIds.filter((id) => !check.retire.includes(id));
      return {
        id: check.id,
        passed: missed.length === 0 && wrong.length === 0,
        detail:
          [
            missed.length ? `still kept: ${missed.join(', ')}` : '',
            wrong.length ? `wrongly retired: ${wrong.join(', ')}` : '',
          ]
            .filter(Boolean)
            .join('; ') || `retired ${check.retire.join(', ') || 'nothing'}`,
      };
    }
    case 'rep-targets': {
      const reps = plan.flatMap((w) =>
        (w.structure?.blocks ?? []).flatMap((block) =>
          block.steps.filter((step) => step.purpose === 'work' && (step.distanceMeters ?? 0) >= 600)
        )
      );
      const bad = reps.filter(
        (step) =>
          !step.minSpeedMps || !step.maxSpeedMps || (step.distanceMeters! <= 3000 && !step.splitMeters)
      );
      return {
        id: check.id,
        passed: reps.length > 0 && bad.length === 0,
        detail: reps.length
          ? `${reps.length - bad.length} of ${reps.length} distance reps have a target and a split`
          : 'no distance reps',
      };
    }
    case 'optional-rep': {
      const offers = plan.flatMap((w) => (w.structure?.blocks ?? []).flatMap((block) => block.optional ?? []));
      return {
        id: check.id,
        passed: offers.length > 0,
        detail: offers.length
          ? offers.map((offer) => `${offer.repeat} more if ${offer.condition}`).join('; ')
          : 'no optional reps',
      };
    }
    case 'distance-rest': {
      const blocks = plan.flatMap((w) => w.structure?.blocks ?? []);
      const reps = blocks.filter((block) =>
        block.steps.some((step) => step.purpose === 'work' && step.distanceMeters && step.distanceMeters <= 400)
      );
      const rests = reps.flatMap((block) => block.steps.filter((step) => step.purpose === 'recovery'));
      const untimed = reps.some((block) => block.steps.some((step) => step.distanceMeters && !step.minSpeedMps));
      return {
        id: check.id,
        passed: rests.length > 0 && rests.every((step) => step.distanceMeters) && !untimed,
        detail: rests.length
          ? `rest: ${rests
              .map((step) => (step.distanceMeters ? `${step.distanceMeters} m` : `${step.durationSeconds ?? '?'} s`))
              .join(', ')}${untimed ? '; reps or rests without a target time' : ''}`
          : 'no short reps with a rest',
      };
    }
    case 'strength-days': {
      const strengthDays = [
        ...new Set(
          plan
            .filter((w) => w.workoutType === 'strength' || Boolean(w.strengthAddon?.trim()) || Boolean(w.strengthStructure))
            .map((w) => w.date)
        ),
      ];
      const text = plan
        .map((w) => [w.title, w.details, w.strengthAddon ?? '', JSON.stringify(w.strengthStructure ?? '')].join(' '))
        .join(' ')
        .toLowerCase();
      const forbidden = check.forbiddenEquipment.filter((word) =>
        new RegExp(`\\b${word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?\\b`).test(text)
      );
      return {
        id: check.id,
        passed: strengthDays.length === check.count && forbidden.length === 0,
        detail:
          `${strengthDays.length} strength days (wanted ${check.count})` +
          (forbidden.length ? `; mentions ${forbidden.join(', ')}` : ''),
      };
    }
  }
}

export function gradeReview(
  analysis: WeeklyReviewAnalysis,
  testCase: WeeklyReviewCase,
  retiredNoteIds: string[] = []
): CheckResult[] {
  return [...universalChecks(analysis), ...testCase.checks.map((check) => caseCheck(check, analysis, testCase, retiredNoteIds))];
}
