import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  AthleteProfile,
  CoachChatActions,
  CoachChatMessage,
  CoachChatProposal,
  CoachChatSession,
  CoachMemory,
  CoachMemoryCategory,
  DefaultWorkoutTimes,
  GeneratorMode,
  LiveRunsSyncState,
  MacrocycleRoadmap,
  PlannedWorkout,
  ProposedRaceAddition,
  ProposedRunCorrection,
  ProposedWorkoutChange,
  RaceEvent,
  RaceUpdateSummary,
  RunCorrection,
  RunNote,
  RunNoteActionSummary,
  ScheduleConfig,
  SyncedRun,
  WeeklyReportRecord,
  WorkoutAdjustmentSummary,
  WorkoutType,
  VdotRecord,
} from '../../shared/types.js';
import { VDOT_STALE_DAYS, formatVdotSummary, isVdotStale } from '../../shared/vdot.js';
import { dayWorkouts } from '../../shared/doubles.js';
import {
  buildRunCorrectionChangeSummary,
  getBaseRunValues,
  hasRunCorrectionOverrides,
  runCorrectionOverridesEqual,
  sanitizeRunCorrectionFields,
} from '../../shared/runCorrections.js';
import { getDayOfWeekName, getPlanTargetMinutes } from '../../shared/trainingWeeks.js';
import { isHealthDataSource, reportsForCoach } from '../../shared/dataSources.js';
import {
  formatTimestampLocalDateTime,
  getRunLocalDateIso,
  getSyncedStrength,
  hasSeparateStrengthAddon,
  isCompletableWorkout,
  isRunWorkoutType,
  isValidIsoDate,
  isPartSkipped,
  isWorkoutCompleted,
  normalizeStrengthAddon,
  resolveWorkoutScheduledTime,
} from '../../shared/workoutUtils.js';
import { assertCoachEnabled } from './coachSwitch.js';
import { getSessionRuns } from '../../shared/workoutSession.js';
import { toWorkoutCourse } from '../../shared/courses.js';
import {
  appendCoachChatMessage,
  createCoachChatSession,
  deleteRace,
  deleteRunCorrection,
  deleteRunNote,
  getActiveRoadmap,
  getAiProvider,
  getAthleteProfile,
  getCoachChatMessageById,
  getCoachChatSessionById,
  getCoachMemoryById,
  getDataSource,
  getDefaultWorkoutTimes,
  getLiveRunsCache,
  getRaceById,
  getCurrentVdot,
  getRoadmapById,
  getRunCorrectionByRunId,
  getRunNoteById,
  getScheduleConfig,
  getWeeklyReportById,
  listAssessments,
  listCoachChatMessages,
  listCoachChatSessions,
  listCoachMemories,
  listRaces,
  listRoadmaps,
  listRunCorrections,
  listRunNotes,
  listSyncedRuns,
  listVdotHistory,
  listCourses,
  getCourseById,
  getLatestCoachReport,
  listWeeklyReports,
  retireCoachMemory,
  saveCoachMemory,
  saveCurrentVdot,
  saveRace,
  saveRoadmap,
  saveRunCorrection,
  saveRunNote,
  saveWeeklyReport,
  updateCoachChatMessageActions,
  updateCoachChatSession,
  markChatSummaryPending,
  saveCoachChatMessageSummary,
  setCoachChatSessionUnread,
  withTransaction,
} from '../db.js';
import { buildHealthCoachContext } from './appleHealth.js';
import { scheduleChatReplyNotification } from './pushNotifications.js';
import {
  checkWorkspaceCoachAvailability,
  getActiveAiProviderLabel,
  runWorkspaceCoachPrompt,
} from './aiProvider.js';
import { buildTestFallbackCoachReply, isTestFallbackAllowed } from './testFallback.js';
import {
  type ChatWorkspaceChanges,
  createChatWorkspace,
  normalizeRoadmapDraft,
  VALID_MEMORY_CATEGORIES,
  VALID_WORKOUT_TYPES,
  withSecondRunPatch,
  workoutPatchesDiffer,
  workoutToComparablePatch,
} from './coachWorkspace.js';
import type { AmendReviewResult, amendWeeklyReviewReport } from './reviewEngine.js';
import { getLiveRunsWithCorrections, syncLiveRuns, syncMatchedRunsToReports } from './runSync.js';
import {
  maybeTriggerAutoAmendmentForPreviousWeek,
  runChatReviewAmendment,
} from './scheduler.js';
import {
  SESSION_TITLE_GRACE_MS,
  deriveSessionTitle,
  type GeneratedTitle,
  generateRefinedSessionTitle,
  generateReplySummary,
  generateSessionTitle,
  needsReplySummary,
  settleTitleWithin,
} from './chatSummaries.js';
import type { ChatTurn } from './chatTurns.js';
import { getLocalDateIso, getReviewDayName } from './weeklyCoach.js';
import { describeStepResults } from './workoutComparison.js';

const MAX_INLINE_HISTORY_MESSAGES = 8;
const MAX_INLINE_HISTORY_CHARS = 8_000;
const MAX_INLINE_MESSAGE_CHARS = 12_000;
const MAX_INLINE_WORKOUT_NOTE_CHARS = 200;

function formatChatMessageLine(
  m: CoachChatMessage,
  athleteName: string,
  timezone?: string
): string {
  const speaker = m.role === 'user' ? athleteName || 'Athlete' : 'Coach';
  const tags: string[] = [];
  if (m.role === 'assistant' && m.actions) {
    const p = m.actions.proposal;
    if (p) {
      const pItems: string[] = [];
      if (p.workouts?.length) {
        pItems.push(p.workouts.map((u) => `${u.date} -> ${u.newTitle}`).join('; '));
      }
      if (p.racesAdded?.length) {
        pItems.push(p.racesAdded.map((r) => `+race ${r.name} ${r.date}`).join('; '));
      }
      if (p.racesUpdated?.length) {
        pItems.push(p.racesUpdated.map((r) => `~race ${r.name}: ${r.changeSummary}`).join('; '));
      }
      if (p.racesRemoved?.length) {
        pItems.push(p.racesRemoved.map((r) => `-race ${r.name}`).join('; '));
      }
      if (p.notesRemoved?.length) {
        pItems.push(p.notesRemoved.map((n) => `-note "${n.content.slice(0, 60)}"`).join('; '));
      }
      if (p.runNotesRemoved?.length) {
        pItems.push(
          p.runNotesRemoved
            .map((n) => `-run note on ${n.runName} "${n.content.slice(0, 60)}"`)
            .join('; ')
        );
      }
      if (p.runCorrections?.length) {
        pItems.push(
          p.runCorrections.map((c) => `~run ${c.runName}: ${c.changeSummary}`).join('; ')
        );
      }
      if (p.runCorrectionsRemoved?.length) {
        pItems.push(
          p.runCorrectionsRemoved.map((c) => `revert run ${c.runName}`).join('; ')
        );
      }
      if (p.reviewAmendment) {
        pItems.push(`amend review (${p.reviewAmendment.reason})`);
      }
      if (p.roadmap) {
        pItems.push(`roadmap: ${p.roadmap.changeSummary}`);
      }
      if (pItems.length > 0) {
        tags.push(`[Proposal (${p.status}): ${pItems.join(' | ')}]`);
      }
    }
    if (m.actions.memoriesAdded?.length) {
      tags.push(
        `[Saved note: ${m.actions.memoriesAdded.map((mem) => mem.content).join('; ')}]`
      );
    }
    if (m.actions.memoriesRemoved?.length) {
      tags.push(
        `[Retired note: ${m.actions.memoriesRemoved.map((mem) => mem.content).join('; ')}]`
      );
    }
    if (m.actions.vdotUpdated) {
      tags.push(`[Saved VDOT: ${formatVdotSummary(m.actions.vdotUpdated)}]`);
    }
    if (m.actions.runNotesAdded?.length) {
      tags.push(
        `[Attached run note: ${m.actions.runNotesAdded.map((n) => `${n.runName} (${n.runDate}): ${n.content}`).join('; ')}]`
      );
    }
    if (m.actions.runNotesUpdated?.length) {
      tags.push(
        `[Updated run note: ${m.actions.runNotesUpdated.map((n) => `${n.runName} (${n.runDate}): ${n.content}`).join('; ')}]`
      );
    }
  }
  const timestamp = formatTimestampLocalDateTime(m.createdAt, timezone);
  return `${speaker} (${timestamp}): ${m.content}${tags.length ? ` ${tags.join(' ')}` : ''}`;
}

function formatHistoryMarkdown(
  history: CoachChatMessage[],
  athleteName: string,
  timezone?: string
): string {
  if (history.length === 0) return '';
  const header = `# Chat Session History (${history.length} prior ${history.length === 1 ? 'message' : 'messages'})\n\n`;
  return (
    header +
    history
      .map((m, idx) => `### ${idx + 1}. ${formatChatMessageLine(m, athleteName, timezone)}`)
      .join('\n\n') +
    '\n'
  );
}

/**
 * Ordered from least to most likely to change between turns, because model providers only reuse
 * cached work up to the first difference. Keep the current time and message last.
 */
function buildCoachChatPrompt(params: {
  instructions: string;
  healthSnapshot?: string;
  todayIso: string;
  nowLocalDateTime?: string;
  timezone?: string;
  athlete: AthleteProfile;
  report: WeeklyReportRecord | null;
  defaultWorkoutTimes: DefaultWorkoutTimes;
  activeRoadmap?: MacrocycleRoadmap | null;
  races: RaceEvent[];
  memoriesCount: number;
  runsCount: number;
  runCorrectionsCount: number;
  runNotesCount: number;
  currentVdot: VdotRecord | null;
  history: CoachChatMessage[];
  userMessage: string;
  userMessageInFile?: boolean;
}): string {
  const {
    instructions,
    healthSnapshot,
    todayIso,
    nowLocalDateTime,
    timezone,
    athlete,
    report,
    defaultWorkoutTimes,
    activeRoadmap,
    races,
    memoriesCount,
    runsCount,
    runCorrectionsCount,
    runNotesCount,
    currentVdot,
    history,
    userMessage,
    userMessageInFile,
  } = params;
  const units = athlete.units;
  const unitLabel = units === 'mi' ? 'mi & min/mi' : 'km & min/km';

  const profileLines: string[] = [
    `- Name: ${athlete.name?.trim() || 'Not specified'}`,
    `- Units: ${unitLabel}`,
    `- Coaching Style & Philosophy: ${athlete.coachingPhilosophy?.trim() || 'Not specified'}`,
  ];
  if (athlete.goalEvent?.trim()) {
    profileLines.push(`- Goal: ${athlete.goalEvent.trim()}`);
  }
  if (athlete.runDaysPerWeek != null) {
    profileLines.push(`- Preferred run days per week: ${athlete.runDaysPerWeek}`);
  }
  if (athlete.preferredLongRunDay) {
    profileLines.push(`- Preferred long run day: ${athlete.preferredLongRunDay}`);
  }
  if (athlete.location?.trim()) {
    profileLines.push(`- Usually runs in: ${athlete.location.trim()}`);
  }
  if (athlete.maxHeartRate) {
    profileLines.push(`- Max heart rate: ${athlete.maxHeartRate} bpm`);
  }
  if (athlete.injuriesOrConstraints?.trim()) {
    profileLines.push(`- Injuries / Constraints: ${athlete.injuriesOrConstraints.trim()}`);
  }
  if (athlete.strengthDaysPerWeek > 0) {
    const equip = athlete.strengthEquipment?.trim() || 'Bodyweight only';
    const notes = athlete.strengthNotes?.trim();
    profileLines.push(
      `- Strength: ${athlete.strengthDaysPerWeek}/wk | Equipment: ${equip}${notes ? ` | Notes: ${notes}` : ''}`
    );
  } else {
    profileLines.push('- Strength: 0/wk');
  }

  const upcomingRaces = races.filter((r) => r.date >= todayIso && !r.finishTime);
  const nextRace = upcomingRaces[0];
  const nextRaceLine = nextRace
    ? `Next race: ${nextRace.name} (${nextRace.distance}) on ${nextRace.date}${nextRace.goalTime ? ` (goal ${nextRace.goalTime})` : ''} · ${upcomingRaces.length} upcoming total`
    : `Upcoming races: 0 (${races.length} total in races.json)`;

  let planSnapshot = 'No active weekly plan.';
  if (report) {
    const days = report.analysis.plan
      .flatMap(dayWorkouts)
      .map((w, i, all) => {
        const secondTag = all[i - 1]?.secondRun === w ? ' · second run' : '';
        const sessionRunCount = getSessionRuns(w).length;
        const baseState = isWorkoutCompleted(w)
          ? sessionRunCount > 0
            ? `DONE (${sessionRunCount === 1 ? 'synced run' : `${sessionRunCount} synced runs`})`
            : 'DONE'
          : isPartSkipped(w, 'main')
            ? 'SKIPPED by the athlete'
            : w.date < todayIso
              ? 'PAST'
              : 'EDITABLE';
        const strengthTag = hasSeparateStrengthAddon(w)
          ? ` · strength ${w.strengthCompleted ? 'done' : isPartSkipped(w, 'strength') ? 'skipped' : 'pending'}`
          : '';
        const time = resolveWorkoutScheduledTime(w, defaultWorkoutTimes);
        const note = w.athleteNotes?.replace(/\s+/g, ' ').trim() ?? '';
        const noteText =
          note.length > MAX_INLINE_WORKOUT_NOTE_CHARS
            ? `${note.slice(0, MAX_INLINE_WORKOUT_NOTE_CHARS)}... [full note in plan/schedule.json]`
            : note;
        return `- [${w.date} ${w.dayOfWeek.slice(0, 3)}${time ? ` ${time}` : ''} · ${baseState}${secondTag}${strengthTag}] ${w.title} (${w.workoutType}, ${w.targetDurationMinutes}m)${noteText ? ` · athlete note: "${noteText}"` : ''}`;
      })
      .join('\n');
    planSnapshot = `Plan ${report.planStartDate}..${report.planEndDate} | Target ${getPlanTargetMinutes(report)}m\n${days}`;
  }

  // Keep inline history compact so the CLI -p argument stays well under OS arg limits.
  // Full transcript is always written to context/history.md when history.length > 0.
  const recentLines: string[] = [];
  let recentChars = 0;
  const recentCandidates = history.slice(-MAX_INLINE_HISTORY_MESSAGES);
  for (let i = recentCandidates.length - 1; i >= 0; i--) {
    let line = formatChatMessageLine(recentCandidates[i], athlete.name, timezone);
    if (line.length > 1500) {
      line = `${line.slice(0, 1480)}... [truncated; see context/history.md]`;
    }
    if (recentChars + line.length > MAX_INLINE_HISTORY_CHARS && recentLines.length > 0) {
      break;
    }
    recentLines.unshift(line);
    recentChars += line.length;
  }
  const omittedCount = history.length - recentLines.length;

  let activeRoadmapLine = 'Active macrocycle roadmap: none set yet';
  if (activeRoadmap) {
    const activePhase =
      activeRoadmap.phases.find((p) => todayIso >= p.startDate && todayIso <= p.endDate) ??
      activeRoadmap.phases.find((p) => p.endDate >= todayIso) ??
      activeRoadmap.phases[0];
    activeRoadmapLine = `Active macrocycle roadmap: "${activeRoadmap.title}" (${activeRoadmap.startDate}..${activeRoadmap.endDate}, ${activeRoadmap.phases.length} phases${
      activePhase
        ? ` · current phase: ${activePhase.name}, ${activePhase.targetWeeklyMinutesMin}–${activePhase.targetWeeklyMinutesMax}m/wk`
        : ''
    })`;
  }

  const runMetaParts: string[] = [];
  if (runCorrectionsCount > 0) {
    runMetaParts.push(`${runCorrectionsCount} corrected in \`run_corrections.json\``);
  }
  if (runNotesCount > 0) {
    runMetaParts.push(`${runNotesCount} attached ${runNotesCount === 1 ? 'note' : 'notes'} in \`run_notes.json\``);
  }
  const runMetaSuffix = runMetaParts.length > 0 ? ` (${runMetaParts.join('; ')})` : '';

  const vdotLine = currentVdot
    ? `Current VDOT (\`vdot.json\`): ${formatVdotSummary(currentVdot)}${
        isVdotStale(currentVdot, todayIso) ? ` — over ${Math.round(VDOT_STALE_DAYS / 7)} weeks old; update it if recent data supports a new value` : ''
      }`
    : 'Current VDOT (`vdot.json`): not set yet — set it once a race, time trial, or solid workout data gives a reliable value';

  const todayDow = getDayOfWeekName(todayIso);
  const localTimePart = nowLocalDateTime?.split(' ')[1];
  const todayLabel = `${todayIso} (${todayDow}${localTimePart ? ` ${localTimePart}` : ''}${timezone ? `, ${timezone}` : ''})`;

  const sections: string[] = [
    `You are the athlete's running coach in SlopMiles. The workspace instructions are below in full.`,
    instructions.trim(),
    `## Athlete Config\n${profileLines.join('\n')}`,
    `## Current Snapshot\n- ${nextRaceLine}\n- ${activeRoadmapLine}\n- ${vdotLine}\n- Field Notes in \`notes.json\`: ${memoriesCount}\n- Runs available via \`node tools/runs.mjs\`: ${runsCount}${runMetaSuffix}\n\n${planSnapshot}${healthSnapshot ? `\n\nApple Health:\n${healthSnapshot}` : ''}`,
  ];

  if (recentLines.length > 0) {
    const historyNote =
      omittedCount > 0
        ? `_(Showing last ${recentLines.length} of ${history.length} messages; read \`context/history.md\` if you need earlier context.)_\n`
        : '';
    sections.push(`## Recent Session History\n${historyNote}${recentLines.join('\n')}`);
  }

  sections.push(`## Now\n${todayLabel}`);
  if (userMessageInFile) {
    sections.push(
      `## Athlete Message\n_(Long message written to \`context/message.md\` — read that file in full before replying.)_`
    );
  } else {
    sections.push(`## Athlete Message\n${userMessage}`);
  }

  return sections.join('\n\n');
}

function applyAutoNotes(changes: ChatWorkspaceChanges): {
  memoriesAdded: CoachMemory[];
  memoriesUpdated: CoachMemory[];
  memoriesRemoved: Array<{ id: string; content: string }>;
} {
  // The athlete can restore a retired note in Settings, so the coach clears stale ones by itself.
  const memoriesRemoved: Array<{ id: string; content: string }> = [];
  for (const note of changes.notesRemoved) {
    // Leave a note the athlete rewrote while the coach was working.
    if (getCoachMemoryById(note.id)?.content.trim() !== note.content.trim()) continue;
    if (retireCoachMemory(note.id, 'Cleaned up in chat')) {
      memoriesRemoved.push({ id: note.id, content: note.content });
    }
  }

  const memoriesUpdated: CoachMemory[] = [];
  const nowIso = new Date().toISOString();
  for (const item of changes.notesUpdated) {
    const existing = getCoachMemoryById(item.id);
    if (!existing || existing.retiredAt) continue;
    const category: CoachMemoryCategory = VALID_MEMORY_CATEGORIES.includes(item.category)
      ? item.category
      : existing.category;
    const updated: CoachMemory = {
      ...existing,
      content: item.content.trim(),
      category,
      updatedAt: nowIso,
    };
    saveCoachMemory(updated);
    memoriesUpdated.push(updated);
  }

  const memoriesAdded: CoachMemory[] = [];
  const currentAfter = listCoachMemories();
  const existingNormalized = new Set(currentAfter.map((m) => m.content.trim().toLowerCase()));

  for (const item of changes.notesAdded) {
    const content = item.content.trim();
    if (!content) continue;
    const norm = content.toLowerCase();
    if (existingNormalized.has(norm)) continue;
    existingNormalized.add(norm);

    const category: CoachMemoryCategory = VALID_MEMORY_CATEGORIES.includes(item.category)
      ? item.category
      : 'general';
    const mem: CoachMemory = {
      id: crypto.randomUUID(),
      content,
      category,
      source: 'coach_chat',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    saveCoachMemory(mem);
    memoriesAdded.push(mem);
  }

  return { memoriesAdded, memoriesUpdated, memoriesRemoved };
}

function applyAutoRunNotes(
  changes: ChatWorkspaceChanges,
  sessionId: string
): {
  runNotesAdded: RunNoteActionSummary[];
  runNotesUpdated: RunNoteActionSummary[];
} {
  const runNotesUpdated: RunNoteActionSummary[] = [];
  const nowIso = new Date().toISOString();
  for (const item of changes.runNotesUpdated) {
    const existing = getRunNoteById(item.id);
    if (!existing) continue;
    const content = item.content.trim();
    if (!content) continue;
    const saved = saveRunNote({
      ...existing,
      content,
      updatedAt: nowIso,
    });
    runNotesUpdated.push({
      id: saved.id,
      runId: saved.runId,
      runName: item.runName,
      runDate: item.runDate,
      content: saved.content,
      previousContent: item.previousContent,
    });
  }

  const runNotesAdded: RunNoteActionSummary[] = [];
  const currentAfter = listRunNotes();
  const existingKeys = new Set(
    currentAfter.map((n) => `${n.runId}|${n.content.trim().toLowerCase()}`)
  );

  for (const item of changes.runNotesAdded) {
    const content = item.content.trim();
    if (!content || !item.runId.trim()) continue;
    const key = `${item.runId}|${content.toLowerCase()}`;
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);

    const saved = saveRunNote({
      id: crypto.randomUUID(),
      runId: item.runId,
      content,
      source: 'coach_chat',
      sessionId,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    runNotesAdded.push({
      id: saved.id,
      runId: saved.runId,
      runName: item.runName,
      runDate: item.runDate,
      content: saved.content,
    });
  }

  return { runNotesAdded, runNotesUpdated };
}

export interface CoachChatTurnResult {
  session: CoachChatSession;
  sessions: CoachChatSession[];
  userMessage: CoachChatMessage;
  assistantMessage: CoachChatMessage;
  supersededMessages: CoachChatMessage[];
  updatedReport: WeeklyReportRecord | null;
  memories: CoachMemory[];
  races: RaceEvent[];
  liveSync?: LiveRunsSyncState | null;
  currentVdot?: VdotRecord | null;
}

interface CoachChatTurnOptions {
  message: string;
  sessionId?: string;
  allowDemoFallback?: boolean;
  /** Follows the turn and lets it be stopped until its reply is saved. */
  turn?: ChatTurn;
  /**
   * The client reports replies it has shown, so this one starts out unread and is announced if it
   * stays that way. Without it (older clients) nothing would ever mark the reply read.
   */
  tracksUnread?: boolean;
}

/** The last queued turn of each chat that has one running. */
const pendingTurnBySession = new Map<string, Promise<unknown>>();

/**
 * Workspace folder name of each chat's last successful turn, reused so the path stays the same.
 * A failed turn gives its name up: its harness may outlive the timeout and keep writing there.
 */
const workspaceIdBySession = new Map<string, string>();

/** A stopped turn fails with `CoachRunStoppedError` and saves nothing, not even the message. */
export async function runCoachChatTurn(
  options: CoachChatTurnOptions
): Promise<CoachChatTurnResult> {
  const result = queueCoachChatTurn(options);
  return options.turn ? options.turn.untilStopped(result) : result;
}

/** Runs a chat's turns one at a time, so each one sees the messages and saves of the one before. */
async function queueCoachChatTurn(options: CoachChatTurnOptions): Promise<CoachChatTurnResult> {
  const { sessionId } = options;
  if (!sessionId) return executeCoachChatTurn(options);

  const previous = pendingTurnBySession.get(sessionId) ?? Promise.resolve();
  const turn = previous.catch(() => {}).then(() => executeCoachChatTurn(options));
  pendingTurnBySession.set(sessionId, turn);
  try {
    return await turn;
  } finally {
    if (pendingTurnBySession.get(sessionId) === turn) pendingTurnBySession.delete(sessionId);
  }
}

async function executeCoachChatTurn(options: CoachChatTurnOptions): Promise<CoachChatTurnResult> {
  const trimmedMessage = options.message.trim();
  if (!trimmedMessage) {
    throw new Error('Message cannot be empty.');
  }
  const { turn } = options;
  turn?.throwIfStopped();

  let session = options.sessionId ? getCoachChatSessionById(options.sessionId) : null;
  const history = session ? listCoachChatMessages(session.id) : [];
  const isFirstTurn = !session || (history.length === 0 && session.title === 'New Chat');

  const schedule = getScheduleConfig();
  const todayIso = getLocalDateIso(new Date(), schedule.timezone);
  const athlete = getAthleteProfile();
  const races = listRaces();
  const existingMemories = listCoachMemories();
  const runCorrections = listRunCorrections();
  const existingRunNotes = listRunNotes();
  const currentVdot = getCurrentVdot();
  let cachedLive = getLiveRunsCache();
  if (!cachedLive) {
    cachedLive = await syncLiveRuns({ force: false }).catch(() => null);
    if (cachedLive && !cachedLive.fromCache) {
      await maybeTriggerAutoAmendmentForPreviousWeek({
        dataSource: cachedLive.source,
        rawRecentRuns: cachedLive.runs,
      });
    }
  } else {
    syncMatchedRunsToReports({ timezone: schedule.timezone });
  }
  const source = getDataSource();
  const allReports = reportsForCoach(listWeeklyReports(8, source), source);
  const recentAssessments = listAssessments(8, source);
  const recentRoadmaps = listRoadmaps(8, source);
  const activeRoadmap = getActiveRoadmap(source);
  const reviewDayName = getReviewDayName(schedule.dayOfWeek);
  const defaultWorkoutTimes = getDefaultWorkoutTimes();

  // The newest plan, even before its week starts (a review run early, or the scheduled one the
  // night before): proposals only apply to it.
  const latestCoachReport = getLatestCoachReport(source);
  const activeReport = latestCoachReport
    ? (reportsForCoach([latestCoachReport], source)[0] ?? null)
    : null;
  const persistedRuns = listSyncedRuns({ applyCorrections: false });
  const liveRunsById = new Map<string, SyncedRun>();
  for (const run of cachedLive?.source === source ? cachedLive.runs : []) {
    liveRunsById.set(run.id, run);
  }
  for (const run of persistedRuns) {
    if (!liveRunsById.has(run.id)) {
      liveRunsById.set(run.id, run);
    }
  }
  const liveRuns =
    liveRunsById.size > 0
      ? Array.from(liveRunsById.values()).sort(
          (a, b) => new Date(b.startDate).getTime() - new Date(a.startDate).getTime()
        )
      : (activeReport?.runsSnapshot ?? []);

  const userCreatedAt = new Date().toISOString();
  const allowFallback = isTestFallbackAllowed(options.allowDemoFallback);

  let replyText = '';
  let changes: ChatWorkspaceChanges;
  let generatorMode: GeneratorMode;
  let modelUsed: string;
  let workspaceId: string | undefined;
  // A new chat gets a title from a small model, written while the coach works on its reply.
  let pendingTitle: Promise<GeneratedTitle | null> | null = null;
  let titleShown: string | null = null;

  const availability = checkWorkspaceCoachAvailability('coach_chat');
  if (!availability.available) {
    if (allowFallback) {
      const fallback = buildTestFallbackCoachReply(trimmedMessage);
      replyText = fallback.reply;
      changes = fallback.changes;
      generatorMode = 'demo_fallback';
      modelUsed = availability.previewModelLabel;
    } else {
      throw new Error(availability.unavailableError);
    }
  } else {
    if (isFirstTurn) {
      pendingTitle = generateSessionTitle(trimmedMessage, availability, { signal: turn?.signal });
    }
    const health = buildHealthCoachContext({
      source: isHealthDataSource(source) ? source : undefined,
      todayIso,
      timezone: schedule.timezone,
      active: isHealthDataSource(source),
    });
    workspaceId = (session && workspaceIdBySession.get(session.id)) || crypto.randomUUID();
    if (session) workspaceIdBySession.delete(session.id);
    const workspace = createChatWorkspace({
      workspaceId,
      todayIso,
      timezone: schedule.timezone,
      reviewDayOfWeek: schedule.dayOfWeek,
      athlete,
      activeReport,
      stepResults: describeStepResults(
        activeReport?.analysis.plan ?? [],
        activeReport?.dataSource ?? source,
        athlete.units,
        liveRuns
      ),
      defaultWorkoutTimes,
      allReports,
      assessments: recentAssessments,
      activeRoadmap,
      roadmaps: recentRoadmaps,
      defaultAssessmentLookbackDays: schedule.assessmentLookbackDays ?? 84,
      reviewDayName,
      liveRuns,
      races,
      memories: existingMemories,
      runCorrections,
      runNotes: existingRunNotes,
      historyMarkdown: formatHistoryMarkdown(history, athlete.name, schedule.timezone),
      currentVdot,
      vdotHistory: listVdotHistory(),
      health,
      courses: listCourses(),
    });

    try {
      const totalContextRuns = new Set([
        ...liveRuns.map((r) => r.id),
        ...allReports.flatMap((rep) => (rep.runsSnapshot ?? []).map((r) => r.id)),
      ]).size;

      const userMessageInFile = trimmedMessage.length > MAX_INLINE_MESSAGE_CHARS;
      if (userMessageInFile) {
        fs.writeFileSync(path.join(workspace.dir, 'context', 'message.md'), trimmedMessage, 'utf8');
      }

      const prompt = buildCoachChatPrompt({
        instructions: workspace.instructions,
        healthSnapshot: health?.snapshot,
        todayIso,
        nowLocalDateTime: formatTimestampLocalDateTime(userCreatedAt, schedule.timezone),
        timezone: schedule.timezone,
        athlete,
        report: activeReport,
        defaultWorkoutTimes,
        activeRoadmap,
        races,
        memoriesCount: existingMemories.length,
        runsCount: totalContextRuns,
        runCorrectionsCount: runCorrections.length,
        runNotesCount: existingRunNotes.length,
        currentVdot,
        history,
        userMessage: trimmedMessage,
        userMessageInFile,
      });

      const outcome = await runWorkspaceCoachPrompt({
        task: 'coach_chat',
        cwd: workspace.dir,
        prompt,
        logLabel: 'coach chat turn',
        availability,
        signal: turn?.signal,
        onProgress: turn?.onProgress,
      });

      if (!outcome.available) {
        throw new Error(outcome.unavailableError);
      }
      replyText = outcome.response;
      changes = workspace.readChanges();
      generatorMode = outcome.generatorMode;
      modelUsed = outcome.modelUsed;
    } finally {
      workspace.cleanup();
    }
  }

  const generatedTitle = pendingTitle
    ? await settleTitleWithin(pendingTitle, SESSION_TITLE_GRACE_MS)
    : null;
  // Everything below saves, without waiting on anything: a stop comes before all of it or not at all.
  turn?.commit();

  if (isFirstTurn) {
    const cutTitle = deriveSessionTitle(trimmedMessage);
    const title = generatedTitle?.title || cutTitle;
    session = session
      ? (updateCoachChatSession(session.id, { title }) ?? session)
      : createCoachChatSession(title);
    titleShown = title;
  }
  if (!session) throw new Error('Chat session not found.');
  if (workspaceId) workspaceIdBySession.set(session.id, workspaceId);

  // Auto-apply Field Notes changes and Run Notes additions/updates; Run Note removals are staged below
  const { memoriesAdded, memoriesUpdated, memoriesRemoved } = applyAutoNotes(changes);
  const { runNotesAdded, runNotesUpdated } = applyAutoRunNotes(changes, session.id);
  const vdotUpdated = changes.vdot
    ? (saveCurrentVdot(changes.vdot, { setBy: 'coach' }) ?? undefined)
    : undefined;

  // Stage plan edits, race edits, run corrections, and run note removals as a pending proposal for user approval
  const hasProposal =
    changes.workouts.length > 0 ||
    changes.racesAdded.length > 0 ||
    changes.racesUpdated.length > 0 ||
    changes.racesRemoved.length > 0 ||
    changes.runNotesRemoved.length > 0 ||
    changes.runCorrections.length > 0 ||
    changes.runCorrectionsRemoved.length > 0 ||
    Boolean(changes.reviewAmendment) ||
    Boolean(changes.roadmap);

  const proposal: CoachChatProposal | undefined = hasProposal
    ? {
        status: 'pending',
        reportId: activeReport?.id,
        workouts: changes.workouts.length > 0 ? changes.workouts : undefined,
        racesAdded: changes.racesAdded.length > 0 ? changes.racesAdded : undefined,
        racesUpdated: changes.racesUpdated.length > 0 ? changes.racesUpdated : undefined,
        racesRemoved: changes.racesRemoved.length > 0 ? changes.racesRemoved : undefined,
        runNotesRemoved: changes.runNotesRemoved.length > 0 ? changes.runNotesRemoved : undefined,
        runCorrections: changes.runCorrections.length > 0 ? changes.runCorrections : undefined,
        runCorrectionsRemoved:
          changes.runCorrectionsRemoved.length > 0 ? changes.runCorrectionsRemoved : undefined,
        reviewAmendment: changes.reviewAmendment,
        roadmap: changes.roadmap,
      }
    : undefined;

  const actions: CoachChatActions | undefined =
    proposal ||
    memoriesAdded.length > 0 ||
    memoriesUpdated.length > 0 ||
    memoriesRemoved.length > 0 ||
    runNotesAdded.length > 0 ||
    runNotesUpdated.length > 0 ||
    vdotUpdated
      ? {
          memoriesAdded: memoriesAdded.length > 0 ? memoriesAdded : undefined,
          memoriesUpdated: memoriesUpdated.length > 0 ? memoriesUpdated : undefined,
          memoriesRemoved: memoriesRemoved.length > 0 ? memoriesRemoved : undefined,
          runNotesAdded: runNotesAdded.length > 0 ? runNotesAdded : undefined,
          runNotesUpdated: runNotesUpdated.length > 0 ? runNotesUpdated : undefined,
          vdotUpdated,
          proposal,
        }
      : undefined;

  // An older pending proposal that touches the same things as this one is now stale:
  // retire it so the user can't apply both by mistake.
  const supersededMessages = proposal ? supersedeOverlappingProposals(session.id, proposal) : [];

  const userMessage: CoachChatMessage = appendCoachChatMessage({
    id: crypto.randomUUID(),
    sessionId: session.id,
    role: 'user',
    content: trimmedMessage,
    createdAt: userCreatedAt,
    reportId: activeReport?.id,
  });

  const assistantMessage: CoachChatMessage = appendCoachChatMessage({
    id: crypto.randomUUID(),
    sessionId: session.id,
    role: 'assistant',
    content:
      replyText.trim() ||
      (hasProposal
        ? 'I staged the proposed updates below — review and click Apply if they look good.'
        : 'Got it — let me know how else I can help with your training.'),
    createdAt: new Date().toISOString(),
    modelUsed,
    generatorMode,
    reportId: activeReport?.id,
    actions,
  });

  if (options.tracksUnread) {
    setCoachChatSessionUnread(session.id, true);
    scheduleChatReplyNotification({ sessionId: session.id, messageId: assistantMessage.id });
  }

  if (availability.available && pendingTitle && titleShown !== null) {
    finishSessionTitle(session.id, titleShown, pendingTitle, (shownTitle) =>
      generateRefinedSessionTitle(trimmedMessage, assistantMessage.content, shownTitle, availability)
    );
  }

  if (availability.available && needsReplySummary(assistantMessage.content)) {
    saveLateReplySummary(
      session.id,
      assistantMessage.id,
      generateReplySummary(assistantMessage.content, availability)
    );
  }

  const updatedSession = getCoachChatSessionById(session.id) ?? session;
  const runNotesChanged = runNotesAdded.length > 0 || runNotesUpdated.length > 0;

  return {
    session: updatedSession,
    sessions: listCoachChatSessions(),
    userMessage,
    assistantMessage,
    supersededMessages,
    updatedReport: null, // plan changes are staged until user clicks Apply
    memories: listCoachMemories(),
    races: listRaces(),
    ...(runNotesChanged ? { liveSync: getLiveRunsWithCorrections() } : {}),
    ...(vdotUpdated ? { currentVdot: vdotUpdated } : {}),
  };
}

/**
 * Saves a title that arrived after its reply, then, when the first message left the subject
 * unclear, one written from the message and the reply. Each is saved only while the chat still
 * shows the title before it, so a rename wins. The chat keeps its place in the list: a new title
 * is not new activity.
 */
function finishSessionTitle(
  sessionId: string,
  titleShown: string,
  pending: Promise<GeneratedTitle | null>,
  refine: (shownTitle: string) => Promise<string | null>
) {
  const replaceTitle = (from: string, to: string): boolean => {
    const current = getCoachChatSessionById(sessionId);
    if (!current || current.title !== from) return false;
    if (to !== from) updateCoachChatSession(sessionId, { title: to, updatedAt: current.updatedAt });
    return true;
  };

  markChatSummaryPending(sessionId, true);
  void (async () => {
    const generated = await pending;
    if (!generated) return;
    if (!replaceTitle(titleShown, generated.title)) return;
    if (!generated.needsRefinement) return;
    const refined = await refine(generated.title);
    if (refined) replaceTitle(generated.title, refined);
  })()
    .catch((err) => console.warn('[chat] Couldn\'t save the chat title:', err))
    .finally(() => markChatSummaryPending(sessionId, false));
}

/** Saves a reply's summary for the chat list once a small model has written it. */
function saveLateReplySummary(
  sessionId: string,
  messageId: string,
  pending: Promise<string | null>
) {
  markChatSummaryPending(sessionId, true);
  void pending
    .then((summary) => {
      if (summary) saveCoachChatMessageSummary(messageId, summary);
    })
    .finally(() => markChatSummaryPending(sessionId, false));
}

function stageCoachChatProposal(
  messageId: string,
  nowIso: string,
  raceIds: Map<string, string>
) {
  const existingMsg = getCoachChatMessageById(messageId);
  if (!existingMsg) {
    throw new Error('Chat message not found.');
  }
  const proposal = existingMsg.actions?.proposal;
  if (!proposal) {
    throw new Error('This message has no proposed changes.');
  }
  if (proposal.status !== 'pending') {
    throw new Error(`Proposed changes were already ${proposal.status}.`);
  }

  const schedule = getScheduleConfig();
  const todayIso = getLocalDateIso(new Date(), schedule.timezone);

  // --- PRE-FLIGHT VALIDATION (validate everything before mutating DB) ---
  let targetReport: WeeklyReportRecord | null = null;
  if (proposal.workouts && proposal.workouts.length > 0) {
    const latestReport = getLatestCoachReport(getDataSource());
    if (!latestReport) {
      throw new Error('No active weekly plan exists to apply these workout changes.');
    }
    if (proposal.reportId && latestReport.id !== proposal.reportId) {
      throw new Error(
        'A newer weekly review has been generated since this proposal was created. Discard this proposal or ask Coach for updates to your current plan.'
      );
    }
    targetReport = latestReport;

    const planByDate = new Map(targetReport.analysis.plan.map((w) => [w.date, w]));
    for (const change of proposal.workouts) {
      const current = planByDate.get(change.date);
      if (!current) {
        throw new Error(
          `Cannot apply: ${change.dayOfWeek} (${change.date}) is not in your current weekly plan.`
        );
      }
      if (isWorkoutCompleted(current) || current.date < todayIso) {
        throw new Error(
          `Cannot apply: ${change.dayOfWeek} (${change.date}) is already completed or in the past. You can discard this proposal.`
        );
      }
      if (change.expectedPrevious) {
        if (workoutPatchesDiffer(workoutToComparablePatch(current), change.expectedPrevious)) {
          throw new Error(
            `Cannot apply: ${change.dayOfWeek} (${change.date}) has been modified since this proposal was created. Discard this proposal or ask Coach for an updated one.`
          );
        }
      } else if (
        current.title.trim() !== change.previousTitle.trim() ||
        current.workoutType !== change.previousType ||
        current.targetDurationMinutes !== change.previousDurationMinutes
      ) {
        throw new Error(
          `Cannot apply: ${change.dayOfWeek} (${change.date}) has been modified since this proposal was created. Discard this proposal or ask Coach for an updated one.`
        );
      }
    }
  }

  if (proposal.reviewAmendment) {
    const amendReport = getWeeklyReportById(proposal.reviewAmendment.reportId);
    if (!amendReport) {
      throw new Error('The review targeted for amendment no longer exists.');
    }
    const latestForSource = getLatestCoachReport(amendReport.dataSource);
    if (latestForSource && latestForSource.id !== amendReport.id) {
      throw new Error(
        'A newer weekly review has been generated since this proposal was created. Discard this proposal or ask Coach to amend your current review.'
      );
    }
  }

  const normalizeOpt = (val?: string | null) => val?.trim() || undefined;

  if (proposal.racesUpdated?.length) {
    for (const upd of proposal.racesUpdated) {
      const existing = getRaceById(upd.id);
      if (!existing) {
        throw new Error(
          `Cannot apply: race "${upd.previousName}" (${upd.previousDate}) no longer exists.`
        );
      }
      if (
        existing.name.trim() !== upd.previousName.trim() ||
        existing.date !== upd.previousDate ||
        existing.distance.trim() !== upd.previousDistance.trim() ||
        normalizeOpt(existing.goalTime) !== normalizeOpt(upd.previousGoalTime) ||
        normalizeOpt(existing.finishTime) !== normalizeOpt(upd.previousFinishTime) ||
        normalizeOpt(existing.notes) !== normalizeOpt(upd.previousNotes)
      ) {
        throw new Error(
          `Cannot apply: race "${upd.previousName}" has changed since this proposal was created.`
        );
      }
    }
  }

  if (proposal.racesRemoved?.length) {
    for (const rem of proposal.racesRemoved) {
      const existing = getRaceById(rem.id);
      if (!existing) {
        throw new Error(
          `Cannot apply: race "${rem.name}" (${rem.date}) was already removed.`
        );
      }
      if (
        existing.name.trim() !== rem.name.trim() ||
        existing.date !== rem.date ||
        existing.distance.trim() !== rem.distance.trim() ||
        ('finishTime' in rem && normalizeOpt(existing.finishTime) !== normalizeOpt(rem.finishTime))
      ) {
        throw new Error(
          `Cannot apply: race "${rem.name}" has been modified since this proposal was created.`
        );
      }
    }
  }

  if (proposal.notesRemoved?.length) {
    for (const rem of proposal.notesRemoved) {
      const existing = getCoachMemoryById(rem.id);
      if (!existing || existing.retiredAt) {
        throw new Error('Cannot apply: one of the Field Notes to retire was already removed.');
      }
      if (existing.content.trim() !== rem.content.trim()) {
        throw new Error(
          'Cannot apply: a Field Note staged for removal has been edited since this proposal was created.'
        );
      }
    }
  }

  if (proposal.runNotesRemoved?.length) {
    for (const rem of proposal.runNotesRemoved) {
      const existing = getRunNoteById(rem.id);
      if (!existing) {
        throw new Error(`Cannot apply: the run note on "${rem.runName}" was already removed.`);
      }
      if (existing.content.trim() !== rem.content.trim()) {
        throw new Error(
          `Cannot apply: the run note on "${rem.runName}" has been edited since this proposal was created.`
        );
      }
    }
  }

  if (proposal.runCorrections?.length) {
    for (const corr of proposal.runCorrections) {
      const existing = getRunCorrectionByRunId(corr.runId);
      if (corr.isUpdate) {
        if (!existing) {
          throw new Error(
            `Cannot apply: the previous correction for "${corr.runName}" was already reverted.`
          );
        }
        if (
          !runCorrectionOverridesEqual(existing.overrides, corr.previousOverrides) ||
          (corr.previousReason !== undefined && existing.reason.trim() !== corr.previousReason.trim())
        ) {
          throw new Error(
            `Cannot apply: the correction for "${corr.runName}" was modified since this proposal was created.`
          );
        }
      } else if (existing) {
        throw new Error(
          `Cannot apply: "${corr.runName}" already has a correction applied since this proposal was created.`
        );
      }
    }
  }

  if (proposal.runCorrectionsRemoved?.length) {
    for (const rem of proposal.runCorrectionsRemoved) {
      const existing = getRunCorrectionByRunId(rem.runId);
      if (!existing) {
        throw new Error(
          `Cannot apply: the correction for "${rem.runName}" was already reverted.`
        );
      }
      if (!runCorrectionOverridesEqual(existing.overrides, rem.previousOverrides)) {
        throw new Error(
          `Cannot apply: the correction for "${rem.runName}" changed since this proposal was created.`
        );
      }
    }
  }

  // Pre-compute eligible race additions so we can verify at least one change will apply
  const raceKey = (r: { date: string; name: string; distance: string }) =>
    [r.date, r.name.trim().toLowerCase(), r.distance.trim().toLowerCase()].join('|');
  const existingRaceKeys = new Set(listRaces().map(raceKey));
  const pendingRaceAdds: ProposedRaceAddition[] = [];
  if (proposal.racesAdded?.length) {
    for (const item of proposal.racesAdded) {
      if (!isValidIsoDate(item.date) || !item.distance.trim()) continue;
      const name = item.name.trim() || item.distance.trim();
      const key = raceKey({ date: item.date, name, distance: item.distance });
      if (existingRaceKeys.has(key)) continue;
      existingRaceKeys.add(key);
      pendingRaceAdds.push({ ...item, name });
    }
  }

  let existingRoadmapForUpdate: MacrocycleRoadmap | null = null;
  if (proposal.roadmap) {
    const normalizedDraft = normalizeRoadmapDraft(proposal.roadmap.draft, listRaces());
    if (!normalizedDraft) {
      throw new Error('Cannot apply: proposed macrocycle roadmap is invalid or incomplete.');
    }
    if (proposal.roadmap.roadmapId) {
      existingRoadmapForUpdate = getRoadmapById(proposal.roadmap.roadmapId);
      if (!existingRoadmapForUpdate) {
        throw new Error(
          'Cannot apply: the target macrocycle roadmap no longer exists. Discard this proposal or ask Coach to create a new roadmap.'
        );
      }
      const currentStamp = existingRoadmapForUpdate.updatedAt ?? existingRoadmapForUpdate.createdAt;
      if (
        proposal.roadmap.previousUpdatedAt &&
        currentStamp !== proposal.roadmap.previousUpdatedAt
      ) {
        throw new Error(
          'Cannot apply: the macrocycle roadmap has been modified since this proposal was created. Discard this proposal or ask Coach for an updated roadmap.'
        );
      }
    }
  }

  const totalPlannedMutations =
    (proposal.workouts?.length ?? 0) +
    (proposal.racesRemoved?.length ?? 0) +
    (proposal.racesUpdated?.length ?? 0) +
    pendingRaceAdds.length +
    (proposal.notesRemoved?.length ?? 0) +
    (proposal.runNotesRemoved?.length ?? 0) +
    (proposal.runCorrections?.length ?? 0) +
    (proposal.runCorrectionsRemoved?.length ?? 0) +
    (proposal.reviewAmendment ? 1 : 0) +
    (proposal.roadmap ? 1 : 0);

  if (totalPlannedMutations === 0) {
    throw new Error(
      'No changes could be applied (they may already be in effect). You can discard this proposal.'
    );
  }

  let proposedReport: WeeklyReportRecord | null = null;
  const appliedWorkoutSummaries: WorkoutAdjustmentSummary[] = [];

  if (proposal.workouts && proposal.workouts.length > 0 && targetReport) {
    const patchesByDate = new Map<string, ProposedWorkoutChange>(
      proposal.workouts.map((w) => [w.date, w])
    );

    const nextPlan: PlannedWorkout[] = targetReport.analysis.plan.map((existing) => {
      const change = patchesByDate.get(existing.date);
      if (!change) {
        return existing;
      }
      const p = change.patch;
      const nextType: WorkoutType = VALID_WORKOUT_TYPES.includes(p.workoutType)
        ? p.workoutType
        : existing.workoutType;
      const nextDuration =
        nextType === 'rest' ? 0 : Math.max(0, Math.round(Number(p.targetDurationMinutes) || 0));
      const treadmill = Boolean(p.treadmill) && isRunWorkoutType(nextType);
      const nextDistKm = ['rest', 'strength', 'cross'].includes(nextType) || treadmill
        ? 0
        : Math.max(0, Math.round((Number(p.targetDistanceKm) || 0) * 10) / 10);

      const nextStrengthAddon = normalizeStrengthAddon(p.strengthAddon);
      const nextWorkout: PlannedWorkout = {
        ...existing,
        title: p.title.trim() || existing.title,
        workoutType: nextType,
        targetDistanceKm: nextDistKm,
        targetDurationMinutes: nextDuration,
        targetPaceDescription: p.targetPaceDescription.trim(),
        targetHrZone: p.targetHrZone.trim(),
        details: p.details.replace(/\r\n/g, '\n').trim(),
        strengthAddon: nextStrengthAddon,
        rationale: p.rationale.trim(),
      };
      if (p.description?.trim()) {
        nextWorkout.description = p.description.trim();
      } else {
        delete nextWorkout.description;
      }
      if (p.structure && isRunWorkoutType(nextType)) {
        nextWorkout.structure = p.structure;
      } else {
        delete nextWorkout.structure;
      }
      if (p.strengthStructure && (nextType === 'strength' || Boolean(nextStrengthAddon))) {
        nextWorkout.strengthStructure = p.strengthStructure;
      } else {
        delete nextWorkout.strengthStructure;
      }
      if (treadmill) {
        nextWorkout.treadmill = true;
      } else {
        delete nextWorkout.treadmill;
      }
      delete nextWorkout.track;
      delete nextWorkout.course;
      if (isRunWorkoutType(nextType) && !treadmill) {
        if (p.track) {
          nextWorkout.track = true;
        } else if (p.course) {
          // The athlete may have moved a mark since the coach proposed it.
          const saved = getCourseById(p.course.id);
          nextWorkout.course = saved ? toWorkoutCourse(saved) : p.course;
        }
      }
      if (!isRunWorkoutType(nextType)) {
        delete nextWorkout.matchedRun;
        delete nextWorkout.matchedRuns;
        if (
          !isCompletableWorkout({ workoutType: nextType }) ||
          nextWorkout.completionSource === 'synced_run' ||
          (nextType !== 'strength' && nextWorkout.completionSource === 'synced_health') ||
          (nextType !== 'strength' &&
            !nextWorkout.completed &&
            nextWorkout.completionSource === 'manual')
        ) {
          delete nextWorkout.completionSource;
          nextWorkout.completed = false;
        }
      } else if (
        nextWorkout.completionSource === 'synced_health' ||
        nextWorkout.completionSource === 'manual'
      ) {
        delete nextWorkout.completionSource;
        nextWorkout.completed = false;
      }
      if (nextType === 'strength' || !nextStrengthAddon) {
        delete nextWorkout.strengthCompleted;
        delete nextWorkout.strengthCompletionSource;
      }
      // The skip was of what was planned before.
      if (nextWorkout.title !== existing.title || nextType !== existing.workoutType) delete nextWorkout.skipped;
      // The Health workout stays only while it still completes this day's strength.
      if (!getSyncedStrength(nextWorkout)) {
        delete nextWorkout.matchedStrength;
      }

      appliedWorkoutSummaries.push({
        date: existing.date,
        dayOfWeek: existing.dayOfWeek,
        previousTitle: existing.title,
        newTitle: nextWorkout.title,
        previousType: existing.workoutType,
        newType: nextWorkout.workoutType,
        previousDurationMinutes: existing.targetDurationMinutes,
        newDurationMinutes: nextWorkout.targetDurationMinutes,
        changeSummary: change.changeSummary,
      });

      // The athlete may have moved a mark since the coach proposed it.
      const secondCourse = p.secondRun?.course && getCourseById(p.secondRun.course.id);
      return withSecondRunPatch(
        nextWorkout,
        p.secondRun && { ...p.secondRun, ...(secondCourse ? { course: toWorkoutCourse(secondCourse) } : {}) },
        existing.secondRun
      );
    });

    if (appliedWorkoutSummaries.length > 0) {
      const sumRunMin = nextPlan
        .filter((p) => !['rest', 'cross', 'strength'].includes(p.workoutType))
        .reduce((acc, p) => acc + (p.targetDurationMinutes || 0), 0);
      const sumDistKm =
        Math.round(nextPlan.reduce((acc, p) => acc + (p.targetDistanceKm || 0), 0) * 10) / 10;

      proposedReport = {
        ...targetReport,
        analysis: {
          ...targetReport.analysis,
          plan: nextPlan,
          nextWeekTargetMinutes: sumRunMin,
          nextWeekTargetDistanceKm: sumDistKm,
        },
        // The coach wrote these workouts with the current VDOT in mind.
        planVdot: getCurrentVdot(),
      };
    }
  }

  const racesRemoved = proposal.racesRemoved ?? [];
  const racesById = new Map(listRaces().map((race) => [race.id, race]));
  for (const race of racesRemoved) racesById.delete(race.id);

  const racesUpdated: RaceUpdateSummary[] = [];
  const raceUpdates: RaceEvent[] = [];
  for (const upd of proposal.racesUpdated ?? []) {
    const existing = racesById.get(upd.id);
    if (!existing) continue;
    const next: RaceEvent = {
      ...existing,
      name: upd.name.trim() || existing.name,
      date: isValidIsoDate(upd.date) ? upd.date : existing.date,
      distance: upd.distance.trim() || existing.distance,
      goalTime: upd.goalTime?.trim() || undefined,
      finishTime: upd.finishTime,
      // A time the coach changed no longer comes from that run.
      finishRunId: upd.finishTime === existing.finishTime ? existing.finishRunId : undefined,
      notes: upd.notes?.trim() || undefined,
      updatedAt: new Date().toISOString(),
    };
    racesById.set(next.id, next);
    raceUpdates.push(next);
    racesUpdated.push(upd);
  }

  const racesAdded = pendingRaceAdds.map((item): RaceEvent => {
    const key = raceKey(item);
    const id = raceIds.get(key) ?? crypto.randomUUID();
    raceIds.set(key, id);
    const race = {
      id,
      name: item.name,
      date: item.date,
      distance: item.distance.trim(),
      goalTime: item.goalTime?.trim() || undefined,
      finishTime: item.finishTime,
      notes: item.notes?.trim() || undefined,
      createdAt: nowIso,
    };
    racesById.set(id, race);
    return race;
  });

  const memoriesRemoved = proposal.notesRemoved ?? [];
  const runNotesRemoved = proposal.runNotesRemoved ?? [];
  const runCorrectionsRemoved = proposal.runCorrectionsRemoved ?? [];
  const runCorrectionsApplied: ProposedRunCorrection[] = [];
  const correctionUpdates: RunCorrection[] = [];
  for (const corr of proposal.runCorrections ?? []) {
    const sanitized = sanitizeRunCorrectionFields(corr.overrides, corr.original);
    if (!hasRunCorrectionOverrides(sanitized)) continue;
    correctionUpdates.push({
      runId: corr.runId,
      reason: corr.reason.trim(),
      overrides: sanitized,
      originalSnapshot: corr.original,
      source: 'coach_chat',
      createdAt: getRunCorrectionByRunId(corr.runId)?.createdAt ?? nowIso,
      updatedAt: nowIso,
    });
    runCorrectionsApplied.push({ ...corr, overrides: sanitized });
  }

  const reviewAmendment = proposal.reviewAmendment;
  const races = Array.from(racesById.values()).sort((a, b) => a.date.localeCompare(b.date));
  let inputs: Parameters<typeof amendWeeklyReviewReport>[0]['inputs'];
  if (reviewAmendment) {
    const removedMemories = new Set(memoriesRemoved.map((note) => note.id));
    const removedRunNotes = new Set(runNotesRemoved.map((note) => note.id));
    const correctionsByRunId = new Map(listRunCorrections().map((corr) => [corr.runId, corr]));
    for (const corr of correctionUpdates) correctionsByRunId.set(corr.runId, corr);
    for (const corr of runCorrectionsRemoved) correctionsByRunId.delete(corr.runId);
    inputs = {
      report: proposedReport?.id === reviewAmendment.reportId ? proposedReport : undefined,
      races,
      memories: listCoachMemories().filter((note) => !removedMemories.has(note.id)),
      runNotes: listRunNotes().filter((note) => !removedRunNotes.has(note.id)),
      runCorrections: Array.from(correctionsByRunId.values()),
    };
  }

  const commit = (amendment?: AmendReviewResult) => {
    if (proposedReport && proposedReport.id !== amendment?.report.id) {
      saveWeeklyReport(proposedReport);
    }
    for (const race of racesRemoved) deleteRace(race.id);
    for (const race of raceUpdates) saveRace(race);
    for (const race of racesAdded) saveRace(race);
    for (const note of memoriesRemoved) retireCoachMemory(note.id, 'Cleaned up in chat');
    for (const note of runNotesRemoved) deleteRunNote(note.id);
    for (const corr of correctionUpdates) saveRunCorrection(corr);
    for (const corr of runCorrectionsRemoved) deleteRunCorrection(corr.runId);

    const reviewAmended = reviewAmendment && amendment
      ? {
          ...reviewAmendment,
          amendedAt: amendment.report.amendedAt,
          extendedWeekEndDate: amendment.report.weekEndDate,
          summary: amendment.summary,
        }
      : undefined;
    let updatedReport = amendment?.report ?? proposedReport;

    // Save the roadmap after applying its proposed race changes.
    let updatedRoadmap: MacrocycleRoadmap | null | undefined;
    if (proposal.roadmap) {
      const normalizedDraft = normalizeRoadmapDraft(proposal.roadmap.draft, races);
      if (normalizedDraft) {
        const target: MacrocycleRoadmap = existingRoadmapForUpdate
          ? {
              ...existingRoadmapForUpdate,
              updatedAt: nowIso,
              generatorMode: existingMsg.generatorMode ?? existingRoadmapForUpdate.generatorMode,
              modelUsed: existingMsg.modelUsed ?? existingRoadmapForUpdate.modelUsed,
              title: normalizedDraft.title,
              summary: normalizedDraft.summary,
              startDate: normalizedDraft.startDate,
              endDate: normalizedDraft.endDate,
              goalRaceId: normalizedDraft.goalRaceId,
              goalRaceName: normalizedDraft.goalRaceName,
              goalRaceDate: normalizedDraft.goalRaceDate,
              phases: normalizedDraft.phases,
            }
          : {
              id: crypto.randomUUID(),
              createdAt: nowIso,
              dataSource: getDataSource(),
              generatorMode: existingMsg.generatorMode ?? getAiProvider(),
              modelUsed: existingMsg.modelUsed ?? 'coach_chat',
              title: normalizedDraft.title,
              summary: normalizedDraft.summary,
              startDate: normalizedDraft.startDate,
              endDate: normalizedDraft.endDate,
              goalRaceId: normalizedDraft.goalRaceId,
              goalRaceName: normalizedDraft.goalRaceName,
              goalRaceDate: normalizedDraft.goalRaceDate,
              phases: normalizedDraft.phases,
            };
        updatedRoadmap = saveRoadmap(target);
      }
    }

    const nextActions: CoachChatActions = {
      ...existingMsg.actions,
      updatedWorkouts:
        appliedWorkoutSummaries.length > 0 ? appliedWorkoutSummaries : undefined,
      memoriesRemoved:
        memoriesRemoved.length > 0 ? memoriesRemoved : existingMsg.actions?.memoriesRemoved,
      runNotesRemoved:
        runNotesRemoved.length > 0 ? runNotesRemoved : existingMsg.actions?.runNotesRemoved,
      runCorrectionsApplied:
        runCorrectionsApplied.length > 0 ? runCorrectionsApplied : undefined,
      runCorrectionsRemoved:
        runCorrectionsRemoved.length > 0 ? runCorrectionsRemoved : undefined,
      reviewAmended,
      proposal: {
        ...proposal,
        ...(reviewAmended ? { reviewAmendment: reviewAmended } : {}),
        status: 'applied',
        decidedAt: new Date().toISOString(),
      },
    };

    const message = updateCoachChatMessageActions(messageId, nextActions);
    if (!message) throw new Error('Chat message not found.');

    const workoutsChanged = appliedWorkoutSummaries.length > 0;
    const correctionsChanged = runCorrectionsApplied.length > 0 || runCorrectionsRemoved.length > 0;
    if (workoutsChanged || correctionsChanged) {
      const liveSync = getLiveRunsWithCorrections();
      const syncedReports = syncMatchedRunsToReports(
        liveSync ? { dataSource: liveSync.source, runs: liveSync.runs } : {}
      );
      if (!amendment && syncedReports.length > 0) {
        const targetId = updatedReport?.id ?? targetReport?.id;
        updatedReport = (targetId
          ? syncedReports.find((report) => report.id === targetId)
          : syncedReports[0]) ?? updatedReport;
      }
    }
    return { message, updatedReport, updatedRoadmap, correctionsChanged };
  };

  return { reviewAmendment, inputs, commit };
}

export async function applyCoachChatProposal(
  messageId: string,
  options?: {
    allowDemoFallback?: boolean;
    now?: Date;
    fetchRunsOverride?: Parameters<typeof amendWeeklyReviewReport>[0]['fetchRunsOverride'];
  }
) {
  assertCoachEnabled();
  const nowIso = new Date().toISOString();
  const raceIds = new Map<string, string>();
  const staged = stageCoachChatProposal(messageId, nowIso, raceIds);
  const reviewAmendment = staged.reviewAmendment;
  let applied: ReturnType<typeof staged.commit> | undefined;
  if (reviewAmendment) {
    await runChatReviewAmendment({
      reportId: reviewAmendment.reportId,
      reason: reviewAmendment.reason,
      allowDemoFallback: options?.allowDemoFallback,
      now: options?.now,
      fetchRunsOverride: options?.fetchRunsOverride,
      inputs: staged.inputs,
      commitProposal(result) {
        const current = stageCoachChatProposal(messageId, nowIso, raceIds);
        if (!isDeepStrictEqual(staged.inputs, current.inputs)) {
          throw new Error('Coaching data changed during the amendment. Retry to include your latest edits.');
        }
        applied = current.commit(result);
      },
    });
  } else {
    applied = withTransaction(() => staged.commit());
  }
  if (!applied) throw new Error('The proposal could not be applied.');

  const autoAmend = !reviewAmendment && applied.correctionsChanged
    ? await maybeTriggerAutoAmendmentForPreviousWeek({
        now: options?.now,
        fetchRunsOverride: options?.fetchRunsOverride,
      })
    : null;
  return {
    message: applied.message,
    updatedReport: applied.updatedReport,
    ...(applied.updatedRoadmap !== undefined ? { updatedRoadmap: applied.updatedRoadmap } : {}),
    races: listRaces(),
    memories: listCoachMemories(),
    liveSync: getLiveRunsWithCorrections(),
    ...(autoAmend?.triggered ? { autoAmendmentStarted: true } : {}),
  };
}

function proposalTargetKeys(proposal: CoachChatProposal): Set<string> {
  const keys = new Set<string>();
  for (const w of proposal.workouts ?? []) keys.add(`workout:${w.date}`);
  for (const r of proposal.racesUpdated ?? []) keys.add(`race:${r.id}`);
  for (const r of proposal.racesRemoved ?? []) keys.add(`race:${r.id}`);
  for (const r of proposal.racesAdded ?? []) keys.add(`race-new:${r.date}:${r.distance.toLowerCase()}`);
  for (const n of proposal.notesRemoved ?? []) keys.add(`note:${n.id}`);
  for (const n of proposal.runNotesRemoved ?? []) keys.add(`run-note:${n.id}`);
  for (const c of proposal.runCorrections ?? []) keys.add(`run:${c.runId}`);
  for (const c of proposal.runCorrectionsRemoved ?? []) keys.add(`run:${c.runId}`);
  if (proposal.reviewAmendment) keys.add('review');
  if (proposal.roadmap) keys.add(`roadmap:${proposal.roadmap.roadmapId ?? 'new'}`);
  return keys;
}

/** Marks earlier pending proposals in the session that overlap `next` as superseded. */
export function supersedeOverlappingProposals(
  sessionId: string,
  next: CoachChatProposal
): CoachChatMessage[] {
  const nextKeys = proposalTargetKeys(next);
  if (nextKeys.size === 0) return [];
  const decidedAt = new Date().toISOString();
  const updated: CoachChatMessage[] = [];
  for (const msg of listCoachChatMessages(sessionId)) {
    const prior = msg.actions?.proposal;
    if (!prior || prior.status !== 'pending') continue;
    const overlaps = [...proposalTargetKeys(prior)].some((k) => nextKeys.has(k));
    if (!overlaps) continue;
    const nextActions: CoachChatActions = {
      ...msg.actions,
      proposal: { ...prior, status: 'superseded', decidedAt },
    };
    updated.push(
      updateCoachChatMessageActions(msg.id, nextActions) ?? { ...msg, actions: nextActions }
    );
  }
  return updated;
}

export function discardCoachChatProposal(messageId: string): {
  message: CoachChatMessage;
} {
  const existingMsg = getCoachChatMessageById(messageId);
  if (!existingMsg) {
    throw new Error('Chat message not found.');
  }
  const proposal = existingMsg.actions?.proposal;
  if (!proposal) {
    throw new Error('This message has no proposed changes.');
  }
  if (proposal.status !== 'pending') {
    throw new Error(`Proposed changes were already ${proposal.status}.`);
  }

  const nextActions: CoachChatActions = {
    ...existingMsg.actions,
    proposal: {
      ...proposal,
      status: 'discarded',
      decidedAt: new Date().toISOString(),
    },
  };

  const updatedMsg = updateCoachChatMessageActions(existingMsg.id, nextActions) ?? {
    ...existingMsg,
    actions: nextActions,
  };

  return { message: updatedMsg };
}
