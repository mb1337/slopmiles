import crypto from 'node:crypto';
import type {
  AthleteProfile,
  PlannedWorkout,
  ProposedRoadmapDraft,
  RaceEvent,
  RoadmapPhase,
  SyncedRun,
  WeeklyReviewAnalysis,
} from '../../shared/types.js';
import { addDaysIso, diffDaysIso } from '../../shared/trainingWeeks.js';
import { formatDistanceFromMeters } from '../../shared/format.js';
import type { ChatWorkspaceChanges, ReviewAmendmentContext } from './coachWorkspace.js';

/**
 * Deterministic fallback generators are strictly for automated tests (never production).
 */
export function isTestFallbackAllowed(allowDemoFallback?: boolean): boolean {
  return Boolean(allowDemoFallback) && process.env.NODE_ENV === 'test';
}

export function buildTestFallbackCoachReply(userMessage: string): {
  reply: string;
  changes: ChatWorkspaceChanges;
} {
  return {
    reply: `Test fallback response for: ${userMessage.slice(0, 120)}`,
    changes: {
      workouts: [],
      racesAdded: [],
      racesUpdated: [],
      racesRemoved: [],
      notesAdded: [],
      notesUpdated: [],
      notesRemoved: [],
      runNotesAdded: [],
      runNotesUpdated: [],
      runNotesRemoved: [],
      runCorrections: [],
      runCorrectionsRemoved: [],
    },
  };
}

export function buildTestFallbackAssessmentMarkdown(params: {
  runs: SyncedRun[];
  athlete: AthleteProfile;
  lookbackDays: number;
  windowStartDate: string;
  windowEndDate: string;
  triggerReason?: string;
  race?: RaceEvent | null;
}): string {
  const { runs, athlete, lookbackDays, windowStartDate, windowEndDate, triggerReason, race } = params;
  const totalMeters = runs.reduce((acc, r) => acc + r.distanceMeters, 0);
  const totalMinutes = Math.round(runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60);
  return [
    `# Training Assessment (${windowStartDate} – ${windowEndDate})`,
    '',
    `- **Window:** ${lookbackDays} days (${runs.length} runs, ${totalMinutes} min, ${formatDistanceFromMeters(totalMeters, athlete.units, 1)})`,
    ...(race ? [`- **Race:** ${race.name} (${race.distance}) on ${race.date}`] : []),
    ...(triggerReason ? [`- **Focus:** ${triggerReason}`] : []),
  ].join('\n');
}

export function buildTestFallbackPreviewAnalysis(
  runs: SyncedRun[],
  athlete: AthleteProfile,
  planDates: Array<{ dayOfWeek: string; date: string }>,
  lookbackDays: number,
  isInitialReview: boolean,
  hasPlannedPreviousWeek: boolean,
  windowStartDate?: string,
  windowEndDate?: string,
  amendment?: ReviewAmendmentContext
): { analysis: WeeklyReviewAnalysis; assessmentMarkdown?: string } {
  const totalMinutes = Math.round(runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60);
  const targetMinutes = Math.max(120, Math.min(480, Math.round((totalMinutes / Math.max(1, lookbackDays / 7)) * 1.05)));
  const perDay = Math.max(25, Math.round(targetMinutes / Math.max(1, planDates.length)));

  const plan: PlannedWorkout[] = planDates.map((d, idx) => ({
    id: crypto.randomUUID(),
    dayOfWeek: d.dayOfWeek,
    date: d.date,
    title: idx === planDates.length - 1 ? 'Easy Long Run' : idx % 3 === 1 ? 'Rest Day' : 'Easy Aerobic Run',
    workoutType: idx === planDates.length - 1 ? 'long' : idx % 3 === 1 ? 'rest' : 'easy',
    targetDurationMinutes: idx % 3 === 1 ? 0 : perDay,
    targetDistanceKm: idx % 3 === 1 ? 0 : Math.round((perDay / 6) * 10) / 10,
    targetPaceDescription: idx % 3 === 1 ? 'Off' : 'Conversational',
    targetHrZone: idx % 3 === 1 ? 'Rest' : 'Zone 2',
    description: idx % 3 === 1 ? 'Full rest day.' : 'Easy aerobic running at conversational effort.',
    details: '',
    rationale: 'Test fallback workout.',
    completed: false,
  }));

  const nextWeekTargetMinutes = plan.reduce(
    (acc, w) => (w.workoutType === 'rest' ? acc : acc + w.targetDurationMinutes),
    0
  );

  const assessmentMarkdown = isInitialReview
    ? buildTestFallbackAssessmentMarkdown({
        runs,
        athlete,
        lookbackDays,
        windowStartDate: windowStartDate || planDates[0]?.date || '',
        windowEndDate: windowEndDate || planDates[planDates.length - 1]?.date || '',
      })
    : undefined;

  const reviewMarkdown =
    isInitialReview || (!hasPlannedPreviousWeek && !amendment)
      ? ''
      : `## Weekly Review\n\nLogged ${runs.length} runs (${totalMinutes} min).`;

  return {
    analysis: {
      reviewMarkdown,
      nextWeekTargetMinutes,
      plan,
    },
    ...(assessmentMarkdown ? { assessmentMarkdown } : {}),
  };
}

/**
 * Compact structural fallback roadmap used in tests and as a safety net if an AI assessment
 * omits `output/roadmap.json`.
 */
export function buildFallbackRoadmapDraft(params: {
  runs: SyncedRun[];
  races: RaceEvent[];
  startDate: string;
  endDate: string;
  lookbackDays?: number;
}): ProposedRoadmapDraft {
  const { runs, races, startDate, endDate, lookbackDays = 84 } = params;
  const totalDays = Math.max(7, diffDaysIso(endDate, startDate) + 1);
  const totalWeeks = Math.max(1, Math.round(totalDays / 7));
  const avgWeeklyMin = Math.max(
    120,
    Math.min(
      540,
      Math.round(
        runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60 / Math.max(1, lookbackDays / 7)
      )
    )
  );
  const goalRace = races
    .filter((r) => r.date >= startDate && r.date <= endDate)
    .sort((a, b) => a.date.localeCompare(b.date))[0];

  const phases: RoadmapPhase[] =
    totalWeeks <= 4
      ? [
          {
            id: 'phase-1',
            name: goalRace ? `${goalRace.name} Preparation` : 'Aerobic Base Block',
            phaseType: goalRace ? 'build' : 'base',
            startDate,
            endDate,
            weeksCount: totalWeeks,
            targetWeeklyMinutesMin: Math.round(avgWeeklyMin * 0.9),
            targetWeeklyMinutesMax: Math.round(avgWeeklyMin * 1.1),
            details: 'Consistent aerobic volume with controlled progression.',
          },
        ]
      : (() => {
          const baseWeeks = Math.max(2, Math.floor(totalWeeks * 0.5));
          const taperWeeks = goalRace ? Math.min(2, Math.max(1, totalWeeks - baseWeeks - 1)) : 0;
          const buildWeeks = Math.max(1, totalWeeks - baseWeeks - taperWeeks);
          const baseEnd = addDaysIso(startDate, baseWeeks * 7 - 1);
          const buildStart = addDaysIso(baseEnd, 1);
          const buildEnd = taperWeeks > 0 ? addDaysIso(buildStart, buildWeeks * 7 - 1) : endDate;
          const list: RoadmapPhase[] = [
            {
              id: 'phase-1',
              name: 'Aerobic Base',
              phaseType: 'base',
              startDate,
              endDate: baseEnd,
              weeksCount: baseWeeks,
              targetWeeklyMinutesMin: Math.round(avgWeeklyMin * 0.9),
              targetWeeklyMinutesMax: Math.round(avgWeeklyMin * 1.05),
              details: 'Build steady Zone 2 aerobic durability.',
            },
            {
              id: 'phase-2',
              name: 'Specific Build',
              phaseType: 'build',
              startDate: buildStart,
              endDate: buildEnd,
              weeksCount: buildWeeks,
              targetWeeklyMinutesMin: Math.round(avgWeeklyMin),
              targetWeeklyMinutesMax: Math.round(avgWeeklyMin * 1.15),
              details: 'Layer in threshold and goal-specific intensity.',
            },
          ];
          if (taperWeeks > 0 && goalRace) {
            list.push({
              id: 'phase-3',
              name: 'Taper & Race',
              phaseType: 'taper',
              startDate: addDaysIso(buildEnd, 1),
              endDate,
              weeksCount: taperWeeks,
              targetWeeklyMinutesMin: Math.round(avgWeeklyMin * 0.6),
              targetWeeklyMinutesMax: Math.round(avgWeeklyMin * 0.8),
              details: `Freshen up for ${goalRace.name}.`,
            });
          }
          return list;
        })();

  return {
    title: goalRace ? `${goalRace.name} Cycle` : `${totalWeeks}-Week Training Cycle`,
    summary: `Structured ${totalWeeks}-week progression from ${startDate} to ${endDate}.`,
    startDate,
    endDate,
    goalRaceId: goalRace?.id,
    goalRaceName: goalRace?.name,
    goalRaceDate: goalRace?.date,
    phases,
  };
}
