import crypto from 'node:crypto';
import type {
  AssessmentRecord,
  AssessmentTriggerType,
  AthleteProfile,
  CoachMemory,
  GeneratorMode,
  PlannedWorkout,
  RaceEvent,
  RunCorrection,
  RunNote,
  ScheduleConfig,
  ScheduledAssessment,
  StravaRun,
  WeeklyReportRecord,
  WeeklyReviewAnalysis,
  WorkoutType,
} from '../../shared/types.js';
import { getDayOfWeekName, getFirstPlanDates } from '../../shared/trainingWeeks.js';
import { formatTimestampLocalDateTime } from '../../shared/workoutUtils.js';
import { getScheduleConfig } from '../db.js';
import { checkWorkspaceCoachAvailability, runWorkspaceCoachPrompt } from './aiProvider.js';
import {
  type CoachScheduledAssessmentInput,
  createAssessmentWorkspace,
  createWeeklyReviewWorkspace,
  type ReviewAmendmentContext,
} from './coachWorkspace.js';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function getReviewDayName(dayOfWeek: number): string {
  const idx = ((Math.floor(dayOfWeek) % 7) + 7) % 7;
  return DAY_NAMES[idx] ?? 'Sunday';
}

function formatDist(meters: number, units: 'mi' | 'km'): string {
  return units === 'mi'
    ? `${(meters / 1609.344).toFixed(2)} mi`
    : `${(meters / 1000).toFixed(2)} km`;
}

function formatElev(meters: number, units: 'mi' | 'km'): string {
  return units === 'mi' ? `+${Math.round(meters * 3.28084)} ft` : `+${Math.round(meters)}m`;
}

export function getLocalDateIso(now = new Date(), timezone?: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function getAlignedPlanWeekDates(
  reviewDayOfWeek: number,
  timezone?: string,
  now = new Date()
): Array<{ dayOfWeek: string; date: string }> {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const todayIso = getLocalDateIso(now, timezone);
  const anchor = new Date(`${todayIso}T12:00:00Z`);
  const todayDow = anchor.getUTCDay();

  // Plan week starts the day after reviewDayOfWeek (e.g. Sunday review -> Monday..Sunday plan)
  const normalizedReviewDow = ((Math.floor(reviewDayOfWeek) % 7) + 7) % 7;
  const planStartDow = (normalizedReviewDow + 1) % 7;
  const offsetDays = (planStartDow - todayDow + 7) % 7;

  const result: Array<{ dayOfWeek: string; date: string }> = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(anchor.getTime() + (offsetDays + i) * 86400_000);
    result.push({
      dayOfWeek: days[d.getUTCDay()],
      date: d.toISOString().slice(0, 10),
    });
  }
  return result;
}

function formatWeeksLabel(days: number): string {
  const weeks = days / 7;
  if (Number.isInteger(weeks)) {
    return `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`;
  }
  return `~${weeks.toFixed(1)} weeks`;
}

function summarizeAmendmentChanges(
  amendment: ReviewAmendmentContext,
  units: 'mi' | 'km'
): string {
  const parts: string[] = [];
  if (amendment.addedRuns.length > 0) {
    const addedMin = Math.round(
      amendment.addedRuns.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60
    );
    const addedMeters = amendment.addedRuns.reduce((acc, r) => acc + r.distanceMeters, 0);
    parts.push(
      `${amendment.addedRuns.length} new ${amendment.addedRuns.length === 1 ? 'run' : 'runs'} (${addedMin}m, ${formatDist(addedMeters, units)})`
    );
  }
  if (amendment.updatedRuns.length > 0) {
    parts.push(
      `${amendment.updatedRuns.length} updated ${amendment.updatedRuns.length === 1 ? 'run' : 'runs'}`
    );
  }
  if (amendment.addedOrUpdatedCorrections.length > 0) {
    parts.push(
      `${amendment.addedOrUpdatedCorrections.length} run ${amendment.addedOrUpdatedCorrections.length === 1 ? 'correction' : 'corrections'}`
    );
  }
  if (amendment.addedOrUpdatedMemories.length > 0) {
    parts.push(
      `${amendment.addedOrUpdatedMemories.length} new/updated ${amendment.addedOrUpdatedMemories.length === 1 ? 'note' : 'notes'}`
    );
  }
  if (amendment.addedRaces.length > 0) {
    parts.push(
      `${amendment.addedRaces.length} new ${amendment.addedRaces.length === 1 ? 'race' : 'races'}`
    );
  }
  if (amendment.athleteProfileUpdated) {
    parts.push('updated athlete profile');
  }
  if (amendment.otherContextUpdated && amendment.addedRaces.length === 0 && amendment.addedOrUpdatedMemories.length === 0) {
    parts.push('updated races/notes');
  }
  return parts.length > 0 ? parts.join(', ') : 'updated coaching context';
}

function buildWeeklyReviewPrompt(params: {
  todayIso: string;
  timezone?: string;
  runs: StravaRun[];
  athlete: AthleteProfile;
  previousReportsCount: number;
  previousAssessmentsCount: number;
  upcomingRacesCount: number;
  memoriesCount: number;
  planDates: Array<{ dayOfWeek: string; date: string }>;
  isPartialFirstWeek: boolean;
  hasPlannedPreviousWeek: boolean;
  lookbackDays: number;
  isInitialReview: boolean;
  scheduledAssessment?: ScheduledAssessment | null;
  reviewDayName: string;
  amendment?: ReviewAmendmentContext;
}): string {
  const {
    todayIso,
    timezone,
    runs,
    athlete,
    previousReportsCount,
    previousAssessmentsCount,
    upcomingRacesCount,
    memoriesCount,
    planDates,
    isPartialFirstWeek,
    hasPlannedPreviousWeek,
    lookbackDays,
    isInitialReview,
    scheduledAssessment,
    reviewDayName,
    amendment,
  } = params;

  const units = athlete.units;
  const totalMeters = runs.reduce((acc, r) => acc + r.distanceMeters, 0);
  const totalMinutes = Math.round(runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60);
  const totalElev = runs.reduce((acc, r) => acc + r.totalElevationGainMeters, 0);
  const isMultiWeek = lookbackDays > 7;
  const avgWeeklyMinutes = Math.round(totalMinutes / Math.max(1, lookbackDays / 7));
  const weeksLabel = formatWeeksLabel(lookbackDays);
  const calendarList = planDates.map((d) => `${d.dayOfWeek} (${d.date})`).join(', ');
  const planDaysCount = planDates.length;
  const todayLabel = `${todayIso} (${getDayOfWeekName(todayIso)}${timezone ? `, ${timezone}` : ''})`;

  if (amendment) {
    const deltaSummary = summarizeAmendmentChanges(amendment, units);
    const hasRunChanges = amendment.addedRuns.length > 0 || amendment.updatedRuns.length > 0;
    const hasExistingReview = Boolean(amendment.baseReport.analysis.reviewMarkdown?.trim());
    const reviewLabel = isInitialReview ? 'initial plan' : 'weekly review';
    const sinceLocal = formatTimestampLocalDateTime(amendment.sinceIso, timezone);
    const triggerLabel = amendment.autoTriggered
      ? `an **automatic amendment** (${amendment.chatReason || 'previous week data changed'})`
      : amendment.chatReason
        ? `an amendment (requested via Coach Chat: "${amendment.chatReason}")`
        : 'a **scheduled amendment**';
    return `You are a running coach conducting ${triggerLabel} to the athlete's ${reviewLabel} (originally from ${amendment.baseReport.weekEndDate} for the ${planDaysCount}-day plan ${calendarList}). Today is ${todayLabel}.

## What Changed Since the Prior Review
- Added/changed since ${sinceLocal}: ${deltaSummary}${amendment.chatReason ? `\n- Athlete request: ${amendment.chatReason}` : ''}
- Extended review window: ${amendment.baseReport.weekStartDate} through ${amendment.extendedWeekEndDate} (${lookbackDays} days / ${weeksLabel})
- Full window totals: ${runs.length} runs | ${totalMinutes}m${isMultiWeek ? ` (~${avgWeeklyMinutes}m/wk avg — plan for ${planDaysCount} days)` : ''} | ${formatDist(totalMeters, units)} | ${formatElev(totalElev, units)}
- Input files: \`profile.json\`, \`races.json\` (${upcomingRacesCount} upcoming), \`notes.json\` (${memoriesCount} notes), \`context/amendment.json\`

## Workspace Overview
Read \`INSTRUCTIONS.md\` first. ${hasExistingReview ? '`output/review.md`, ' : ''}\`output/schedule.json\`, and all ${planDaysCount} files in \`output/workouts/<date>.md\` are **already pre-populated** with the existing ${hasExistingReview ? 'review and ' : ''}plan.

## Task
1. Read \`INSTRUCTIONS.md\`, \`context/amendment.json\`, and \`profile.json\` (plus \`races.json\` and \`notes.json\` if non-empty).
2. ${hasRunChanges ? 'Inspect the newly added/updated runs with `node tools/runs.mjs --new --splits` and check updated window totals with `node tools/runs.mjs --summary`.' : 'Review updated window totals with `node tools/runs.mjs --summary` and `node tools/runs.mjs --window --splits`.'}
${hasExistingReview ? `3. Amend \`output/review.md\` (keep it brief) so it accurately incorporates the extra data across ${amendment.baseReport.weekStartDate}–${amendment.extendedWeekEndDate}.\n4.` : '3.'} Amend \`output/schedule.json\` and \`output/workouts/<date>.md\` **only where the extra data or athlete request warrants adjustment** (never modify \`readOnly: true\` past/completed days; keep workouts that still fit unchanged).
${hasExistingReview ? '5.' : '4.'} Run \`node tools/validate.mjs\` and fix any errors before finishing.`;
  }

  if (isInitialReview) {
    return `You are a running coach conducting an **Initial Multi-Week Assessment** over the last ${lookbackDays} days (${weeksLabel}) and building the athlete's **first ${isPartialFirstWeek ? `${planDaysCount}-day partial-week ` : `${planDaysCount}-day `}plan** (${calendarList}). Today is ${todayLabel}.

## Workspace Overview
Read \`INSTRUCTIONS.md\` first.
- Assessment window totals: ${runs.length} runs | ${totalMinutes}m (~${avgWeeklyMinutes}m/wk avg) | ${formatDist(totalMeters, units)} | ${formatElev(totalElev, units)}
- First plan: ${planDaysCount} days${isPartialFirstWeek ? ` (partial intro week — scale volume to ~${planDaysCount}/7 of a normal week)` : ''}
- Input files: \`profile.json\`, \`races.json\` (${upcomingRacesCount} upcoming), \`notes.json\` (${memoriesCount} notes)
- Lookup tools: \`node tools/runs.mjs --summary\`, \`node tools/runs.mjs --window --splits --limit 40\`

## Task
1. Read \`INSTRUCTIONS.md\` and \`profile.json\` (follow \`coachingPhilosophy\` for tone and training design), plus \`races.json\` and \`notes.json\` if non-empty.
2. Inspect the multi-week history with \`node tools/runs.mjs --summary\` and \`node tools/runs.mjs --window --splits --limit 40\`.
3. Write the thorough Initial Assessment to \`output/assessment.md\` (pure Markdown).
4. Fill \`output/schedule.json\` (${planDaysCount} entries) and all ${planDaysCount} Markdown files in \`output/workouts/<date>.md\`.
5. Schedule the next multi-week assessment in \`output/next_assessment.json\` (weekly reviews run on ${reviewDayName}; pick a concrete date strictly after ${todayIso}).
6. Run \`node tools/validate.mjs\` and fix any errors before finishing.`;
  }

  const nextAssessmentLine = scheduledAssessment
    ? `- Next scheduled assessment: ${scheduledAssessment.scheduledDate} (${Math.max(1, Math.round(scheduledAssessment.lookbackDays / 7))}w — "${scheduledAssessment.reason}")`
    : '- Next scheduled assessment: none set yet (set one in `output/next_assessment.json`)';

  return `You are a running coach ${
    hasPlannedPreviousWeek
      ? `conducting a **brief weekly review** of the completed planned week (last ${lookbackDays} days) and building the next ${planDaysCount}-day plan`
      : `building the next ${planDaysCount}-day plan based on recent running (last ${lookbackDays} days — the prior week had no plan, so no weekly review is needed)`
  } (${calendarList}). Today is ${todayLabel}.

## Workspace Overview
Read \`INSTRUCTIONS.md\` first.
- Window totals: ${runs.length} runs | ${totalMinutes}m | ${formatDist(totalMeters, units)} | ${formatElev(totalElev, units)}
${nextAssessmentLine}
- Input files: \`profile.json\`, \`races.json\` (${upcomingRacesCount} upcoming), \`notes.json\` (${memoriesCount} notes)${hasPlannedPreviousWeek ? ', `previous_plan.json`' : ''}
- Lookup tools: \`node tools/runs.mjs --window --splits\`, \`node tools/runs.mjs --summary\`${previousReportsCount > 0 ? `, \`node tools/reports.mjs --limit 4 --full\` (${previousReportsCount} prior reports)` : ''}${previousAssessmentsCount > 0 ? `, \`node tools/assessments.mjs --limit 2 --full\` (${previousAssessmentsCount} assessments)` : ''}

## Task
1. Read \`INSTRUCTIONS.md\`, \`profile.json\`${hasPlannedPreviousWeek ? ', and `previous_plan.json`' : ''} (plus \`races.json\` and \`notes.json\` if non-empty).
2. Inspect the runs with \`node tools/runs.mjs --window --splits\`${previousAssessmentsCount > 0 ? ' and check the active roadmap via `node tools/assessments.mjs --limit 1 --full` if helpful' : ''}.
3. ${hasPlannedPreviousWeek ? `Write a **brief** (~100–180 words) plan-vs-actual review to \`output/review.md\`, then fill \`output/schedule.json\` and all ${planDaysCount} files in \`output/workouts/<date>.md\`.` : `Fill \`output/schedule.json\` and all ${planDaysCount} files in \`output/workouts/<date>.md\`.`}
4. Review \`output/next_assessment.json\` — leave it unchanged if the scheduled assessment date still fits, or update it if you want to reschedule/adjust the next assessment (set \`scheduledDate\` to \`${todayIso}\` if an assessment should run right after this review).
5. Run \`node tools/validate.mjs\` and fix any errors before finishing.`;
}

function buildDeterministicAssessmentMarkdown(params: {
  runs: StravaRun[];
  athlete: AthleteProfile;
  lookbackDays: number;
  windowStartDate: string;
  windowEndDate: string;
  triggerType: AssessmentTriggerType;
  triggerReason?: string;
  race?: RaceEvent;
}): string {
  const { runs, athlete, lookbackDays, windowStartDate, windowEndDate, triggerType, triggerReason, race } =
    params;
  const unit = athlete.units;
  const weeksCount = Math.max(1, Math.round(lookbackDays / 7));
  const totalMin = Math.round(runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60);
  const weeklyAvgMin = Math.round(totalMin / Math.max(1, lookbackDays / 7));
  const totalMeters = runs.reduce((acc, r) => acc + r.distanceMeters, 0);
  const totalElev = Math.round(runs.reduce((acc, r) => acc + r.totalElevationGainMeters, 0));
  const hrRuns = runs.filter((r) => typeof r.averageHeartrate === 'number');
  const avgHr = hrRuns.length
    ? Math.round(hrRuns.reduce((s, r) => s + (r.averageHeartrate ?? 0), 0) / hrRuns.length)
    : null;
  const longestRun = runs.reduce<StravaRun | null>(
    (best, cur) => (!best || cur.movingTimeSeconds > best.movingTimeSeconds ? cur : best),
    null
  );

  const title = race
    ? `${weeksCount}-Week Assessment: ${race.name} (${race.distance})`
    : `${weeksCount}-Week Training Assessment`;

  const lines: string[] = [
    `# ${title}`,
    '',
    `Preview assessment covering **${windowStartDate} – ${windowEndDate}** (~${weeksCount} weeks)${triggerReason ? ` — *${triggerReason}*` : ''}. Across **${runs.length} logged runs**, you accumulated **${totalMin} min** (~**${weeklyAvgMin} min/week** average, **${formatDist(totalMeters, unit)}**) with **+${totalElev}m** elevation gain${avgHr ? ` and an average HR of **${avgHr} bpm**` : ''}.`,
    '',
    '## Multi-Week Snapshot',
    `- **Consistency:** ${runs.length} runs across ${weeksCount} weeks (~${(runs.length / weeksCount).toFixed(1)} runs/week).`,
    `- **Average Weekly Load:** ~${weeklyAvgMin} min/week (${formatDist(totalMeters / weeksCount, unit)}/week).`,
    longestRun
      ? `- **Longest Session:** **${longestRun.name}** (${Math.round(longestRun.movingTimeSeconds / 60)} min, ${formatDist(longestRun.distanceMeters, unit)}).`
      : '- **Longest Session:** No runs recorded in this window yet.',
    '',
    '## Strategic Focus Going Forward',
    '- Anchor easy days at a genuinely conversational effort to support durable weekly progression.',
    athlete.injuriesOrConstraints
      ? `- Protect active constraint: ${athlete.injuriesOrConstraints}`
      : '- Keep weekly volume progressions steady with planned cutback weeks every 3–4 weeks.',
    '- Prioritize sleep, hydration, and fueling on long runs and quality sessions.',
    '',
    '*Preview assessment — verify Antigravity CLI (`agy`) in Settings to generate a live AI assessment.*',
  ];

  return lines.join('\n');
}

function buildDeterministicPreviewAnalysis(
  runs: StravaRun[],
  athlete: AthleteProfile,
  planDates: Array<{ dayOfWeek: string; date: string }>,
  lookbackDays = 7,
  isInitialReview = false,
  hasPlannedPreviousWeek = true,
  windowStartDate?: string,
  windowEndDate?: string,
  amendment?: ReviewAmendmentContext
): { analysis: WeeklyReviewAnalysis; assessmentMarkdown?: string } {
  const totalMin = Math.round(runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60);
  const isMultiWeek = lookbackDays > 7;
  const weeklyBaselineMin = isMultiWeek
    ? Math.round(totalMin / (lookbackDays / 7))
    : totalMin;
  const totalElev = runs.reduce((acc, r) => acc + r.totalElevationGainMeters, 0);
  const hrRuns = runs.filter((r) => r.averageHeartrate);
  const avgHr = hrRuns.length
    ? Math.round(hrRuns.reduce((s, r) => s + (r.averageHeartrate ?? 0), 0) / hrRuns.length)
    : null;

  const unit = athlete.units;
  const fullWeekTargetMin = Math.max(120, Math.round((Math.max(180, weeklyBaselineMin) * 1.04) / 5) * 5);
  const targetMin = fullWeekTargetMin;

  const longDay = athlete.preferredLongRunDay || 'Sunday';
  const equip = athlete.strengthEquipment || 'bodyweight';
  const planTemplates: Array<{
    type: WorkoutType;
    title: string;
    share: number;
    fixedMin?: number;
    pace: string;
    zone: string;
    details: string;
    strengthAddon: string;
    rationale: string;
  }> = [
    {
      type: 'easy',
      title: 'Aerobic Base Run',
      share: 0.16,
      pace: unit === 'mi' ? '8:50–9:15 /mi' : '5:30–5:45 /km',
      zone: 'Zone 2 (138–148 bpm)',
      details:
        'Start with a 5 min brisk walk and dynamic leg swings, then settle into steady conversational running on flat terrain. Finish with 5 min easy jog and light mobility.',
      strengthAddon: '',
      rationale: 'Builds steady volume without excess stress.',
    },
    {
      type: 'tempo',
      title: 'Cruise Threshold Intervals',
      share: 0.2,
      pace: unit === 'mi' ? '7:05–7:15 /mi' : '4:24–4:30 /km',
      zone: 'Zone 4 (165–174 bpm)',
      details: [
        '### Warm-up',
        '15 min easy + 4 x 15s accelerations',
        '',
        '### Main Set',
        '3 x 10 min at controlled threshold effort with 2 min easy jog recoveries.',
        '',
        '### Cool-down',
        '10 min easy jog',
      ].join('\n'),
      strengthAddon: `**20 min post-run strength** (${equip})\n- **Bulgarian split squats:** 3x10/side\n- **Eccentric calf raises:** 3x15/side\n- **Side planks:** 3x30s/side`,
      rationale: 'Develops threshold efficiency alongside scheduled strength work.',
    },
    {
      type: 'strength',
      title: 'Strength & Stability',
      share: 0,
      fixedMin: 30,
      pace: 'Controlled Tempo',
      zone: 'Strength / RPE 6',
      details: [
        '### Warm-up',
        '- 5 min hip circles, glute bridges & ankle rocks',
        '',
        `### Circuit (${equip})`,
        '- **Single-leg Romanian deadlifts:** 3x10/side',
        '- **Step-ups:** 3x12/side',
        '- **Banded monster walks:** 3x15/side',
        '- **Calf raises:** 3x15/side',
        '- **Dead bugs:** 3x30s',
        '',
        '### Cool-down',
        '5 min mobility & stretching',
      ].join('\n'),
      strengthAddon: '',
      rationale: 'Builds durability without running impact.',
    },
    {
      type: 'easy',
      title: 'Easy Aerobic + Strides',
      share: 0.17,
      pace: unit === 'mi' ? '8:45–9:10 /mi' : '5:26–5:42 /km',
      zone: 'Zone 2 (140–150 bpm)',
      details:
        'Start with 5 min easy jog, run relaxed aerobic minutes, and finish with **4 x 20s smooth strides** followed by 5 min walk + ankle mobility.',
      strengthAddon: '',
      rationale: 'Maintains neuromuscular turnover.',
    },
    {
      type: 'recovery',
      title: 'Short Shakeout Run',
      share: 0.12,
      pace: unit === 'mi' ? '9:10–9:35 /mi' : '5:42–5:58 /km',
      zone: 'Zone 1–2 (<142 bpm)',
      details:
        '5 min dynamic drills, then keep effort strictly conversational throughout. Finish with light stretching.',
      strengthAddon: '',
      rationale: 'Preps legs for the long run while keeping fatigue low.',
    },
    {
      type: 'rest',
      title: 'Full Rest & Mobility',
      share: 0,
      fixedMin: 0,
      pace: 'Rest',
      zone: 'Recovery',
      details: 'Full rest day with light mobility, hydration, and sleep. Optional 15 min walk.',
      strengthAddon: '',
      rationale: 'Supports adaptation and recovery.',
    },
  ];

  const existingPlanByDate = new Map<string, PlannedWorkout>(
    (amendment?.baseReport.analysis.plan ?? []).map((w) => [w.date, w])
  );

  let nonLongIndex = 0;
  const plan: PlannedWorkout[] = planDates.map((day) => {
    const existing = existingPlanByDate.get(day.date);
    if (existing) {
      return {
        ...existing,
        dayOfWeek: day.dayOfWeek,
        date: day.date,
      };
    }

    if (day.dayOfWeek === longDay) {
      const durMin = Math.round((targetMin * 0.35) / 5) * 5;
      const distKm = Math.round((durMin / 5.7) * 10) / 10;
      return {
        id: crypto.randomUUID(),
        dayOfWeek: day.dayOfWeek,
        date: day.date,
        title: 'Endurance Long Run',
        workoutType: 'long',
        targetDistanceKm: distKm,
        targetDurationMinutes: durMin,
        targetPaceDescription: unit === 'mi' ? '8:35–9:05 /mi' : '5:20–5:38 /km',
        targetHrZone: 'Zone 2 → low Zone 3 finish',
        details: `Ease into the first 15 min deliberately easy, then settle into a steady ${durMin}-minute endurance run. Finish with a 10 min walk and recovery snack.`,
        strengthAddon: '',
        rationale: 'Builds aerobic endurance.',
        completed: false,
      };
    }

    const tmpl = planTemplates[nonLongIndex % planTemplates.length];
    nonLongIndex++;
    const durMin =
      tmpl.fixedMin !== undefined
        ? tmpl.fixedMin
        : Math.max(20, Math.round((targetMin * tmpl.share) / 5) * 5);
    const distKm = tmpl.share > 0 ? Math.round((durMin / 5.6) * 10) / 10 : 0;
    return {
      id: crypto.randomUUID(),
      dayOfWeek: day.dayOfWeek,
      date: day.date,
      title: tmpl.title,
      workoutType: tmpl.type,
      targetDistanceKm: distKm,
      targetDurationMinutes: durMin,
      targetPaceDescription: tmpl.pace,
      targetHrZone: tmpl.zone,
      details: tmpl.details,
      strengthAddon: tmpl.strengthAddon,
      rationale: tmpl.rationale,
      completed: false,
    };
  });

  const sumRunMin = plan
    .filter((p) => !['rest', 'cross', 'strength'].includes(p.workoutType))
    .reduce((acc, p) => acc + p.targetDurationMinutes, 0);
  const sumPlanKm = Math.round(plan.reduce((acc, p) => acc + p.targetDistanceKm, 0) * 10) / 10;
  const totalMeters = runs.reduce((acc, r) => acc + r.distanceMeters, 0);
  const amendmentDelta = amendment ? summarizeAmendmentChanges(amendment, unit) : null;

  if (isInitialReview && !amendment) {
    const assessmentMarkdown = buildDeterministicAssessmentMarkdown({
      runs,
      athlete,
      lookbackDays,
      windowStartDate: windowStartDate ?? planDates[0]?.date ?? '',
      windowEndDate: windowEndDate ?? planDates[0]?.date ?? '',
      triggerType: 'initial',
    });
    return {
      analysis: {
        reviewMarkdown: '',
        nextWeekTargetMinutes: sumRunMin,
        nextWeekTargetDistanceKm: sumPlanKm,
        plan,
      },
      assessmentMarkdown,
    };
  }

  const shouldHaveReview = amendment
    ? Boolean(amendment.baseReport.analysis.reviewMarkdown?.trim())
    : hasPlannedPreviousWeek;

  if (!shouldHaveReview) {
    return {
      analysis: {
        reviewMarkdown: '',
        nextWeekTargetMinutes: sumRunMin,
        nextWeekTargetDistanceKm: sumPlanKm,
        plan,
      },
    };
  }

  const title = amendment
    ? `Amended Weekly Review (${totalMin} min)`
    : `Weekly Check-In (${totalMin} min)`;

  const reviewMarkdown = [
    `# ${title}`,
    '',
    amendment
      ? `Amended (${amendmentDelta}): You logged **${runs.length} runs** totaling **${totalMin} min** (${formatDist(totalMeters, unit)}, +${Math.round(totalElev)}m${avgHr ? `, avg HR ${avgHr} bpm` : ''}).`
      : `You logged **${runs.length} runs** totaling **${totalMin} min** (${formatDist(totalMeters, unit)}, +${Math.round(totalElev)}m${avgHr ? `, avg HR ${avgHr} bpm` : ''}) against last week's plan.`,
    '',
    `- **Next week target:** ${sumRunMin} running minutes focused on consistent execution.`,
    athlete.injuriesOrConstraints
      ? `- **Watchout:** Monitor ${athlete.injuriesOrConstraints}.`
      : '- **Watchout:** Keep easy days conversational and verify Antigravity CLI (`agy`) in Settings for live AI reviews.',
  ].join('\n');

  return {
    analysis: {
      reviewMarkdown,
      nextWeekTargetMinutes: sumRunMin,
      nextWeekTargetDistanceKm: sumPlanKm,
      plan,
    },
  };
}

export interface GenerateReviewResult {
  analysis: WeeklyReviewAnalysis;
  assessmentMarkdown?: string;
  nextAssessment?: CoachScheduledAssessmentInput;
  scheduledAssessmentUpdate?: CoachScheduledAssessmentInput;
  generatorMode: GeneratorMode;
  modelUsed: string;
}

export async function generateWeeklyCoachingReview(
  runs: StravaRun[],
  athlete: AthleteProfile,
  previousReports: WeeklyReportRecord[],
  races: RaceEvent[] = [],
  options?: {
    allowDemoFallback?: boolean;
    schedule?: ScheduleConfig;
    lookbackDays?: number;
    isInitialReview?: boolean;
    assessments?: AssessmentRecord[];
    scheduledAssessment?: ScheduledAssessment | null;
    previousPlanWorkouts?: PlannedWorkout[];
    hasPlannedPreviousWeek?: boolean;
    planDates?: Array<{ dayOfWeek: string; date: string }>;
    isPartialFirstWeek?: boolean;
    windowStartDate?: string;
    windowEndDate?: string;
    memories?: CoachMemory[];
    runCorrections?: RunCorrection[];
    runNotes?: RunNote[];
    now?: Date;
    amendment?: ReviewAmendmentContext;
  }
): Promise<GenerateReviewResult> {
  const schedule = options?.schedule ?? getScheduleConfig();
  const isInitialReview = options?.isInitialReview ?? previousReports.length === 0;
  const lookbackDays =
    options?.lookbackDays ??
    (isInitialReview ? schedule.assessmentLookbackDays ?? 84 : schedule.lookbackDays ?? 7);
  const now = options?.now ?? new Date();
  const todayIso = getLocalDateIso(now, schedule.timezone);
  const amendment = options?.amendment;
  const reviewDayName = getReviewDayName(schedule.dayOfWeek);

  let planDates: Array<{ dayOfWeek: string; date: string }>;
  let isPartialFirstWeek = Boolean(options?.isPartialFirstWeek);
  if (options?.planDates && options.planDates.length > 0) {
    planDates = options.planDates;
  } else if (amendment && amendment.baseReport.analysis.plan.length > 0) {
    planDates = amendment.baseReport.analysis.plan.map((w) => ({
      dayOfWeek: w.dayOfWeek,
      date: w.date,
    }));
    isPartialFirstWeek = planDates.length < 7;
  } else if (isInitialReview) {
    const firstPlan = getFirstPlanDates(schedule.dayOfWeek, todayIso);
    planDates = firstPlan.dates;
    isPartialFirstWeek = firstPlan.isPartialWeek;
  } else {
    planDates = getAlignedPlanWeekDates(schedule.dayOfWeek, schedule.timezone, now);
    isPartialFirstWeek = false;
  }

  const memories = options?.memories ?? [];
  const runCorrections = options?.runCorrections ?? [];
  const runNotes = options?.runNotes ?? [];
  const assessments = options?.assessments ?? [];
  const previousPlanWorkouts = options?.previousPlanWorkouts ?? [];
  const hasPlannedPreviousWeek =
    options?.hasPlannedPreviousWeek ?? (isInitialReview ? false : previousPlanWorkouts.length > 0);

  const availability = checkWorkspaceCoachAvailability('weekly_review');
  if (!availability.available) {
    if (options?.allowDemoFallback) {
      const preview = buildDeterministicPreviewAnalysis(
        runs,
        athlete,
        planDates,
        lookbackDays,
        isInitialReview,
        hasPlannedPreviousWeek,
        options?.windowStartDate,
        options?.windowEndDate,
        amendment
      );
      return {
        ...preview,
        generatorMode: 'demo_fallback',
        modelUsed: availability.previewModelLabel,
      };
    }
    throw new Error(availability.unavailableError);
  }

  const workspace = createWeeklyReviewWorkspace({
    todayIso,
    timezone: schedule.timezone,
    reviewDayOfWeek: schedule.dayOfWeek,
    lookbackDays,
    isInitialReview,
    athlete,
    runs,
    previousReports,
    assessments,
    scheduledAssessment: options?.scheduledAssessment,
    defaultAssessmentLookbackDays: schedule.assessmentLookbackDays ?? 84,
    reviewDayName,
    races,
    memories,
    runCorrections,
    runNotes,
    planDates,
    isPartialFirstWeek,
    previousPlanWorkouts,
    hasPlannedPreviousWeek,
    amendment,
  });

  try {
    const upcomingRacesCount = races.filter((r) => r.date >= todayIso).length;
    const prompt = buildWeeklyReviewPrompt({
      todayIso,
      timezone: schedule.timezone,
      runs,
      athlete,
      previousReportsCount: previousReports.length,
      previousAssessmentsCount: assessments.length,
      upcomingRacesCount,
      memoriesCount: memories.length,
      planDates,
      isPartialFirstWeek,
      hasPlannedPreviousWeek,
      lookbackDays,
      isInitialReview,
      scheduledAssessment: options?.scheduledAssessment,
      reviewDayName,
      amendment,
    });

    const outcome = await runWorkspaceCoachPrompt({
      task: 'weekly_review',
      cwd: workspace.dir,
      prompt,
      logLabel: amendment
        ? amendment.autoTriggered
          ? 'automatic review amendment'
          : amendment.chatReason
            ? 'chat-triggered review amendment'
            : 'initial plan amendment'
        : isInitialReview
          ? 'initial assessment and first plan'
          : 'weekly coaching review',
    });

    if (!outcome.available) {
      if (options?.allowDemoFallback) {
        const preview = buildDeterministicPreviewAnalysis(
          runs,
          athlete,
          planDates,
          lookbackDays,
          isInitialReview,
          hasPlannedPreviousWeek,
          options?.windowStartDate,
          options?.windowEndDate,
          amendment
        );
        return {
          ...preview,
          generatorMode: 'demo_fallback',
          modelUsed: outcome.previewModelLabel,
        };
      }
      throw new Error(outcome.unavailableError);
    }

    const result = workspace.readResult();
    return {
      analysis: result.analysis,
      ...(result.assessmentMarkdown ? { assessmentMarkdown: result.assessmentMarkdown } : {}),
      ...(result.nextAssessment ? { nextAssessment: result.nextAssessment } : {}),
      ...(result.scheduledAssessmentUpdate
        ? { scheduledAssessmentUpdate: result.scheduledAssessmentUpdate }
        : {}),
      generatorMode: outcome.generatorMode,
      modelUsed: outcome.modelUsed,
    };
  } finally {
    workspace.cleanup();
  }
}

export interface GenerateAssessmentResult {
  markdown: string;
  nextAssessment?: CoachScheduledAssessmentInput;
  generatorMode: GeneratorMode;
  modelUsed: string;
}

export async function generateMultiWeekAssessment(params: {
  runs: StravaRun[];
  athlete: AthleteProfile;
  previousReports: WeeklyReportRecord[];
  previousAssessments: AssessmentRecord[];
  races: RaceEvent[];
  memories: CoachMemory[];
  runCorrections: RunCorrection[];
  runNotes?: RunNote[];
  lookbackDays: number;
  windowStartDate: string;
  windowEndDate: string;
  triggerType?: AssessmentTriggerType;
  triggerReason?: string;
  race?: RaceEvent;
  schedule?: ScheduleConfig;
  todayIso: string;
  allowDemoFallback?: boolean;
}): Promise<GenerateAssessmentResult> {
  const {
    runs,
    athlete,
    previousReports,
    previousAssessments,
    races,
    memories,
    runCorrections,
    runNotes = [],
    lookbackDays,
    windowStartDate,
    windowEndDate,
    triggerType = 'scheduled',
    triggerReason,
    race,
    todayIso,
    allowDemoFallback = true,
  } = params;
  const schedule = params.schedule ?? getScheduleConfig();
  const reviewDayName = getReviewDayName(schedule.dayOfWeek);

  const availability = checkWorkspaceCoachAvailability('weekly_review');
  if (!availability.available) {
    if (allowDemoFallback) {
      return {
        markdown: buildDeterministicAssessmentMarkdown({
          runs,
          athlete,
          lookbackDays,
          windowStartDate,
          windowEndDate,
          triggerType,
          triggerReason,
          race,
        }),
        generatorMode: 'demo_fallback',
        modelUsed: availability.previewModelLabel,
      };
    }
    throw new Error(availability.unavailableError);
  }

  const workspace = createAssessmentWorkspace({
    todayIso,
    timezone: schedule.timezone,
    reviewDayOfWeek: schedule.dayOfWeek,
    windowStartDate,
    windowEndDate,
    lookbackDays,
    triggerType,
    triggerReason,
    race,
    defaultAssessmentLookbackDays: schedule.assessmentLookbackDays ?? 84,
    reviewDayName,
    athlete,
    runs,
    previousReports,
    previousAssessments,
    races,
    memories,
    runCorrections,
    runNotes,
  });

  try {
    const units = athlete.units;
    const totalMeters = runs.reduce((acc, r) => acc + r.distanceMeters, 0);
    const totalMinutes = Math.round(runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60);
    const totalElev = runs.reduce((acc, r) => acc + r.totalElevationGainMeters, 0);
    const weeksLabel = formatWeeksLabel(lookbackDays);
    const avgWeeklyMinutes = Math.round(totalMinutes / Math.max(1, lookbackDays / 7));
    const todayLabel = `${todayIso} (${getDayOfWeekName(todayIso)}${schedule.timezone ? `, ${schedule.timezone}` : ''})`;

    const prompt = `You are a running coach conducting a **scheduled multi-week training assessment**${race ? ` (${race.name} ${race.distance})` : ''} covering ${windowStartDate} through ${windowEndDate} (${lookbackDays} days / ${weeksLabel}). Today is ${todayLabel}.

## Workspace Overview
Read \`INSTRUCTIONS.md\` first.
- Window totals: ${runs.length} runs | ${totalMinutes}m (~${avgWeeklyMinutes}m/wk avg) | ${formatDist(totalMeters, units)} | ${formatElev(totalElev, units)}${triggerReason ? `\n- Focus: ${triggerReason}` : ''}
- Input files: \`profile.json\`, \`races.json\` (${races.length} races), \`notes.json\` (${memories.length} notes)${race ? ', `context/race.json`' : ''}
- Lookup tools: \`node tools/runs.mjs --summary\`, \`node tools/runs.mjs --window --splits --limit 60\`${previousReports.length > 0 ? `, \`node tools/reports.mjs --limit 12 --full\`` : ''}${previousAssessments.length > 0 ? `, \`node tools/assessments.mjs --limit 4 --full\`` : ''}

## Task
1. Read \`INSTRUCTIONS.md\` and \`profile.json\` (plus \`races.json\`, \`notes.json\`${race ? ', and `context/race.json`' : ''}).
2. Inspect the multi-week data with \`node tools/runs.mjs --summary\` and \`node tools/runs.mjs --window --splits --limit 60\`${previousReports.length > 0 ? ', plus `node tools/reports.mjs --limit 8`' : ''}.
3. Write the complete Markdown assessment to \`output/assessment.md\`.
4. Schedule the next multi-week assessment in \`output/next_assessment.json\` (weekly reviews run on ${reviewDayName}; pick a concrete date strictly after ${todayIso}).
5. Run \`node tools/validate.mjs\` and fix any errors before finishing.`;

    const outcome = await runWorkspaceCoachPrompt({
      task: 'weekly_review',
      cwd: workspace.dir,
      prompt,
      logLabel: 'scheduled multi-week assessment',
    });

    if (!outcome.available) {
      if (allowDemoFallback) {
        return {
          markdown: buildDeterministicAssessmentMarkdown({
            runs,
            athlete,
            lookbackDays,
            windowStartDate,
            windowEndDate,
            triggerType,
            triggerReason,
            race,
          }),
          generatorMode: 'demo_fallback',
          modelUsed: outcome.previewModelLabel,
        };
      }
      throw new Error(outcome.unavailableError);
    }

    const result = workspace.readResult();
    return {
      markdown: result.markdown,
      ...(result.nextAssessment ? { nextAssessment: result.nextAssessment } : {}),
      generatorMode: outcome.generatorMode,
      modelUsed: outcome.modelUsed,
    };
  } finally {
    workspace.cleanup();
  }
}
