import type {
  AssessmentRecord,
  DataSourceMode,
  MacrocyclePhaseType,
  MacrocycleRoadmap,
  RaceEvent,
  RoadmapMilestone,
  RoadmapPhase,
  StravaRun,
  UnitPreference,
} from './types.js';
import {
  addDaysIso,
  diffDaysIso,
  getWeekStartDow,
  getWeekStartForDate,
} from './trainingWeeks.js';
import { getRunLocalDateIso } from './workoutUtils.js';

export interface AssessmentPeriodStats {
  runsCount: number;
  totalDistanceKm: number;
  totalMovingSeconds: number;
  totalElevationMeters: number;
  avgHeartrate: number | null;
  avgSpeedMps: number;
}

export interface MacrocycleWeekPoint {
  weekStartDate: string; // YYYY-MM-DD
  weekEndDate: string; // YYYY-MM-DD
  weekNumber: number; // 1-based within macrocycle
  phaseId: string | null;
  phaseName: string | null;
  phaseType: MacrocyclePhaseType | null;
  targetMinutesMin: number;
  targetMinutesMax: number;
  targetMinutesMid: number;
  actualMinutes: number;
  actualDistanceKm: number;
  runsCount: number;
  isCurrentWeek: boolean;
  isPastWeek: boolean;
  isFutureWeek: boolean;
  milestones: RoadmapMilestone[];
  races: RaceEvent[];
}

export interface MacrocycleProgress {
  totalDays: number;
  elapsedDays: number;
  daysUntil: number;
  progressPct: number;
}

export interface MacrocyclePeriod {
  id: string;
  startDate: string;
  endDate: string;
  totalWeeks: number;
  isCurrent: boolean;
  isPast: boolean;
  isFuture: boolean;
  isInitialBaseline: boolean;
  roadmap: MacrocycleRoadmap | null;
  assessment: AssessmentRecord | null;
  sourceAssessmentId: string | null;
  currentPhaseId: string | null;
  progress: MacrocycleProgress;
  stats: AssessmentPeriodStats;
  weeks: MacrocycleWeekPoint[];
}

export interface BuildMacrocyclesOptions {
  roadmaps: MacrocycleRoadmap[];
  assessments: AssessmentRecord[];
  runs: StravaRun[];
  races?: RaceEvent[];
  todayIso: string;
  reviewDayOfWeek?: number;
  timezone?: string;
  dataSource?: DataSourceMode;
}

function computeStatsForRuns(runs: StravaRun[]): AssessmentPeriodStats {
  const totalDistanceKm =
    Math.round(runs.reduce((acc, r) => acc + r.distanceMeters / 1000, 0) * 100) / 100;
  const totalMovingSeconds = runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0);
  const totalElevationMeters = Math.round(
    runs.reduce((acc, r) => acc + r.totalElevationGainMeters, 0)
  );
  const hrRuns = runs.filter((r) => typeof r.averageHeartrate === 'number');
  const avgHeartrate = hrRuns.length
    ? Math.round(
        (hrRuns.reduce((acc, r) => acc + (r.averageHeartrate ?? 0), 0) / hrRuns.length) * 10
      ) / 10
    : null;
  const avgSpeedMps = totalMovingSeconds > 0 ? (totalDistanceKm * 1000) / totalMovingSeconds : 0;

  return {
    runsCount: runs.length,
    totalDistanceKm,
    totalMovingSeconds,
    totalElevationMeters,
    avgHeartrate,
    avgSpeedMps,
  };
}

function statsFromAssessment(a: AssessmentRecord): AssessmentPeriodStats {
  const avgSpeedMps =
    a.totalMovingSeconds > 0 ? (a.totalDistanceKm * 1000) / a.totalMovingSeconds : 0;
  return {
    runsCount: a.runsCount,
    totalDistanceKm: a.totalDistanceKm,
    totalMovingSeconds: a.totalMovingSeconds,
    totalElevationMeters: a.totalElevationMeters,
    avgHeartrate: a.avgHeartrate,
    avgSpeedMps,
  };
}

function findPhaseForWeek(
  phases: RoadmapPhase[],
  weekStart: string,
  weekEnd: string
): RoadmapPhase | null {
  if (phases.length === 0) return null;
  const midpoint = addDaysIso(weekStart, 3);
  const exactMid = phases.find((p) => midpoint >= p.startDate && midpoint <= p.endDate);
  if (exactMid) return exactMid;

  // Otherwise choose phase with max day overlap
  let best: RoadmapPhase | null = null;
  let bestOverlap = 0;
  for (const p of phases) {
    const overlapStart = p.startDate > weekStart ? p.startDate : weekStart;
    const overlapEnd = p.endDate < weekEnd ? p.endDate : weekEnd;
    if (overlapEnd >= overlapStart) {
      const days = diffDaysIso(overlapEnd, overlapStart) + 1;
      if (days > bestOverlap) {
        bestOverlap = days;
        best = p;
      }
    }
  }
  return best ?? phases[phases.length - 1] ?? null;
}

export function findActivePhaseId(
  roadmap: MacrocycleRoadmap | null,
  todayIso: string
): string | null {
  if (!roadmap || roadmap.phases.length === 0) return null;
  const containing = roadmap.phases.find(
    (p) => todayIso >= p.startDate && todayIso <= p.endDate
  );
  if (containing) return containing.id;
  if (todayIso < roadmap.startDate) return roadmap.phases[0].id;
  if (todayIso > roadmap.endDate) return roadmap.phases[roadmap.phases.length - 1].id;
  // Find first phase ending on or after today
  const upcoming = roadmap.phases.find((p) => p.endDate >= todayIso);
  return upcoming?.id ?? roadmap.phases[0].id;
}

export function getMacrocycleLookbackDays(
  roadmap: Pick<MacrocycleRoadmap, 'startDate' | 'endDate'>,
  fallbackDays = 84
): number {
  const span = diffDaysIso(roadmap.endDate, roadmap.startDate) + 1;
  if (!Number.isFinite(span) || span <= 0) {
    return Math.max(14, Math.min(365, Math.round(fallbackDays)));
  }
  return Math.max(14, Math.min(365, Math.round(span)));
}

export function buildMacrocycles(options: BuildMacrocyclesOptions): MacrocyclePeriod[] {
  const {
    todayIso,
    reviewDayOfWeek = 0,
    timezone,
    dataSource,
  } = options;

  const filteredRoadmaps = (
    dataSource
      ? options.roadmaps.filter((r) => r.dataSource === dataSource)
      : options.roadmaps
  ).toSorted((a, b) => {
    const endCmp = b.endDate.localeCompare(a.endDate);
    if (endCmp !== 0) return endCmp;
    return b.createdAt.localeCompare(a.createdAt);
  });

  const filteredAssessments = (
    dataSource
      ? options.assessments.filter((a) => a.dataSource === dataSource)
      : options.assessments
  ).toSorted((a, b) => {
    const endCmp = b.windowEndDate.localeCompare(a.windowEndDate);
    if (endCmp !== 0) return endCmp;
    return b.createdAt.localeCompare(a.createdAt);
  });

  const sourceRuns = dataSource
    ? options.runs.filter((r) => r.source === dataSource)
    : options.runs;

  const runsWithDate = sourceRuns
    .map((run) => {
      const localDate =
        getRunLocalDateIso(run.startDate, timezone, run.startDateLocal) ||
        run.startDate.slice(0, 10);
      return { run, localDate };
    })
    .filter((item) => /^\d{4}-\d{2}-\d{2}$/.test(item.localDate));

  const races = options.races ?? [];
  const weekStartDow = getWeekStartDow(reviewDayOfWeek);

  // Pair assessments with the roadmap they evaluated.
  // Rules:
  // 1. Initial assessments (triggerType === 'initial') NEVER attach to a roadmap.
  // 2. An assessment never reviews the roadmap it created (a.id !== roadmap.sourceAssessmentId).
  const matchedAssessmentByRoadmapId = new Map<string, AssessmentRecord>();
  const usedAssessmentIds = new Set<string>();

  // Pass 1: explicit roadmapId link
  for (const roadmap of filteredRoadmaps) {
    const explicit = filteredAssessments.find(
      (a) =>
        !usedAssessmentIds.has(a.id) &&
        a.triggerType !== 'initial' &&
        a.id !== roadmap.sourceAssessmentId &&
        a.roadmapId === roadmap.id
    );
    if (explicit) {
      matchedAssessmentByRoadmapId.set(roadmap.id, explicit);
      usedAssessmentIds.add(explicit.id);
    }
  }

  // Pass 2: date-window fallback for non-initial assessments without an explicit roadmapId
  // Assessments always happen at the end of a macrocycle, never in the middle.
  for (const roadmap of filteredRoadmaps) {
    if (matchedAssessmentByRoadmapId.has(roadmap.id)) continue;
    const minEndDate = addDaysIso(roadmap.endDate, -7);
    const earliestValidEnd = minEndDate > roadmap.startDate ? minEndDate : roadmap.startDate;
    const endTolerance = addDaysIso(roadmap.endDate, 14);
    const fallback = filteredAssessments.find(
      (a) =>
        !usedAssessmentIds.has(a.id) &&
        a.triggerType !== 'initial' &&
        !a.roadmapId &&
        a.id !== roadmap.sourceAssessmentId &&
        a.windowEndDate >= earliestValidEnd &&
        a.windowEndDate <= endTolerance
    );
    if (fallback) {
      matchedAssessmentByRoadmapId.set(roadmap.id, fallback);
      usedAssessmentIds.add(fallback.id);
    }
  }

  const periods: MacrocyclePeriod[] = [];
  const latestRoadmapId = filteredRoadmaps[0]?.id ?? null;

  for (const roadmap of filteredRoadmaps) {
    const assessment = matchedAssessmentByRoadmapId.get(roadmap.id) ?? null;
    const isLatestUnassessed = roadmap.id === latestRoadmapId && !assessment;

    const anchorDate = addDaysIso(roadmap.startDate, -1);
    const totalDays = Math.max(1, diffDaysIso(roadmap.endDate, anchorDate));
    const daysUntil = diffDaysIso(roadmap.endDate, todayIso);
    const elapsedDays = assessment
      ? totalDays
      : Math.max(0, Math.min(totalDays, diffDaysIso(todayIso, anchorDate)));
    const progressPct = assessment ? 100 : Math.round((elapsedDays / totalDays) * 100);

    const statsCutoff = assessment
      ? assessment.windowEndDate
      : todayIso < roadmap.endDate
        ? todayIso
        : roadmap.endDate;
    const periodRuns = runsWithDate
      .filter((r) => r.localDate >= roadmap.startDate && r.localDate <= statsCutoff)
      .map((r) => r.run);

    const stats =
      periodRuns.length > 0
        ? computeStatsForRuns(periodRuns)
        : assessment
          ? statsFromAssessment(assessment)
          : computeStatsForRuns([]);

    // Build weekly breakdown across the macrocycle
    const weeks: MacrocycleWeekPoint[] = [];
    const firstWeekStart = getWeekStartForDate(roadmap.startDate, weekStartDow);
    const lastWeekStart = getWeekStartForDate(roadmap.endDate, weekStartDow);
    let cursor = firstWeekStart;
    let weekNum = 1;
    let guard = 0;

    while (cursor <= lastWeekStart && guard < 60) {
      guard++;
      const weekEnd = addDaysIso(cursor, 6);
      const phase = findPhaseForWeek(roadmap.phases, cursor, weekEnd);
      const weekRuns = runsWithDate
        .filter((r) => r.localDate >= cursor && r.localDate <= weekEnd)
        .map((r) => r.run);
      const actualMinutes = Math.round(
        weekRuns.reduce((sum, r) => sum + r.movingTimeSeconds, 0) / 60
      );
      const actualDistanceKm =
        Math.round(weekRuns.reduce((sum, r) => sum + r.distanceMeters / 1000, 0) * 10) / 10;
      const minTarget = phase?.targetWeeklyMinutesMin ?? 0;
      const maxTarget = phase?.targetWeeklyMinutesMax ?? minTarget;
      const midTarget = Math.round((minTarget + maxTarget) / 2);

      weeks.push({
        weekStartDate: cursor,
        weekEndDate: weekEnd,
        weekNumber: weekNum++,
        phaseId: phase?.id ?? null,
        phaseName: phase?.name ?? null,
        phaseType: phase?.phaseType ?? null,
        targetMinutesMin: minTarget,
        targetMinutesMax: maxTarget,
        targetMinutesMid: midTarget,
        actualMinutes,
        actualDistanceKm,
        runsCount: weekRuns.length,
        isCurrentWeek: cursor <= todayIso && weekEnd >= todayIso,
        isPastWeek: weekEnd < todayIso,
        isFutureWeek: cursor > todayIso,
        milestones: (roadmap.milestones ?? []).filter(
          (m) => m.date >= cursor && m.date <= weekEnd
        ),
        races: races.filter((r) => r.date >= cursor && r.date <= weekEnd),
      });

      cursor = addDaysIso(cursor, 7);
    }

    const totalWeeks = Math.max(
      1,
      Math.round((diffDaysIso(roadmap.endDate, roadmap.startDate) + 1) / 7)
    );
    const isCurrent =
      !assessment &&
      ((todayIso >= roadmap.startDate && todayIso <= roadmap.endDate) ||
        isLatestUnassessed);
    const isPast = Boolean(assessment) || (!isLatestUnassessed && roadmap.endDate < todayIso);
    const isFuture = !isCurrent && !isPast && roadmap.startDate > todayIso;

    periods.push({
      id: `roadmap:${roadmap.id}`,
      startDate: roadmap.startDate,
      endDate: roadmap.endDate,
      totalWeeks,
      isCurrent,
      isPast,
      isFuture,
      isInitialBaseline: false,
      roadmap,
      assessment,
      sourceAssessmentId: roadmap.sourceAssessmentId ?? null,
      currentPhaseId: findActivePhaseId(roadmap, todayIso),
      progress: {
        totalDays,
        elapsedDays,
        daysUntil,
        progressPct,
      },
      stats,
      weeks,
    });
  }

  // Add unmatched assessments (initial baseline assessment + any legacy roadmap-less assessments)
  for (const assessment of filteredAssessments) {
    if (usedAssessmentIds.has(assessment.id)) continue;
    const totalDays = Math.max(
      1,
      diffDaysIso(assessment.windowEndDate, assessment.windowStartDate) + 1
    );
    const totalWeeks = Math.max(1, Math.round(assessment.lookbackDays / 7));

    periods.push({
      id: `assessment:${assessment.id}`,
      startDate: assessment.windowStartDate,
      endDate: assessment.windowEndDate,
      totalWeeks,
      isCurrent: false,
      isPast: true,
      isFuture: false,
      isInitialBaseline: assessment.triggerType === 'initial',
      roadmap: null,
      assessment,
      sourceAssessmentId: null,
      currentPhaseId: null,
      progress: {
        totalDays,
        elapsedDays: totalDays,
        daysUntil: diffDaysIso(assessment.windowEndDate, todayIso),
        progressPct: 100,
      },
      stats: statsFromAssessment(assessment),
      weeks: [],
    });
  }

  periods.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    const endCmp = b.endDate.localeCompare(a.endDate);
    if (endCmp !== 0) return endCmp;
    const startCmp = b.startDate.localeCompare(a.startDate);
    if (startCmp !== 0) return startCmp;
    const aCreated = a.roadmap?.createdAt ?? a.assessment?.createdAt ?? '';
    const bCreated = b.roadmap?.createdAt ?? b.assessment?.createdAt ?? '';
    return bCreated.localeCompare(aCreated);
  });

  return periods;
}

export function getDefaultMacrocycleId(
  periods: MacrocyclePeriod[],
  todayIso: string
): string | null {
  if (periods.length === 0) return null;
  const currentWithRoadmap = periods.find((p) => p.isCurrent && p.roadmap !== null);
  if (currentWithRoadmap) return currentWithRoadmap.id;

  const activeByDate = periods.find(
    (p) => p.roadmap !== null && p.startDate <= todayIso && p.endDate >= todayIso
  );
  if (activeByDate) return activeByDate.id;

  const latestRoadmap = periods.find((p) => p.roadmap !== null);
  if (latestRoadmap) return latestRoadmap.id;

  return periods[0].id;
}

export function formatRoadmapAsMarkdown(
  roadmap: MacrocycleRoadmap,
  units: UnitPreference
): string {
  const fmtDistRange = (minKm?: number, maxKm?: number): string => {
    if (!minKm && !maxKm) return '';
    const factor = units === 'mi' ? 1 / 1.609344 : 1;
    const a = minKm ? Math.round(minKm * factor) : null;
    const b = maxKm ? Math.round(maxKm * factor) : null;
    if (a && b && a !== b) return ` (~${a}–${b} ${units}/wk)`;
    if (a || b) return ` (~${a ?? b} ${units}/wk)`;
    return '';
  };

  const lines: string[] = [
    `# ${roadmap.title}`,
    `> **Window:** ${roadmap.startDate} to ${roadmap.endDate}${roadmap.goalRaceName ? ` · **Goal Race:** ${roadmap.goalRaceName}${roadmap.goalRaceDate ? ` (${roadmap.goalRaceDate})` : ''}` : ''}`,
    '',
  ];

  if (roadmap.summary.trim()) {
    lines.push(roadmap.summary.trim(), '');
  }

  lines.push('## Training Phases', '');
  for (const phase of roadmap.phases) {
    const volText =
      phase.targetWeeklyMinutesMin === phase.targetWeeklyMinutesMax
        ? `${phase.targetWeeklyMinutesMin} min/wk`
        : `${phase.targetWeeklyMinutesMin}–${phase.targetWeeklyMinutesMax} min/wk`;
    const distText = fmtDistRange(phase.targetWeeklyDistanceKmMin, phase.targetWeeklyDistanceKmMax);
    lines.push(
      `### ${phase.name} (${phase.startDate} – ${phase.endDate}, ${phase.weeksCount}w)`,
      `*${phase.phaseType.toUpperCase()} · Target: ${volText}${distText}*`,
      ''
    );
    if (phase.focus.trim()) {
      lines.push(`**Focus:** ${phase.focus.trim()}`, '');
    }
    if (phase.keyWorkouts.length > 0) {
      lines.push('**Key Workouts:**');
      for (const kw of phase.keyWorkouts) {
        lines.push(`- ${kw}`);
      }
      lines.push('');
    }
    if (phase.details.trim()) {
      lines.push(phase.details.trim(), '');
    }
  }

  if (roadmap.milestones && roadmap.milestones.length > 0) {
    lines.push('## Milestones', '');
    for (const m of roadmap.milestones) {
      lines.push(`- **${m.date}** — ${m.title} (${m.kind})${m.notes ? `: ${m.notes}` : ''}`);
    }
    lines.push('');
  }

  if (roadmap.guardrails && roadmap.guardrails.length > 0) {
    lines.push('## Guardrails', '');
    for (const g of roadmap.guardrails) {
      lines.push(`- ${g}`);
    }
    lines.push('');
  }

  return lines.join('\n').trim() + '\n';
}
