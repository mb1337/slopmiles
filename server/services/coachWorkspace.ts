import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AssessmentRecord,
  AssessmentTriggerType,
  AthleteProfile,
  CoachMemory,
  CoachMemoryCategory,
  DataSourceMode,
  MacrocyclePhaseType,
  MacrocycleRoadmap,
  PlannedWorkout,
  ProposedNoteRemoval,
  ProposedRaceAddition,
  ProposedRaceRemoval,
  ProposedReviewAmendment,
  ProposedRoadmapChange,
  ProposedRoadmapDraft,
  ProposedRunCorrection,
  ProposedRunCorrectionRemoval,
  ProposedRunNoteRemoval,
  ProposedScheduledAssessmentChange,
  ProposedWorkoutChange,
  ProposedWorkoutPatch,
  RaceEvent,
  RaceUpdateSummary,
  RoadmapMilestone,
  RoadmapMilestoneKind,
  RoadmapPhase,
  RunCorrection,
  RunCorrectionFields,
  RunCorrectionOriginal,
  RunNote,
  RunSplit,
  ScheduledAssessment,
  StravaRun,
  UnitPreference,
  WeeklyReportRecord,
  WeeklyReviewAnalysis,
  WorkoutType,
} from '../../shared/types.js';
import {
  applyRunCorrections,
  buildRunCorrectionChangeSummary,
  getBaseRunValues,
  hasRunCorrectionOverrides,
  runCorrectionOverridesEqual,
  sanitizeRunCorrectionFields,
} from '../../shared/runCorrections.js';
import { applyRunNotes } from '../../shared/runNotes.js';
import { addDaysIso, diffDaysIso, getDayOfWeekName, getWeekStartDow } from '../../shared/trainingWeeks.js';
import {
  formatTimestampLocalDate,
  formatTimestampLocalDateTime,
  getRunLocalDateIso,
  getRunLocalTimestamp,
  hasSeparateStrengthAddon,
  isCompletableWorkout,
  isRunWorkoutType,
  isWorkoutCompleted,
  normalizeStrengthAddon,
} from '../../shared/workoutUtils.js';

export const VALID_WORKOUT_TYPES: readonly WorkoutType[] = [
  'easy',
  'recovery',
  'tempo',
  'intervals',
  'long',
  'hills',
  'race',
  'strength',
  'cross',
  'rest',
];

export const VALID_MEMORY_CATEGORIES: readonly CoachMemoryCategory[] = [
  'injury',
  'schedule',
  'preference',
  'goal',
  'general',
];

export const VALID_MACROCYCLE_PHASE_TYPES: readonly MacrocyclePhaseType[] = [
  'base',
  'build',
  'peak',
  'taper',
  'recovery',
  'transition',
  'race',
];

export const VALID_ROADMAP_MILESTONE_KINDS: readonly RoadmapMilestoneKind[] = [
  'race',
  'cutback',
  'benchmark',
  'checkpoint',
  'peak',
];

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export interface WorkoutMarkdownSections {
  details: string;
  strengthAddon: string;
}

export function serializeWorkoutMarkdown(sections: Partial<WorkoutMarkdownSections>): string {
  const details = (sections.details ?? '').replace(/\r\n/g, '\n').trim();
  const strength = normalizeStrengthAddon(sections.strengthAddon) ?? '';

  if (strength) {
    return `${details ? `${details}\n\n` : ''}## Strength Add-on\n${strength}\n`;
  }
  return details ? `${details}\n` : '';
}

export function parseWorkoutMarkdown(markdown: string): WorkoutMarkdownSections {
  const detailLines: string[] = [];
  const strengthLines: string[] = [];
  let inStrengthAddon = false;

  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const headingMatch = line.match(/^##\s+(.+?)\s*$/);
    if (headingMatch) {
      const normalized = headingMatch[1].toLowerCase().replace(/[^a-z]/g, '');
      if (normalized === 'strengthaddon') {
        inStrengthAddon = true;
        continue;
      }
      if (inStrengthAddon) {
        inStrengthAddon = false;
      }
    }
    if (inStrengthAddon) {
      strengthLines.push(line);
    } else {
      detailLines.push(line);
    }
  }

  return {
    details: detailLines.join('\n').trim(),
    strengthAddon: normalizeStrengthAddon(strengthLines.join('\n').trim()) ?? '',
  };
}

interface WorkspaceScheduleEntry {
  date: string;
  dayOfWeek: string;
  readOnly?: boolean;
  status?: 'completed' | 'past' | 'editable';
  strengthCompleted?: boolean;
  matchedRunId?: string;
  title: string;
  workoutType: WorkoutType;
  targetDurationMinutes: number;
  targetDistanceKm: number;
  targetPaceDescription: string;
  targetHrZone: string;
  rationale: string;
  workoutFile?: string;
}

interface WorkspaceRaceEntry {
  id?: string;
  name: string;
  date: string;
  distance: string;
  goalTime?: string;
  notes?: string;
}

interface WorkspaceNoteEntry {
  id?: string;
  category: CoachMemoryCategory;
  content: string;
  updatedAt?: string;
}

interface WorkspaceRunNoteEntry {
  id?: string;
  runId: string;
  runName?: string;
  runDate?: string;
  content: string;
  updatedAt?: string;
}

interface ContextRunEntry extends StravaRun {
  inReviewWindow: boolean;
  addedSinceInitial?: boolean;
  updatedSinceInitial?: boolean;
}

interface WorkspaceContextRun {
  id: string;
  date: string; // Local YYYY-MM-DD (where run occurred or athlete timezone)
  dayOfWeek: string; // Monday..Sunday
  startTimeLocal?: string; // Local 24h HH:MM (e.g. "20:30")
  startDateLocal?: string; // Clean local wall-clock ISO without trailing 'Z'
  name: string;
  sportType: string;
  workoutType?: string;
  movingMinutes: number;
  elapsedMinutes: number;
  distanceDisplay: string;
  paceDisplay: string;
  elevationDisplay: string;
  cadenceSpm?: number;
  distanceMeters: number;
  movingTimeSeconds: number;
  elapsedTimeSeconds: number;
  totalElevationGainMeters: number;
  averageSpeedMps: number;
  maxSpeedMps?: number;
  averageHeartrate?: number;
  maxHeartrate?: number;
  sufferScore?: number;
  perceivedExertion?: number;
  description?: string;
  splits?: RunSplit[];
  source: DataSourceMode;
  correction?: {
    reason: string;
    correctedDate: string; // Local YYYY-MM-DD
    source: 'coach_chat' | 'manual';
    overrides: RunCorrectionFields;
    original: RunCorrectionOriginal;
  };
  notes?: Array<{
    id: string;
    content: string;
    source: 'coach_chat' | 'manual';
    date: string; // Local YYYY-MM-DD
  }>;
  inReviewWindow: boolean;
  addedSinceInitial?: boolean;
  updatedSinceInitial?: boolean;
}

function formatPaceForUnits(mps: number, units: UnitPreference): string {
  if (!mps || mps <= 0) return 'N/A';
  const sec = units === 'mi' ? 1609.344 / mps : 1000 / mps;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s === 60 ? `${m + 1}:00/${units}` : `${m}:${String(s).padStart(2, '0')}/${units}`;
}

function formatDistanceForUnits(meters: number, units: UnitPreference): string {
  return units === 'mi'
    ? `${(meters / 1609.344).toFixed(2)} mi`
    : `${(meters / 1000).toFixed(2)} km`;
}

function formatElevationForUnits(meters: number, units: UnitPreference): string {
  return units === 'mi' ? `+${Math.round(meters * 3.28084)} ft` : `+${Math.round(meters)}m`;
}

function toWorkspaceContextRun(
  entry: ContextRunEntry,
  timezone: string | undefined,
  units: UnitPreference
): WorkspaceContextRun {
  const localTs = getRunLocalTimestamp(entry.startDate, timezone, entry.startDateLocal);
  const date = localTs.date || entry.startDate.slice(0, 10);
  const dayOfWeek = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? getDayOfWeekName(date) : '';

  return {
    id: entry.id,
    date,
    dayOfWeek,
    ...(localTs.time ? { startTimeLocal: localTs.time } : {}),
    ...(localTs.dateTime ? { startDateLocal: localTs.dateTime } : {}),
    name: entry.name,
    sportType: entry.sportType,
    ...(entry.workoutType ? { workoutType: entry.workoutType } : {}),
    movingMinutes: Math.round(entry.movingTimeSeconds / 60),
    elapsedMinutes: Math.round(entry.elapsedTimeSeconds / 60),
    distanceDisplay: formatDistanceForUnits(entry.distanceMeters, units),
    paceDisplay: formatPaceForUnits(entry.averageSpeedMps, units),
    elevationDisplay: formatElevationForUnits(entry.totalElevationGainMeters, units),
    ...(typeof entry.averageCadence === 'number' && entry.averageCadence > 0
      ? { cadenceSpm: Math.round(entry.averageCadence * 2) }
      : {}),
    distanceMeters: entry.distanceMeters,
    movingTimeSeconds: entry.movingTimeSeconds,
    elapsedTimeSeconds: entry.elapsedTimeSeconds,
    totalElevationGainMeters: entry.totalElevationGainMeters,
    averageSpeedMps: entry.averageSpeedMps,
    ...(entry.maxSpeedMps !== undefined ? { maxSpeedMps: entry.maxSpeedMps } : {}),
    ...(entry.averageHeartrate !== undefined ? { averageHeartrate: entry.averageHeartrate } : {}),
    ...(entry.maxHeartrate !== undefined ? { maxHeartrate: entry.maxHeartrate } : {}),
    ...(entry.sufferScore !== undefined ? { sufferScore: entry.sufferScore } : {}),
    ...(entry.perceivedExertion !== undefined
      ? { perceivedExertion: entry.perceivedExertion }
      : {}),
    ...(entry.description ? { description: entry.description } : {}),
    ...(entry.splits?.length ? { splits: entry.splits } : {}),
    source: entry.source,
    ...(entry.correction
      ? {
          correction: {
            reason: entry.correction.reason,
            correctedDate: formatTimestampLocalDate(entry.correction.correctedAt, timezone),
            source: entry.correction.source,
            overrides: entry.correction.overrides,
            original: entry.correction.original,
          },
        }
      : {}),
    ...(entry.notes?.length
      ? {
          notes: entry.notes.map((n) => ({
            id: n.id,
            content: n.content,
            source: n.source,
            date: formatTimestampLocalDate(n.updatedAt || n.createdAt, timezone),
          })),
        }
      : {}),
    inReviewWindow: entry.inReviewWindow,
    ...(entry.addedSinceInitial ? { addedSinceInitial: true } : {}),
    ...(entry.updatedSinceInitial ? { updatedSinceInitial: true } : {}),
  };
}

export interface ReviewAmendmentContext {
  baseReport: WeeklyReportRecord;
  sinceIso: string;
  extendedWeekEndDate: string;
  addedRuns: StravaRun[];
  updatedRuns: StravaRun[];
  addedOrUpdatedMemories: CoachMemory[];
  addedRaces: RaceEvent[];
  addedOrUpdatedCorrections: RunCorrection[];
  athleteProfileUpdated: boolean;
  otherContextUpdated: boolean;
  chatReason?: string;
  autoTriggered?: boolean;
}

function getWorkspacesRoot(): string {
  const root = path.join(os.tmpdir(), 'slopmiles-workspaces');
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  }
  return root;
}

export function cleanupStaleWorkspaces(): void {
  const rootsToClean = [
    path.join(os.tmpdir(), 'slopmiles-workspaces'),
    path.join(path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data')), 'workspaces'),
  ];
  for (const root of rootsToClean) {
    if (!fs.existsSync(root)) continue;
    try {
      for (const entry of fs.readdirSync(root)) {
        if (
          entry.startsWith('chat-') ||
          entry.startsWith('review-') ||
          entry.startsWith('assessment-')
        ) {
          fs.rmSync(path.join(root, entry), { recursive: true, force: true });
        }
      }
      // Remove legacy DATA_DIR/workspaces if now empty
      if (root.endsWith(path.join('data', 'workspaces')) || root !== rootsToClean[0]) {
        if (fs.readdirSync(root).length === 0) {
          fs.rmdirSync(root);
        }
      }
    } catch (err) {
      console.warn(`[coach-workspace] Failed to clean stale workspaces in ${root}:`, err);
    }
  }
}

function buildContextRuns(
  primaryRuns: StravaRun[],
  reports: WeeklyReportRecord[],
  runCorrections: RunCorrection[] = [],
  runNotes: RunNote[] = [],
  amendment?: ReviewAmendmentContext
): ContextRunEntry[] {
  const byId = new Map<string, { run: StravaRun; inReviewWindow: boolean }>();
  for (const run of primaryRuns) {
    byId.set(run.id, { run, inReviewWindow: true });
  }
  for (const report of reports) {
    for (const run of report.runsSnapshot ?? []) {
      if (!byId.has(run.id)) {
        byId.set(run.id, { run, inReviewWindow: false });
      }
    }
  }
  const addedIds = new Set(amendment?.addedRuns.map((r) => r.id) ?? []);
  const updatedIds = new Set(amendment?.updatedRuns.map((r) => r.id) ?? []);
  const entries = Array.from(byId.values());
  const effectiveRuns = applyRunNotes(
    applyRunCorrections(
      entries.map((e) => e.run),
      runCorrections
    ),
    runNotes
  );
  return effectiveRuns
    .map((run, idx) => ({
      ...run,
      inReviewWindow: entries[idx].inReviewWindow,
      ...(addedIds.has(run.id) ? { addedSinceInitial: true } : {}),
      ...(updatedIds.has(run.id) ? { updatedSinceInitial: true } : {}),
    }))
    .sort((a, b) => new Date(b.startDate).getTime() - new Date(a.startDate).getTime());
}

function extractReviewHeadline(markdown: string): string {
  if (typeof markdown !== 'string') return '';
  for (const rawLine of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim();
    if (!line || /^[-*_]{3,}$/.test(line)) continue;
    const stripped = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/^[-*•]\s+/, '')
      .replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/__(.*?)__/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
    if (stripped) {
      return stripped.length > 100 ? `${stripped.slice(0, 97).trimEnd()}...` : stripped;
    }
  }
  return '';
}

function buildContextReports(reports: WeeklyReportRecord[], timezone?: string) {
  return reports.slice(0, 12).map((r) => ({
    id: r.id,
    createdAt: formatTimestampLocalDateTime(r.createdAt, timezone),
    assessmentId: r.assessmentId,
    weekStartDate: r.weekStartDate,
    weekEndDate: r.weekEndDate,
    planStartDate: r.planStartDate,
    planEndDate: r.planEndDate,
    runsCount: r.runsCount,
    totalDistanceKm: r.totalDistanceKm,
    totalMovingMinutes: Math.round(r.totalMovingSeconds / 60),
    totalElevationMeters: r.totalElevationMeters,
    avgHeartrate: r.avgHeartrate,
    headline: extractReviewHeadline(r.analysis.reviewMarkdown),
    reviewMarkdown: r.analysis.reviewMarkdown,
    nextWeekTargetMinutes: r.analysis.nextWeekTargetMinutes,
    nextWeekTargetDistanceKm: r.analysis.nextWeekTargetDistanceKm,
    planSummary: r.analysis.plan.map((w) => ({
      date: w.date,
      dayOfWeek: w.dayOfWeek,
      title: w.title,
      workoutType: w.workoutType,
      targetDurationMinutes: w.targetDurationMinutes,
      ...(isCompletableWorkout(w) ? { completed: Boolean(w.completed) } : {}),
      ...(hasSeparateStrengthAddon(w) ? { strengthCompleted: Boolean(w.strengthCompleted) } : {}),
      ...(w.matchedRun ? { matchedRunId: w.matchedRun.runId } : {}),
    })),
  }));
}

function buildContextAssessments(assessments: AssessmentRecord[], timezone?: string) {
  return assessments.slice(0, 8).map((a) => ({
    id: a.id,
    createdAt: formatTimestampLocalDateTime(a.createdAt, timezone),
    windowStartDate: a.windowStartDate,
    windowEndDate: a.windowEndDate,
    lookbackDays: a.lookbackDays,
    triggerType: a.triggerType,
    triggerReason: a.triggerReason,
    raceId: a.raceId,
    raceName: a.raceName,
    roadmapId: a.roadmapId,
    runsCount: a.runsCount,
    totalDistanceKm: a.totalDistanceKm,
    totalMovingMinutes: Math.round(a.totalMovingSeconds / 60),
    totalElevationMeters: a.totalElevationMeters,
    avgHeartrate: a.avgHeartrate,
    headline: extractReviewHeadline(a.markdown),
    markdown: a.markdown,
  }));
}

function buildContextRoadmaps(roadmaps: MacrocycleRoadmap[], timezone?: string) {
  return roadmaps.slice(0, 8).map((r) => ({
    id: r.id,
    createdAt: formatTimestampLocalDateTime(r.createdAt, timezone),
    updatedAt: r.updatedAt ? formatTimestampLocalDateTime(r.updatedAt, timezone) : undefined,
    title: r.title,
    summary: r.summary,
    startDate: r.startDate,
    endDate: r.endDate,
    goalRaceId: r.goalRaceId,
    goalRaceName: r.goalRaceName,
    goalRaceDate: r.goalRaceDate,
    sourceAssessmentId: r.sourceAssessmentId,
    phases: r.phases,
    milestones: r.milestones ?? [],
    guardrails: r.guardrails ?? [],
  }));
}

function buildRoadmapTemplate(
  current: MacrocycleRoadmap | null | undefined,
  defaultStartDate = '',
  defaultEndDate = ''
) {
  if (!current) {
    return {
      title: '',
      summary: '',
      startDate: defaultStartDate,
      endDate: defaultEndDate,
      goalRaceId: null as string | null,
      phases: [] as RoadmapPhase[],
      milestones: [] as RoadmapMilestone[],
      guardrails: [] as string[],
    };
  }
  return {
    title: current.title,
    summary: current.summary,
    startDate: current.startDate,
    endDate: current.endDate,
    goalRaceId: current.goalRaceId ?? null,
    phases: current.phases.map((p) => ({
      id: p.id,
      name: p.name,
      phaseType: p.phaseType,
      startDate: p.startDate,
      endDate: p.endDate,
      weeksCount: p.weeksCount,
      targetWeeklyMinutesMin: p.targetWeeklyMinutesMin,
      targetWeeklyMinutesMax: p.targetWeeklyMinutesMax,
      ...(p.targetWeeklyDistanceKmMin !== undefined
        ? { targetWeeklyDistanceKmMin: p.targetWeeklyDistanceKmMin }
        : {}),
      ...(p.targetWeeklyDistanceKmMax !== undefined
        ? { targetWeeklyDistanceKmMax: p.targetWeeklyDistanceKmMax }
        : {}),
      focus: p.focus,
      keyWorkouts: p.keyWorkouts,
      details: p.details,
    })),
    milestones: (current.milestones ?? []).map((m) => ({
      date: m.date,
      title: m.title,
      kind: m.kind,
      ...(m.notes ? { notes: m.notes } : {}),
    })),
    guardrails: current.guardrails ?? [],
  };
}

export function normalizeRoadmapDraft(
  raw: unknown,
  races: RaceEvent[] = []
): ProposedRoadmapDraft | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const startDate = typeof obj.startDate === 'string' ? obj.startDate.trim() : '';
  const endDate = typeof obj.endDate === 'string' ? obj.endDate.trim() : '';
  if (!title || !isValidIsoDate(startDate) || !isValidIsoDate(endDate) || endDate < startDate) {
    return undefined;
  }

  const rawPhases = Array.isArray(obj.phases) ? obj.phases : [];
  const phases: RoadmapPhase[] = [];
  rawPhases.forEach((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return;
    const p = item as Record<string, unknown>;
    const name = typeof p.name === 'string' ? p.name.trim() : '';
    const pStart = typeof p.startDate === 'string' ? p.startDate.trim() : '';
    const pEnd = typeof p.endDate === 'string' ? p.endDate.trim() : '';
    if (!name || !isValidIsoDate(pStart) || !isValidIsoDate(pEnd) || pEnd < pStart) return;

    const phaseType: MacrocyclePhaseType = VALID_MACROCYCLE_PHASE_TYPES.includes(
      p.phaseType as MacrocyclePhaseType
    )
      ? (p.phaseType as MacrocyclePhaseType)
      : 'build';

    const computedWeeks = Math.max(1, Math.round((diffDaysIso(pEnd, pStart) + 1) / 7));
    const weeksCount =
      typeof p.weeksCount === 'number' && Number.isFinite(p.weeksCount) && p.weeksCount >= 1
        ? Math.max(1, Math.round(p.weeksCount))
        : computedWeeks;

    const minMinRaw =
      typeof p.targetWeeklyMinutesMin === 'number' && Number.isFinite(p.targetWeeklyMinutesMin)
        ? Math.max(0, Math.round(p.targetWeeklyMinutesMin))
        : typeof p.targetWeeklyMinutesMax === 'number' && Number.isFinite(p.targetWeeklyMinutesMax)
          ? Math.max(0, Math.round(p.targetWeeklyMinutesMax))
          : 0;
    const maxMinRaw =
      typeof p.targetWeeklyMinutesMax === 'number' && Number.isFinite(p.targetWeeklyMinutesMax)
        ? Math.max(minMinRaw, Math.round(p.targetWeeklyMinutesMax))
        : minMinRaw;

    const minDist =
      typeof p.targetWeeklyDistanceKmMin === 'number' &&
      Number.isFinite(p.targetWeeklyDistanceKmMin) &&
      p.targetWeeklyDistanceKmMin >= 0
        ? Math.round(p.targetWeeklyDistanceKmMin * 10) / 10
        : undefined;
    const maxDist =
      typeof p.targetWeeklyDistanceKmMax === 'number' &&
      Number.isFinite(p.targetWeeklyDistanceKmMax) &&
      p.targetWeeklyDistanceKmMax >= 0
        ? Math.round(Math.max(minDist ?? 0, p.targetWeeklyDistanceKmMax) * 10) / 10
        : undefined;

    const keyWorkouts = Array.isArray(p.keyWorkouts)
      ? p.keyWorkouts
          .map((w) => (typeof w === 'string' ? w.trim() : ''))
          .filter(Boolean)
          .slice(0, 8)
      : [];

    const id =
      typeof p.id === 'string' && p.id.trim() ? p.id.trim() : `phase-${idx + 1}`;

    phases.push({
      id,
      name,
      phaseType,
      startDate: pStart,
      endDate: pEnd,
      weeksCount,
      targetWeeklyMinutesMin: minMinRaw,
      targetWeeklyMinutesMax: maxMinRaw,
      ...(minDist !== undefined ? { targetWeeklyDistanceKmMin: minDist } : {}),
      ...(maxDist !== undefined ? { targetWeeklyDistanceKmMax: maxDist } : {}),
      focus: typeof p.focus === 'string' ? p.focus.trim() : '',
      keyWorkouts,
      details: typeof p.details === 'string' ? p.details.replace(/\r\n/g, '\n').trim() : '',
    });
  });

  if (phases.length === 0) return undefined;

  const milestones: RoadmapMilestone[] = [];
  if (Array.isArray(obj.milestones)) {
    for (const item of obj.milestones) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const m = item as Record<string, unknown>;
      const date = typeof m.date === 'string' ? m.date.trim() : '';
      const mTitle = typeof m.title === 'string' ? m.title.trim() : '';
      if (!isValidIsoDate(date) || !mTitle) continue;
      const kind: RoadmapMilestoneKind = VALID_ROADMAP_MILESTONE_KINDS.includes(
        m.kind as RoadmapMilestoneKind
      )
        ? (m.kind as RoadmapMilestoneKind)
        : 'checkpoint';
      const notes = typeof m.notes === 'string' && m.notes.trim() ? m.notes.trim() : undefined;
      milestones.push({ date, title: mTitle, kind, ...(notes ? { notes } : {}) });
    }
    milestones.sort((a, b) => a.date.localeCompare(b.date));
  }

  const guardrails = Array.isArray(obj.guardrails)
    ? obj.guardrails
        .map((g) => (typeof g === 'string' ? g.trim() : ''))
        .filter(Boolean)
        .slice(0, 10)
    : [];

  const goalRaceId =
    typeof obj.goalRaceId === 'string' && obj.goalRaceId.trim() ? obj.goalRaceId.trim() : undefined;
  const matchedRace = goalRaceId ? races.find((r) => r.id === goalRaceId) : undefined;
  const goalRaceName =
    matchedRace?.name ??
    (typeof obj.goalRaceName === 'string' && obj.goalRaceName.trim()
      ? obj.goalRaceName.trim()
      : undefined);
  const goalRaceDate =
    matchedRace?.date ??
    (typeof obj.goalRaceDate === 'string' && isValidIsoDate(obj.goalRaceDate.trim())
      ? obj.goalRaceDate.trim()
      : undefined);

  const summary =
    typeof obj.summary === 'string' ? obj.summary.replace(/\r\n/g, '\n').trim() : '';

  return {
    title,
    summary,
    startDate,
    endDate,
    ...(goalRaceId ? { goalRaceId } : {}),
    ...(goalRaceName ? { goalRaceName } : {}),
    ...(goalRaceDate ? { goalRaceDate } : {}),
    phases,
    ...(milestones.length > 0 ? { milestones } : {}),
    ...(guardrails.length > 0 ? { guardrails } : {}),
  };
}

function parseRoadmapFile(
  filePath: string,
  races: RaceEvent[] = []
): ProposedRoadmapDraft | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return normalizeRoadmapDraft(parsed, races);
  } catch (err) {
    console.warn(`[coach-workspace] Failed to parse ${path.basename(filePath)}:`, err);
    return undefined;
  }
}

function roadmapDraftToComparableJson(draft: ProposedRoadmapDraft): string {
  return JSON.stringify({
    title: draft.title.trim(),
    summary: draft.summary.trim(),
    startDate: draft.startDate,
    endDate: draft.endDate,
    goalRaceId: draft.goalRaceId ?? null,
    phases: draft.phases.map((p) => ({
      name: p.name.trim(),
      phaseType: p.phaseType,
      startDate: p.startDate,
      endDate: p.endDate,
      weeksCount: p.weeksCount,
      targetWeeklyMinutesMin: p.targetWeeklyMinutesMin,
      targetWeeklyMinutesMax: p.targetWeeklyMinutesMax,
      targetWeeklyDistanceKmMin: p.targetWeeklyDistanceKmMin ?? null,
      targetWeeklyDistanceKmMax: p.targetWeeklyDistanceKmMax ?? null,
      focus: p.focus.trim(),
      keyWorkouts: p.keyWorkouts.map((k) => k.trim()),
      details: p.details.trim(),
    })),
    milestones: (draft.milestones ?? []).map((m) => ({
      date: m.date,
      title: m.title.trim(),
      kind: m.kind,
      notes: m.notes?.trim() ?? null,
    })),
    guardrails: (draft.guardrails ?? []).map((g) => g.trim()),
  });
}

function buildRoadmapChangeSummary(
  prev: MacrocycleRoadmap | null | undefined,
  next: ProposedRoadmapDraft
): string {
  const phaseLabel = `${next.phases.length} ${next.phases.length === 1 ? 'phase' : 'phases'}`;
  if (!prev) {
    return `Create "${next.title}" (${next.startDate} – ${next.endDate}, ${phaseLabel})`;
  }
  const parts: string[] = [];
  if (prev.title.trim() !== next.title.trim()) {
    parts.push(`Renamed to "${next.title}"`);
  }
  if (prev.startDate !== next.startDate || prev.endDate !== next.endDate) {
    parts.push(`Window ${next.startDate} – ${next.endDate}`);
  }
  if (prev.phases.length !== next.phases.length) {
    parts.push(`${prev.phases.length} → ${next.phases.length} phases`);
  }
  if (parts.length === 0) {
    parts.push(`Updated "${next.title}" (${phaseLabel})`);
  }
  return parts.join(' · ');
}

type CommonToolsMode = 'chat' | 'weekly_review' | 'initial_assessment' | 'assessment';

function writeCommonTools(
  workspaceDir: string,
  mode: CommonToolsMode,
  options?: {
    initialCorrectionRunIds?: string[];
    initialRunNoteRunIds?: string[];
    expectedPlanDays?: number;
    requireReviewMarkdown?: boolean;
    todayIso?: string;
    weekStartDow?: number;
    baselineScheduledDate?: string | null;
  }
): void {
  const initialCorrectionRunIds = options?.initialCorrectionRunIds ?? [];
  const initialRunNoteRunIds = options?.initialRunNoteRunIds ?? [];
  const expectedPlanDays = options?.expectedPlanDays ?? 7;
  const requireReviewMarkdown = options?.requireReviewMarkdown ?? mode === 'weekly_review';
  const todayIso = options?.todayIso ?? '';
  const weekStartDow = ((Math.floor(options?.weekStartDow ?? 1) % 7) + 7) % 7;
  const baselineScheduledDate = options?.baselineScheduledDate ?? '';
  const toolsDir = path.join(workspaceDir, 'tools');
  fs.mkdirSync(toolsDir, { recursive: true });

  const runsTool = `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = JSON.parse(fs.readFileSync(path.join(root, 'profile.json'), 'utf8'));
const runs = JSON.parse(fs.readFileSync(path.join(root, 'context', 'runs.json'), 'utf8'));
const units = profile.units === 'km' ? 'km' : 'mi';
const TODAY_ISO = ${JSON.stringify(todayIso)};
const WEEK_START_DOW = ${weekStartDow};

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getOpt = (f) => {
  const idx = args.indexOf(f);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
};

function addDaysIso(dateIso, delta) {
  const d = new Date(dateIso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function getWeekStartIso(dateIso) {
  const d = new Date(dateIso + 'T12:00:00Z');
  const offset = (d.getUTCDay() - WEEK_START_DOW + 7) % 7;
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

function getRunDate(r) {
  return r.date || (r.startDateLocal || r.startDate || '').slice(0, 10);
}

function fmtPace(mps) {
  if (!mps || mps <= 0) return 'N/A';
  const sec = units === 'mi' ? 1609.344 / mps : 1000 / mps;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s === 60 ? \`\${m + 1}:00/\${units}\` : \`\${m}:\${String(s).padStart(2, '0')}/\${units}\`;
}

function fmtDist(meters) {
  return units === 'mi'
    ? \`\${(meters / 1609.344).toFixed(2)} mi\`
    : \`\${(meters / 1000).toFixed(2)} km\`;
}

function fmtElev(meters) {
  return units === 'mi'
    ? \`+\${Math.round(meters * 3.28084)} ft\`
    : \`+\${Math.round(meters)}m\`;
}

function fmtElevDiff(meters) {
  const val = units === 'mi' ? Math.round(meters * 3.28084) : Math.round(meters);
  const suffix = units === 'mi' ? 'ft' : 'm';
  return \`\${val >= 0 ? '+' : ''}\${val}\${suffix}\`;
}

let filtered = runs;
if (hasFlag('--window')) {
  filtered = filtered.filter((r) => r.inReviewWindow);
}
if (hasFlag('--new')) {
  filtered = filtered.filter((r) => r.addedSinceInitial || r.updatedSinceInitial);
}
const daysOpt = getOpt('--days');
if (daysOpt) {
  const days = Number(daysOpt);
  if (Number.isFinite(days) && days > 0) {
    const baseToday = TODAY_ISO || new Date().toISOString().slice(0, 10);
    const cutoffDate = addDaysIso(baseToday, -(Math.max(1, Math.floor(days)) - 1));
    filtered = filtered.filter((r) => {
      const rd = getRunDate(r);
      return rd && rd >= cutoffDate;
    });
  }
}
const searchOpt = getOpt('--search');
if (searchOpt) {
  const q = searchOpt.toLowerCase();
  filtered = filtered.filter(
    (r) =>
      (r.name || '').toLowerCase().includes(q) ||
      (r.description || '').toLowerCase().includes(q) ||
      (r.sportType || '').toLowerCase().includes(q) ||
      getRunDate(r).toLowerCase().includes(q) ||
      (r.dayOfWeek || '').toLowerCase().includes(q) ||
      (Array.isArray(r.notes) && r.notes.some((n) => (n.content || '').toLowerCase().includes(q)))
  );
}
const idOpt = getOpt('--id');
if (idOpt) {
  filtered = filtered.filter((r) => r.id === idOpt);
}

if (hasFlag('--summary')) {
  const totalMin = Math.round(filtered.reduce((a, r) => a + r.movingTimeSeconds, 0) / 60);
  const totalMeters = filtered.reduce((a, r) => a + r.distanceMeters, 0);
  const totalElev = filtered.reduce((a, r) => a + r.totalElevationGainMeters, 0);
  const hrRuns = filtered.filter((r) => typeof r.averageHeartrate === 'number');
  const avgHr = hrRuns.length
    ? Math.round(hrRuns.reduce((a, r) => a + r.averageHeartrate, 0) / hrRuns.length)
    : null;
  console.log(
    \`Runs: \${filtered.length} | Time: \${totalMin}m | Distance: \${fmtDist(totalMeters)} | Elev: \${fmtElev(totalElev)}\${avgHr ? \` | Avg HR: \${avgHr} bpm\` : ''}\`
  );
  const byWeek = new Map();
  for (const r of filtered) {
    const rd = getRunDate(r);
    if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(rd)) continue;
    const key = getWeekStartIso(rd);
    const cur = byWeek.get(key) || { count: 0, sec: 0, meters: 0 };
    cur.count += 1;
    cur.sec += r.movingTimeSeconds;
    cur.meters += r.distanceMeters;
    byWeek.set(key, cur);
  }
  for (const [wk, st] of Array.from(byWeek.entries()).sort((a, b) => b[0].localeCompare(a[0]))) {
    console.log(\`- Week of \${wk}..\${addDaysIso(wk, 6)}: \${st.count} runs, \${Math.round(st.sec / 60)}m, \${fmtDist(st.meters)}\`);
  }
  process.exit(0);
}

const limit = Number(getOpt('--limit')) || (idOpt ? 1 : 20);
const showSplits = hasFlag('--splits') || Boolean(idOpt);
const slice = filtered.slice(0, limit);

if (slice.length === 0) {
  console.log('No matching runs found.');
  process.exit(0);
}

for (const r of slice) {
  const min = Math.round(r.movingTimeSeconds / 60);
  const hr = r.averageHeartrate
    ? \` | HR \${Math.round(r.averageHeartrate)}\${r.maxHeartrate ? \`/\${Math.round(r.maxHeartrate)}\` : ''}\`
    : '';
  const cadenceSpm = typeof r.cadenceSpm === 'number'
    ? r.cadenceSpm
    : r.averageCadence
      ? Math.round(r.averageCadence * 2)
      : null;
  const cadence = cadenceSpm ? \` | Cadence \${cadenceSpm} spm\` : '';
  const suffer = r.sufferScore ? \` | Suffer \${r.sufferScore}\` : '';
  const flags = [
    r.inReviewWindow ? 'window' : '',
    r.addedSinceInitial ? 'NEW' : r.updatedSinceInitial ? 'UPDATED' : '',
    r.correction ? 'CORRECTED' : '',
  ]
    .filter(Boolean)
    .join(', ');
  const dateStamp = [
    getRunDate(r),
    r.dayOfWeek ? r.dayOfWeek.slice(0, 3) : '',
    r.startTimeLocal || '',
  ]
    .filter(Boolean)
    .join(' ');
  console.log(
    \`[\${dateStamp}] (id=\${r.id}\${flags ? \`, \${flags}\` : ''}) "\${r.name}" (\${r.sportType}) \${min}m, \${fmtDist(r.distanceMeters)} @ \${fmtPace(r.averageSpeedMps)}, \${fmtElev(r.totalElevationGainMeters)}\${hr}\${cadence}\${suffer}\`
  );
  if (r.correction) {
    const orig = r.correction.original;
    const origMin = Math.round(orig.movingTimeSeconds / 60);
    const origHr = orig.averageHeartrate
      ? \` | HR \${Math.round(orig.averageHeartrate)}\${orig.maxHeartrate ? \`/\${Math.round(orig.maxHeartrate)}\` : ''}\`
      : '';
    console.log(\`  Correction: \${r.correction.reason}\`);
    console.log(
      \`  Original (synced): \${origMin}m, \${fmtDist(orig.distanceMeters)} @ \${fmtPace(orig.averageSpeedMps)}, \${fmtElev(orig.totalElevationGainMeters)}\${origHr}\`
    );
  }
  if (idOpt) {
    console.log(
      \`  Exact: distanceMeters=\${Math.round(r.distanceMeters)}, movingTimeSeconds=\${Math.round(r.movingTimeSeconds)}, elapsedTimeSeconds=\${Math.round(r.elapsedTimeSeconds)}, totalElevationGainMeters=\${Math.round(r.totalElevationGainMeters)}\`
    );
    if (r.correction?.original) {
      const orig = r.correction.original;
      console.log(
        \`  Exact Original: distanceMeters=\${Math.round(orig.distanceMeters)}, movingTimeSeconds=\${Math.round(orig.movingTimeSeconds)}, elapsedTimeSeconds=\${Math.round(orig.elapsedTimeSeconds)}, totalElevationGainMeters=\${Math.round(orig.totalElevationGainMeters)}\`
      );
    }
  }
  if (r.description) {
    console.log(\`  Notes: \${r.description}\`);
  }
  if (Array.isArray(r.notes) && r.notes.length > 0) {
    for (const n of r.notes) {
      const dt = n.date || (n.updatedAt || n.createdAt || '').slice(0, 10);
      console.log(\`  Run Note (id=\${n.id}\${dt ? \`, \${dt}\` : ''}): \${n.content}\`);
    }
  }
  if (showSplits && Array.isArray(r.splits) && r.splits.length > 0) {
    const parts = r.splits.map(
      (s) => \`#\${s.splitNumber}:\${fmtPace(s.averageSpeedMps)}\${s.averageHeartrate ? \`@\${Math.round(s.averageHeartrate)}\` : ''}\${typeof s.elevationDiffMeters === 'number' ? \`(\${fmtElevDiff(s.elevationDiffMeters)})\` : ''}\`
    );
    const splitsLabel =
      r.correction &&
      (r.correction.overrides?.distanceMeters !== undefined ||
        r.correction.overrides?.movingTimeSeconds !== undefined)
        ? 'Splits (raw watch)'
        : 'Splits';
    console.log(\`  \${splitsLabel}: \${parts.join(', ')}\`);
  }
}
`;

  const reportsTool = `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = JSON.parse(fs.readFileSync(path.join(root, 'profile.json'), 'utf8'));
const reports = JSON.parse(fs.readFileSync(path.join(root, 'context', 'reports.json'), 'utf8'));
const units = profile.units === 'km' ? 'km' : 'mi';
const fmtDistKm = (km) => units === 'mi' ? \`\${(km / 1.609344).toFixed(1)} mi\` : \`\${km.toFixed(1)} km\`;

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getOpt = (f) => {
  const idx = args.indexOf(f);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
};

let filtered = reports;
const idOpt = getOpt('--id');
if (idOpt) filtered = filtered.filter((r) => r.id === idOpt);

const limit = Number(getOpt('--limit')) || 4;
const full = hasFlag('--full') || Boolean(idOpt);
const slice = filtered.slice(0, limit);

if (slice.length === 0) {
  console.log('No prior weekly reports found.');
  process.exit(0);
}

for (const r of slice) {
  const headlinePart = r.headline ? \` "\${r.headline}"\` : '';
  console.log(
    \`[\${r.weekStartDate}..\${r.weekEndDate}] (id=\${r.id})\${headlinePart} | \${r.runsCount} runs, \${r.totalMovingMinutes}m, \${fmtDistKm(r.totalDistanceKm)} | Target \${r.nextWeekTargetMinutes ?? '?'}m\`
  );
  if (full) {
    if (r.reviewMarkdown) {
      console.log('--- Review ---');
      console.log(r.reviewMarkdown);
      console.log('--- End Review ---');
    }
    if (r.planSummary?.length) {
      console.log(
        \`  Plan: \${r.planSummary.map((w) => \`\${w.dayOfWeek.slice(0, 3)} \${w.title}(\${w.workoutType},\${w.targetDurationMinutes}m\${w.completed ? ',done' : ''})\`).join(' | ')}\`
      );
    }
  }
}
`;

  const assessmentsTool = `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = JSON.parse(fs.readFileSync(path.join(root, 'profile.json'), 'utf8'));
const filePath = path.join(root, 'context', 'assessments.json');
const assessments = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : [];
const units = profile.units === 'km' ? 'km' : 'mi';
const fmtDistKm = (km) => units === 'mi' ? \`\${(km / 1.609344).toFixed(1)} mi\` : \`\${km.toFixed(1)} km\`;

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getOpt = (f) => {
  const idx = args.indexOf(f);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
};

let filtered = assessments;
const idOpt = getOpt('--id');
if (idOpt) filtered = filtered.filter((a) => a.id === idOpt);

const limit = Number(getOpt('--limit')) || 4;
const full = hasFlag('--full') || Boolean(idOpt);
const slice = filtered.slice(0, limit);

if (slice.length === 0) {
  console.log('No prior assessments found.');
  process.exit(0);
}

for (const a of slice) {
  const headlinePart = a.headline ? \` "\${a.headline}"\` : '';
  const racePart = a.raceName ? \` | Race: \${a.raceName}\` : '';
  const reasonPart = a.triggerReason ? \` | Reason: \${a.triggerReason}\` : '';
  console.log(
    \`[\${a.windowStartDate}..\${a.windowEndDate}] (\${a.triggerType}, \${a.lookbackDays}d, id=\${a.id})\${headlinePart} | \${a.runsCount} runs, \${a.totalMovingMinutes}m, \${fmtDistKm(a.totalDistanceKm)}\${racePart}\${reasonPart}\`
  );
  if (full && a.markdown) {
    console.log('--- Assessment ---');
    console.log(a.markdown);
    console.log('--- End Assessment ---');
  }
}
`;

  const roadmapsTool = `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const filePath = path.join(root, 'context', 'roadmaps.json');
const roadmaps = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : [];

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getOpt = (f) => {
  const idx = args.indexOf(f);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
};

let filtered = roadmaps;
const idOpt = getOpt('--id');
if (idOpt) filtered = filtered.filter((r) => r.id === idOpt);

const limit = Number(getOpt('--limit')) || 4;
const full = hasFlag('--full') || Boolean(idOpt);
const slice = filtered.slice(0, limit);

if (slice.length === 0) {
  console.log('No macrocycle roadmaps found.');
  process.exit(0);
}

for (const r of slice) {
  const racePart = r.goalRaceName ? \` | Goal: \${r.goalRaceName}\${r.goalRaceDate ? \` (\${r.goalRaceDate})\` : ''}\` : '';
  console.log(
    \`[\${r.startDate}..\${r.endDate}] (id=\${r.id}) "\${r.title}" | \${(r.phases || []).length} phases\${racePart}\`
  );
  if (full) {
    if (r.summary) console.log(\`  Summary: \${r.summary}\`);
    for (const p of r.phases || []) {
      console.log(
        \`  - [\${p.startDate}..\${p.endDate}] \${p.name} (\${p.phaseType}, \${p.weeksCount}w, \${p.targetWeeklyMinutesMin}-\${p.targetWeeklyMinutesMax}m/wk): \${p.focus}\`
      );
      if (p.keyWorkouts?.length) {
        console.log(\`    Key workouts: \${p.keyWorkouts.join('; ')}\`);
      }
      if (p.details) {
        console.log(\`    Details: \${p.details}\`);
      }
    }
    if (r.milestones?.length) {
      console.log(
        \`  Milestones: \${r.milestones.map((m) => \`\${m.date} \${m.title} (\${m.kind})\`).join(' | ')}\`
      );
    }
    if (r.guardrails?.length) {
      console.log(\`  Guardrails: \${r.guardrails.join(' | ')}\`);
    }
  }
}
`;

  const roadmapValidatorSnippet = `
function validateRoadmapObj(obj, label, requirePopulated) {
  const VALID_PHASES = new Set(['base','build','peak','taper','recovery','transition','race']);
  const VALID_MILESTONES = new Set(['race','cutback','benchmark','checkpoint','peak']);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    errors.push(\`\${label}: must be a JSON object\`);
    return;
  }
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const phases = Array.isArray(obj.phases) ? obj.phases : [];
  if (!requirePopulated && !title && phases.length === 0) {
    return;
  }
  if (!title) errors.push(\`\${label}: non-empty "title" is required\`);
  const startDate = typeof obj.startDate === 'string' ? obj.startDate.trim() : '';
  const endDate = typeof obj.endDate === 'string' ? obj.endDate.trim() : '';
  if (!ISO_RE.test(startDate)) errors.push(\`\${label}: "startDate" (YYYY-MM-DD) is required\`);
  if (!ISO_RE.test(endDate)) errors.push(\`\${label}: "endDate" (YYYY-MM-DD) is required\`);
  if (ISO_RE.test(startDate) && ISO_RE.test(endDate) && endDate < startDate) {
    errors.push(\`\${label}: "endDate" must be on or after "startDate"\`);
  }
  if (!Array.isArray(obj.phases) || obj.phases.length === 0) {
    errors.push(\`\${label}: "phases" must be a non-empty array\`);
  } else {
    obj.phases.forEach((p, i) => {
      if (!p || typeof p !== 'object') {
        errors.push(\`\${label}.phases[\${i}]: must be an object\`);
        return;
      }
      if (typeof p.name !== 'string' || !p.name.trim()) {
        errors.push(\`\${label}.phases[\${i}]: non-empty "name" is required\`);
      }
      if (!VALID_PHASES.has(p.phaseType)) {
        errors.push(\`\${label}.phases[\${i}]: invalid phaseType "\${p.phaseType}" (use base|build|peak|taper|recovery|transition|race)\`);
      }
      const pStart = typeof p.startDate === 'string' ? p.startDate.trim() : '';
      const pEnd = typeof p.endDate === 'string' ? p.endDate.trim() : '';
      if (!ISO_RE.test(pStart) || !ISO_RE.test(pEnd) || pEnd < pStart) {
        errors.push(\`\${label}.phases[\${i}]: valid startDate and endDate (YYYY-MM-DD, endDate >= startDate) required\`);
      }
      if (typeof p.targetWeeklyMinutesMin !== 'number' || p.targetWeeklyMinutesMin < 0) {
        errors.push(\`\${label}.phases[\${i}]: targetWeeklyMinutesMin must be a number >= 0\`);
      }
      if (typeof p.targetWeeklyMinutesMax !== 'number' || p.targetWeeklyMinutesMax < (p.targetWeeklyMinutesMin ?? 0)) {
        errors.push(\`\${label}.phases[\${i}]: targetWeeklyMinutesMax must be >= targetWeeklyMinutesMin\`);
      }
    });
  }
  if (obj.milestones !== undefined) {
    if (!Array.isArray(obj.milestones)) {
      errors.push(\`\${label}.milestones: must be an array\`);
    } else {
      obj.milestones.forEach((m, i) => {
        if (!m || typeof m !== 'object') return;
        if (typeof m.date !== 'string' || !ISO_RE.test(m.date.trim())) {
          errors.push(\`\${label}.milestones[\${i}]: valid date (YYYY-MM-DD) required\`);
        }
        if (typeof m.title !== 'string' || !m.title.trim()) {
          errors.push(\`\${label}.milestones[\${i}]: non-empty title required\`);
        }
        if (m.kind && !VALID_MILESTONES.has(m.kind)) {
          errors.push(\`\${label}.milestones[\${i}]: invalid kind "\${m.kind}"\`);
        }
      });
    }
  }
}
`;

  const validateTool =
    mode === 'chat'
      ? `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VALID_TYPES = new Set(['easy','recovery','tempo','intervals','long','hills','race','strength','cross','rest']);
const VALID_CATS = new Set(['injury','schedule','preference','goal','general']);
const ISO_RE = /^\\d{4}-\\d{2}-\\d{2}$/;
const errors = [];

function readJson(rel) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
  } catch (err) {
    errors.push(\`\${rel}: invalid JSON (\${err.message})\`);
    return null;
  }
}

const notes = readJson('notes.json');
if (notes !== null) {
  if (!Array.isArray(notes)) errors.push('notes.json: must be an array');
  else {
    notes.forEach((n, i) => {
      if (!n || typeof n.content !== 'string' || !n.content.trim()) {
        errors.push(\`notes.json[\${i}]: content is required\`);
      }
      if (!VALID_CATS.has(n?.category)) {
        errors.push(\`notes.json[\${i}]: invalid category "\${n?.category}"\`);
      }
    });
  }
}

const races = readJson('races.json');
if (races !== null) {
  if (!Array.isArray(races)) errors.push('races.json: must be an array');
  else {
    races.forEach((r, i) => {
      if (!r || typeof r.date !== 'string' || !ISO_RE.test(r.date)) {
        errors.push(\`races.json[\${i}]: date must be YYYY-MM-DD\`);
      }
      if (!r || typeof r.distance !== 'string' || !r.distance.trim()) {
        errors.push(\`races.json[\${i}]: distance is required\`);
      }
    });
  }
}

const schedPath = path.join(root, 'plan', 'schedule.json');
if (fs.existsSync(schedPath)) {
  const schedule = readJson('plan/schedule.json');
  if (schedule !== null) {
    if (!Array.isArray(schedule)) errors.push('plan/schedule.json: must be an array');
    else {
      schedule.forEach((w, i) => {
        if (!w || typeof w.date !== 'string') errors.push(\`plan/schedule.json[\${i}]: missing date\`);
        if (!VALID_TYPES.has(w?.workoutType)) {
          errors.push(\`plan/schedule.json[\${i}] (\${w?.date}): invalid workoutType "\${w?.workoutType}"\`);
        }
        if (typeof w?.targetDurationMinutes !== 'number' || w.targetDurationMinutes < 0) {
          errors.push(\`plan/schedule.json[\${i}] (\${w?.date}): targetDurationMinutes must be >= 0\`);
        }
        if (!w?.readOnly && w?.workoutFile) {
          const mdPath = path.join(root, 'plan', w.workoutFile);
          if (!fs.existsSync(mdPath)) {
            errors.push(\`plan/\${w.workoutFile}: file missing\`);
          } else {
            const md = fs.readFileSync(mdPath, 'utf8');
            const bodyBeforeAddon = md.split(/^##\\s+Strength\\s+Add-?on\\s*$/im)[0].trim();
            if (!bodyBeforeAddon) {
              errors.push(\`plan/\${w.workoutFile}: workout Markdown must not be empty\`);
            }
          }
        }
      });
    }
  }
}

const corrPath = path.join(root, 'run_corrections.json');
if (fs.existsSync(corrPath)) {
  const corrections = readJson('run_corrections.json');
  const runsCtx = readJson('context/runs.json') || [];
  const validRunIds = new Set([
    ...${JSON.stringify(initialCorrectionRunIds)},
    ...(Array.isArray(runsCtx) ? runsCtx.map((r) => String(r.id)) : []),
  ]);
  const ALLOWED_CORR_KEYS = new Set([
    'runId',
    'reason',
    'name',
    'sportType',
    'distanceMeters',
    'movingTimeSeconds',
    'elapsedTimeSeconds',
    'totalElevationGainMeters',
    'averageHeartrate',
    'maxHeartrate',
    'perceivedExertion',
    'description',
  ]);
  const OVERRIDE_KEYS = [
    'name',
    'sportType',
    'distanceMeters',
    'movingTimeSeconds',
    'elapsedTimeSeconds',
    'totalElevationGainMeters',
    'averageHeartrate',
    'maxHeartrate',
    'perceivedExertion',
    'description',
  ];
  if (corrections !== null) {
    if (!Array.isArray(corrections)) errors.push('run_corrections.json: must be an array');
    else {
      const seenRunIds = new Set();
      corrections.forEach((c, i) => {
        if (!c || typeof c !== 'object') {
          errors.push(\`run_corrections.json[\${i}]: must be an object\`);
          return;
        }
        const runId = typeof c.runId === 'string' ? c.runId.trim() : '';
        if (!runId) {
          errors.push(\`run_corrections.json[\${i}]: runId is required\`);
        } else {
          if (seenRunIds.has(runId)) {
            errors.push(\`run_corrections.json[\${i}]: duplicate runId "\${runId}"\`);
          }
          seenRunIds.add(runId);
          if (!validRunIds.has(runId)) {
            errors.push(\`run_corrections.json[\${i}]: unknown runId "\${runId}" (look up exact id via node tools/runs.mjs)\`);
          }
        }
        if (typeof c.reason !== 'string' || !c.reason.trim()) {
          errors.push(\`run_corrections.json[\${i}]: non-empty reason is required\`);
        }
        for (const key of Object.keys(c)) {
          if (!ALLOWED_CORR_KEYS.has(key)) {
            if (key === 'distanceKm' || key === 'distanceMiles' || key === 'distance') {
              errors.push(\`run_corrections.json[\${i}]: use "distanceMeters" instead of "\${key}" (1 mi = 1609.344 m, 1 km = 1000 m)\`);
            } else if (key === 'movingTimeMinutes' || key === 'durationMinutes' || key === 'duration') {
              errors.push(\`run_corrections.json[\${i}]: use "movingTimeSeconds" instead of "\${key}" (1 min = 60 s)\`);
            } else if (key === 'averageSpeedMps' || key === 'pace') {
              errors.push(\`run_corrections.json[\${i}]: omit "\${key}" (averageSpeedMps is recomputed automatically from distanceMeters & movingTimeSeconds)\`);
            } else {
              errors.push(\`run_corrections.json[\${i}]: unknown field "\${key}"\`);
            }
          }
        }
        const hasAnyOverride = OVERRIDE_KEYS.some((k) => c[k] !== undefined);
        if (!hasAnyOverride) {
          errors.push(\`run_corrections.json[\${i}]: must include at least one corrected field (e.g. distanceMeters, movingTimeSeconds)\`);
        }
        if (c.distanceMeters !== undefined && (typeof c.distanceMeters !== 'number' || !Number.isFinite(c.distanceMeters) || c.distanceMeters < 0)) {
          errors.push(\`run_corrections.json[\${i}]: distanceMeters must be a number >= 0\`);
        }
        if (c.movingTimeSeconds !== undefined && (typeof c.movingTimeSeconds !== 'number' || !Number.isFinite(c.movingTimeSeconds) || c.movingTimeSeconds <= 0)) {
          errors.push(\`run_corrections.json[\${i}]: movingTimeSeconds must be a number > 0\`);
        }
        if (c.elapsedTimeSeconds !== undefined && (typeof c.elapsedTimeSeconds !== 'number' || !Number.isFinite(c.elapsedTimeSeconds) || c.elapsedTimeSeconds <= 0)) {
          errors.push(\`run_corrections.json[\${i}]: elapsedTimeSeconds must be a number > 0\`);
        }
        if (c.totalElevationGainMeters !== undefined && (typeof c.totalElevationGainMeters !== 'number' || !Number.isFinite(c.totalElevationGainMeters) || c.totalElevationGainMeters < 0)) {
          errors.push(\`run_corrections.json[\${i}]: totalElevationGainMeters must be a number >= 0\`);
        }
        if (c.averageHeartrate !== undefined && c.averageHeartrate !== null && (typeof c.averageHeartrate !== 'number' || c.averageHeartrate < 30 || c.averageHeartrate > 250)) {
          errors.push(\`run_corrections.json[\${i}]: averageHeartrate must be null or 30..250\`);
        }
        if (c.maxHeartrate !== undefined && c.maxHeartrate !== null && (typeof c.maxHeartrate !== 'number' || c.maxHeartrate < 30 || c.maxHeartrate > 250)) {
          errors.push(\`run_corrections.json[\${i}]: maxHeartrate must be null or 30..250\`);
        }
        if (c.perceivedExertion !== undefined && c.perceivedExertion !== null && (typeof c.perceivedExertion !== 'number' || c.perceivedExertion < 1 || c.perceivedExertion > 10)) {
          errors.push(\`run_corrections.json[\${i}]: perceivedExertion must be null or 1..10\`);
        }
      });
    }
  }
}

const runNotesPath = path.join(root, 'run_notes.json');
if (fs.existsSync(runNotesPath)) {
  const runNotes = readJson('run_notes.json');
  const runsCtx = readJson('context/runs.json') || [];
  const validRunNoteRunIds = new Set([
    ...${JSON.stringify(initialRunNoteRunIds)},
    ...(Array.isArray(runsCtx) ? runsCtx.map((r) => String(r.id)) : []),
  ]);
  const ALLOWED_RUN_NOTE_KEYS = new Set([
    'id',
    'runId',
    'content',
    'runName',
    'runDate',
    'updatedAt',
  ]);
  if (runNotes !== null) {
    if (!Array.isArray(runNotes)) errors.push('run_notes.json: must be an array');
    else {
      runNotes.forEach((n, i) => {
        if (!n || typeof n !== 'object') {
          errors.push(\`run_notes.json[\${i}]: must be an object\`);
          return;
        }
        const runId = typeof n.runId === 'string' ? n.runId.trim() : '';
        if (!runId) {
          errors.push(\`run_notes.json[\${i}]: runId is required\`);
        } else if (!validRunNoteRunIds.has(runId)) {
          errors.push(\`run_notes.json[\${i}]: unknown runId "\${runId}" (look up exact id via node tools/runs.mjs)\`);
        }
        if (typeof n.content !== 'string' || !n.content.trim()) {
          errors.push(\`run_notes.json[\${i}]: non-empty content is required\`);
        }
        for (const key of Object.keys(n)) {
          if (!ALLOWED_RUN_NOTE_KEYS.has(key)) {
            if (key === 'note' || key === 'text' || key === 'body') {
              errors.push(\`run_notes.json[\${i}]: use "content" instead of "\${key}"\`);
            } else if (key === 'activityId' || key === 'workoutId') {
              errors.push(\`run_notes.json[\${i}]: use "runId" instead of "\${key}"\`);
            } else {
              errors.push(\`run_notes.json[\${i}]: unknown field "\${key}"\`);
            }
          }
        }
      });
    }
  }
}

const amendPath = path.join(root, 'amend_review.json');
if (fs.existsSync(amendPath)) {
  const amendObj = readJson('amend_review.json');
  if (amendObj !== null) {
    if (!amendObj || typeof amendObj !== 'object' || Array.isArray(amendObj)) {
      errors.push('amend_review.json: must be a JSON object { "amend": boolean, "reason": string }');
    } else {
      if (typeof amendObj.amend !== 'boolean') {
        errors.push('amend_review.json: "amend" must be true or false');
      }
      if (amendObj.amend && (typeof amendObj.reason !== 'string' || !amendObj.reason.trim())) {
        errors.push('amend_review.json: non-empty "reason" is required when "amend" is true');
      }
    }
  }
}

const schedAssessPath = path.join(root, 'scheduled_assessment.json');
const TODAY_ISO = ${JSON.stringify(todayIso)};
const BASELINE_SCHEDULED_DATE = ${JSON.stringify(baselineScheduledDate)};
if (fs.existsSync(schedAssessPath)) {
  const obj = readJson('scheduled_assessment.json');
  if (obj !== null) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      errors.push('scheduled_assessment.json: must be a JSON object { "scheduledDate": "YYYY-MM-DD", "lookbackWeeks": number, "reason": string, "raceId": string | null }');
    } else {
      const dateStr = typeof obj.scheduledDate === 'string' ? obj.scheduledDate.trim() : '';
      if (dateStr) {
        if (!ISO_RE.test(dateStr)) {
          errors.push('scheduled_assessment.json: "scheduledDate" must be YYYY-MM-DD');
        } else if (TODAY_ISO && dateStr < TODAY_ISO && dateStr !== BASELINE_SCHEDULED_DATE) {
          errors.push(\`scheduled_assessment.json: "scheduledDate" must be on or after \${TODAY_ISO}\`);
        }
        if (typeof obj.reason !== 'string' || !obj.reason.trim()) {
          errors.push('scheduled_assessment.json: non-empty "reason" is required when "scheduledDate" is set');
        }
        if (obj.lookbackWeeks !== undefined && (typeof obj.lookbackWeeks !== 'number' || obj.lookbackWeeks < 2 || obj.lookbackWeeks > 52)) {
          errors.push('scheduled_assessment.json: "lookbackWeeks" must be a number between 2 and 52');
        }
      }
    }
  }
}

const roadmapPath = path.join(root, 'roadmap.json');
if (fs.existsSync(roadmapPath)) {
  const rmObj = readJson('roadmap.json');
  if (rmObj !== null) {
    validateRoadmapObj(rmObj, 'roadmap.json', false);
  }
}

${roadmapValidatorSnippet}

if (errors.length > 0) {
  console.error('VALIDATION FAILED:\\n- ' + errors.join('\\n- '));
  process.exit(1);
}
console.log('VALIDATION OK');
`
      : mode === 'assessment'
        ? `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ISO_RE = /^\\d{4}-\\d{2}-\\d{2}$/;
const TODAY_ISO = ${JSON.stringify(todayIso)};
const errors = [];

${roadmapValidatorSnippet}

const assessmentMdPath = path.join(root, 'output', 'assessment.md');
if (!fs.existsSync(assessmentMdPath)) {
  errors.push('output/assessment.md: file missing');
} else {
  const md = fs.readFileSync(assessmentMdPath, 'utf8').trim();
  if (!md) {
    errors.push('output/assessment.md: must contain non-empty Markdown');
  }
}

const nextAssessPath = path.join(root, 'output', 'next_assessment.json');
if (!fs.existsSync(nextAssessPath)) {
  errors.push('output/next_assessment.json: file missing');
} else {
  try {
    const obj = JSON.parse(fs.readFileSync(nextAssessPath, 'utf8'));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      errors.push('output/next_assessment.json: must be a JSON object');
    } else {
      const dateStr = typeof obj.scheduledDate === 'string' ? obj.scheduledDate.trim() : '';
      if (!ISO_RE.test(dateStr)) {
        errors.push('output/next_assessment.json: "scheduledDate" (YYYY-MM-DD) is required');
      } else if (TODAY_ISO && dateStr <= TODAY_ISO) {
        errors.push(\`output/next_assessment.json: "scheduledDate" must be strictly after \${TODAY_ISO}\`);
      }
      if (typeof obj.reason !== 'string' || !obj.reason.trim()) {
        errors.push('output/next_assessment.json: non-empty "reason" is required');
      }
      if (obj.lookbackWeeks !== undefined && (typeof obj.lookbackWeeks !== 'number' || obj.lookbackWeeks < 2 || obj.lookbackWeeks > 52)) {
        errors.push('output/next_assessment.json: "lookbackWeeks" must be between 2 and 52');
      }
    }
  } catch (err) {
    errors.push(\`output/next_assessment.json: invalid JSON (\${err.message})\`);
  }
}

const roadmapOutPath = path.join(root, 'output', 'roadmap.json');
if (!fs.existsSync(roadmapOutPath)) {
  errors.push('output/roadmap.json: file missing');
} else {
  try {
    const rmObj = JSON.parse(fs.readFileSync(roadmapOutPath, 'utf8'));
    validateRoadmapObj(rmObj, 'output/roadmap.json', true);
  } catch (err) {
    errors.push(\`output/roadmap.json: invalid JSON (\${err.message})\`);
  }
}

if (errors.length > 0) {
  console.error('VALIDATION FAILED:\\n- ' + errors.join('\\n- '));
  process.exit(1);
}
console.log('VALIDATION OK');
`
        : `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VALID_TYPES = new Set(['easy','recovery','tempo','intervals','long','hills','race','strength','cross','rest']);
const ISO_RE = /^\\d{4}-\\d{2}-\\d{2}$/;
const EXPECTED_PLAN_DAYS = ${expectedPlanDays};
const REQUIRE_REVIEW_MD = ${requireReviewMarkdown ? 'true' : 'false'};
const IS_INITIAL_ASSESSMENT = ${mode === 'initial_assessment' ? 'true' : 'false'};
const TODAY_ISO = ${JSON.stringify(todayIso)};
const errors = [];

${roadmapValidatorSnippet}

function readJson(rel) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
  } catch (err) {
    errors.push(\`\${rel}: invalid JSON (\${err.message})\`);
    return null;
  }
}

if (IS_INITIAL_ASSESSMENT) {
  const assessmentMdPath = path.join(root, 'output', 'assessment.md');
  if (!fs.existsSync(assessmentMdPath)) {
    errors.push('output/assessment.md: file missing');
  } else {
    const assessmentMd = fs.readFileSync(assessmentMdPath, 'utf8').trim();
    if (!assessmentMd) {
      errors.push('output/assessment.md: must contain non-empty Markdown');
    }
  }
  const roadmapOutPath = path.join(root, 'output', 'roadmap.json');
  if (!fs.existsSync(roadmapOutPath)) {
    errors.push('output/roadmap.json: file missing');
  } else {
    const rmObj = readJson('output/roadmap.json');
    if (rmObj !== null) {
      validateRoadmapObj(rmObj, 'output/roadmap.json', true);
    }
  }
} else if (REQUIRE_REVIEW_MD) {
  const reviewMdPath = path.join(root, 'output', 'review.md');
  if (!fs.existsSync(reviewMdPath)) {
    errors.push('output/review.md: file missing');
  } else {
    const reviewMd = fs.readFileSync(reviewMdPath, 'utf8').trim();
    if (!reviewMd) {
      errors.push('output/review.md: must contain non-empty Markdown');
    }
  }
}

const schedule = readJson('output/schedule.json');
if (schedule) {
  if (!Array.isArray(schedule) || schedule.length !== EXPECTED_PLAN_DAYS) {
    errors.push(\`output/schedule.json: must contain exactly \${EXPECTED_PLAN_DAYS} daily entries\`);
  } else {
    for (const [i, w] of schedule.entries()) {
      if (!w || typeof w.title !== 'string' || !w.title.trim()) {
        errors.push(\`output/schedule.json[\${i}]: title is required\`);
      }
      if (!VALID_TYPES.has(w?.workoutType)) {
        errors.push(\`output/schedule.json[\${i}] (\${w?.date}): invalid workoutType "\${w?.workoutType}"\`);
      }
      if (typeof w?.targetDurationMinutes !== 'number' || w.targetDurationMinutes < 0) {
        errors.push(\`output/schedule.json[\${i}] (\${w?.date}): targetDurationMinutes must be >= 0\`);
      }
      if (typeof w?.targetDistanceKm !== 'number' || w.targetDistanceKm < 0) {
        errors.push(\`output/schedule.json[\${i}] (\${w?.date}): targetDistanceKm must be >= 0\`);
      }
      const mdPath = path.join(root, 'output', w?.workoutFile || \`workouts/\${w?.date}.md\`);
      if (!fs.existsSync(mdPath)) {
        errors.push(\`Missing workout markdown: \${path.relative(root, mdPath)}\`);
      } else {
        const md = fs.readFileSync(mdPath, 'utf8');
        const bodyBeforeAddon = md.split(/^##\\s+Strength\\s+Add-?on\\s*$/im)[0].trim();
        if (!bodyBeforeAddon) {
          errors.push(\`\${path.relative(root, mdPath)}: workout Markdown must not be empty\`);
        }
      }
    }
  }
}

const nextAssessPath = path.join(root, 'output', 'next_assessment.json');
if (IS_INITIAL_ASSESSMENT && !fs.existsSync(nextAssessPath)) {
  errors.push('output/next_assessment.json: file missing');
} else if (fs.existsSync(nextAssessPath)) {
  const nextObj = readJson('output/next_assessment.json');
  if (nextObj !== null) {
    if (!nextObj || typeof nextObj !== 'object' || Array.isArray(nextObj)) {
      errors.push('output/next_assessment.json: must be a JSON object');
    } else {
      const dateStr = typeof nextObj.scheduledDate === 'string' ? nextObj.scheduledDate.trim() : '';
      if (IS_INITIAL_ASSESSMENT) {
        if (!ISO_RE.test(dateStr)) {
          errors.push('output/next_assessment.json: "scheduledDate" (YYYY-MM-DD) is required');
        } else if (TODAY_ISO && dateStr <= TODAY_ISO) {
          errors.push(\`output/next_assessment.json: "scheduledDate" must be strictly after \${TODAY_ISO}\`);
        }
        if (typeof nextObj.reason !== 'string' || !nextObj.reason.trim()) {
          errors.push('output/next_assessment.json: non-empty "reason" is required');
        }
      } else if (dateStr) {
        if (!ISO_RE.test(dateStr)) {
          errors.push('output/next_assessment.json: "scheduledDate" must be YYYY-MM-DD');
        }
        if (typeof nextObj.reason !== 'string' || !nextObj.reason.trim()) {
          errors.push('output/next_assessment.json: non-empty "reason" is required when scheduledDate is set');
        }
      }
      if (nextObj.lookbackWeeks !== undefined && (typeof nextObj.lookbackWeeks !== 'number' || nextObj.lookbackWeeks < 2 || nextObj.lookbackWeeks > 52)) {
        errors.push('output/next_assessment.json: lookbackWeeks must be between 2 and 52');
      }
    }
  }
}

if (errors.length > 0) {
  console.error('VALIDATION FAILED:\\n- ' + errors.join('\\n- '));
  process.exit(1);
}
console.log('VALIDATION OK');
`;

  fs.writeFileSync(path.join(toolsDir, 'runs.mjs'), runsTool, 'utf8');
  fs.writeFileSync(path.join(toolsDir, 'reports.mjs'), reportsTool, 'utf8');
  fs.writeFileSync(path.join(toolsDir, 'assessments.mjs'), assessmentsTool, 'utf8');
  fs.writeFileSync(path.join(toolsDir, 'roadmaps.mjs'), roadmapsTool, 'utf8');
  fs.writeFileSync(path.join(toolsDir, 'validate.mjs'), validateTool, 'utf8');
}

function buildRaceChangeSummary(existing: RaceEvent, updated: RaceEvent): string {
  const changes: string[] = [];
  if (existing.name !== updated.name) changes.push(`renamed to "${updated.name}"`);
  if (existing.date !== updated.date) changes.push(`date ${existing.date} → ${updated.date}`);
  if (existing.distance !== updated.distance) {
    changes.push(`distance ${existing.distance} → ${updated.distance}`);
  }
  if (existing.goalTime !== updated.goalTime) {
    changes.push(
      updated.goalTime ? `goal time set to ${updated.goalTime}` : 'cleared goal time'
    );
  }
  if (existing.notes !== updated.notes) {
    changes.push(updated.notes ? 'updated race notes' : 'cleared race notes');
  }
  if (changes.length === 0) return `Updated ${updated.name}`;
  const joined = changes.join(', ');
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

function buildWorkoutChangeSummary(prev: PlannedWorkout, next: PlannedWorkout): string {
  const parts: string[] = [];
  if (prev.title !== next.title) {
    parts.push(`${prev.title} → ${next.title}`);
  } else if (prev.workoutType !== next.workoutType) {
    parts.push(`type ${prev.workoutType} → ${next.workoutType}`);
  }
  if (prev.targetDurationMinutes !== next.targetDurationMinutes) {
    parts.push(`${prev.targetDurationMinutes}m → ${next.targetDurationMinutes}m`);
  }
  if (parts.length > 0) return parts.join(' · ');
  if (prev.strengthAddon !== next.strengthAddon) return 'Updated strength add-on';
  if (prev.details !== next.details) return 'Updated workout details';
  return `Updated ${next.title}`;
}

function normalizeTextField(value?: string | null): string {
  return (value ?? '').replace(/\r\n/g, '\n').trim();
}

export function workoutToComparablePatch(w: PlannedWorkout): ProposedWorkoutPatch {
  return {
    title: normalizeTextField(w.title),
    workoutType: w.workoutType,
    targetDistanceKm: Math.round((Number(w.targetDistanceKm) || 0) * 10) / 10,
    targetDurationMinutes: Math.round(Number(w.targetDurationMinutes) || 0),
    targetPaceDescription: normalizeTextField(w.targetPaceDescription),
    targetHrZone: normalizeTextField(w.targetHrZone),
    details: normalizeTextField(w.details),
    strengthAddon: normalizeStrengthAddon(w.strengthAddon) ?? '',
    rationale: normalizeTextField(w.rationale),
  };
}

export function workoutPatchesDiffer(a: ProposedWorkoutPatch, b: ProposedWorkoutPatch): boolean {
  return (
    normalizeTextField(a.title) !== normalizeTextField(b.title) ||
    a.workoutType !== b.workoutType ||
    Math.round((Number(a.targetDistanceKm) || 0) * 10) / 10 !==
      Math.round((Number(b.targetDistanceKm) || 0) * 10) / 10 ||
    Math.round(Number(a.targetDurationMinutes) || 0) !==
      Math.round(Number(b.targetDurationMinutes) || 0) ||
    normalizeTextField(a.targetPaceDescription) !== normalizeTextField(b.targetPaceDescription) ||
    normalizeTextField(a.targetHrZone) !== normalizeTextField(b.targetHrZone) ||
    normalizeTextField(a.details) !== normalizeTextField(b.details) ||
    (normalizeStrengthAddon(a.strengthAddon) ?? '') !==
      (normalizeStrengthAddon(b.strengthAddon) ?? '') ||
    normalizeTextField(a.rationale) !== normalizeTextField(b.rationale)
  );
}

export interface CoachScheduledAssessmentInput {
  scheduledDate: string; // YYYY-MM-DD
  lookbackDays: number;
  reason: string;
  raceId?: string;
}

function buildScheduledAssessmentTemplate(
  current: ScheduledAssessment | null | undefined,
  defaultLookbackDays: number
) {
  const defaultWeeks = Math.max(2, Math.min(52, Math.round(defaultLookbackDays / 7)));
  if (!current) {
    return {
      scheduledDate: '',
      lookbackWeeks: defaultWeeks,
      reason: '',
      raceId: null as string | null,
    };
  }
  return {
    scheduledDate: current.scheduledDate,
    lookbackWeeks: Math.max(2, Math.min(52, Math.round(current.lookbackDays / 7))),
    reason: current.reason,
    raceId: current.raceId ?? null,
  };
}

function parseNextAssessmentFile(
  filePath: string,
  defaultLookbackDays: number
): CoachScheduledAssessmentInput | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      scheduledDate?: unknown;
      lookbackWeeks?: unknown;
      lookbackDays?: unknown;
      reason?: unknown;
      raceId?: unknown;
    };
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const scheduledDate =
      typeof parsed.scheduledDate === 'string' ? parsed.scheduledDate.trim() : '';
    if (!isValidIsoDate(scheduledDate)) return undefined;
    const rawWeeks =
      typeof parsed.lookbackWeeks === 'number' && Number.isFinite(parsed.lookbackWeeks)
        ? parsed.lookbackWeeks
        : typeof parsed.lookbackDays === 'number' && Number.isFinite(parsed.lookbackDays)
          ? parsed.lookbackDays / 7
          : defaultLookbackDays / 7;
    const lookbackDays = Math.max(14, Math.min(365, Math.round(rawWeeks * 7)));
    const reason =
      typeof parsed.reason === 'string' && parsed.reason.trim()
        ? parsed.reason.trim()
        : `Scheduled ${Math.max(1, Math.round(lookbackDays / 7))}-week assessment`;
    const raceId =
      typeof parsed.raceId === 'string' && parsed.raceId.trim() ? parsed.raceId.trim() : undefined;
    return { scheduledDate, lookbackDays, reason, raceId };
  } catch (err) {
    console.warn(`[coach-workspace] Failed to parse ${path.basename(filePath)}:`, err);
    return undefined;
  }
}

function buildScheduledAssessmentChangeSummary(
  previous: ScheduledAssessment | null | undefined,
  next: { scheduledDate: string; lookbackDays: number; reason: string }
): string {
  const nextWeeks = Math.max(1, Math.round(next.lookbackDays / 7));
  if (!previous) {
    return `Scheduled for ${next.scheduledDate} (${nextWeeks}w window)`;
  }
  const prevWeeks = Math.max(1, Math.round(previous.lookbackDays / 7));
  const parts: string[] = [];
  if (previous.scheduledDate !== next.scheduledDate) {
    parts.push(`Date ${previous.scheduledDate} → ${next.scheduledDate}`);
  }
  if (prevWeeks !== nextWeeks) {
    parts.push(`window ${prevWeeks}w → ${nextWeeks}w`);
  }
  if (parts.length === 0 && previous.reason.trim() !== next.reason.trim()) {
    return `Updated focus for ${next.scheduledDate}`;
  }
  return parts.length > 0 ? parts.join(' · ') : `Scheduled for ${next.scheduledDate} (${nextWeeks}w)`;
}

export interface ChatWorkspaceChanges {
  workouts: ProposedWorkoutChange[];
  racesAdded: ProposedRaceAddition[];
  racesUpdated: RaceUpdateSummary[];
  racesRemoved: ProposedRaceRemoval[];
  notesAdded: Array<{ category: CoachMemoryCategory; content: string }>;
  notesUpdated: Array<{ id: string; category: CoachMemoryCategory; content: string }>;
  notesRemoved: ProposedNoteRemoval[];
  runNotesAdded: Array<{ runId: string; runName: string; runDate: string; content: string }>;
  runNotesUpdated: Array<{
    id: string;
    runId: string;
    runName: string;
    runDate: string;
    content: string;
    previousContent: string;
  }>;
  runNotesRemoved: ProposedRunNoteRemoval[];
  runCorrections: ProposedRunCorrection[];
  runCorrectionsRemoved: ProposedRunCorrectionRemoval[];
  reviewAmendment?: ProposedReviewAmendment;
  scheduledAssessment?: ProposedScheduledAssessmentChange;
  roadmap?: ProposedRoadmapChange;
}

export function createChatWorkspace(params: {
  todayIso: string;
  timezone?: string;
  reviewDayOfWeek?: number;
  athlete: AthleteProfile;
  activeReport: WeeklyReportRecord | null;
  allReports: WeeklyReportRecord[];
  assessments?: AssessmentRecord[];
  activeRoadmap?: MacrocycleRoadmap | null;
  roadmaps?: MacrocycleRoadmap[];
  scheduledAssessment?: ScheduledAssessment | null;
  defaultAssessmentLookbackDays?: number;
  reviewDayName?: string;
  liveRuns: StravaRun[];
  races: RaceEvent[];
  memories: CoachMemory[];
  runCorrections?: RunCorrection[];
  runNotes?: RunNote[];
  historyMarkdown?: string;
}): {
  dir: string;
  cleanup: () => void;
  readChanges: () => ChatWorkspaceChanges;
} {
  const existingRunCorrections = params.runCorrections ?? [];
  const existingRunNotes = params.runNotes ?? [];
  const defaultAssessmentLookbackDays = params.defaultAssessmentLookbackDays ?? 84;
  const reviewDayName = params.reviewDayName ?? 'Sunday';
  const weekStartDow = getWeekStartDow(params.reviewDayOfWeek ?? 0);
  const todayDow = getDayOfWeekName(params.todayIso);
  const dir = path.join(getWorkspacesRoot(), `chat-${crypto.randomUUID()}`);
  fs.mkdirSync(path.join(dir, 'context'), { recursive: true, mode: 0o700 });

  fs.writeFileSync(path.join(dir, 'profile.json'), JSON.stringify(params.athlete, null, 2), 'utf8');
  if (params.historyMarkdown?.trim()) {
    fs.writeFileSync(path.join(dir, 'context', 'history.md'), params.historyMarkdown, 'utf8');
  }

  const initialNotes: WorkspaceNoteEntry[] = params.memories.map((m) => ({
    id: m.id,
    category: m.category,
    content: m.content,
    updatedAt: formatTimestampLocalDate(m.updatedAt, params.timezone),
  }));
  fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify(initialNotes, null, 2), 'utf8');

  const initialRaces: WorkspaceRaceEntry[] = params.races.map((r) => ({
    id: r.id,
    name: r.name,
    date: r.date,
    distance: r.distance,
    goalTime: r.goalTime ?? '',
    notes: r.notes ?? '',
  }));
  fs.writeFileSync(path.join(dir, 'races.json'), JSON.stringify(initialRaces, null, 2), 'utf8');

  const editableByDate = new Map<
    string,
    { original: PlannedWorkout; baselinePatch: ProposedWorkoutPatch }
  >();
  if (params.activeReport) {
    const planDir = path.join(dir, 'plan');
    const workoutsDir = path.join(planDir, 'workouts');
    fs.mkdirSync(workoutsDir, { recursive: true });

    fs.writeFileSync(
      path.join(planDir, 'summary.json'),
      JSON.stringify(
        {
          reportId: params.activeReport.id,
          weekStartDate: params.activeReport.weekStartDate,
          weekEndDate: params.activeReport.weekEndDate,
          planStartDate: params.activeReport.planStartDate,
          planEndDate: params.activeReport.planEndDate,
          nextWeekTargetMinutes: params.activeReport.analysis.nextWeekTargetMinutes,
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(
      path.join(planDir, 'review.md'),
      params.activeReport.analysis.reviewMarkdown || '',
      'utf8'
    );

    const scheduleEntries: WorkspaceScheduleEntry[] = params.activeReport.analysis.plan.map((w) => {
      const isEditable = !isWorkoutCompleted(w) && w.date >= params.todayIso;
      if (isEditable) {
        const serializedMd = serializeWorkoutMarkdown({
          details: w.details,
          strengthAddon: w.strengthAddon,
        });
        const roundTrippedMd = parseWorkoutMarkdown(serializedMd);
        const baselinePatch: ProposedWorkoutPatch = {
          ...workoutToComparablePatch(w),
          details: roundTrippedMd.details,
          strengthAddon: roundTrippedMd.strengthAddon,
        };
        editableByDate.set(w.date, { original: w, baselinePatch });
        const relFile = `workouts/${w.date}.md`;
        fs.writeFileSync(path.join(planDir, relFile), serializedMd, 'utf8');
        return {
          date: w.date,
          dayOfWeek: w.dayOfWeek,
          readOnly: false,
          status: 'editable',
          ...(hasSeparateStrengthAddon(w) ? { strengthCompleted: Boolean(w.strengthCompleted) } : {}),
          title: w.title,
          workoutType: w.workoutType,
          targetDurationMinutes: w.targetDurationMinutes,
          targetDistanceKm: w.targetDistanceKm,
          targetPaceDescription: w.targetPaceDescription,
          targetHrZone: w.targetHrZone,
          rationale: w.rationale,
          workoutFile: relFile,
        };
      }
      return {
        date: w.date,
        dayOfWeek: w.dayOfWeek,
        readOnly: true,
        status: isWorkoutCompleted(w) ? 'completed' : 'past',
        ...(hasSeparateStrengthAddon(w) ? { strengthCompleted: Boolean(w.strengthCompleted) } : {}),
        ...(w.matchedRun ? { matchedRunId: w.matchedRun.runId } : {}),
        title: w.title,
        workoutType: w.workoutType,
        targetDurationMinutes: w.targetDurationMinutes,
        targetDistanceKm: w.targetDistanceKm,
        targetPaceDescription: w.targetPaceDescription,
        targetHrZone: w.targetHrZone,
        rationale: w.rationale,
      };
    });

    fs.writeFileSync(
      path.join(planDir, 'schedule.json'),
      JSON.stringify(scheduleEntries, null, 2),
      'utf8'
    );
  }

  const contextRuns = buildContextRuns(
    params.liveRuns,
    params.allReports,
    existingRunCorrections,
    existingRunNotes
  );
  const contextRunsById = new Map(contextRuns.map((r) => [r.id, r]));
  const workspaceRuns = contextRuns.map((r) =>
    toWorkspaceContextRun(r, params.timezone, params.athlete.units)
  );
  const resolveRunMeta = (runId: string, fallbackDate: string) => {
    const run = contextRunsById.get(runId);
    if (!run) {
      return {
        runName: `Run ${runId}`,
        runDate: formatTimestampLocalDate(fallbackDate, params.timezone) || fallbackDate.slice(0, 10),
      };
    }
    const localDate =
      getRunLocalDateIso(run.startDate, params.timezone, run.startDateLocal) ||
      run.startDate.slice(0, 10);
    return { runName: run.name, runDate: localDate };
  };
  fs.writeFileSync(
    path.join(dir, 'context', 'runs.json'),
    JSON.stringify(workspaceRuns, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'context', 'reports.json'),
    JSON.stringify(buildContextReports(params.allReports, params.timezone), null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'context', 'assessments.json'),
    JSON.stringify(buildContextAssessments(params.assessments ?? [], params.timezone), null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'context', 'roadmaps.json'),
    JSON.stringify(buildContextRoadmaps(params.roadmaps ?? [], params.timezone), null, 2),
    'utf8'
  );

  const initialRunCorrectionEntries = existingRunCorrections.map((c) => ({
    runId: c.runId,
    reason: c.reason,
    ...c.overrides,
  }));
  fs.writeFileSync(
    path.join(dir, 'run_corrections.json'),
    JSON.stringify(initialRunCorrectionEntries, null, 2),
    'utf8'
  );

  const initialRunNoteEntries: WorkspaceRunNoteEntry[] = existingRunNotes.map((n) => {
    const meta = resolveRunMeta(n.runId, n.createdAt);
    return {
      id: n.id,
      runId: n.runId,
      runName: meta.runName,
      runDate: meta.runDate,
      content: n.content,
      updatedAt: formatTimestampLocalDate(n.updatedAt, params.timezone),
    };
  });
  fs.writeFileSync(
    path.join(dir, 'run_notes.json'),
    JSON.stringify(initialRunNoteEntries, null, 2),
    'utf8'
  );

  if (params.activeReport) {
    fs.writeFileSync(
      path.join(dir, 'amend_review.json'),
      JSON.stringify({ amend: false, reason: '' }, null, 2),
      'utf8'
    );
  }

  fs.writeFileSync(
    path.join(dir, 'scheduled_assessment.json'),
    JSON.stringify(
      buildScheduledAssessmentTemplate(params.scheduledAssessment, defaultAssessmentLookbackDays),
      null,
      2
    ),
    'utf8'
  );

  const defaultRoadmapEndDate =
    params.scheduledAssessment?.scheduledDate ||
    addDaysIso(params.todayIso, defaultAssessmentLookbackDays);
  fs.writeFileSync(
    path.join(dir, 'roadmap.json'),
    JSON.stringify(
      buildRoadmapTemplate(params.activeRoadmap, params.todayIso, defaultRoadmapEndDate),
      null,
      2
    ),
    'utf8'
  );

  writeCommonTools(dir, 'chat', {
    initialCorrectionRunIds: existingRunCorrections.map((c) => c.runId),
    initialRunNoteRunIds: existingRunNotes.map((n) => n.runId),
    todayIso: params.todayIso,
    weekStartDow,
    baselineScheduledDate: params.scheduledAssessment?.scheduledDate ?? '',
  });

  const instructions = `# Coach Chat Workspace

Today: ${params.todayIso} (${todayDow})${params.timezone ? ` · Timezone: ${params.timezone}` : ''}
Units: ${params.athlete.units} (use ${params.athlete.units} in text/paces; keep numeric \`targetDistanceKm\` in km)
Timestamps: All dates and times in this workspace (\`tools/runs.mjs\`, \`context/runs.json\`, plans, notes, history) are already normalized to local time — do not convert from UTC.

## Lookup Tools (read-only)
Run these with Node only when you need deeper history:
- \`node tools/runs.mjs [--days N] [--limit N] [--splits] [--search TEXT] [--id ID] [--summary]\`
- \`node tools/reports.mjs [--limit N] [--id ID] [--full]\`
- \`node tools/assessments.mjs [--limit N] [--id ID] [--full]\` — inspect past multi-week assessments
- \`node tools/roadmaps.mjs [--limit N] [--id ID] [--full]\` — inspect active and past macrocycle roadmaps
- \`node tools/validate.mjs\` — run after editing any file to verify format

## Workspace Files
- \`profile.json\` (read-only): athlete settings and \`coachingPhilosophy\`.
- \`context/history.md\` (read-only, present when prior messages exist): full transcript of this chat session.
- \`notes.json\` (editable): Durable athlete-wide Field Notes array \`[{ id?, category, content }]\`. Categories: \`injury | schedule | preference | goal | general\`. Adding or editing notes is **auto-applied**; removing notes is **staged for user approval**. Always keep every existing note's \`id\`; omit \`id\` only for brand-new notes. Include date \`${params.todayIso}\` for injuries/niggles.
- \`run_notes.json\` (editable): Notes attached to **specific logged runs** \`[{ id?, runId, content }]\` (e.g., how the run felt, weather/terrain, shoes, fueling, workout context, or a coach debrief takeaway for that run). Adding or updating run notes is **auto-applied** (just like \`notes.json\`); removing an existing run note is **staged for user approval**.
  - First look up the exact run with \`node tools/runs.mjs --days 14\` (or \`--search\` / \`--limit\`) to verify its \`runId\`.
  - Omit \`id\` for brand-new run notes; always preserve every existing entry and its \`id\` unless updating or removing it.
  - Use \`run_notes.json\` (not \`run_corrections.json\`) when attaching context/notes to a run whose watch metrics are accurate.
- \`races.json\` (editable, **staged for user approval**): Race Calendar array \`[{ id?, name, date, distance, goalTime, notes }]\`. Add only when given a concrete \`YYYY-MM-DD\` date and distance (never invent dates); omit \`id\` for new races. Always preserve all existing races and their \`id\`s unless the athlete asked to remove one.
- \`run_corrections.json\` (editable, **staged for user approval**): Non-destructive corrections overlaid onto synced Strava runs (**original synced data is always preserved**).
  - **ONLY edit \`run_corrections.json\` when the athlete explicitly asks to correct/fix a synced workout** (e.g., forgot to start watch, inaccurate treadmill distance, bad HR reading) **or revert a previous correction**. Never edit synced runs unprompted.
  - First look up the exact run with \`node tools/runs.mjs --days 14\` and \`node tools/runs.mjs --id <ID>\` to verify its \`runId\` and exact synced values.
  - Entry schema: \`{ "runId": "<exact id>", "reason": "<concise explanation>", ...overrideFields }\`.
  - Allowed override fields (include **only** the fields being corrected): \`distanceMeters\` (1 mi = 1609.344 m, 1 km = 1000 m), \`movingTimeSeconds\` (1 min = 60 s), \`elapsedTimeSeconds\`, \`totalElevationGainMeters\`, \`averageHeartrate\` (30–250 or \`null\` to ignore bad HR), \`maxHeartrate\` (30–250 or \`null\`), \`perceivedExertion\` (1–10 or \`null\`), \`name\`, \`sportType\`, \`description\`.
  - \`averageSpeedMps\` (pace) is recomputed automatically from corrected distance & moving time—do not include it.
  - Always preserve existing entries in \`run_corrections.json\` unless the athlete asks to update or remove (revert) one.
- \`plan/review.md\` (read-only, present when a weekly review exists): the active weekly coaching review in Markdown.
- \`plan/schedule.json\` & \`plan/workouts/<date>.md\` (editable, **staged for user approval**):
  - Only edit days where \`readOnly: false\`. Never modify \`readOnly: true\` days.
  - Edit metadata (\`title\`, \`workoutType\`, \`targetDurationMinutes\`, \`targetDistanceKm\`, \`targetPaceDescription\`, \`targetHrZone\`, \`rationale\`) in \`plan/schedule.json\`.
  - Valid \`workoutType\`: \`easy | recovery | tempo | intervals | long | hills | race | strength | cross | rest\`. Set distance & duration to \`0\` for \`rest\`.
  - Edit Markdown workout details in \`plan/workouts/<date>.md\` as a single free-form Markdown document (organize with your own headings, lists, or sections such as Warm-up / Main Set / Cool-down if helpful for the workout, or keep it simple for easy/rest days). To include a separately tracked post-run strength routine on a non-strength day, add a final \`## Strength Add-on\` section using only equipment listed in \`profile.json\` (omit it if none or on dedicated \`strength\` days).
${
  params.activeReport
    ? `- \`amend_review.json\` (editable, **staged for user approval**): Set \`{ "amend": true, "reason": "<concise summary>" }\` **ONLY** when the athlete asks to amend/refresh/re-evaluate the active review itself (${params.activeReport.weekStartDate}–${params.activeReport.weekEndDate}) with newly logged runs or updated data. When applied, SlopMiles syncs fresh runs and amends the review & upcoming plan in place (preserving completed/past days). Do **not** set \`amend: true\` for ordinary single-day workout tweaks—edit \`plan/schedule.json\` instead. If the athlete also requested run corrections, race edits, or notes in the same turn, edit those files too; they will be applied first before amending the review.`
    : ''
}
- \`scheduled_assessment.json\` (editable, **staged for user approval**): Controls when the athlete's **next multi-week assessment** is scheduled (\`{ "scheduledDate": "YYYY-MM-DD", "lookbackWeeks": 12, "reason": "<concise focus/rationale>", "raceId": "<optional race id or null>" }\`). Assessments run automatically alongside the weekly review on or after \`scheduledDate\` (weekly reviews run on **${reviewDayName}**, so prefer aligning \`scheduledDate\` to a ${reviewDayName} — or the review day right after a target race). Edit this file when the athlete asks to schedule, move, or adjust the next assessment, or when you recommend rescheduling it. Ad-hoc standalone assessments are not available; if the athlete asks for an assessment sooner, reschedule \`scheduledDate\` to the upcoming weekly review (or today \`${params.todayIso}\` so it runs on the next review).
- \`roadmap.json\` (editable, **staged for user approval**): The active **Macrocycle Roadmap** (multi-week training phases, target weekly volume ranges, key workouts, milestones, and guardrails leading up to the next assessment or goal race). Edit this file only when the athlete asks to create, update, or adjust their macrocycle roadmap, or when a major schedule/race/injury shift warrants revising the multi-week block. Valid \`phaseType\` values: \`base | build | peak | taper | recovery | transition | race\`. Valid milestone \`kind\` values: \`race | cutback | benchmark | checkpoint | peak\`.

## Behavior
- Follow \`coachingPhilosophy\` in \`profile.json\` for tone and coaching decisions.
- Plan edits, macrocycle roadmap edits, race edits, synced run corrections/reverts, note removals (Field Notes and Run Notes), review amendments, and assessment schedule updates you make in this workspace are shown to the user as a proposal to **Apply** or **Discard**; new and updated Field Notes and Run Notes are saved automatically.
- Your final plain-text response is sent directly to the athlete in chat—mention any proposed changes or saved Field Notes / attached Run Notes clearly.
`;

  fs.writeFileSync(path.join(dir, 'INSTRUCTIONS.md'), instructions, 'utf8');

  const cleanup = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  };

  const readChanges = (): ChatWorkspaceChanges => {
    const workouts: ProposedWorkoutChange[] = [];
    const racesAdded: ProposedRaceAddition[] = [];
    const racesUpdated: RaceUpdateSummary[] = [];
    const racesRemoved: ProposedRaceRemoval[] = [];
    const notesAdded: Array<{ category: CoachMemoryCategory; content: string }> = [];
    const notesUpdated: Array<{ id: string; category: CoachMemoryCategory; content: string }> = [];
    const notesRemoved: ProposedNoteRemoval[] = [];
    const runNotesAdded: Array<{ runId: string; runName: string; runDate: string; content: string }> =
      [];
    const runNotesUpdated: Array<{
      id: string;
      runId: string;
      runName: string;
      runDate: string;
      content: string;
      previousContent: string;
    }> = [];
    const runNotesRemoved: ProposedRunNoteRemoval[] = [];
    const runCorrections: ProposedRunCorrection[] = [];
    const runCorrectionsRemoved: ProposedRunCorrectionRemoval[] = [];

    // 1. Diff plan changes (only editable dates)
    const schedPath = path.join(dir, 'plan', 'schedule.json');
    if (params.activeReport && fs.existsSync(schedPath)) {
      try {
        const editedSchedule = JSON.parse(fs.readFileSync(schedPath, 'utf8')) as unknown;
        if (Array.isArray(editedSchedule)) {
          for (const raw of editedSchedule) {
            if (!raw || typeof raw !== 'object') continue;
            const entry = raw as Partial<WorkspaceScheduleEntry>;
            if (typeof entry.date !== 'string') continue;
            const record = editableByDate.get(entry.date);
            if (!record) continue; // ignore locked/past/unknown dates
            const { original, baselinePatch } = record;

            const mdPath = path.join(dir, 'plan', 'workouts', `${entry.date}.md`);
            const mdSections = fs.existsSync(mdPath)
              ? parseWorkoutMarkdown(fs.readFileSync(mdPath, 'utf8'))
              : {
                  details: baselinePatch.details,
                  strengthAddon: baselinePatch.strengthAddon,
                };

            const nextType: WorkoutType = VALID_WORKOUT_TYPES.includes(
              entry.workoutType as WorkoutType
            )
              ? (entry.workoutType as WorkoutType)
              : original.workoutType;
            const nextDuration =
              nextType === 'rest'
                ? 0
                : Math.max(
                    0,
                    Math.round(
                      typeof entry.targetDurationMinutes === 'number' &&
                        Number.isFinite(entry.targetDurationMinutes)
                        ? entry.targetDurationMinutes
                        : original.targetDurationMinutes
                    )
                  );
            const nextDistKm = ['rest', 'strength', 'cross'].includes(nextType)
              ? 0
              : Math.max(
                  0,
                  Math.round(
                    (typeof entry.targetDistanceKm === 'number' &&
                    Number.isFinite(entry.targetDistanceKm)
                      ? entry.targetDistanceKm
                      : original.targetDistanceKm) * 10
                  ) / 10
                );

            const nextPatch: ProposedWorkoutPatch = {
              title:
                typeof entry.title === 'string' && entry.title.trim()
                  ? normalizeTextField(entry.title)
                  : baselinePatch.title,
              workoutType: nextType,
              targetDistanceKm: nextDistKm,
              targetDurationMinutes: nextDuration,
              targetPaceDescription:
                typeof entry.targetPaceDescription === 'string'
                  ? normalizeTextField(entry.targetPaceDescription)
                  : baselinePatch.targetPaceDescription,
              targetHrZone:
                typeof entry.targetHrZone === 'string'
                  ? normalizeTextField(entry.targetHrZone)
                  : baselinePatch.targetHrZone,
              details: mdSections.details,
              strengthAddon: normalizeStrengthAddon(mdSections.strengthAddon) ?? '',
              rationale:
                typeof entry.rationale === 'string'
                  ? normalizeTextField(entry.rationale)
                  : baselinePatch.rationale,
            };

            if (workoutPatchesDiffer(baselinePatch, nextPatch)) {
              const nextWorkout: PlannedWorkout = {
                ...original,
                ...nextPatch,
              };
              workouts.push({
                date: original.date,
                dayOfWeek: original.dayOfWeek,
                previousTitle: original.title,
                newTitle: nextWorkout.title,
                previousType: original.workoutType,
                newType: nextWorkout.workoutType,
                previousDurationMinutes: original.targetDurationMinutes,
                newDurationMinutes: nextWorkout.targetDurationMinutes,
                changeSummary: buildWorkoutChangeSummary(original, nextWorkout),
                patch: nextPatch,
                expectedPrevious: workoutToComparablePatch(original),
              });
            }
          }
        }
      } catch (err) {
        console.warn('[coach-workspace] Failed to parse edited plan/schedule.json:', err);
      }
    }

    // 2. Diff races.json (reconcile dropped ids so omitted ids don't trigger remove + re-add)
    const racesPath = path.join(dir, 'races.json');
    if (fs.existsSync(racesPath)) {
      try {
        const editedRaces = JSON.parse(fs.readFileSync(racesPath, 'utf8')) as unknown;
        if (Array.isArray(editedRaces)) {
          const existingById = new Map(params.races.map((r) => [r.id, r]));
          const seenIds = new Set<string>();
          const unmatchedEntries: Array<Partial<WorkspaceRaceEntry>> = [];

          const recordMatchedRace = (existing: RaceEvent, r: Partial<WorkspaceRaceEntry>) => {
            seenIds.add(existing.id);
            const date = typeof r.date === 'string' ? r.date.trim() : '';
            const distance = typeof r.distance === 'string' ? r.distance.trim() : '';
            const nextDate = isValidIsoDate(date) ? date : existing.date;
            const nextDistance = distance || existing.distance;
            const nextName =
              (typeof r.name === 'string' && r.name.trim()) ||
              (nextDistance !== existing.distance ? nextDistance : existing.name);
            const nextGoalTime =
              typeof r.goalTime === 'string' ? r.goalTime.trim() || undefined : existing.goalTime;
            const nextNotes =
              typeof r.notes === 'string' ? r.notes.trim() || undefined : existing.notes;

            const changed =
              nextName !== existing.name ||
              nextDate !== existing.date ||
              nextDistance !== existing.distance ||
              nextGoalTime !== existing.goalTime ||
              nextNotes !== existing.notes;

            if (changed) {
              const updated: RaceEvent = {
                ...existing,
                name: nextName,
                date: nextDate,
                distance: nextDistance,
                goalTime: nextGoalTime,
                notes: nextNotes,
              };
              racesUpdated.push({
                id: updated.id,
                name: updated.name,
                date: updated.date,
                distance: updated.distance,
                goalTime: updated.goalTime,
                notes: updated.notes,
                previousName: existing.name,
                previousDate: existing.date,
                previousDistance: existing.distance,
                previousGoalTime: existing.goalTime,
                previousNotes: existing.notes,
                changeSummary: buildRaceChangeSummary(existing, updated),
              });
            }
          };

          // Pass 1: match entries with an existing id
          for (const raw of editedRaces) {
            if (!raw || typeof raw !== 'object') continue;
            const r = raw as Partial<WorkspaceRaceEntry>;
            const id = typeof r.id === 'string' ? r.id.trim() : '';
            if (id && existingById.has(id) && !seenIds.has(id)) {
              recordMatchedRace(existingById.get(id)!, r);
            } else {
              unmatchedEntries.push(r);
            }
          }

          // Pass 2: reconcile entries whose id was dropped against remaining existing races
          for (const r of unmatchedEntries) {
            const date = typeof r.date === 'string' ? r.date.trim() : '';
            const distance = typeof r.distance === 'string' ? r.distance.trim() : '';
            if (!isValidIsoDate(date) || !distance) continue;
            const name = (typeof r.name === 'string' && r.name.trim()) || distance;

            const remaining = params.races.filter((ex) => !seenIds.has(ex.id));
            const exactMatch = remaining.find(
              (ex) =>
                ex.date === date &&
                ex.name.trim().toLowerCase() === name.toLowerCase() &&
                ex.distance.trim().toLowerCase() === distance.toLowerCase()
            );
            const dateDistMatches = remaining.filter(
              (ex) =>
                ex.date === date &&
                ex.distance.trim().toLowerCase() === distance.toLowerCase()
            );
            const reconciled =
              exactMatch ?? (dateDistMatches.length === 1 ? dateDistMatches[0] : undefined);

            if (reconciled) {
              recordMatchedRace(reconciled, r);
            } else {
              const goalTime =
                typeof r.goalTime === 'string' ? r.goalTime.trim() || undefined : undefined;
              const notes = typeof r.notes === 'string' ? r.notes.trim() || undefined : undefined;
              racesAdded.push({
                tempId: crypto.randomUUID(),
                name,
                date,
                distance,
                goalTime,
                notes,
              });
            }
          }

          for (const existing of params.races) {
            if (!seenIds.has(existing.id)) {
              racesRemoved.push({
                id: existing.id,
                name: existing.name,
                date: existing.date,
                distance: existing.distance,
              });
            }
          }
        }
      } catch (err) {
        console.warn('[coach-workspace] Failed to parse edited races.json:', err);
      }
    }

    // 3. Diff notes.json (additions/updates auto-applied; removals staged; reconcile dropped ids)
    const notesPath = path.join(dir, 'notes.json');
    if (fs.existsSync(notesPath)) {
      try {
        const editedNotes = JSON.parse(fs.readFileSync(notesPath, 'utf8')) as unknown;
        if (Array.isArray(editedNotes)) {
          const existingById = new Map(params.memories.map((m) => [m.id, m]));
          const seenIds = new Set<string>();
          const unmatchedNotes: Array<{ category: CoachMemoryCategory; content: string }> = [];

          // Pass 1: match entries with an existing id
          for (const raw of editedNotes) {
            if (!raw || typeof raw !== 'object') continue;
            const n = raw as Partial<WorkspaceNoteEntry>;
            const content = typeof n.content === 'string' ? n.content.trim() : '';
            if (!content) continue;
            const category: CoachMemoryCategory = VALID_MEMORY_CATEGORIES.includes(
              n.category as CoachMemoryCategory
            )
              ? (n.category as CoachMemoryCategory)
              : 'general';
            const id = typeof n.id === 'string' ? n.id.trim() : '';

            if (id && existingById.has(id) && !seenIds.has(id)) {
              seenIds.add(id);
              const existing = existingById.get(id)!;
              if (existing.content.trim() !== content || existing.category !== category) {
                notesUpdated.push({ id, category, content });
              }
            } else {
              unmatchedNotes.push({ category, content });
            }
          }

          // Pass 2: reconcile entries whose id was dropped by normalized content
          for (const entry of unmatchedNotes) {
            const norm = entry.content.toLowerCase();
            const reconciled = params.memories.find(
              (ex) => !seenIds.has(ex.id) && ex.content.trim().toLowerCase() === norm
            );
            if (reconciled) {
              seenIds.add(reconciled.id);
              if (reconciled.category !== entry.category) {
                notesUpdated.push({
                  id: reconciled.id,
                  category: entry.category,
                  content: entry.content,
                });
              }
            } else {
              notesAdded.push(entry);
            }
          }

          for (const existing of params.memories) {
            if (!seenIds.has(existing.id)) {
              notesRemoved.push({
                id: existing.id,
                content: existing.content,
                category: existing.category,
              });
            }
          }
        }
      } catch (err) {
        console.warn('[coach-workspace] Failed to parse edited notes.json:', err);
      }
    }

    // 3b. Diff run_notes.json (additions/updates auto-applied; removals staged; reconcile dropped ids)
    const runNotesPath = path.join(dir, 'run_notes.json');
    if (fs.existsSync(runNotesPath)) {
      try {
        const editedRunNotes = JSON.parse(fs.readFileSync(runNotesPath, 'utf8')) as unknown;
        if (Array.isArray(editedRunNotes)) {
          const existingById = new Map(existingRunNotes.map((n) => [n.id, n]));
          const existingRunIds = new Set(existingRunNotes.map((n) => n.runId));
          const seenIds = new Set<string>();
          const unmatchedRunNotes: Array<{ runId: string; content: string }> = [];

          // Pass 1: match entries with an existing id
          for (const raw of editedRunNotes) {
            if (!raw || typeof raw !== 'object') continue;
            const entry = raw as Partial<WorkspaceRunNoteEntry>;
            const content = typeof entry.content === 'string' ? entry.content.trim() : '';
            if (!content) continue;
            const id = typeof entry.id === 'string' ? entry.id.trim() : '';
            const rawRunId = typeof entry.runId === 'string' ? entry.runId.trim() : '';

            if (id && existingById.has(id) && !seenIds.has(id)) {
              const existing = existingById.get(id)!;
              const targetRunId = rawRunId || existing.runId;
              if (targetRunId === existing.runId) {
                seenIds.add(id);
                if (existing.content.trim() !== content) {
                  const meta = resolveRunMeta(existing.runId, existing.createdAt);
                  runNotesUpdated.push({
                    id,
                    runId: existing.runId,
                    runName: meta.runName,
                    runDate: meta.runDate,
                    content,
                    previousContent: existing.content,
                  });
                }
                continue;
              }
            }

            if (rawRunId && (contextRunsById.has(rawRunId) || existingRunIds.has(rawRunId))) {
              unmatchedRunNotes.push({ runId: rawRunId, content });
            }
          }

          // Pass 2: reconcile entries whose id was dropped by (runId, normalized content)
          const addedKeys = new Set<string>();
          for (const entry of unmatchedRunNotes) {
            const norm = entry.content.toLowerCase();
            const reconciled = existingRunNotes.find(
              (ex) =>
                !seenIds.has(ex.id) &&
                ex.runId === entry.runId &&
                ex.content.trim().toLowerCase() === norm
            );
            if (reconciled) {
              seenIds.add(reconciled.id);
            } else {
              const dedupeKey = `${entry.runId}|${norm}`;
              if (addedKeys.has(dedupeKey)) continue;
              addedKeys.add(dedupeKey);
              const meta = resolveRunMeta(entry.runId, params.todayIso);
              runNotesAdded.push({
                runId: entry.runId,
                runName: meta.runName,
                runDate: meta.runDate,
                content: entry.content,
              });
            }
          }

          for (const existing of existingRunNotes) {
            if (!seenIds.has(existing.id)) {
              const meta = resolveRunMeta(existing.runId, existing.createdAt);
              runNotesRemoved.push({
                id: existing.id,
                runId: existing.runId,
                runName: meta.runName,
                runDate: meta.runDate,
                content: existing.content,
              });
            }
          }
        }
      } catch (err) {
        console.warn('[coach-workspace] Failed to parse edited run_notes.json:', err);
      }
    }

    // 4. Diff run_corrections.json (additions, updates, and removals staged for user approval)
    const corrPath = path.join(dir, 'run_corrections.json');
    if (fs.existsSync(corrPath)) {
      try {
        const editedCorrections = JSON.parse(fs.readFileSync(corrPath, 'utf8')) as unknown;
        if (Array.isArray(editedCorrections)) {
          const existingByRunId = new Map(existingRunCorrections.map((c) => [c.runId, c]));
          const seenRunIds = new Set<string>();

          for (const raw of editedCorrections) {
            if (!raw || typeof raw !== 'object') continue;
            const entry = raw as Record<string, unknown>;
            const runId = typeof entry.runId === 'string' ? entry.runId.trim() : '';
            const reason = typeof entry.reason === 'string' ? entry.reason.trim() : '';
            if (!runId || !reason || seenRunIds.has(runId)) continue;

            const contextRun = contextRunsById.get(runId);
            const existing = existingByRunId.get(runId);
            if (!contextRun && !existing) continue;

            const original = contextRun
              ? getBaseRunValues(contextRun)
              : existing?.originalSnapshot;
            if (!original) continue;

            const overrides = sanitizeRunCorrectionFields(entry, original);
            if (!hasRunCorrectionOverrides(overrides)) {
              // If all overrides match original values, treat as no-op (or revert if previously corrected)
              continue;
            }

            seenRunIds.add(runId);
            const runName = original.name;
            const runDate = resolveRunMeta(runId, existing?.createdAt ?? params.todayIso).runDate;

            if (existing) {
              const changed =
                !runCorrectionOverridesEqual(existing.overrides, overrides) ||
                existing.reason.trim() !== reason;
              if (changed) {
                runCorrections.push({
                  runId,
                  runName,
                  runDate,
                  reason,
                  overrides,
                  original,
                  previousOverrides: existing.overrides,
                  previousReason: existing.reason,
                  isUpdate: true,
                  changeSummary: buildRunCorrectionChangeSummary(
                    original,
                    overrides,
                    params.athlete.units,
                    existing.overrides
                  ),
                });
              }
            } else {
              runCorrections.push({
                runId,
                runName,
                runDate,
                reason,
                overrides,
                original,
                isUpdate: false,
                changeSummary: buildRunCorrectionChangeSummary(
                  original,
                  overrides,
                  params.athlete.units
                ),
              });
            }
          }

          for (const existing of existingRunCorrections) {
            if (!seenRunIds.has(existing.runId)) {
              const contextRun = contextRunsById.get(existing.runId);
              const original = contextRun
                ? getBaseRunValues(contextRun)
                : existing.originalSnapshot;
              runCorrectionsRemoved.push({
                runId: existing.runId,
                runName: original?.name ?? `Run ${existing.runId}`,
                runDate: resolveRunMeta(existing.runId, existing.createdAt).runDate,
                previousReason: existing.reason,
                previousOverrides: existing.overrides,
                original,
              });
            }
          }
        }
      } catch (err) {
        console.warn('[coach-workspace] Failed to parse edited run_corrections.json:', err);
      }
    }

    // 5. Check amend_review.json (staged for user approval)
    let reviewAmendment: ProposedReviewAmendment | undefined;
    const amendPath = path.join(dir, 'amend_review.json');
    if (params.activeReport && fs.existsSync(amendPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(amendPath, 'utf8')) as {
          amend?: unknown;
          reason?: unknown;
        };
        if (parsed && parsed.amend === true) {
          const reason =
            typeof parsed.reason === 'string' && parsed.reason.trim()
              ? parsed.reason.trim()
              : 'Amend active review with latest runs and coaching data';
          reviewAmendment = {
            reportId: params.activeReport.id,
            weekStartDate: params.activeReport.weekStartDate,
            weekEndDate: params.activeReport.weekEndDate,
            planStartDate: params.activeReport.planStartDate,
            planEndDate: params.activeReport.planEndDate,
            reason,
          };
        }
      } catch (err) {
        console.warn('[coach-workspace] Failed to parse edited amend_review.json:', err);
      }
    }

    // 6. Diff scheduled_assessment.json (staged for user approval)
    let scheduledAssessment: ProposedScheduledAssessmentChange | undefined;
    const schedAssessPath = path.join(dir, 'scheduled_assessment.json');
    const parsedSched = parseNextAssessmentFile(schedAssessPath, defaultAssessmentLookbackDays);
    if (parsedSched) {
      const prev = params.scheduledAssessment ?? null;
      const prevWeeks = prev ? Math.max(2, Math.min(52, Math.round(prev.lookbackDays / 7))) : null;
      const nextWeeks = Math.max(2, Math.min(52, Math.round(parsedSched.lookbackDays / 7)));
      const changed =
        !prev ||
        prev.scheduledDate !== parsedSched.scheduledDate ||
        prevWeeks !== nextWeeks ||
        prev.reason.trim() !== parsedSched.reason.trim() ||
        (prev.raceId ?? undefined) !== (parsedSched.raceId ?? undefined);

      if (changed && parsedSched.scheduledDate >= params.todayIso) {
        const matchedRace = parsedSched.raceId
          ? params.races.find((r) => r.id === parsedSched.raceId)
          : undefined;
        scheduledAssessment = {
          scheduledDate: parsedSched.scheduledDate,
          lookbackDays: parsedSched.lookbackDays,
          reason: parsedSched.reason,
          ...(matchedRace ? { raceId: matchedRace.id, raceName: matchedRace.name } : parsedSched.raceId ? { raceId: parsedSched.raceId } : {}),
          ...(prev
            ? {
                previousScheduledDate: prev.scheduledDate,
                previousLookbackDays: prev.lookbackDays,
                previousReason: prev.reason,
              }
            : {}),
          changeSummary: buildScheduledAssessmentChangeSummary(prev, parsedSched),
        };
      }
    }

    // 7. Diff roadmap.json (staged for user approval)
    let roadmap: ProposedRoadmapChange | undefined;
    const roadmapPath = path.join(dir, 'roadmap.json');
    const parsedRoadmap = parseRoadmapFile(roadmapPath, params.races);
    if (parsedRoadmap) {
      const prev = params.activeRoadmap ?? null;
      const baselineDraft = prev
        ? normalizeRoadmapDraft(buildRoadmapTemplate(prev), params.races)
        : undefined;
      const changed =
        !baselineDraft ||
        roadmapDraftToComparableJson(baselineDraft) !==
          roadmapDraftToComparableJson(parsedRoadmap);

      if (changed) {
        roadmap = {
          ...(prev ? { roadmapId: prev.id, previousTitle: prev.title, previousUpdatedAt: prev.updatedAt ?? prev.createdAt } : {}),
          isNew: !prev,
          draft: parsedRoadmap,
          changeSummary: buildRoadmapChangeSummary(prev, parsedRoadmap),
        };
      }
    }

    return {
      workouts,
      racesAdded,
      racesUpdated,
      racesRemoved,
      notesAdded,
      notesUpdated,
      notesRemoved,
      runNotesAdded,
      runNotesUpdated,
      runNotesRemoved,
      runCorrections,
      runCorrectionsRemoved,
      ...(reviewAmendment ? { reviewAmendment } : {}),
      ...(scheduledAssessment ? { scheduledAssessment } : {}),
      ...(roadmap ? { roadmap } : {}),
    };
  };

  return { dir, cleanup, readChanges };
}

export interface WeeklyReviewWorkspaceResult {
  analysis: WeeklyReviewAnalysis;
  assessmentMarkdown?: string;
  roadmapDraft?: ProposedRoadmapDraft;
  nextAssessment?: CoachScheduledAssessmentInput;
  scheduledAssessmentUpdate?: CoachScheduledAssessmentInput;
}

export function createWeeklyReviewWorkspace(params: {
  todayIso: string;
  timezone?: string;
  reviewDayOfWeek?: number;
  lookbackDays: number;
  isInitialReview: boolean;
  athlete: AthleteProfile;
  runs: StravaRun[];
  previousReports: WeeklyReportRecord[];
  assessments?: AssessmentRecord[];
  activeRoadmap?: MacrocycleRoadmap | null;
  roadmaps?: MacrocycleRoadmap[];
  scheduledAssessment?: ScheduledAssessment | null;
  defaultAssessmentLookbackDays?: number;
  reviewDayName?: string;
  races: RaceEvent[];
  memories: CoachMemory[];
  runCorrections?: RunCorrection[];
  runNotes?: RunNote[];
  planDates?: Array<{ dayOfWeek: string; date: string }>;
  nextSevenDays?: Array<{ dayOfWeek: string; date: string }>;
  isPartialFirstWeek?: boolean;
  previousPlanWorkouts?: PlannedWorkout[];
  hasPlannedPreviousWeek?: boolean;
  amendment?: ReviewAmendmentContext;
}): {
  dir: string;
  cleanup: () => void;
  readAnalysis: () => WeeklyReviewAnalysis;
  readResult: () => WeeklyReviewWorkspaceResult;
} {
  const planDates = params.planDates ?? params.nextSevenDays ?? [];
  if (planDates.length === 0) {
    throw new Error('planDates must contain at least one calendar day.');
  }

  const amendment = params.amendment;
  const isInitialAssessmentMode = Boolean(params.isInitialReview && !amendment);
  const defaultAssessmentLookbackDays = params.defaultAssessmentLookbackDays ?? 84;
  const reviewDayName = params.reviewDayName ?? 'Sunday';
  const weekStartDow = getWeekStartDow(params.reviewDayOfWeek ?? 0);
  const todayDow = getDayOfWeekName(params.todayIso);
  const previousPlanWorkouts = params.previousPlanWorkouts ?? [];
  const requireReviewMarkdown = isInitialAssessmentMode
    ? false
    : amendment
      ? Boolean(amendment.baseReport.analysis.reviewMarkdown?.trim())
      : params.hasPlannedPreviousWeek !== undefined
        ? params.hasPlannedPreviousWeek
        : params.previousPlanWorkouts !== undefined
          ? previousPlanWorkouts.length > 0
          : true;

  const isPartialFirstWeek = Boolean(params.isPartialFirstWeek ?? planDates.length < 7);

  const dir = path.join(getWorkspacesRoot(), `review-${crypto.randomUUID()}`);
  fs.mkdirSync(path.join(dir, 'context'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dir, 'output', 'workouts'), { recursive: true, mode: 0o700 });

  fs.writeFileSync(path.join(dir, 'profile.json'), JSON.stringify(params.athlete, null, 2), 'utf8');
  fs.writeFileSync(
    path.join(dir, 'races.json'),
    JSON.stringify(
      params.races.map((r) => ({
        id: r.id,
        name: r.name,
        date: r.date,
        distance: r.distance,
        goalTime: r.goalTime ?? '',
        notes: r.notes ?? '',
      })),
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'notes.json'),
    JSON.stringify(
      params.memories.map((m) => ({
        category: m.category,
        content: m.content,
        updatedAt: formatTimestampLocalDate(m.updatedAt, params.timezone),
      })),
      null,
      2
    ),
    'utf8'
  );

  const contextRuns = buildContextRuns(
    params.runs,
    params.previousReports,
    params.runCorrections ?? [],
    params.runNotes ?? [],
    amendment
  );
  const workspaceRuns = contextRuns.map((r) =>
    toWorkspaceContextRun(r, params.timezone, params.athlete.units)
  );
  const workspaceRunsById = new Map(workspaceRuns.map((r) => [r.id, r]));
  fs.writeFileSync(
    path.join(dir, 'context', 'runs.json'),
    JSON.stringify(workspaceRuns, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'context', 'reports.json'),
    JSON.stringify(buildContextReports(params.previousReports, params.timezone), null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'context', 'assessments.json'),
    JSON.stringify(buildContextAssessments(params.assessments ?? [], params.timezone), null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'context', 'roadmaps.json'),
    JSON.stringify(buildContextRoadmaps(params.roadmaps ?? [], params.timezone), null, 2),
    'utf8'
  );
  if (!isInitialAssessmentMode && params.activeRoadmap) {
    const activePhase =
      params.activeRoadmap.phases.find(
        (p) => params.todayIso >= p.startDate && params.todayIso <= p.endDate
      ) ??
      params.activeRoadmap.phases.find((p) => p.endDate >= params.todayIso) ??
      params.activeRoadmap.phases[0] ??
      null;
    fs.writeFileSync(
      path.join(dir, 'roadmap.json'),
      JSON.stringify(
        {
          id: params.activeRoadmap.id,
          title: params.activeRoadmap.title,
          summary: params.activeRoadmap.summary,
          startDate: params.activeRoadmap.startDate,
          endDate: params.activeRoadmap.endDate,
          ...(params.activeRoadmap.goalRaceId
            ? { goalRaceId: params.activeRoadmap.goalRaceId }
            : {}),
          ...(params.activeRoadmap.goalRaceName
            ? { goalRaceName: params.activeRoadmap.goalRaceName }
            : {}),
          ...(params.activeRoadmap.goalRaceDate
            ? { goalRaceDate: params.activeRoadmap.goalRaceDate }
            : {}),
          currentPhaseId: activePhase?.id ?? null,
          currentPhaseName: activePhase?.name ?? null,
          phases: params.activeRoadmap.phases,
          milestones: params.activeRoadmap.milestones ?? [],
          guardrails: params.activeRoadmap.guardrails ?? [],
        },
        null,
        2
      ),
      'utf8'
    );
  }

  if (previousPlanWorkouts.length > 0) {
    fs.writeFileSync(
      path.join(dir, 'previous_plan.json'),
      JSON.stringify(
        previousPlanWorkouts.map((w) => {
          const matchedCtx = w.matchedRun ? workspaceRunsById.get(w.matchedRun.runId) : undefined;
          return {
            date: w.date,
            dayOfWeek: w.dayOfWeek,
            title: w.title,
            workoutType: w.workoutType,
            targetDurationMinutes: w.targetDurationMinutes,
            targetDistanceKm: w.targetDistanceKm,
            targetPaceDescription: w.targetPaceDescription,
            ...(isCompletableWorkout(w)
              ? {
                  completed: Boolean(w.completed),
                  completionSource: w.completionSource ?? null,
                  matchedRun: w.matchedRun
                    ? {
                        runId: w.matchedRun.runId,
                        name: w.matchedRun.name,
                        ...(matchedCtx?.startTimeLocal
                          ? { startTimeLocal: matchedCtx.startTimeLocal }
                          : {}),
                        distanceDisplay: formatDistanceForUnits(
                          w.matchedRun.distanceMeters,
                          params.athlete.units
                        ),
                        paceDisplay: formatPaceForUnits(
                          w.matchedRun.averageSpeedMps,
                          params.athlete.units
                        ),
                        distanceKm: Math.round((w.matchedRun.distanceMeters / 1000) * 100) / 100,
                        movingMinutes: Math.round(w.matchedRun.movingTimeSeconds / 60),
                        averageHeartrate: w.matchedRun.averageHeartrate ?? null,
                      }
                    : null,
                }
              : {}),
            ...(hasSeparateStrengthAddon(w)
              ? { strengthCompleted: Boolean(w.strengthCompleted) }
              : {}),
            ...(w.athleteNotes ? { athleteNotes: w.athleteNotes } : {}),
          };
        }),
        null,
        2
      ),
      'utf8'
    );
  }

  const amendmentSinceLocal = amendment
    ? formatTimestampLocalDateTime(amendment.sinceIso, params.timezone)
    : '';
  const existingPlanByDate = new Map<string, PlannedWorkout>();
  if (amendment) {
    for (const workout of amendment.baseReport.analysis.plan) {
      existingPlanByDate.set(workout.date, workout);
    }
    fs.writeFileSync(
      path.join(dir, 'context', 'amendment.json'),
      JSON.stringify(
        {
          initialReportId: amendment.baseReport.id,
          initialCreatedAt: formatTimestampLocalDateTime(
            amendment.baseReport.createdAt,
            params.timezone
          ),
          since: amendmentSinceLocal,
          previousWeekStartDate: amendment.baseReport.weekStartDate,
          previousWeekEndDate: amendment.baseReport.weekEndDate,
          extendedWeekEndDate: amendment.extendedWeekEndDate,
          addedRunIds: amendment.addedRuns.map((r) => r.id),
          updatedRunIds: amendment.updatedRuns.map((r) => r.id),
          addedOrUpdatedMemories: amendment.addedOrUpdatedMemories.map((m) => ({
            category: m.category,
            content: m.content,
            updatedAt: formatTimestampLocalDate(m.updatedAt, params.timezone),
          })),
          addedRaces: amendment.addedRaces.map((r) => ({
            name: r.name,
            date: r.date,
            distance: r.distance,
            goalTime: r.goalTime ?? '',
            notes: r.notes ?? '',
          })),
          addedOrUpdatedCorrectionRunIds: amendment.addedOrUpdatedCorrections.map((c) => c.runId),
          athleteProfileUpdated: amendment.athleteProfileUpdated,
          otherContextUpdated: amendment.otherContextUpdated,
          ...(amendment.chatReason ? { chatReason: amendment.chatReason } : {}),
        },
        null,
        2
      ),
      'utf8'
    );
  }

  const lockedDates = new Set<string>();
  const scheduleTemplate: WorkspaceScheduleEntry[] = planDates.map((d) => {
    const existing = existingPlanByDate.get(d.date);
    if (existing) {
      const isLocked = isWorkoutCompleted(existing) || existing.date < params.todayIso;
      if (isLocked) lockedDates.add(d.date);
      return {
        date: d.date,
        dayOfWeek: d.dayOfWeek,
        ...(isLocked ? { readOnly: true, status: isWorkoutCompleted(existing) ? 'completed' : 'past' } : {}),
        title: existing.title,
        workoutType: existing.workoutType,
        targetDurationMinutes: existing.targetDurationMinutes,
        targetDistanceKm: existing.targetDistanceKm,
        targetPaceDescription: existing.targetPaceDescription,
        targetHrZone: existing.targetHrZone,
        rationale: existing.rationale,
        workoutFile: `workouts/${d.date}.md`,
      };
    }
    return {
      date: d.date,
      dayOfWeek: d.dayOfWeek,
      title: '',
      workoutType: 'easy',
      targetDurationMinutes: 0,
      targetDistanceKm: 0,
      targetPaceDescription: '',
      targetHrZone: '',
      rationale: '',
      workoutFile: `workouts/${d.date}.md`,
    };
  });
  fs.writeFileSync(
    path.join(dir, 'output', 'schedule.json'),
    JSON.stringify(scheduleTemplate, null, 2),
    'utf8'
  );

  for (const d of planDates) {
    const existing = existingPlanByDate.get(d.date);
    fs.writeFileSync(
      path.join(dir, 'output', 'workouts', `${d.date}.md`),
      existing
        ? serializeWorkoutMarkdown({
            details: existing.details,
            strengthAddon: existing.strengthAddon,
          })
        : '',
      'utf8'
    );
  }

  if (isInitialAssessmentMode) {
    fs.writeFileSync(path.join(dir, 'output', 'assessment.md'), '', 'utf8');
    fs.writeFileSync(
      path.join(dir, 'output', 'next_assessment.json'),
      JSON.stringify(
        buildScheduledAssessmentTemplate(null, defaultAssessmentLookbackDays),
        null,
        2
      ),
      'utf8'
    );
    const defaultRoadmapStart = planDates[0]?.date ?? addDaysIso(params.todayIso, 1);
    const defaultRoadmapEnd = addDaysIso(defaultRoadmapStart, defaultAssessmentLookbackDays - 1);
    fs.writeFileSync(
      path.join(dir, 'output', 'roadmap.json'),
      JSON.stringify(buildRoadmapTemplate(null, defaultRoadmapStart, defaultRoadmapEnd), null, 2),
      'utf8'
    );
  } else {
    if (requireReviewMarkdown) {
      fs.writeFileSync(
        path.join(dir, 'output', 'review.md'),
        amendment ? `${amendment.baseReport.analysis.reviewMarkdown.trim()}\n` : '',
        'utf8'
      );
    }
    if (!amendment) {
      fs.writeFileSync(
        path.join(dir, 'output', 'next_assessment.json'),
        JSON.stringify(
          buildScheduledAssessmentTemplate(
            params.scheduledAssessment,
            defaultAssessmentLookbackDays
          ),
          null,
          2
        ),
        'utf8'
      );
    }
  }

  writeCommonTools(dir, isInitialAssessmentMode ? 'initial_assessment' : 'weekly_review', {
    expectedPlanDays: planDates.length,
    requireReviewMarkdown,
    todayIso: params.todayIso,
    weekStartDow,
  });

  const strengthRule =
    params.athlete.strengthDaysPerWeek > 0
      ? isPartialFirstWeek
        ? `Scale strength sessions proportionally for this ${planDates.length}-day partial week (profile target is ${params.athlete.strengthDaysPerWeek}/full week) using only equipment in \`profile.json\` (as dedicated \`strength\` days or in \`## Strength Add-on\`).`
        : `Include ${params.athlete.strengthDaysPerWeek} strength sessions using only equipment in \`profile.json\` (as dedicated \`strength\` days or in \`## Strength Add-on\`).`
      : 'Do not schedule strength sessions; omit `## Strength Add-on`.';

  const planDaysCount = planDates.length;
  const reviewKindLabel = params.isInitialReview ? 'Initial Plan' : 'Weekly Review';
  const todayHeader = `Today: ${params.todayIso} (${todayDow})${params.timezone ? ` · Timezone: ${params.timezone}` : ''}`;
  const timestampsNote =
    'Timestamps: All dates and times in this workspace (`tools/runs.mjs`, `context/runs.json`, plans, notes) are already normalized to local time — do not convert from UTC.';
  let instructions: string;

  if (amendment) {
    instructions = `# Weekly Coaching Review Workspace (Amendment to ${reviewKindLabel})

${todayHeader}
Extended Review Window: ${amendment.baseReport.weekStartDate} through ${amendment.extendedWeekEndDate} (${params.lookbackDays} days — amending the ${params.isInitialReview ? 'initial plan' : 'weekly review'} from ${amendment.baseReport.weekEndDate})
${amendment.chatReason ? `${amendment.autoTriggered ? 'Trigger Reason' : 'Athlete Request (from Coach Chat)'}: ${amendment.chatReason}\n` : ''}Units: ${params.athlete.units} (use ${params.athlete.units} in text/paces; keep numeric \`targetDistanceKm\` in km)
${timestampsNote}

## What Is Pre-Populated
- ${requireReviewMarkdown ? '`output/review.md`, ' : ''}\`output/schedule.json\`, and \`output/workouts/<date>.md\` are **pre-populated** with the existing ${requireReviewMarkdown ? 'review and ' : ''}${planDaysCount}-day plan for this week.
- \`context/amendment.json\` lists what extra data arrived or changed since the prior run (${amendmentSinceLocal}).
- \`context/reports.json\` preserves the original pre-amendment snapshot for reference.

## Lookup Tools
- \`node tools/runs.mjs --new --splits\` — runs added or updated since the prior review (tagged \`NEW\` / \`UPDATED\`)
- \`node tools/runs.mjs --window --splits\` — all runs across the full extended review window
- \`node tools/runs.mjs --summary\` — weekly volume breakdown across all available history
- \`node tools/assessments.mjs --limit 2 --full\` — inspect recent multi-week assessments
- \`node tools/validate.mjs\` — validate all output files before finishing

## Read-Only Input Files
- \`profile.json\` — athlete config & \`coachingPhilosophy\`
- \`races.json\` — Race Calendar
- \`notes.json\` — Coach's Notebook (Field Notes)
- \`context/amendment.json\` — summary of data added/updated since the prior review

## Amendment Rules
${
  requireReviewMarkdown
    ? `1. \`output/review.md\`:
   - Amend the existing **brief** Markdown weekly review in place (~100–180 words) so it accurately incorporates the extra data added across ${amendment.baseReport.weekStartDate}–${amendment.extendedWeekEndDate}.
`
    : ''
}${requireReviewMarkdown ? '2' : '1'}. \`output/schedule.json\` & \`output/workouts/<date>.md\`:
   - Keep the exact ${planDaysCount} dates & \`dayOfWeek\` entries in order.
   - ${lockedDates.size > 0 ? 'Never modify days marked `readOnly: true` (already completed or in the past). ' : ''}**Amend in place rather than rewriting from scratch**: preserve existing workouts and structure that still fit well, and adjust only the upcoming days/targets that warrant changes based on the newly added runs, notes, races, corrections, or athlete request.
   - Valid \`workoutType\`: \`easy | recovery | tempo | intervals | long | hills | race | strength | cross | rest\`. Set distance & duration to \`0\` for \`rest\`, and \`targetDistanceKm: 0\` for \`strength\`/\`cross\`.
   - If a race in \`races.json\` falls on one of the plan dates, set \`workoutType: "race"\` on that date.
   - Write each workout Markdown file as a single free-form Markdown document (add sections like Warm-up / Main Set / Cool-down only when useful for the workout). If scheduling a separately tracked post-run strength routine on a non-strength day, add a final \`## Strength Add-on\` section (omit it when unused or on dedicated \`strength\` days).

## Requirements
- Follow \`coachingPhilosophy\` in \`profile.json\` for tone and training design. Respect all constraints, injuries, races, and Field Notes.
- ${strengthRule}
- Ground updates in all logged runs across the window. Runs marked \`CORRECTED\` reflect athlete-confirmed corrections while preserving original synced data; treat corrected totals as authoritative.
- Run \`node tools/validate.mjs\` before finishing and fix any reported issues.
`;
  } else if (isInitialAssessmentMode) {
    instructions = `# Initial Assessment & First Plan Workspace

${todayHeader}
Assessment Window: last ${params.lookbackDays} days (~${Math.round(params.lookbackDays / 7)} weeks)
First Plan: ${planDaysCount} ${planDaysCount === 1 ? 'day' : 'days'} (${planDates[0].dayOfWeek} ${planDates[0].date} – ${planDates[planDates.length - 1].dayOfWeek} ${planDates[planDates.length - 1].date})${isPartialFirstWeek ? ' — **partial intro week** bridging into the regular weekly cycle' : ''}
Units: ${params.athlete.units} (use ${params.athlete.units} in text/paces; keep numeric \`targetDistanceKm\` in km)
${timestampsNote}

## Lookup Tools
- \`node tools/runs.mjs --summary\` — weekly volume breakdown across the full assessment window
- \`node tools/runs.mjs --window --splits --limit 40\` — inspect runs with splits, HR, and notes
- \`node tools/validate.mjs\` — validate all output files before finishing

## Read-Only Input Files
- \`profile.json\` — athlete config & \`coachingPhilosophy\`
- \`races.json\` — Race Calendar
- \`notes.json\` — Coach's Notebook (Field Notes)

## Output Files to Fill
1. \`output/assessment.md\` (Initial Multi-Week Assessment — pure Markdown):
   - Write a thorough, insightful **Initial Assessment** covering the athlete's recent ~${Math.round(params.lookbackDays / 7)}-week training history (this historical period had no prior roadmap). Start with a clear \`#\` title and organize cleanly with \`##\` sections, bullets, and bolding (tables are welcome if helpful).
   - Cover: overall fitness baseline & consistency, weekly volume trajectory & long-run buildup, aerobic efficiency (pace vs HR / effort distribution), strengths & limiters, injury/durability watchouts, and readiness relative to upcoming races/goals.
   - Ground every observation in the actual numbers from \`runs.mjs\`.
2. \`output/next_assessment.json\` (REQUIRED — schedule the next multi-week assessment):
   - Set \`scheduledDate\` (\`YYYY-MM-DD\`, strictly after \`${params.todayIso}\`), \`lookbackWeeks\` (2–52, typically \`${Math.max(2, Math.min(52, Math.round(defaultAssessmentLookbackDays / 7)))}\`), \`reason\` (concise rationale/focus), and optional \`raceId\` (matching an \`id\` in \`races.json\`, or \`null\`).
   - Assessments run automatically alongside the weekly review on or after \`scheduledDate\` (weekly reviews run on **${reviewDayName}**, so align \`scheduledDate\` to a ${reviewDayName} — e.g., right after an upcoming goal race from \`races.json\`, or ~8–12 weeks out at the end of the next training block).
3. \`output/roadmap.json\` (REQUIRED — forward-looking **Macrocycle Roadmap** for the upcoming training block):
   - Design the athlete's structured multi-week macrocycle roadmap starting on \`${planDates[0].date}\` and ending on the \`scheduledDate\` you chose in \`output/next_assessment.json\`.
   - Fields:
     - \`title\`: concise macrocycle name (e.g., "Spring Half Marathon Build" or "12-Week Aerobic Base Block")
     - \`summary\`: 2–4 sentence Markdown strategic arc explaining how this block progresses from today's baseline to the goal/checkpoint
     - \`startDate\` (\`YYYY-MM-DD\`), \`endDate\` (\`YYYY-MM-DD\`), \`goalRaceId\` (matching an \`id\` in \`races.json\` or \`null\`)
     - \`phases\`: 2–5 chronological phases covering \`startDate..endDate\`, each with \`id\`, \`name\`, \`phaseType\` (\`base | build | peak | taper | recovery | transition | race\`), \`startDate\`, \`endDate\`, \`weeksCount\`, \`targetWeeklyMinutesMin\`, \`targetWeeklyMinutesMax\`, optional \`targetWeeklyDistanceKmMin\`/\`Max\`, \`focus\` (1 concise sentence), \`keyWorkouts\` (2–4 bullet strings), and \`details\` (concise Markdown guidance & cutback rhythm)
     - \`milestones\`: key dates (\`{ date, title, kind: "race" | "cutback" | "benchmark" | "checkpoint" | "peak", notes? }\`)
     - \`guardrails\`: 2–4 macrocycle-level coaching rules (progression cap, easy-day discipline, durability/injury protection)
4. \`output/schedule.json\`:
   - Keep the exact ${planDaysCount} dates & \`dayOfWeek\` entries in order, aligned with Phase 1 of \`output/roadmap.json\`.${isPartialFirstWeek ? `\n   - Because this is a **${planDaysCount}-day partial first week**, scale volume and key sessions proportionally to ${planDaysCount}/7 of a normal week (do not cram 7 days of mileage into ${planDaysCount} days).` : ''}
   - Valid \`workoutType\`: \`easy | recovery | tempo | intervals | long | hills | race | strength | cross | rest\`. Set distance & duration to \`0\` for \`rest\`, and \`targetDistanceKm: 0\` for \`strength\`/\`cross\`.
   - If a race in \`races.json\` falls on one of the plan dates, set \`workoutType: "race"\` on that date.
5. \`output/workouts/<date>.md\`:
   - Write each of the ${planDaysCount} workout Markdown files as a single concise Markdown document (use \`- \` bullets, \`**bold**\`, and optional headings like \`### Warm-up\` / \`### Main Set\` / \`### Cool-down\` only when helpful for the workout).
   - If adding a separately tracked post-run strength routine on a non-strength day, append a final \`## Strength Add-on\` section (bold header + exercise bullets). Omit \`## Strength Add-on\` when unused (including on dedicated \`strength\` days).

## Requirements
- Follow \`coachingPhilosophy\` in \`profile.json\` for tone and training design. Respect all constraints, injuries, races, and Field Notes.
- ${strengthRule}
- Runs marked \`CORRECTED\` reflect athlete-confirmed corrections while preserving original synced data; treat corrected totals as authoritative.
- Run \`node tools/validate.mjs\` before finishing and fix any reported issues.
`;
  } else {
    instructions = `# Weekly Coaching Review Workspace

${todayHeader}
Review Window: last ${params.lookbackDays} days${requireReviewMarkdown ? ' (reviewing the completed planned week)' : ' (no prior plan for last week — build next week plan only)'}
Units: ${params.athlete.units} (use ${params.athlete.units} in text/paces; keep numeric \`targetDistanceKm\` in km)
${timestampsNote}

## Lookup Tools
- \`node tools/runs.mjs --window --splits\` — all runs in this review window with splits, HR, and notes
- \`node tools/runs.mjs --summary\` — weekly volume breakdown across all available history
- \`node tools/reports.mjs --limit 4 --full\` — inspect prior weekly reviews
- \`node tools/assessments.mjs --limit 2 --full\` — inspect recent multi-week assessments
- \`node tools/roadmaps.mjs --limit 2 --full\` — inspect macrocycle roadmaps
- \`node tools/validate.mjs\` — validate all output files before finishing

## Read-Only Input Files
- \`profile.json\` — athlete config & \`coachingPhilosophy\`
- \`races.json\` — Race Calendar
- \`notes.json\` — Coach's Notebook (Field Notes)
${params.activeRoadmap ? '- `roadmap.json` — the active **Macrocycle Roadmap** (current phase, target weekly volume range, key workouts, milestones, and guardrails — align next week\'s plan with this phase while adapting to actual fatigue/recovery)\n' : ''}${previousPlanWorkouts.length > 0 ? '- `previous_plan.json` — the planned workouts for the week you are reviewing (with completion status, matched runs, and athlete notes)\n' : ''}
## Output Files to Fill
${
  requireReviewMarkdown
    ? `1. \`output/review.md\` (**keep this brief!**):
   - Write a **brief, focused weekly review** (~100–180 words) as Markdown: start with a short \`#\` title, followed by a tight plan-vs-actual takeaway (what got done, how effort/pacing looked vs \`previous_plan.json\`), 1–2 concise watchouts or recovery notes if relevant, and the single main focus for next week.
   - Save multi-week deep dives and long-horizon trend analysis for **Assessments** — weekly reviews should be quick to scan in 30 seconds.
`
    : `1. *(No \`output/review.md\` needed — the previous week had no plan, and weekly reviews are only for weeks that have a plan.)*
`
}2. \`output/schedule.json\`:
   - Keep the exact ${planDaysCount} dates & \`dayOfWeek\` entries in order.${params.activeRoadmap ? ' Align volume and workout selection with the current phase in `roadmap.json` unless fatigue, injury, or schedule constraints warrant an adjustment.' : ''}
   - Valid \`workoutType\`: \`easy | recovery | tempo | intervals | long | hills | race | strength | cross | rest\`. Set distance & duration to \`0\` for \`rest\`, and \`targetDistanceKm: 0\` for \`strength\`/\`cross\`.
   - If a race in \`races.json\` falls on one of the ${planDaysCount} dates, set \`workoutType: "race"\` on that date.
3. \`output/workouts/<date>.md\`:
   - Write each of the ${planDaysCount} workout Markdown files as a single concise Markdown document (use \`- \` bullets, \`**bold**\`, and optional headings like \`### Warm-up\` / \`### Main Set\` / \`### Cool-down\` only when helpful for the workout).
   - If adding a separately tracked post-run strength routine on a non-strength day, append a final \`## Strength Add-on\` section (bold header + exercise bullets). Omit \`## Strength Add-on\` when unused (including on dedicated \`strength\` days).
4. \`output/next_assessment.json\` (pre-populated with the currently scheduled next assessment):
   - Leave this file unchanged on ordinary weeks if the current scheduled assessment date and focus still fit well.
   - Edit \`scheduledDate\` (\`YYYY-MM-DD\`), \`lookbackWeeks\` (2–52), \`reason\`, and optional \`raceId\` if you decide to **reschedule or adjust** the next assessment (for example: a goal race was added/moved, an injury or training pivot warrants an earlier/later check-in, or no assessment is scheduled yet).
   - Weekly reviews run on **${reviewDayName}**, and scheduled assessments run automatically during the weekly review on or after \`scheduledDate\`. If you decide an assessment should run **immediately after this weekly review**, set \`scheduledDate\` to \`${params.todayIso}\`.

## Requirements
- Follow \`coachingPhilosophy\` in \`profile.json\` for tone and training design. Respect all constraints, injuries, races, and Field Notes.
- ${strengthRule}
- Ground the review in the logged runs. Runs marked \`CORRECTED\` reflect athlete-confirmed corrections while preserving original synced data; treat corrected totals as authoritative and note that \`Splits (raw watch)\` reflect the uncorrected watch recording.
- Run \`node tools/validate.mjs\` before finishing and fix any reported issues.
`;
  }

  fs.writeFileSync(path.join(dir, 'INSTRUCTIONS.md'), instructions, 'utf8');

  const cleanup = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  };

  const readResult = (): WeeklyReviewWorkspaceResult => {
    let reviewMarkdown = '';
    let assessmentMarkdown: string | undefined;

    if (isInitialAssessmentMode) {
      const assessmentMdPath = path.join(dir, 'output', 'assessment.md');
      assessmentMarkdown = fs.existsSync(assessmentMdPath)
        ? fs.readFileSync(assessmentMdPath, 'utf8').trim()
        : '';
      if (!assessmentMarkdown) {
        throw new Error('Coach output/assessment.md is missing or empty.');
      }
    } else if (requireReviewMarkdown) {
      const reviewMdPath = path.join(dir, 'output', 'review.md');
      reviewMarkdown = fs.existsSync(reviewMdPath)
        ? fs.readFileSync(reviewMdPath, 'utf8').trim()
        : '';
      if (!reviewMarkdown) {
        throw new Error('Coach output/review.md is missing or empty.');
      }
    }

    const scheduleRaw = JSON.parse(
      fs.readFileSync(path.join(dir, 'output', 'schedule.json'), 'utf8')
    ) as WorkspaceScheduleEntry[];

    if (!Array.isArray(scheduleRaw) || scheduleRaw.length !== planDates.length) {
      throw new Error(
        `Coach output/schedule.json did not contain ${planDates.length} daily plan entries.`
      );
    }

    const plan: PlannedWorkout[] = planDates.map((day, idx) => {
      const entry = scheduleRaw.find((s) => s?.date === day.date) ?? scheduleRaw[idx];
      if (!entry || !entry.title?.trim()) {
        throw new Error(`Coach output/schedule.json is missing a valid entry for ${day.date}.`);
      }

      const mdPath = path.join(dir, 'output', 'workouts', `${day.date}.md`);
      const mdSections = fs.existsSync(mdPath)
        ? parseWorkoutMarkdown(fs.readFileSync(mdPath, 'utf8'))
        : { details: '', strengthAddon: '' };

      const workoutType: WorkoutType = VALID_WORKOUT_TYPES.includes(entry.workoutType)
        ? entry.workoutType
        : 'easy';
      const targetDurationMinutes =
        workoutType === 'rest'
          ? 0
          : Math.max(0, Math.round(Number(entry.targetDurationMinutes) || 0));
      const targetDistanceKm = ['rest', 'strength', 'cross'].includes(workoutType)
        ? 0
        : Math.max(0, Math.round((Number(entry.targetDistanceKm) || 0) * 10) / 10);

      const existingWorkout = existingPlanByDate.get(day.date);
      if (existingWorkout && lockedDates.has(day.date)) {
        return {
          ...existingWorkout,
          dayOfWeek: day.dayOfWeek,
          date: day.date,
        };
      }

      const normalizedStrengthAddon = normalizeStrengthAddon(mdSections.strengthAddon) ?? '';
      const preserveRunMatch = isRunWorkoutType(workoutType);
      const isCompletable = isCompletableWorkout({ workoutType });
      const resetCompletion =
        !isCompletable || (!preserveRunMatch && existingWorkout?.completionSource === 'synced_run');

      return {
        id: existingWorkout?.id ?? crypto.randomUUID(),
        dayOfWeek: day.dayOfWeek,
        date: day.date,
        title: entry.title.trim(),
        workoutType,
        targetDistanceKm,
        targetDurationMinutes,
        targetPaceDescription: (entry.targetPaceDescription ?? '').trim(),
        targetHrZone: (entry.targetHrZone ?? '').trim(),
        details: mdSections.details,
        strengthAddon: normalizedStrengthAddon,
        rationale: (entry.rationale ?? '').trim(),
        completed: resetCompletion ? false : (existingWorkout?.completed ?? false),
        ...(!resetCompletion &&
        existingWorkout?.completionSource &&
        (preserveRunMatch || existingWorkout.completionSource === 'manual')
          ? { completionSource: existingWorkout.completionSource }
          : {}),
        ...(preserveRunMatch && existingWorkout?.matchedRun
          ? { matchedRun: existingWorkout.matchedRun }
          : {}),
        ...(existingWorkout?.dismissedMatchedRunIds?.length
          ? { dismissedMatchedRunIds: existingWorkout.dismissedMatchedRunIds }
          : {}),
        ...(workoutType !== 'strength' &&
        normalizedStrengthAddon &&
        existingWorkout?.strengthCompleted !== undefined
          ? { strengthCompleted: existingWorkout.strengthCompleted }
          : {}),
        ...(existingWorkout?.athleteNotes !== undefined
          ? { athleteNotes: existingWorkout.athleteNotes }
          : {}),
      };
    });

    const computedRunMinutes = plan
      .filter((p) => !['rest', 'cross', 'strength'].includes(p.workoutType))
      .reduce((acc, p) => acc + p.targetDurationMinutes, 0);
    const computedDistKm =
      Math.round(plan.reduce((acc, p) => acc + p.targetDistanceKm, 0) * 10) / 10;

    let nextAssessment: CoachScheduledAssessmentInput | undefined;
    let scheduledAssessmentUpdate: CoachScheduledAssessmentInput | undefined;
    const nextAssessPath = path.join(dir, 'output', 'next_assessment.json');
    if (!amendment && fs.existsSync(nextAssessPath)) {
      const parsedNext = parseNextAssessmentFile(nextAssessPath, defaultAssessmentLookbackDays);
      if (parsedNext) {
        if (isInitialAssessmentMode) {
          if (parsedNext.scheduledDate > params.todayIso) {
            nextAssessment = parsedNext;
          }
        } else {
          const prev = params.scheduledAssessment ?? null;
          const prevWeeks = prev
            ? Math.max(2, Math.min(52, Math.round(prev.lookbackDays / 7)))
            : null;
          const nextWeeks = Math.max(2, Math.min(52, Math.round(parsedNext.lookbackDays / 7)));
          const changed =
            !prev ||
            prev.scheduledDate !== parsedNext.scheduledDate ||
            prevWeeks !== nextWeeks ||
            prev.reason.trim() !== parsedNext.reason.trim() ||
            (prev.raceId ?? undefined) !== (parsedNext.raceId ?? undefined);
          if (changed) {
            scheduledAssessmentUpdate = parsedNext;
          }
        }
      }
    }

    const roadmapDraft = isInitialAssessmentMode
      ? parseRoadmapFile(path.join(dir, 'output', 'roadmap.json'), params.races)
      : undefined;

    return {
      analysis: {
        reviewMarkdown,
        nextWeekTargetMinutes: computedRunMinutes,
        nextWeekTargetDistanceKm: computedDistKm,
        plan,
      },
      ...(assessmentMarkdown ? { assessmentMarkdown } : {}),
      ...(roadmapDraft ? { roadmapDraft } : {}),
      ...(nextAssessment ? { nextAssessment } : {}),
      ...(scheduledAssessmentUpdate ? { scheduledAssessmentUpdate } : {}),
    };
  };

  const readAnalysis = (): WeeklyReviewAnalysis => readResult().analysis;

  return { dir, cleanup, readAnalysis, readResult };
}

export interface AssessmentWorkspaceResult {
  markdown: string;
  roadmapDraft?: ProposedRoadmapDraft;
  nextAssessment?: CoachScheduledAssessmentInput;
}

export function createAssessmentWorkspace(params: {
  todayIso: string;
  timezone?: string;
  reviewDayOfWeek?: number;
  windowStartDate: string;
  windowEndDate: string;
  lookbackDays: number;
  triggerType?: AssessmentTriggerType;
  triggerReason?: string;
  race?: RaceEvent;
  defaultAssessmentLookbackDays?: number;
  reviewDayName?: string;
  athlete: AthleteProfile;
  runs: StravaRun[];
  previousReports: WeeklyReportRecord[];
  previousAssessments: AssessmentRecord[];
  previousRoadmap?: MacrocycleRoadmap | null;
  previousRoadmaps?: MacrocycleRoadmap[];
  races: RaceEvent[];
  memories: CoachMemory[];
  runCorrections?: RunCorrection[];
  runNotes?: RunNote[];
}): {
  dir: string;
  cleanup: () => void;
  readMarkdown: () => string;
  readResult: () => AssessmentWorkspaceResult;
} {
  const defaultAssessmentLookbackDays = params.defaultAssessmentLookbackDays ?? 84;
  const reviewDayName = params.reviewDayName ?? 'Sunday';
  const weekStartDow = getWeekStartDow(params.reviewDayOfWeek ?? 0);
  const todayDow = getDayOfWeekName(params.todayIso);
  const dir = path.join(getWorkspacesRoot(), `assessment-${crypto.randomUUID()}`);
  fs.mkdirSync(path.join(dir, 'context'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dir, 'output'), { recursive: true, mode: 0o700 });

  fs.writeFileSync(path.join(dir, 'profile.json'), JSON.stringify(params.athlete, null, 2), 'utf8');
  fs.writeFileSync(
    path.join(dir, 'races.json'),
    JSON.stringify(
      params.races.map((r) => ({
        id: r.id,
        name: r.name,
        date: r.date,
        distance: r.distance,
        goalTime: r.goalTime ?? '',
        notes: r.notes ?? '',
      })),
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'notes.json'),
    JSON.stringify(
      params.memories.map((m) => ({
        category: m.category,
        content: m.content,
        updatedAt: formatTimestampLocalDate(m.updatedAt, params.timezone),
      })),
      null,
      2
    ),
    'utf8'
  );

  const contextRuns = buildContextRuns(
    params.runs,
    params.previousReports,
    params.runCorrections ?? [],
    params.runNotes ?? []
  );
  const workspaceRuns = contextRuns.map((r) =>
    toWorkspaceContextRun(r, params.timezone, params.athlete.units)
  );
  fs.writeFileSync(
    path.join(dir, 'context', 'runs.json'),
    JSON.stringify(workspaceRuns, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'context', 'reports.json'),
    JSON.stringify(buildContextReports(params.previousReports, params.timezone), null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'context', 'assessments.json'),
    JSON.stringify(buildContextAssessments(params.previousAssessments, params.timezone), null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'context', 'roadmaps.json'),
    JSON.stringify(buildContextRoadmaps(params.previousRoadmaps ?? [], params.timezone), null, 2),
    'utf8'
  );
  if (params.previousRoadmap) {
    fs.writeFileSync(
      path.join(dir, 'previous_roadmap.json'),
      JSON.stringify(buildRoadmapTemplate(params.previousRoadmap), null, 2),
      'utf8'
    );
  }
  if (params.race) {
    fs.writeFileSync(
      path.join(dir, 'context', 'race.json'),
      JSON.stringify(
        {
          id: params.race.id,
          name: params.race.name,
          date: params.race.date,
          distance: params.race.distance,
          goalTime: params.race.goalTime ?? '',
          notes: params.race.notes ?? '',
        },
        null,
        2
      ),
      'utf8'
    );
  }

  fs.writeFileSync(path.join(dir, 'output', 'assessment.md'), '', 'utf8');
  fs.writeFileSync(
    path.join(dir, 'output', 'next_assessment.json'),
    JSON.stringify(
      buildScheduledAssessmentTemplate(null, defaultAssessmentLookbackDays),
      null,
      2
    ),
    'utf8'
  );
  const nextRoadmapStart = addDaysIso(params.todayIso, 1);
  const nextRoadmapEnd = addDaysIso(nextRoadmapStart, defaultAssessmentLookbackDays - 1);
  fs.writeFileSync(
    path.join(dir, 'output', 'roadmap.json'),
    JSON.stringify(buildRoadmapTemplate(null, nextRoadmapStart, nextRoadmapEnd), null, 2),
    'utf8'
  );
  writeCommonTools(dir, 'assessment', { todayIso: params.todayIso, weekStartDow });

  const weeksApprox = Math.max(1, Math.round(params.lookbackDays / 7));
  const defaultNextWeeks = Math.max(2, Math.min(52, Math.round(defaultAssessmentLookbackDays / 7)));
  const focusGuidance = params.race
    ? `This scheduled assessment follows **${params.race.name}** (${params.race.distance} on ${params.race.date}${params.race.goalTime ? `, goal ${params.race.goalTime}` : ''}). Debrief the race execution (splits, pacing, HR, fueling), analyze how the ${weeksApprox}-week build prepared the athlete, outline immediate post-race recovery priorities, and recommend direction for the next training cycle.${params.triggerReason ? ` Stated focus: "${params.triggerReason}".` : ''}`
    : `This is a scheduled multi-week assessment over the last ${weeksApprox} weeks.${params.triggerReason ? ` Pay special attention to the stated focus: "${params.triggerReason}".` : ''} Evaluate overall block progression, plan adherence, aerobic fitness & speed gains, durability/fatigue signals, and strategic priorities for the next cycle.`;

  const instructions = `# Multi-Week Training Assessment Workspace

Today: ${params.todayIso} (${todayDow})${params.timezone ? ` · Timezone: ${params.timezone}` : ''}
Assessment Window: ${params.windowStartDate} through ${params.windowEndDate} (${params.lookbackDays} days / ~${weeksApprox} weeks)
${params.triggerReason ? `Focus: ${params.triggerReason}\n` : ''}Units: ${params.athlete.units} (use ${params.athlete.units} in text and paces)
Timestamps: All dates and times in this workspace (\`tools/runs.mjs\`, \`context/runs.json\`, plans, notes) are already normalized to local time — do not convert from UTC.

## Lookup Tools
- \`node tools/runs.mjs --summary\` — weekly volume breakdown across the assessment window
- \`node tools/runs.mjs --window --splits --limit 60\` — inspect logged runs with splits, HR, and notes
- \`node tools/reports.mjs --limit 12 --full\` — inspect weekly plans & execution notes across the block
- \`node tools/assessments.mjs --limit 4 --full\` — compare against prior assessments
- \`node tools/roadmaps.mjs --limit 4 --full\` — inspect prior macrocycle roadmaps
- \`node tools/validate.mjs\` — validate \`output/assessment.md\`, \`output/next_assessment.json\`, and \`output/roadmap.json\` before finishing

## Read-Only Input Files
- \`profile.json\` — athlete config & \`coachingPhilosophy\`
- \`races.json\` — Race Calendar${params.race ? ' (see `context/race.json` for the highlighted race)' : ''}
- \`notes.json\` — Coach's Notebook (Field Notes)${params.previousRoadmap ? '\n- `previous_roadmap.json` — the **Macrocycle Roadmap** for the block you are assessing (evaluate planned phases/targets vs actual execution)' : ''}

## Output Files to Fill
1. \`output/assessment.md\` (pure Markdown document):
   - ${focusGuidance}${params.previousRoadmap ? ' Directly evaluate how the completed block executed against `previous_roadmap.json` (volume targets, phase progression, milestones, and guardrails).' : ''}
   - Start with a clear \`#\` title, then use \`##\` sections, bullets, bolding, and optional compact Markdown tables to make multi-week trends easy to scan.
   - Cover what matters most over the ${weeksApprox}-week arc: volume & consistency trajectory, aerobic efficiency (pace vs HR / intensity distribution), key breakthroughs or race execution, durability/injury signals, and key lessons carried into the next macrocycle.
   - Ground every claim in actual data from \`runs.mjs\`, \`reports.mjs\`, and \`notes.json\`. Runs marked \`CORRECTED\` reflect athlete-confirmed corrections; treat corrected totals as authoritative.
   - Follow \`coachingPhilosophy\` in \`profile.json\` for voice and coaching philosophy.
2. \`output/next_assessment.json\` (REQUIRED — schedule the next multi-week assessment):
   - Set \`scheduledDate\` (\`YYYY-MM-DD\`, strictly after \`${params.todayIso}\`), \`lookbackWeeks\` (2–52, typically \`${defaultNextWeeks}\`), \`reason\` (concise rationale/focus), and optional \`raceId\` (matching an \`id\` in \`races.json\`, or \`null\`).
   - Weekly reviews run on **${reviewDayName}**, and scheduled assessments run automatically with the weekly review on or after \`scheduledDate\` (align \`scheduledDate\` to a ${reviewDayName} — e.g., right after the next goal race or at the end of the upcoming training block).
3. \`output/roadmap.json\` (REQUIRED — forward-looking **Macrocycle Roadmap** for the NEXT training block):
   - Design the next multi-week macrocycle roadmap starting \`${nextRoadmapStart}\` and ending on the \`scheduledDate\` you chose in \`output/next_assessment.json\`.
   - Fields: \`title\`, \`summary\` (2–4 sentence Markdown arc), \`startDate\`, \`endDate\`, \`goalRaceId\` (matching \`races.json\` or \`null\`), \`phases\` (2–5 chronological phases with \`id\`, \`name\`, \`phaseType\` in \`base | build | peak | taper | recovery | transition | race\`, \`startDate\`, \`endDate\`, \`weeksCount\`, \`targetWeeklyMinutesMin\`, \`targetWeeklyMinutesMax\`, optional \`targetWeeklyDistanceKmMin\`/\`Max\`, \`focus\`, \`keyWorkouts\`, \`details\`), \`milestones\` (\`{ date, title, kind: "race" | "cutback" | "benchmark" | "checkpoint" | "peak", notes? }\`), and \`guardrails\` (2–4 strings).
- Run \`node tools/validate.mjs\` before finishing and fix any reported issues.
`;

  fs.writeFileSync(path.join(dir, 'INSTRUCTIONS.md'), instructions, 'utf8');

  const cleanup = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  };

  const readMarkdown = (): string => {
    const mdPath = path.join(dir, 'output', 'assessment.md');
    const md = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8').trim() : '';
    if (!md) {
      throw new Error('Coach output/assessment.md is missing or empty.');
    }
    return md;
  };

  const readResult = (): AssessmentWorkspaceResult => {
    const markdown = readMarkdown();
    const roadmapDraft = parseRoadmapFile(path.join(dir, 'output', 'roadmap.json'), params.races);
    const parsedNext = parseNextAssessmentFile(
      path.join(dir, 'output', 'next_assessment.json'),
      defaultAssessmentLookbackDays
    );
    const nextAssessment =
      parsedNext && parsedNext.scheduledDate > params.todayIso ? parsedNext : undefined;
    return {
      markdown,
      ...(roadmapDraft ? { roadmapDraft } : {}),
      ...(nextAssessment ? { nextAssessment } : {}),
    };
  };

  return { dir, cleanup, readMarkdown, readResult };
}
