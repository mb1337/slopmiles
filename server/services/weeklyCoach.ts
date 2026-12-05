import crypto from 'node:crypto';
import type {
  AthleteProfile,
  CoachMemory,
  GeneratorMode,
  PlannedWorkout,
  RaceEvent,
  RunCorrection,
  ScheduleConfig,
  StravaRun,
  WeeklyReportRecord,
  WeeklyReviewAnalysis,
  WorkoutType,
} from '../../shared/types.js';
import { getScheduleConfig } from '../db.js';
import { checkWorkspaceCoachAvailability, runWorkspaceCoachPrompt } from './aiProvider.js';
import {
  createWeeklyReviewWorkspace,
  type ReviewAmendmentContext,
} from './coachWorkspace.js';

function formatDist(meters: number, units: 'mi' | 'km'): string {
  return units === 'mi'
    ? `${(meters / 1609.344).toFixed(2)} mi`
    : `${(meters / 1000).toFixed(2)} km`;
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
  runs: StravaRun[];
  athlete: AthleteProfile;
  previousReportsCount: number;
  upcomingRacesCount: number;
  memoriesCount: number;
  nextSevenDays: Array<{ dayOfWeek: string; date: string }>;
  lookbackDays: number;
  isInitialReview: boolean;
  amendment?: ReviewAmendmentContext;
}): string {
  const {
    todayIso,
    runs,
    athlete,
    previousReportsCount,
    upcomingRacesCount,
    memoriesCount,
    nextSevenDays,
    lookbackDays,
    isInitialReview,
    amendment,
  } = params;

  const units = athlete.units;
  const totalMeters = runs.reduce((acc, r) => acc + r.distanceMeters, 0);
  const totalMinutes = Math.round(runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60);
  const totalElev = Math.round(runs.reduce((acc, r) => acc + r.totalElevationGainMeters, 0));
  const isMultiWeek = lookbackDays > 7;
  const avgWeeklyMinutes = Math.round(totalMinutes / Math.max(1, lookbackDays / 7));
  const weeksLabel = formatWeeksLabel(lookbackDays);
  const calendarList = nextSevenDays.map((d) => `${d.dayOfWeek} (${d.date})`).join(', ');

  if (amendment) {
    const deltaSummary = summarizeAmendmentChanges(amendment, units);
    const hasRunChanges = amendment.addedRuns.length > 0 || amendment.updatedRuns.length > 0;
    const reviewLabel = isInitialReview ? 'initial baseline review' : 'weekly review';
    const triggerLabel = amendment.autoTriggered
      ? `an **automatic amendment** (${amendment.chatReason || 'previous week data changed'})`
      : amendment.chatReason
        ? `an amendment (requested via Coach Chat: "${amendment.chatReason}")`
        : 'a **scheduled amendment**';
    return `You are a running coach conducting ${triggerLabel} to the athlete's ${reviewLabel} (originally from ${amendment.baseReport.weekEndDate} for the plan week ${calendarList}). Today is ${todayIso}.

## What Changed Since the Prior Review
- Added/changed since ${amendment.sinceIso}: ${deltaSummary}${amendment.chatReason ? `\n- Athlete request: ${amendment.chatReason}` : ''}
- Extended review window: ${amendment.baseReport.weekStartDate} through ${amendment.extendedWeekEndDate} (${lookbackDays} days / ${weeksLabel})
- Full window totals: ${runs.length} runs | ${totalMinutes}m${isMultiWeek ? ` (~${avgWeeklyMinutes}m/wk avg — plan for a single 7-day week)` : ''} | ${formatDist(totalMeters, units)} | +${totalElev}m
- Input files: \`profile.json\`, \`races.json\` (${upcomingRacesCount} upcoming), \`notes.json\` (${memoriesCount} notes), \`context/amendment.json\`

## Workspace Overview
Read \`INSTRUCTIONS.md\` first. \`output/review.json\`, \`output/schedule.json\`, and all 7 files in \`output/workouts/<date>.md\` are **already pre-populated** with the existing review and plan.

## Task
1. Read \`INSTRUCTIONS.md\`, \`context/amendment.json\`, and \`profile.json\` (plus \`races.json\` and \`notes.json\` if non-empty).
2. ${hasRunChanges ? 'Inspect the newly added/updated runs with `node tools/runs.mjs --new --splits` and check updated window totals with `node tools/runs.mjs --summary`.' : 'Review updated window totals with `node tools/runs.mjs --summary` and `node tools/runs.mjs --window --splits`.'}
3. Amend \`output/review.json\` so the review accurately incorporates the extra data across ${amendment.baseReport.weekStartDate}–${amendment.extendedWeekEndDate}.
4. Amend \`output/schedule.json\` and \`output/workouts/<date>.md\` **only where the extra data or athlete request warrants adjustment** (never modify \`readOnly: true\` past/completed days; keep workouts that still fit unchanged).
5. Run \`node tools/validate.mjs\` and fix any errors before finishing.`;
  }

  return `You are a running coach conducting ${
    isInitialReview && isMultiWeek
      ? `an initial baseline review over the last ${lookbackDays} days (${weeksLabel})`
      : `a weekly review over the last ${lookbackDays} days`
  } and building the next 7-day plan (${calendarList}). Today is ${todayIso}.

## Workspace Overview
Read \`INSTRUCTIONS.md\` first.
- Review window totals: ${runs.length} runs | ${totalMinutes}m${isMultiWeek ? ` (~${avgWeeklyMinutes}m/wk avg — plan for a single 7-day week)` : ''} | ${formatDist(totalMeters, units)} | +${totalElev}m
- Input files: \`profile.json\`, \`races.json\` (${upcomingRacesCount} upcoming), \`notes.json\` (${memoriesCount} notes)
- Lookup tools: \`node tools/runs.mjs --window --splits\`, \`node tools/runs.mjs --summary\`${previousReportsCount > 0 ? `, \`node tools/reports.mjs --limit 4 --full\` (${previousReportsCount} prior reviews)` : ''}

## Task
1. Read \`INSTRUCTIONS.md\` and \`profile.json\` (follow \`coachingPhilosophy\` for tone and training design), plus \`races.json\` and \`notes.json\` if non-empty.
2. Inspect the reviewed runs with \`node tools/runs.mjs --window --splits\`${isMultiWeek ? ' and `node tools/runs.mjs --summary`' : ''}${previousReportsCount > 0 ? ', and review recent context with `node tools/reports.mjs --limit 3`' : ''}.
3. Fill \`output/review.json\`, \`output/schedule.json\`, and all 7 Markdown files in \`output/workouts/<date>.md\`.
4. Run \`node tools/validate.mjs\` and fix any errors before finishing.`;
}

function buildDeterministicPreviewAnalysis(
  runs: StravaRun[],
  athlete: AthleteProfile,
  nextSevenDays: Array<{ dayOfWeek: string; date: string }>,
  lookbackDays = 7,
  isInitialReview = false,
  amendment?: ReviewAmendmentContext
): WeeklyReviewAnalysis {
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
  const longestRun = runs.reduce<StravaRun | null>(
    (best, cur) => (!best || cur.movingTimeSeconds > best.movingTimeSeconds ? cur : best),
    null
  );

  const unit = athlete.units;
  const targetMin = Math.max(120, Math.round((Math.max(180, weeklyBaselineMin) * 1.04) / 5) * 5);

  const longDay = athlete.preferredLongRunDay || 'Sunday';
  const equip = athlete.strengthEquipment || 'bodyweight';
  const planTemplates: Array<{
    type: WorkoutType;
    title: string;
    share: number;
    fixedMin?: number;
    pace: string;
    zone: string;
    warmup: string;
    mainSet: string;
    cooldown: string;
    strengthAddon: string;
    rationale: string;
  }> = [
    {
      type: 'easy',
      title: 'Aerobic Base Run',
      share: 0.16,
      pace: unit === 'mi' ? '8:50–9:15 /mi' : '5:30–5:45 /km',
      zone: 'Zone 2 (138–148 bpm)',
      warmup: '5 min brisk walk + dynamic leg swings',
      mainSet: 'Steady conversational running on flat terrain.',
      cooldown: '5 min easy jog + mobility',
      strengthAddon: '',
      rationale: 'Builds steady volume without excess stress.',
    },
    {
      type: 'tempo',
      title: 'Cruise Threshold Intervals',
      share: 0.2,
      pace: unit === 'mi' ? '7:05–7:15 /mi' : '4:24–4:30 /km',
      zone: 'Zone 4 (165–174 bpm)',
      warmup: '15 min easy + 4 x 15s accelerations',
      mainSet: '3 x 10 min at controlled threshold effort with 2 min easy jog recoveries.',
      cooldown: '10 min easy jog',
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
      warmup: '- 5 min hip circles\n- Glute bridges & ankle rocks',
      mainSet: `Using ${equip}:\n- **Single-leg Romanian deadlifts:** 3x10/side\n- **Step-ups:** 3x12/side\n- **Banded monster walks:** 3x15/side\n- **Calf raises:** 3x15/side\n- **Dead bugs:** 3x30s`,
      cooldown: '5 min mobility & stretching',
      strengthAddon: '',
      rationale: 'Builds durability without running impact.',
    },
    {
      type: 'easy',
      title: 'Easy Aerobic + Strides',
      share: 0.17,
      pace: unit === 'mi' ? '8:45–9:10 /mi' : '5:26–5:42 /km',
      zone: 'Zone 2 (140–150 bpm)',
      warmup: '5 min easy jog',
      mainSet: 'Relaxed aerobic minutes followed by 4 x 20s smooth strides.',
      cooldown: '5 min walk + ankle mobility',
      strengthAddon: '',
      rationale: 'Maintains neuromuscular turnover.',
    },
    {
      type: 'recovery',
      title: 'Short Shakeout Run',
      share: 0.12,
      pace: unit === 'mi' ? '9:10–9:35 /mi' : '5:42–5:58 /km',
      zone: 'Zone 1–2 (<142 bpm)',
      warmup: '5 min dynamic drills',
      mainSet: 'Keep effort strictly conversational.',
      cooldown: 'Light stretching',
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
      warmup: 'Optional 15 min walk',
      mainSet: 'Full rest day with light mobility and hydration.',
      cooldown: 'Prioritize sleep',
      strengthAddon: '',
      rationale: 'Supports adaptation and recovery.',
    },
  ];

  const existingPlanByDate = new Map<string, PlannedWorkout>(
    (amendment?.baseReport.analysis.plan ?? []).map((w) => [w.date, w])
  );

  let nonLongIndex = 0;
  const plan: PlannedWorkout[] = nextSevenDays.map((day) => {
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
        warmup: 'First 15 min deliberately easy',
        mainSet: `Steady ${durMin}-minute endurance run.`,
        cooldown: '10 min walk + recovery snack',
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
      warmup: tmpl.warmup,
      mainSet: tmpl.mainSet,
      cooldown: tmpl.cooldown,
      strengthAddon: tmpl.strengthAddon,
      rationale: tmpl.rationale,
      completed: false,
    };
  });

  const sumRunMin = plan
    .filter((p) => !['rest', 'cross', 'strength'].includes(p.workoutType))
    .reduce((acc, p) => acc + p.targetDurationMinutes, 0);
  const sumPlanKm = Math.round(plan.reduce((acc, p) => acc + p.targetDistanceKm, 0) * 10) / 10;
  const amendmentDelta = amendment ? summarizeAmendmentChanges(amendment, unit) : null;

  return {
    headline: amendment
      ? isInitialReview
        ? `Amended initial ${formatWeeksLabel(lookbackDays)} baseline (~${weeklyBaselineMin} min/wk)`
        : `Amended ${weeklyBaselineMin}-minute weekly review`
      : isInitialReview && isMultiWeek
        ? `Initial ${formatWeeksLabel(lookbackDays)} baseline (~${weeklyBaselineMin} min/wk)`
        : `Preview ${weeklyBaselineMin}-minute week`,
    executiveSummary: amendment
      ? `Preview summary (amended with ${amendmentDelta}): Across ${amendment.baseReport.weekStartDate}–${amendment.extendedWeekEndDate} (${lookbackDays} days), you logged ${runs.length} runs totaling ${totalMin} min (~${weeklyBaselineMin} min/week average) with +${Math.round(totalElev)}m elevation${avgHr ? ` and avg HR ${avgHr} bpm` : ''}. Next week targets ${sumRunMin} running minutes.`
      : isMultiWeek
        ? `Preview summary: Across the past ${lookbackDays} days (${formatWeeksLabel(lookbackDays)}), you logged ${runs.length} runs totaling ${totalMin} min (~${weeklyBaselineMin} min/week average) with +${Math.round(totalElev)}m elevation${avgHr ? ` and avg HR ${avgHr} bpm` : ''}. Next week targets ${sumRunMin} running minutes.`
        : `Preview summary: You logged ${runs.length} runs totaling ${totalMin} min (${Math.floor(totalMin / 60)}h ${totalMin % 60}m) with +${Math.round(totalElev)}m elevation${avgHr ? ` and avg HR ${avgHr} bpm` : ''}. Next week targets ${sumRunMin} running minutes.`,
    readinessScore: 81,
    loadStatus: weeklyBaselineMin > 340 ? 'building' : 'optimal',
    weeklyVolumeAssessment: isMultiWeek
      ? `Reviewed ${runs.length} runs over ${lookbackDays} days (${totalMin} min total, ~${weeklyBaselineMin} min/wk average). Next week's target is ${sumRunMin} running minutes.`
      : `Logged ${totalMin} min across ${runs.length} runs. Next week's target is ${sumRunMin} running minutes.`,
    intensityDistribution: 'Preview breakdown (run a live review with agy for full analysis).',
    highlights: [
      `Logged ${runs.length} runs (${totalMin} min total).`,
      longestRun
        ? `Longest session: "${longestRun.name}" (${Math.round(longestRun.movingTimeSeconds / 60)} min).`
        : 'Maintained steady rhythm across scheduled sessions.',
      `Accumulated +${Math.round(totalElev)}m of elevation gain.`,
    ],
    watchouts: [
      athlete.injuriesOrConstraints
        ? `Monitor constraint: ${athlete.injuriesOrConstraints}`
        : 'Verify Antigravity CLI (agy) in Settings to generate a live AI review.',
    ],
    recoveryRecommendations: [
      'Prioritize sleep and hydration around key sessions.',
      'Fuel longer sessions appropriately.',
    ],
    nextWeekFocus: 'Consistent execution toward next week targets',
    nextWeekTargetMinutes: sumRunMin,
    nextWeekTargetDistanceKm: sumPlanKm,
    coachSignoff: 'Preview plan ready — run a live review once agy is available.',
    plan,
  };
}

export interface GenerateReviewResult {
  analysis: WeeklyReviewAnalysis;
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
    memories?: CoachMemory[];
    runCorrections?: RunCorrection[];
    now?: Date;
    amendment?: ReviewAmendmentContext;
  }
): Promise<GenerateReviewResult> {
  const schedule = options?.schedule ?? getScheduleConfig();
  const lookbackDays = options?.lookbackDays ?? schedule.lookbackDays ?? 7;
  const isInitialReview = options?.isInitialReview ?? previousReports.length === 0;
  const now = options?.now ?? new Date();
  const todayIso = getLocalDateIso(now, schedule.timezone);
  const amendment = options?.amendment;
  const nextSevenDays =
    amendment && amendment.baseReport.analysis.plan.length === 7
      ? amendment.baseReport.analysis.plan.map((w) => ({
          dayOfWeek: w.dayOfWeek,
          date: w.date,
        }))
      : getAlignedPlanWeekDates(schedule.dayOfWeek, schedule.timezone, now);
  const memories = options?.memories ?? [];
  const runCorrections = options?.runCorrections ?? [];

  const availability = checkWorkspaceCoachAvailability('weekly_review');
  if (!availability.available) {
    if (options?.allowDemoFallback) {
      return {
        analysis: buildDeterministicPreviewAnalysis(
          runs,
          athlete,
          nextSevenDays,
          lookbackDays,
          isInitialReview,
          amendment
        ),
        generatorMode: 'demo_fallback',
        modelUsed: availability.previewModelLabel,
      };
    }
    throw new Error(availability.unavailableError);
  }

  const workspace = createWeeklyReviewWorkspace({
    todayIso,
    lookbackDays,
    isInitialReview,
    athlete,
    runs,
    previousReports,
    races,
    memories,
    runCorrections,
    nextSevenDays,
    amendment,
  });

  try {
    const upcomingRacesCount = races.filter((r) => r.date >= todayIso).length;
    const prompt = buildWeeklyReviewPrompt({
      todayIso,
      runs,
      athlete,
      previousReportsCount: previousReports.length,
      upcomingRacesCount,
      memoriesCount: memories.length,
      nextSevenDays,
      lookbackDays,
      isInitialReview,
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
            : 'initial review amendment'
        : 'weekly coaching review',
    });

    if (!outcome.available) {
      if (options?.allowDemoFallback) {
        return {
          analysis: buildDeterministicPreviewAnalysis(
            runs,
            athlete,
            nextSevenDays,
            lookbackDays,
            isInitialReview,
            amendment
          ),
          generatorMode: 'demo_fallback',
          modelUsed: outcome.previewModelLabel,
        };
      }
      throw new Error(outcome.unavailableError);
    }

    const analysis = workspace.readAnalysis();
    return {
      analysis,
      generatorMode: outcome.generatorMode,
      modelUsed: outcome.modelUsed,
    };
  } finally {
    workspace.cleanup();
  }
}
