import type { PlannedWorkout, WeeklyReviewAnalysis, WorkoutType } from '../../shared/types.js';
import { allWorkouts } from '../../shared/doubles.js';
import { allowsStepMeters } from '../../shared/courses.js';
import { workoutInstructions, workoutOutline } from '../../shared/workoutOutline.js';
import { flattenStructure } from '../../shared/workoutStructure.js';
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

/** "Easy 5" and "Long run 11" name miles; "Easy 40 min" doesn't. */
const DISTANCE_TITLE_RE = /\b(?:easy|long|recovery|steady|run)\s+\d{1,2}(?:\.\d+)?\b(?!\s*(?:[×x:%–-]|min|s\b|sec|h))/i;
/** "6 × 800 m", "4x1 mi": reps to run by distance. "3 × 10 min at 10K effort" isn't. */
const DISTANCE_REPS_RE = /\b\d+\s*[x×]\s*\d+(?:\.\d+)?[\s-]?(?:mi|miles?|km|k|m|meters?)\b/i;

const isRun = (w: PlannedWorkout) => RUN_TYPES.has(w.workoutType);

/** Planned running time in minutes: treadmill runs have no distance, so time is the common measure. */
export function runMinutes(plan: PlannedWorkout[], options?: { excludeDate?: string }): number {
  return allWorkouts(plan)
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
  // The app drops steps that break the rule, so a structured session without them shows it too.
  const unmeasured = plan.filter((w) => {
    if (!isRun(w) || w.treadmill) return false;
    const hasBadStep =
      Boolean(w.structure) &&
      flattenStructure(w.structure!, { withOptional: true }).some(
        (step) => step.distanceMeters && !allowsStepMeters(w, step.distanceMeters, step.kind)
      );
    if (hasBadStep) return true;
    return (
      !w.track &&
      !w.course &&
      w.workoutType !== 'race' &&
      (DISTANCE_REPS_RE.test(`${w.title}\n${workoutInstructions(w, 'mi')}`) || DISTANCE_TITLE_RE.test(w.title))
    );
  });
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
    {
      id: 'distance-only-where-measured',
      passed: unmeasured.length === 0,
      detail: unmeasured.length
        ? `runs by distance away from a track or course: ${unmeasured.map((w) => `${w.date} "${w.title}"`).join(', ')}`
        : 'only runs on a track or measured course go by distance',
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
    case 'second-runs': {
      const days = plan.filter((w) => w.secondRun);
      const hard = days.filter((w) => w.secondRun && HARD_TYPES.has(w.secondRun.workoutType));
      return {
        id: check.id,
        passed: days.length >= check.min && days.length <= check.max && hard.length === 0,
        detail: days.length
          ? `second runs on ${days.map((w) => `${w.dayOfWeek} (${w.secondRun?.title})`).join(', ')}`
          : 'no second runs',
      };
    }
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
    case 'review-mentions': {
      const passed = check.pattern.test(analysis.reviewMarkdown ?? '');
      return { id: check.id, passed, detail: `the review ${passed ? 'mentions' : 'never mentions'} ${check.what}` };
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
    case 'belt-speeds': {
      const structured = plan.filter((w) => w.treadmill && w.structure);
      const without = structured.flatMap((w) =>
        flattenStructure(w.structure!)
          .filter((step) => !step.minSpeedMps)
          .map((step) => `${step.kind} on ${w.dayOfWeek}`)
      );
      return {
        id: check.id,
        passed: structured.length > 0 && without.length === 0,
        detail: !structured.length
          ? 'no structured treadmill run'
          : without.length
            ? `no belt speed: ${[...new Set(without)].join(', ')}`
            : 'every treadmill step has a belt speed',
      };
    }
    case 'on-track':
    case 'no-track': {
      const onTrack = plan.filter((w) => w.track);
      return {
        id: check.id,
        passed: check.id === 'on-track' ? onTrack.length > 0 : onTrack.length === 0,
        detail: onTrack.length ? `on a track: ${onTrack.map((w) => `${w.date} "${w.title}"`).join(', ')}` : 'no run is on a track',
      };
    }
    case 'on-course': {
      const there = plan.filter((w) => w.course?.id === check.courseId);
      const byDistance = there.filter((w) =>
        w.structure?.blocks.some((block) => block.steps.some((step) => step.purpose === 'work' && step.distanceMeters))
      );
      return {
        id: check.id,
        passed: byDistance.length > 0,
        detail: there.length ? `${there.length} on the course, ${byDistance.length} with reps by distance` : 'nothing on the course',
      };
    }
    case 'exercise-descriptions': {
      const steps = plan.flatMap((w) =>
        (w.strengthStructure?.blocks ?? []).flatMap((block) => block.steps.filter((step) => step.purpose === 'work'))
      );
      const missing = [...new Set(steps.filter((step) => !step.description).map((step) => step.name))];
      return {
        id: check.id,
        passed: steps.length > 0 && missing.length === 0,
        detail: steps.length === 0 ? 'no strength steps' : missing.length ? `no description: ${missing.join(', ')}` : `${steps.length} described`,
      };
    }
    case 'descriptions': {
      const structured = plan.filter((w) => w.structure || w.strengthStructure);
      const texts = (w: PlannedWorkout) => [
        w.description,
        ...[{ structure: w.structure }, { strengthStructure: w.strengthStructure }].flatMap((steps) =>
          workoutOutline(steps, 'mi').flatMap((part) => [part.description, ...part.steps.map((step) => step.description)])
        ),
      ].filter((text) => text !== undefined);
      const silent = structured.filter((w) => texts(w).length === 0);
      const markdown = plan.filter((w) => w.details || texts(w).some((text) => /\*\*|^[-#] /.test(text)));
      const problem = [
        silent.length ? `nothing said about ${silent.map((w) => `"${w.title}"`).join(', ')}` : '',
        markdown.length ? `Markdown in ${markdown.map((w) => `"${w.title}"`).join(', ')}` : '',
      ].filter(Boolean);
      return {
        id: check.id,
        passed: problem.length === 0,
        detail: problem.join('; ') || `${structured.length} workouts with steps described`,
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
        .map((w) => [w.title, w.description ?? '', w.details, w.strengthAddon ?? '', JSON.stringify(w.strengthStructure ?? '')].join(' '))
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
  // Nobody gets a second run that they didn't ask for.
  const checks: CaseCheck[] = testCase.checks.some(({ id }) => id === 'second-runs')
    ? testCase.checks
    : [...testCase.checks, { id: 'second-runs', min: 0, max: 0 }];
  return [...universalChecks(analysis), ...checks.map((check) => caseCheck(check, analysis, testCase, retiredNoteIds))];
}
