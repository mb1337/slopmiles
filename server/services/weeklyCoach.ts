import crypto from 'node:crypto';
import type {
  AssessmentRecord,
  AssessmentTriggerType,
  AthleteProfile,
  CoachMemory,
  GeneratorMode,
  MacrocycleRoadmap,
  PlannedWorkout,
  ProposedRoadmapDraft,
  RaceEvent,
  RoadmapPhase,
  RunCorrection,
  RunNote,
  ScheduleConfig,
  SyncedRun,
  WeeklyReportRecord,
  WeeklyReviewAnalysis,
  WorkoutType,
} from '../../shared/types.js';
import { formatDistanceFromMeters } from '../../shared/format.js';
import { addDaysIso, diffDaysIso, getDayOfWeekName, getFirstPlanDates } from '../../shared/trainingWeeks.js';
import { formatTimestampLocalDateTime, getLocalDateIso } from '../../shared/workoutUtils.js';
import type { VdotDraft } from '../../shared/vdot.js';
import {
  failCoachRun,
  getCurrentVdot,
  getDataSource,
  getDefaultWorkoutTimes,
  getScheduleConfig,
  listVdotHistory,
  listCourses,
  saveCurrentVdot,
} from '../db.js';
import { buildHealthCoachContext } from './appleHealth.js';
import { describeStepResults } from './workoutComparison.js';
import { isHealthDataSource, reportsForCoach } from '../../shared/dataSources.js';
import {
  checkWorkspaceCoachAvailability,
  getActiveAiProviderLabel,
  runWorkspaceCoachPrompt,
} from './aiProvider.js';
import {
  createAssessmentWorkspace,
  createWeeklyReviewWorkspace,
  type RetiredNoteDraft,
  type ReviewAmendmentContext,
  type StepResults,
} from './coachWorkspace.js';
import {
  buildFallbackRoadmapDraft,
  buildTestFallbackAssessmentMarkdown,
  buildTestFallbackPreviewAnalysis,
  isTestFallbackAllowed,
} from './testFallback.js';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const NON_MAJOR_RACE_RE = /\b(tune[- ]?up|b[- ]?race|c[- ]?race|training\s+run|workout\s+race)\b/i;
const EXPLICIT_MAJOR_RACE_RE = /\b(a[- ]?race|goal\s+race|target\s+race|key\s+race|peak\s+race)\b/i;
const MAJOR_DISTANCE_RE =
  /\b(half\s*marathon|marathon|ultra|100\s*mi|50\s*mi|100k|50k|30k|25k|20k|15k|10\s*mi(?:le)?s?|13\.1|26\.2)\b/i;

export function isMajorRace(race: RaceEvent, athlete?: AthleteProfile): boolean {
  const notes = (race.notes ?? '').trim();
  if (notes && NON_MAJOR_RACE_RE.test(notes)) return false;
  if (notes && EXPLICIT_MAJOR_RACE_RE.test(notes)) return true;

  const distText = `${race.distance ?? ''} ${race.name ?? ''}`;
  if (MAJOR_DISTANCE_RE.test(distText)) return true;
  if (race.goalTime?.trim()) return true;

  const goalEvent = athlete?.goalEvent?.trim().toLowerCase();
  if (goalEvent && goalEvent.length >= 3) {
    const raceName = race.name.trim().toLowerCase();
    const raceDist = race.distance.trim().toLowerCase();
    if (
      (raceName.length >= 3 && goalEvent.includes(raceName)) ||
      (raceDist.length >= 2 && goalEvent.includes(raceDist))
    ) {
      return true;
    }
  }
  return false;
}

export function alignDateToReviewDay(targetIso: string, reviewDayOfWeek: number): string {
  const anchor = new Date(`${targetIso}T12:00:00Z`);
  if (Number.isNaN(anchor.getTime())) return targetIso;
  const normalizedReviewDow = ((Math.floor(reviewDayOfWeek) % 7) + 7) % 7;
  const offset = (normalizedReviewDow - anchor.getUTCDay() + 7) % 7;
  return addDaysIso(targetIso, offset);
}

export function computeDefaultRoadmapEndDate(params: {
  todayIso: string;
  startDate: string;
  races: RaceEvent[];
  athlete: AthleteProfile;
  schedule: ScheduleConfig;
}): string {
  const { todayIso, startDate, races, athlete, schedule } = params;
  const defaultLookbackDays = schedule.assessmentLookbackDays ?? 84;

  const upcomingMajorRace = races
    .filter((r) => r.date > todayIso && isMajorRace(r, athlete))
    .sort((a, b) => a.date.localeCompare(b.date))
    .find((r) => {
      const daysAway = diffDaysIso(r.date, todayIso);
      return daysAway >= 14 && daysAway <= defaultLookbackDays + 42;
    });

  const candidate = upcomingMajorRace
    ? alignDateToReviewDay(upcomingMajorRace.date, schedule.dayOfWeek)
    : alignDateToReviewDay(addDaysIso(todayIso, defaultLookbackDays), schedule.dayOfWeek);

  if (candidate > todayIso && candidate >= startDate) {
    return candidate;
  }
  const minTarget = addDaysIso(startDate > todayIso ? startDate : todayIso, 14);
  return alignDateToReviewDay(minTarget, schedule.dayOfWeek);
}

export function getReviewDayName(dayOfWeek: number): string {
  const idx = ((Math.floor(dayOfWeek) % 7) + 7) % 7;
  return DAY_NAMES[idx] ?? 'Sunday';
}

const formatDist = (meters: number, units: 'mi' | 'km') =>
  formatDistanceFromMeters(meters, units, 2);

function formatElev(meters: number, units: 'mi' | 'km'): string {
  return units === 'mi' ? `+${Math.round(meters * 3.28084)} ft` : `+${Math.round(meters)}m`;
}

export { getLocalDateIso };

export function getAlignedPlanWeekDates(
  reviewDayOfWeek: number,
  timezone?: string,
  now = new Date()
): Array<{ dayOfWeek: string; date: string }> {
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
      dayOfWeek: DAY_NAMES[d.getUTCDay()],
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
  if (amendment.sourceChanged) parts.push('review window refreshed from the new run source');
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
    parts.push('updated races, notes or courses');
  }
  return parts.length > 0 ? parts.join(', ') : 'updated coaching context';
}

function buildWeeklyReviewPrompt(params: {
  todayIso: string;
  timezone?: string;
  runs: SyncedRun[];
  athlete: AthleteProfile;
  previousReportsCount: number;
  previousAssessmentsCount: number;
  upcomingRacesCount: number;
  memoriesCount: number;
  planDates: Array<{ dayOfWeek: string; date: string }>;
  isPartialFirstWeek: boolean;
  hasPlannedPreviousWeek: boolean;
  hasPreviousPlan: boolean;
  lookbackDays: number;
  isInitialReview: boolean;
  activeRoadmap?: MacrocycleRoadmap | null;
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
    hasPreviousPlan,
    lookbackDays,
    isInitialReview,
    activeRoadmap,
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
    const hasFollowUps =
      hasExistingReview && (amendment.baseReport.analysis.followUpQuestions?.length ?? 0) > 0;
    const planContextFiles = [
      ...(hasPreviousPlan ? ['previous_plan.json'] : []),
      ...(activeRoadmap ? ['roadmap.json'] : []),
    ];
    const reviewLabel = isInitialReview ? 'initial plan' : 'weekly review';
    const sinceLocal = formatTimestampLocalDateTime(amendment.sinceIso, timezone);
    const triggerLabel = amendment.autoTriggered
      ? `an **automatic amendment** (${amendment.chatReason || 'previous week data changed'})`
      : amendment.requestSource === 'follow_up_answers'
        ? 'an amendment because the athlete **answered your follow-up questions**'
        : amendment.chatReason
          ? `an amendment (requested via Coach Chat: "${amendment.chatReason}")`
        : 'a **scheduled amendment**';
    return `You are a running coach conducting ${triggerLabel} to the athlete's ${reviewLabel} (originally from ${amendment.baseReport.weekEndDate} for the ${planDaysCount}-day plan ${calendarList}). Today is ${todayLabel}.

## What Changed Since the Prior Review
- Added/changed since ${sinceLocal}: ${deltaSummary}${amendment.chatReason ? `\n- ${amendment.autoTriggered || amendment.requestSource === 'follow_up_answers' ? 'Trigger' : 'Athlete request'}: ${amendment.chatReason}` : ''}
- Extended review window: ${amendment.baseReport.weekStartDate} through ${amendment.extendedWeekEndDate} (${lookbackDays} days / ${weeksLabel})
- Full window totals: ${runs.length} runs | ${totalMinutes}m${isMultiWeek ? ` (~${avgWeeklyMinutes}m/wk avg — plan for ${planDaysCount} days)` : ''} | ${formatDist(totalMeters, units)} | ${formatElev(totalElev, units)}
- Input files: \`profile.json\`, \`races.json\` (${upcomingRacesCount} upcoming), \`notes.json\` (${memoriesCount} notes)${planContextFiles.map((file) => `, \`${file}\``).join('')}, \`context/amendment.json\`

## Workspace Overview
Read \`INSTRUCTIONS.md\` first. ${hasExistingReview ? '`output/review.md`, ' : ''}\`output/schedule.json\`, and all ${planDaysCount} files in \`output/workouts/<date>.md\` are **already pre-populated** with the existing ${hasExistingReview ? 'review and ' : ''}plan.

## Task
1. Read \`INSTRUCTIONS.md\`, \`context/amendment.json\`${hasFollowUps ? ', `context/follow_up.json` (your follow-up questions and the athlete\'s answers)' : ''}${planContextFiles.map((file) => `, \`${file}\``).join('')}, and \`profile.json\` (plus \`races.json\` and \`notes.json\` if non-empty).
2. ${hasRunChanges ? 'Inspect the newly added/updated runs with `node tools/runs.mjs --new --splits` and check updated window totals with `node tools/runs.mjs --window --summary`.' : 'Review updated window totals with `node tools/runs.mjs --window --summary` and `node tools/runs.mjs --window --splits`.'}
${hasExistingReview ? `3. Amend \`output/review.md\` (keep it brief) so it accurately incorporates the extra data${hasFollowUps ? ' and the athlete\'s answers' : ''} across ${amendment.baseReport.weekStartDate}–${amendment.extendedWeekEndDate}, and update \`output/questions.json\` (follow-up questions; usually \`[]\`).\n4.` : '3.'} Amend \`output/schedule.json\` and \`output/workouts/<date>.md\` **only where the extra data or athlete request warrants adjustment** (never modify \`readOnly: true\` past/completed days; keep workouts that still fit unchanged).${memoriesCount > 0 ? ' List any outdated notes in \`output/retired_notes.json\` (usually \`[]\`).' : ''}
${hasExistingReview ? '5.' : '4.'} Run \`node tools/validate.mjs\` and fix any errors before finishing.`;
  }

  if (isInitialReview) {
    return `You are a running coach conducting an **Initial Multi-Week Assessment** over the last ${lookbackDays} days (${weeksLabel}) and building the athlete's **first ${isPartialFirstWeek ? `${planDaysCount}-day partial-week ` : `${planDaysCount}-day `}plan** (${calendarList}). Today is ${todayLabel}.

## Workspace Overview
Read \`INSTRUCTIONS.md\` first.
- Assessment window totals: ${runs.length} runs | ${totalMinutes}m (~${avgWeeklyMinutes}m/wk avg) | ${formatDist(totalMeters, units)} | ${formatElev(totalElev, units)}
- First plan: ${planDaysCount} days${isPartialFirstWeek ? ` (partial intro week — scale volume to ~${planDaysCount}/7 of a normal week)` : ''}
- Input files: \`profile.json\`, \`races.json\` (${upcomingRacesCount} upcoming), \`notes.json\` (${memoriesCount} notes)
- Lookup tools: \`node tools/runs.mjs --window --summary\`, \`node tools/runs.mjs --window --splits --limit 40\`

## Task
1. Read \`INSTRUCTIONS.md\` and \`profile.json\` (follow \`coachingPhilosophy\` for tone and training design), plus \`races.json\` and \`notes.json\` if non-empty.
2. Inspect the multi-week history with \`node tools/runs.mjs --window --summary\` and \`node tools/runs.mjs --window --splits --limit 40\`.
3. Write the Initial Assessment to \`output/assessment.md\` in Markdown, scaling depth to the available evidence.
4. Design the upcoming macrocycle roadmap in \`output/roadmap.json\` starting on \`${planDates[0].date}\` and ending on a ${reviewDayName} strictly after \`${todayIso}\` (an assessment automatically runs at the end of the cycle, never mid-cycle).
5. Fill \`output/schedule.json\` (${planDaysCount} entries, aligned with Phase 1 of \`output/roadmap.json\`) and add workout instructions in \`output/workouts/<date>.md\` as needed.
6. Run \`node tools/validate.mjs\` and fix any errors before finishing.`;
  }

  const activeRoadmapLine = activeRoadmap
    ? `- Active macrocycle roadmap (\`roadmap.json\`): "${activeRoadmap.title}" (${activeRoadmap.startDate} – ${activeRoadmap.endDate}; end-of-cycle assessment runs automatically once the cycle ends)`
    : '';

  return `You are a running coach ${
    hasPlannedPreviousWeek
      ? `conducting a **brief weekly review** of the completed planned week (last ${lookbackDays} days) and building the next ${planDaysCount}-day plan`
      : `building the next ${planDaysCount}-day plan based on recent running (last ${lookbackDays} days — the prior week had no plan, so no weekly review is needed)`
  } (${calendarList}). Today is ${todayLabel}.

## Workspace Overview
Read \`INSTRUCTIONS.md\` first.
- Window totals: ${runs.length} runs | ${totalMinutes}m | ${formatDist(totalMeters, units)} | ${formatElev(totalElev, units)}${activeRoadmapLine ? `\n${activeRoadmapLine}` : ''}
- Input files: \`profile.json\`, \`races.json\` (${upcomingRacesCount} upcoming), \`notes.json\` (${memoriesCount} notes)${activeRoadmap ? ', `roadmap.json`' : ''}${hasPlannedPreviousWeek ? ', `previous_plan.json`' : ''}
- Lookup tools: \`node tools/runs.mjs --window --splits\`, \`node tools/runs.mjs --window --summary\`${previousReportsCount > 0 ? `, \`node tools/reports.mjs --limit 4 --full\` (${previousReportsCount} prior reports)` : ''}${previousAssessmentsCount > 0 ? `, \`node tools/assessments.mjs --limit 2 --full\` (${previousAssessmentsCount} assessments)` : ''}

## Task
1. Read \`INSTRUCTIONS.md\`, \`profile.json\`${activeRoadmap ? ', `roadmap.json`' : ''}${hasPlannedPreviousWeek ? ', and `previous_plan.json`' : ''} (plus \`races.json\` and \`notes.json\` if non-empty).
2. Inspect the runs with \`node tools/runs.mjs --window --splits\`. Check prior weeks with \`node tools/runs.mjs --summary\` to choose a sustainable load, keeping the review itself within the window.
3. ${hasPlannedPreviousWeek ? 'Write a brief plan-vs-actual review to `output/review.md`, add any follow-up questions for the athlete to `output/questions.json` (usually `[]`), then fill' : 'Fill'} \`output/schedule.json\` and add workout instructions in \`output/workouts/<date>.md\` as needed.${memoriesCount > 0 ? ' List any outdated notes in \`output/retired_notes.json\` (usually \`[]\`).' : ''}
4. Run \`node tools/validate.mjs\` and fix any errors before finishing.`;
}

export interface GenerateReviewResult {
  analysis: WeeklyReviewAnalysis;
  assessmentMarkdown?: string;
  roadmapDraft?: ProposedRoadmapDraft;
  /** Field Notes this review found outdated, for the caller to retire once it saves the review. */
  retiredNotes?: RetiredNoteDraft[];
  generatorMode: GeneratorMode;
  modelUsed: string;
}

export async function generateWeeklyCoachingReview(
  runs: SyncedRun[],
  athlete: AthleteProfile,
  previousReports: WeeklyReportRecord[],
  races: RaceEvent[] = [],
  options?: {
    allowDemoFallback?: boolean;
    schedule?: ScheduleConfig;
    lookbackDays?: number;
    isInitialReview?: boolean;
    assessments?: AssessmentRecord[];
    activeRoadmap?: MacrocycleRoadmap | null;
    roadmaps?: MacrocycleRoadmap[];
    previousPlanWorkouts?: PlannedWorkout[];
    stepResults?: StepResults;
    hasPlannedPreviousWeek?: boolean;
    planDates?: Array<{ dayOfWeek: string; date: string }>;
    isPartialFirstWeek?: boolean;
    windowStartDate?: string;
    windowEndDate?: string;
    recentRuns?: SyncedRun[];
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
    if (isTestFallbackAllowed(options?.allowDemoFallback)) {
      const preview = buildTestFallbackPreviewAnalysis(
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
      const previewRoadmapStart = planDates[0]?.date ?? addDaysIso(todayIso, 1);
      const previewRoadmapEnd = computeDefaultRoadmapEndDate({
        todayIso,
        startDate: previewRoadmapStart,
        races,
        athlete,
        schedule,
      });
      const roadmapDraft =
        isInitialReview && !amendment
          ? buildFallbackRoadmapDraft({
              runs,
              races,
              startDate: previewRoadmapStart,
              endDate: previewRoadmapEnd,
              lookbackDays,
            })
          : undefined;
      return {
        ...preview,
        ...(roadmapDraft ? { roadmapDraft } : {}),
        generatorMode: 'demo_fallback',
        modelUsed: availability.previewModelLabel,
      };
    }
    throw new Error(availability.unavailableError);
  }

  const activeSource = getDataSource();
  const workspace = createWeeklyReviewWorkspace({
    health: buildHealthCoachContext({
      source: isHealthDataSource(activeSource) ? activeSource : undefined,
      todayIso,
      timezone: schedule.timezone,
      active: isHealthDataSource(activeSource),
    }),
    todayIso,
    timezone: schedule.timezone,
    reviewDayOfWeek: schedule.dayOfWeek,
    lookbackDays,
    isInitialReview,
    athlete,
    runs,
    recentRuns: options?.recentRuns,
    previousReports: reportsForCoach(previousReports, runs[0]?.source ?? getDataSource()),
    assessments,
    activeRoadmap: options?.activeRoadmap,
    roadmaps: options?.roadmaps,
    defaultAssessmentLookbackDays: schedule.assessmentLookbackDays ?? 84,
    reviewDayName,
    races,
    memories,
    runCorrections,
    runNotes,
    planDates,
    isPartialFirstWeek,
    previousPlanWorkouts,
    stepResults: options?.stepResults,
    hasPlannedPreviousWeek,
    defaultWorkoutTimes: getDefaultWorkoutTimes(),
    amendment,
    currentVdot: getCurrentVdot(),
    vdotHistory: listVdotHistory(),
    courses: listCourses(),
  });

  try {
    const upcomingRacesCount = races.filter((r) => r.date >= todayIso && !r.finishTime).length;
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
      hasPreviousPlan: previousPlanWorkouts.length > 0,
      lookbackDays,
      isInitialReview,
      activeRoadmap: options?.activeRoadmap,
      reviewDayName,
      amendment,
    });

    const outcome = await runWorkspaceCoachPrompt({
      task: 'weekly_review',
      cwd: workspace.dir,
      prompt,
      availability,
      logLabel: amendment
        ? amendment.autoTriggered
          ? 'automatic review amendment'
          : amendment.requestSource === 'follow_up_answers'
            ? 'follow-up answers review amendment'
            : amendment.chatReason
              ? 'chat-triggered review amendment'
            : 'initial plan amendment'
        : isInitialReview
          ? 'initial assessment and first plan'
          : 'weekly coaching review',
    });

    if (!outcome.available) {
      throw new Error(outcome.unavailableError);
    }

    const result = readCoachWorkspaceResult(workspace.readResult, outcome.response, outcome.runId);
    applyCoachVdotChange(result.vdot);
    return {
      analysis: result.analysis,
      ...(result.retiredNotes ? { retiredNotes: result.retiredNotes } : {}),
      ...(result.assessmentMarkdown ? { assessmentMarkdown: result.assessmentMarkdown } : {}),
      ...(result.roadmapDraft ? { roadmapDraft: result.roadmapDraft } : {}),
      generatorMode: outcome.generatorMode,
      modelUsed: outcome.modelUsed,
    };
  } finally {
    workspace.cleanup();
  }
}

const COACH_MESSAGE_ERROR_LIMIT = 500;

/**
 * Reads the coach's workspace output. A coach CLI can exit cleanly without doing its work (for
 * example when its sandbox blocks every command), and then the output check is the first thing to
 * fail. Its last message usually says why, so it is added to the error and logged.
 */
export function readCoachWorkspaceResult<T>(
  read: () => T,
  coachResponse: string | undefined,
  runId?: string
): T {
  try {
    return read();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (runId) failCoachRun(runId, `Unusable output: ${message}`);
    const coachMessage = (coachResponse ?? '').replace(/\s+/g, ' ').trim();
    if (!coachMessage) {
      console.error(`[weeklyCoach] Coach output invalid: ${message}`);
      throw err;
    }
    const quoted =
      coachMessage.length > COACH_MESSAGE_ERROR_LIMIT
        ? `${coachMessage.slice(0, COACH_MESSAGE_ERROR_LIMIT)}…`
        : coachMessage;
    const detailed = `${message} Coach's last message: "${quoted}"`;
    console.error(`[weeklyCoach] Coach output invalid: ${detailed}`);
    throw new Error(detailed, { cause: err });
  }
}

/**
 * VDOT edits from reviews and assessments are saved immediately (no approval). They don't mark
 * coaching context as changed, so they can't trigger an amendment of the review that set them.
 */
function applyCoachVdotChange(draft: VdotDraft | undefined): void {
  if (!draft) return;
  try {
    saveCurrentVdot(draft, { setBy: 'coach', touchContext: false });
  } catch (err) {
    console.error('[weeklyCoach] Failed to save coach VDOT update:', err);
  }
}

export interface GenerateAssessmentResult {
  markdown: string;
  roadmapDraft?: ProposedRoadmapDraft;
  generatorMode: GeneratorMode;
  modelUsed: string;
}

export async function generateMultiWeekAssessment(params: {
  runs: SyncedRun[];
  athlete: AthleteProfile;
  previousReports: WeeklyReportRecord[];
  previousAssessments: AssessmentRecord[];
  previousRoadmap?: MacrocycleRoadmap | null;
  previousRoadmaps?: MacrocycleRoadmap[];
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
    previousRoadmap = null,
    previousRoadmaps = [],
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
    allowDemoFallback = false,
  } = params;
  const schedule = params.schedule ?? getScheduleConfig();
  const reviewDayName = getReviewDayName(schedule.dayOfWeek);
  const defaultNextRoadmapStart = addDaysIso(todayIso, 1);
  const defaultNextRoadmapEnd = computeDefaultRoadmapEndDate({
    todayIso,
    startDate: defaultNextRoadmapStart,
    races,
    athlete,
    schedule,
  });

  const availability = checkWorkspaceCoachAvailability('weekly_review');
  if (!availability.available) {
    if (isTestFallbackAllowed(allowDemoFallback)) {
      return {
        markdown: buildTestFallbackAssessmentMarkdown({
          runs,
          athlete,
          lookbackDays,
          windowStartDate,
          windowEndDate,
          triggerReason,
          race,
        }),
        roadmapDraft: buildFallbackRoadmapDraft({
          runs,
          races,
          startDate: defaultNextRoadmapStart,
          endDate: defaultNextRoadmapEnd,
          lookbackDays,
        }),
        generatorMode: 'demo_fallback',
        modelUsed: availability.previewModelLabel,
      };
    }
    throw new Error(availability.unavailableError);
  }

  const activeSource = getDataSource();
  const workspace = createAssessmentWorkspace({
    health: buildHealthCoachContext({
      source: isHealthDataSource(activeSource) ? activeSource : undefined,
      todayIso,
      timezone: schedule.timezone,
      active: isHealthDataSource(activeSource),
    }),
    stepResults: describeStepResults([], activeSource, athlete.units, runs),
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
    previousReports: reportsForCoach(previousReports, runs[0]?.source ?? getDataSource()),
    previousAssessments,
    previousRoadmap,
    previousRoadmaps,
    races,
    memories,
    runCorrections,
    runNotes,
    currentVdot: getCurrentVdot(),
    vdotHistory: listVdotHistory(),
  });

  try {
    const units = athlete.units;
    const totalMeters = runs.reduce((acc, r) => acc + r.distanceMeters, 0);
    const totalMinutes = Math.round(runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60);
    const totalElev = runs.reduce((acc, r) => acc + r.totalElevationGainMeters, 0);
    const weeksLabel = formatWeeksLabel(lookbackDays);
    const avgWeeklyMinutes = Math.round(totalMinutes / Math.max(1, lookbackDays / 7));
    const todayLabel = `${todayIso} (${getDayOfWeekName(todayIso)}${schedule.timezone ? `, ${schedule.timezone}` : ''})`;

    const prompt = `You are a running coach conducting an **end-of-macrocycle training assessment**${race ? ` (${race.name} ${race.distance})` : ''} covering ${windowStartDate} through ${windowEndDate} (${lookbackDays} days / ${weeksLabel}) and designing the **next macrocycle roadmap**. Today is ${todayLabel}.

## Workspace Overview
Read \`INSTRUCTIONS.md\` first.
- Window totals: ${runs.length} runs | ${totalMinutes}m (~${avgWeeklyMinutes}m/wk avg) | ${formatDist(totalMeters, units)} | ${formatElev(totalElev, units)}${triggerReason ? `\n- Focus: ${triggerReason}` : ''}${previousRoadmap ? `\n- Completed roadmap (\`previous_roadmap.json\`): "${previousRoadmap.title}" (${previousRoadmap.startDate} – ${previousRoadmap.endDate})` : ''}
- Input files: \`profile.json\`, \`races.json\` (${races.length} races), \`notes.json\` (${memories.length} notes)${previousRoadmap ? ', `previous_roadmap.json`' : ''}${race ? ', `context/race.json`' : ''}
- Lookup tools: \`node tools/runs.mjs --window --summary\`, \`node tools/runs.mjs --window --splits --limit 60\`${previousReports.length > 0 ? `, \`node tools/reports.mjs --limit 12 --full\`` : ''}${previousAssessments.length > 0 ? `, \`node tools/assessments.mjs --limit 4 --full\`` : ''}${previousRoadmaps.length > 0 ? `, \`node tools/roadmaps.mjs --limit 4 --full\`` : ''}

## Task
1. Read \`INSTRUCTIONS.md\` and \`profile.json\` (plus \`races.json\`, \`notes.json\`${previousRoadmap ? ', `previous_roadmap.json`' : ''}${race ? ', and `context/race.json`' : ''}).
2. Inspect the multi-week data with \`node tools/runs.mjs --window --summary\` and \`node tools/runs.mjs --window --splits --limit 60\`${previousReports.length > 0 ? ', plus `node tools/reports.mjs --limit 8`' : ''}.
3. Write the complete Markdown assessment to \`output/assessment.md\`${previousRoadmap ? ' (evaluating execution against `previous_roadmap.json`)' : ''}.
4. Design the next macrocycle roadmap in \`output/roadmap.json\` starting \`${defaultNextRoadmapStart}\` and ending on a ${reviewDayName} strictly after \`${todayIso}\` (the next assessment runs automatically at the end of this cycle).
5. Run \`node tools/validate.mjs\` and fix any errors before finishing.`;

    const outcome = await runWorkspaceCoachPrompt({
      task: 'weekly_review',
      cwd: workspace.dir,
      prompt,
      availability,
      logLabel: 'end-of-macrocycle assessment',
    });

    if (!outcome.available) {
      throw new Error(outcome.unavailableError);
    }

    const result = readCoachWorkspaceResult(workspace.readResult, outcome.response, outcome.runId);
    applyCoachVdotChange(result.vdot);
    return {
      markdown: result.markdown,
      ...(result.roadmapDraft ? { roadmapDraft: result.roadmapDraft } : {}),
      generatorMode: outcome.generatorMode,
      modelUsed: outcome.modelUsed,
    };
  } finally {
    workspace.cleanup();
  }
}
