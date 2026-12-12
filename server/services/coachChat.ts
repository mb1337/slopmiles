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
  GeneratorMode,
  LiveRunsSyncState,
  MacrocycleRoadmap,
  PlannedWorkout,
  ProposedNoteRemoval,
  ProposedRaceAddition,
  ProposedRaceRemoval,
  ProposedReviewAmendment,
  ProposedRunCorrection,
  ProposedRunCorrectionRemoval,
  ProposedRunNoteRemoval,
  ProposedWorkoutChange,
  RaceEvent,
  RaceUpdateSummary,
  RunCorrection,
  RunNote,
  RunNoteActionSummary,
  ScheduleConfig,
  StravaRun,
  WeeklyReportRecord,
  WorkoutAdjustmentSummary,
  WorkoutType,
  VdotRecord,
} from '../../shared/types.js';
import { VDOT_STALE_DAYS, formatVdotSummary, isVdotStale } from '../../shared/vdot.js';
import {
  buildRunCorrectionChangeSummary,
  getBaseRunValues,
  hasRunCorrectionOverrides,
  runCorrectionOverridesEqual,
  sanitizeRunCorrectionFields,
} from '../../shared/runCorrections.js';
import { getDayOfWeekName, getPlanTargetMinutes } from '../../shared/trainingWeeks.js';
import {
  formatTimestampLocalDateTime,
  getRunLocalDateIso,
  hasSeparateStrengthAddon,
  isCompletableWorkout,
  isRunWorkoutType,
  isWorkoutCompleted,
  normalizeStrengthAddon,
  normalizeWorkoutDetails,
} from '../../shared/workoutUtils.js';
import {
  appendCoachChatMessage,
  createCoachChatSession,
  deleteCoachMemory,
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
  listWeeklyReports,
  saveCoachMemory,
  saveCurrentVdot,
  saveRace,
  saveRoadmap,
  saveRunCorrection,
  saveRunNote,
  saveWeeklyReport,
  updateCoachChatMessageActions,
  updateCoachChatSession,
  withTransaction,
} from '../db.js';
import {
  checkWorkspaceCoachAvailability,
  getActiveAiProviderLabel,
  runWorkspaceCoachPrompt,
} from './aiProvider.js';
import {
  type ChatWorkspaceChanges,
  createChatWorkspace,
  isValidIsoDate,
  normalizeRoadmapDraft,
  VALID_MEMORY_CATEGORIES,
  VALID_WORKOUT_TYPES,
  workoutPatchesDiffer,
  workoutToComparablePatch,
} from './coachWorkspace.js';
import {
  type AmendReviewResult,
  type amendWeeklyReviewReport,
  getLiveRunsWithCorrections,
  syncLiveRuns,
  syncMatchedRunsToReports,
} from './reviewEngine.js';
import {
  maybeTriggerAutoAmendmentForPreviousWeek,
  runChatReviewAmendment,
} from './scheduler.js';
import { getLocalDateIso, getReviewDayName } from './weeklyCoach.js';

function deriveSessionTitle(firstMessage: string): string {
  const cleaned = firstMessage.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New Chat';
  return cleaned.length > 52 ? `${cleaned.slice(0, 49).trimEnd()}...` : cleaned;
}

const MAX_INLINE_HISTORY_MESSAGES = 8;
const MAX_INLINE_HISTORY_CHARS = 8_000;
const MAX_INLINE_MESSAGE_CHARS = 12_000;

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
    } else {
      if (m.actions.updatedWorkouts?.length) {
        tags.push(
          `[Adjusted: ${m.actions.updatedWorkouts.map((u) => `${u.date} -> ${u.newTitle}`).join('; ')}]`
        );
      }
      if (m.actions.racesAdded?.length) {
        tags.push(
          `[Added race: ${m.actions.racesAdded.map((r) => `${r.name} ${r.date}`).join('; ')}]`
        );
      }
      if (m.actions.racesUpdated?.length) {
        tags.push(
          `[Updated race: ${m.actions.racesUpdated.map((r) => `${r.name}: ${r.changeSummary}`).join('; ')}]`
        );
      }
    }
    if (m.actions.memoriesAdded?.length) {
      tags.push(
        `[Saved note: ${m.actions.memoriesAdded.map((mem) => mem.content).join('; ')}]`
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

function buildCoachChatPrompt(params: {
  todayIso: string;
  nowLocalDateTime?: string;
  timezone?: string;
  athlete: AthleteProfile;
  report: WeeklyReportRecord | null;
  activeRoadmap?: MacrocycleRoadmap | null;
  races: RaceEvent[];
  reviewDayName: string;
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
    todayIso,
    nowLocalDateTime,
    timezone,
    athlete,
    report,
    activeRoadmap,
    races,
    reviewDayName,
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
    `- Name: ${athlete.name}`,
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

  const upcomingRaces = races.filter((r) => r.date >= todayIso);
  const nextRace = upcomingRaces[0];
  const nextRaceLine = nextRace
    ? `Next race: ${nextRace.name} (${nextRace.distance}) on ${nextRace.date}${nextRace.goalTime ? ` (goal ${nextRace.goalTime})` : ''} · ${upcomingRaces.length} upcoming total`
    : `Upcoming races: 0 (${races.length} total in races.json)`;

  let planSnapshot = 'No active weekly plan.';
  if (report) {
    const days = report.analysis.plan
      .map((w) => {
        const baseState = isWorkoutCompleted(w)
          ? w.matchedRun
            ? 'DONE (synced run)'
            : 'DONE'
          : w.date < todayIso
            ? 'PAST'
            : 'EDITABLE';
        const strengthTag = hasSeparateStrengthAddon(w)
          ? ` · strength ${w.strengthCompleted ? 'done' : 'pending'}`
          : '';
        return `- [${w.date} ${w.dayOfWeek.slice(0, 3)} · ${baseState}${strengthTag}] ${w.title} (${w.workoutType}, ${w.targetDurationMinutes}m)`;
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
    `You are the athlete's running coach in SlopMiles. Today is ${todayLabel}. All dates and timestamps in this workspace are already in local time. Read \`INSTRUCTIONS.md\` in this workspace before using tools or editing files.`,
    `## Athlete Config\n${profileLines.join('\n')}`,
    `## Current Snapshot\n- ${nextRaceLine}\n- ${activeRoadmapLine}\n- ${vdotLine}\n- Field Notes in \`notes.json\`: ${memoriesCount}\n- Runs available via \`node tools/runs.mjs\`: ${runsCount}${runMetaSuffix}\n\n${planSnapshot}`,
  ];

  if (recentLines.length > 0) {
    const historyNote =
      omittedCount > 0
        ? `_(Showing last ${recentLines.length} of ${history.length} messages; read \`context/history.md\` if you need earlier context.)_\n`
        : '';
    sections.push(`## Recent Session History\n${historyNote}${recentLines.join('\n')}`);
  }

  if (userMessageInFile) {
    sections.push(
      `## Athlete Message\n_(Long message written to \`context/message.md\` — read that file in full before replying.)_`
    );
  } else {
    sections.push(`## Athlete Message\n${userMessage}`);
  }

  sections.push(
    `## Action Rules
- For advice and what-if questions, answer in chat without proposing plan, roadmap, race or run correction changes. Automatic saves still apply: record durable details the athlete shares in Field Notes or Run Notes, and update \`vdot.json\` when a result they report shows their fitness changed. When asked to change something, edit only the requested items. An explicit request to save nothing applies to all files, including notes and VDOT.
- Check applicable Field Notes in \`notes.json\` before prescribing training. Use \`node tools/runs.mjs\`, \`node tools/reports.mjs\`, \`node tools/assessments.mjs\`, \`node tools/roadmaps.mjs\`, or \`node tools/vdot.mjs\`, or read \`races.json\`, \`roadmap.json\`, \`context/history.md\`, \`plan/review.md\`, \`plan/workouts/<date>.md\`, only when needed to answer accurately.
- Edit \`notes.json\` for durable athlete-wide Field Notes (additions/updates are saved automatically; removals are staged for approval — always preserve existing \`id\` fields).
- Edit \`run_notes.json\` to attach or update a note on a specific logged run (e.g., how it felt, terrain/weather, shoes, fueling, or a coach debrief takeaway for that run — additions/updates are saved automatically; removals are staged for approval). Look up the exact \`runId\` via \`node tools/runs.mjs\` first and keep existing entries and their \`id\`s.
- Edit \`vdot.json\` whenever the evidence shows the athlete's VDOT has changed (saved automatically, no approval needed); check paces with \`node tools/vdot.mjs\`, base workout target paces on the saved VDOT, and tell the athlete when you change it.
- Edit \`plan/schedule.json\`, \`plan/workouts/<date>.md\`, \`roadmap.json\`, or \`races.json\` only when proposing plan, macrocycle roadmap, or race changes (staged for the athlete to Apply or Discard). Never edit \`readOnly: true\` days. Always keep existing races and their \`id\`s in \`races.json\`.
- Edit \`run_corrections.json\` ONLY when the athlete explicitly asks to correct a synced workout (e.g., forgot to start watch, inaccurate treadmill distance, bad HR reading) or revert a correction (staged for Apply or Discard; original synced data is always preserved). Look up the exact \`runId\` via \`node tools/runs.mjs\` first and keep all existing entries unless updating/reverting one.${
      report
        ? `\n- Edit \`amend_review.json\` (\`{ "amend": true, "reason": "<concise summary>" }\`) ONLY when the athlete asks to amend/refresh/re-evaluate the active review (${report.weekStartDate}–${report.weekEndDate}) with newly logged runs or updated coaching data (staged for Apply or Discard). Do not use this for simple single-day workout tweaks.`
        : ''
    }
- Assessments always happen automatically at the end of a macrocycle (\`roadmap.json\` \`endDate\`), never in the middle — there is no separate assessment date. Weekly reviews run on ${reviewDayName}, so align \`roadmap.json\` \`endDate\` to a ${reviewDayName} when creating, shortening, or extending a macrocycle. If the athlete asks for a mid-block progress check, answer directly in chat.
- If you edited any file, run \`node tools/validate.mjs\` before replying.
- Follow the chat guidance in \`INSTRUCTIONS.md\`. Use the athlete's coaching style and preferred units (${units}). For ordinary questions aim for 40–80 words. For edits, briefly say what you proposed or saved in natural language. Leave button labels and the full breakdown to the app.`
  );

  return sections.join('\n\n');
}

function buildFallbackCoachReply(params: {
  userMessage: string;
  todayIso: string;
  athlete: AthleteProfile;
  activeReport: WeeklyReportRecord | null;
  remainingWorkouts: PlannedWorkout[];
  races: RaceEvent[];
  schedule: ScheduleConfig;
  memories: CoachMemory[];
  runs: StravaRun[];
  runCorrections: RunCorrection[];
  runNotes: RunNote[];
}): { reply: string; changes: ChatWorkspaceChanges } {
  const lower = params.userMessage.toLowerCase();
  const units = params.athlete.units;
  const changes: ChatWorkspaceChanges = {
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
  };

  const mentionsAmendReview =
    Boolean(params.activeReport) &&
    /\b(amend|update|refresh|re-?run|re-?evaluate)\b.*\b(initial\s+)?review\b|\breview\b.*\b(amend|new\s+runs?|extra\s+data|latest\s+runs?)\b/.test(
      lower
    );
  if (mentionsAmendReview && params.activeReport) {
    changes.reviewAmendment = {
      reportId: params.activeReport.id,
      weekStartDate: params.activeReport.weekStartDate,
      weekEndDate: params.activeReport.weekEndDate,
      planStartDate: params.activeReport.planStartDate,
      planEndDate: params.activeReport.planEndDate,
      reason: params.userMessage.trim().slice(0, 160),
    };
  }

  const mentionsRunCorrection =
    /\b(treadmill|forgot to start|forgot my watch|missed the first|inaccurate distance|wrong distance|watch was off|correct (my|the|that|today'?s?|yesterday'?s?)|fix (my|the|that|today'?s?|yesterday'?s?) (run|workout))\b/.test(
      lower
    );
  if (mentionsRunCorrection && params.runs.length > 0) {
    const targetRun = params.runs[0];
    const base = getBaseRunValues(targetRun);
    const existingCorr = params.runCorrections.find((c) => c.runId === targetRun.id);

    const miMatch = params.userMessage.match(/\b(\d+(?:\.\d+)?)\s*(?:mi(?:les?)?)\b/i);
    const kmMatch = params.userMessage.match(/\b(\d+(?:\.\d+)?)\s*(?:km|kilometers?)\b/i);
    const addMinMatch = params.userMessage.match(
      /\b(?:first|extra|missed|add(?:ed)?|forgot)\s+(\d+(?:\.\d+)?)\s*(?:min(?:utes?)?|m)\b/i
    );
    const totalMinMatch = params.userMessage.match(
      /\b(?:actually|total|was)\s+(\d+(?:\.\d+)?)\s*(?:min(?:utes?)?)\b/i
    );

    const rawOverrides: Record<string, unknown> = { ...(existingCorr?.overrides ?? {}) };
    if (miMatch) {
      rawOverrides.distanceMeters = Math.round(Number(miMatch[1]) * 1609.344);
    } else if (kmMatch) {
      rawOverrides.distanceMeters = Math.round(Number(kmMatch[1]) * 1000);
    }
    if (addMinMatch) {
      rawOverrides.movingTimeSeconds =
        Math.round(base.movingTimeSeconds) + Math.round(Number(addMinMatch[1]) * 60);
    } else if (totalMinMatch) {
      rawOverrides.movingTimeSeconds = Math.round(Number(totalMinMatch[1]) * 60);
    }

    const overrides = sanitizeRunCorrectionFields(rawOverrides, base);
    if (hasRunCorrectionOverrides(overrides)) {
      const reason = params.userMessage.trim().slice(0, 160);
      changes.runCorrections.push({
        runId: targetRun.id,
        runName: base.name,
        runDate:
          getRunLocalDateIso(targetRun.startDate, params.schedule.timezone, targetRun.startDateLocal) ||
          targetRun.startDate.slice(0, 10),
        reason,
        overrides,
        original: base,
        previousOverrides: existingCorr?.overrides,
        previousReason: existingCorr?.reason,
        isUpdate: Boolean(existingCorr),
        changeSummary: buildRunCorrectionChangeSummary(
          base,
          overrides,
          units,
          existingCorr?.overrides
        ),
      });
    }
  }

  const mentionsRunNote =
    changes.runCorrections.length === 0 &&
    /\b(?:attach|add|save|leave|put|log)\b.*\bnote\b.*\b(?:to|on|for)\b.*\b(?:run|workout|jog|session)\b|\bnote\s+(?:on|for|to)\s+(?:my|the|that|today'?s?|yesterday'?s?)\s+(?:run|workout|jog|session)\b/.test(
      lower
    );
  if (mentionsRunNote && params.runs.length > 0) {
    const explicitRunDate = params.userMessage.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1];
    const targetRun =
      (explicitRunDate
        ? params.runs.find(
            (r) =>
              (getRunLocalDateIso(r.startDate, params.schedule.timezone, r.startDateLocal) ||
                r.startDate.slice(0, 10)) === explicitRunDate
          )
        : undefined) ??
      params.runs.find((r) => lower.includes(r.name.toLowerCase())) ??
      params.runs[0];
    const targetDate =
      getRunLocalDateIso(targetRun.startDate, params.schedule.timezone, targetRun.startDateLocal) ||
      targetRun.startDate.slice(0, 10);
    const extracted =
      params.userMessage
        .match(/(?:that|saying|content|:)\s*(.+)$/i)?.[1]
        ?.trim()
        .replace(/^["'“”]+|["'“”]+$/g, '') || params.userMessage.trim();
    const content = extracted.slice(0, 280);
    const alreadyExists = params.runNotes.some(
      (n) => n.runId === targetRun.id && n.content.trim().toLowerCase() === content.toLowerCase()
    );
    if (content && !alreadyExists) {
      changes.runNotesAdded.push({
        runId: targetRun.id,
        runName: targetRun.name,
        runDate: targetDate,
        content,
      });
    }
  }

  const mentionsFatigueOrPain =
    /\b(tired|fatigu|heavy|sore|tight|ache|hurt|pain|calf|achilles|knee|shin|hamstring|sick|exhaust|dial back|easier|easy|rest)\b/.test(
      lower
    );
  const mentionsRemember =
    /\b(remember|note|memory|keep in mind|always|usually|every\s+(mon|tue|wed|thu|fri|sat|sun)|travel|prefer|hate|love)\b/.test(
      lower
    );

  const isoDateMatch = params.userMessage.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  const distanceMatch = params.userMessage.match(
    /\b(half\s+marathon|marathon|50k|15k|10k|5k|10\s*mi(?:le)?s?)\b/i
  );
  const goalTimeMatch = params.userMessage.match(
    /\b(?:goal(?:\s+time)?(?:\s+(?:is|to|of|:))?\s*|aim(?:ing)?\s+for\s+|target(?:ing)?\s+)(sub[-\s]?\d+(?::\d{2}){0,2}|\d{1,2}:\d{2}(?::\d{2})?)\b/i
  );

  const normalizeDistanceLabel = (raw: string): string => {
    const cleaned = raw.trim().toLowerCase().replace(/\s+/g, ' ');
    if (cleaned === 'half marathon') return 'Half Marathon';
    if (cleaned === 'marathon') return 'Marathon';
    if (cleaned === '5k') return '5K';
    if (cleaned === '10k') return '10K';
    if (cleaned === '15k') return '15K';
    if (cleaned === '50k') return '50K';
    if (/^10\s*mi/.test(cleaned)) return '10 Mi';
    return raw.trim();
  };

  if (isoDateMatch && isValidIsoDate(isoDateMatch[1]) && distanceMatch) {
    const date = isoDateMatch[1];
    const distance = normalizeDistanceLabel(distanceMatch[1]);
    const goalTime = goalTimeMatch ? goalTimeMatch[1].trim() : undefined;
    const existingOnDate = params.races.find((r) => r.date === date);
    if (existingOnDate) {
      changes.racesUpdated.push({
        id: existingOnDate.id,
        name: existingOnDate.name,
        date,
        distance,
        goalTime: goalTime || existingOnDate.goalTime,
        notes: existingOnDate.notes,
        previousName: existingOnDate.name,
        previousDate: existingOnDate.date,
        previousDistance: existingOnDate.distance,
        previousGoalTime: existingOnDate.goalTime,
        previousNotes: existingOnDate.notes,
        changeSummary: goalTime
          ? `Updated ${existingOnDate.name} goal time to ${goalTime}`
          : `Updated ${existingOnDate.name} (${distance})`,
      });
    } else {
      changes.racesAdded.push({
        tempId: crypto.randomUUID(),
        name: distance,
        date,
        distance,
        goalTime,
      });
    }
  } else if (goalTimeMatch && params.races.length > 0) {
    const upcoming = params.races.filter((r) => r.date >= params.todayIso);
    const targetRace =
      upcoming.find(
        (r) =>
          lower.includes(r.name.toLowerCase()) ||
          lower.includes(r.distance.toLowerCase())
      ) ?? (upcoming.length === 1 ? upcoming[0] : undefined);
    if (targetRace) {
      const nextGoal = goalTimeMatch[1].trim();
      changes.racesUpdated.push({
        id: targetRace.id,
        name: targetRace.name,
        date: targetRace.date,
        distance: targetRace.distance,
        goalTime: nextGoal,
        notes: targetRace.notes,
        previousName: targetRace.name,
        previousDate: targetRace.date,
        previousDistance: targetRace.distance,
        previousGoalTime: targetRace.goalTime,
        previousNotes: targetRace.notes,
        changeSummary: `Updated goal time to ${nextGoal}`,
      });
    }
  }

  if (mentionsFatigueOrPain && params.remainingWorkouts.length > 0) {
    const nextRun =
      params.remainingWorkouts.find(
        (w) => !['rest', 'recovery', 'strength', 'cross'].includes(w.workoutType)
      ) ?? params.remainingWorkouts[0];

    if (nextRun && nextRun.workoutType !== 'rest') {
      const reducedMinutes = Math.max(20, Math.round((nextRun.targetDurationMinutes * 0.7) / 5) * 5);
      const reducedKm = Math.round((reducedMinutes / 6.0) * 10) / 10;
      changes.workouts.push({
        date: nextRun.date,
        dayOfWeek: nextRun.dayOfWeek,
        previousTitle: nextRun.title,
        newTitle: 'Easy Recovery Shakeout',
        previousType: nextRun.workoutType,
        newType: 'recovery',
        previousDurationMinutes: nextRun.targetDurationMinutes,
        newDurationMinutes: reducedMinutes,
        changeSummary: `Dialed back ${nextRun.title} to a ${reducedMinutes}-min Recovery Shakeout`,
        patch: {
          title: 'Easy Recovery Shakeout',
          workoutType: 'recovery',
          targetDistanceKm: reducedKm,
          targetDurationMinutes: reducedMinutes,
          targetPaceDescription: units === 'mi' ? '9:15–9:45 /mi' : '5:45–6:05 /km',
          targetHrZone: 'Zone 1–2 (<142 bpm / RPE 3)',
          details: `Start with 5 min brisk walk + gentle mobility, then ${reducedMinutes} min easy conversational running on flat ground. Finish with 5 min walk + light stretching.`,
          strengthAddon: '',
          rationale: 'Proposed adjustment based on chat to manage fatigue.',
        },
        expectedPrevious: workoutToComparablePatch(nextRun),
      });
    }
  }

  if (
    changes.racesAdded.length === 0 &&
    changes.racesUpdated.length === 0 &&
    changes.runCorrections.length === 0 &&
    changes.runNotesAdded.length === 0 &&
    (mentionsRemember || /\b(calf|achilles|knee|shin|hamstring|injury|pain|travel)\b/.test(lower))
  ) {
    const category: CoachMemoryCategory = /\b(calf|achilles|knee|shin|hamstring|injury|pain|tight|sore)\b/.test(
      lower
    )
      ? 'injury'
      : /\b(travel|busy|work|schedule|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/.test(
            lower
          )
        ? 'schedule'
        : /\b(goal|race|marathon|5k|10k|half)\b/.test(lower)
          ? 'goal'
          : /\b(prefer|hate|love|like|treadmill|morning|evening)\b/.test(lower)
            ? 'preference'
            : 'general';

    const snippet = params.userMessage.trim().slice(0, 180);
    const alreadySimilar = params.memories.some(
      (m) => m.content.toLowerCase() === snippet.toLowerCase()
    );
    if (!alreadySimilar && snippet.length >= 8) {
      changes.notesAdded.push({
        category,
        content: `[${params.todayIso}] ${snippet}`,
      });
    }
  }

  const parts: string[] = [];
  if (changes.workouts.length > 0) {
    parts.push(
      `Preview coach response: I staged an adjustment for ${changes.workouts[0].date} (${changes.workouts[0].newDurationMinutes}-min Easy Recovery Shakeout) — apply it below if you'd like to update your plan.`
    );
  }
  if (changes.racesAdded.length > 0) {
    const added = changes.racesAdded[0];
    parts.push(
      `Preview coach response: I staged adding ${added.name} (${added.distance}) on ${added.date} to your Race Calendar.`
    );
  }
  if (changes.racesUpdated.length > 0) {
    const upd = changes.racesUpdated[0];
    parts.push(
      `Preview coach response: I staged an update to ${upd.name} (${upd.changeSummary}).`
    );
  }
  if (changes.runCorrections.length > 0) {
    const corr = changes.runCorrections[0];
    parts.push(
      `Preview coach response: I staged a correction for "${corr.runName}" (${corr.changeSummary}) while keeping the original synced Strava data intact — apply it below if it looks right.`
    );
  }
  if (changes.reviewAmendment) {
    parts.push(
      `Preview coach response: I staged amending your active review (${changes.reviewAmendment.weekStartDate}–${changes.reviewAmendment.weekEndDate}) with any new runs and updated coaching data — click Apply below to run the amendment.`
    );
  }
  if (changes.runNotesAdded.length > 0) {
    const attached = changes.runNotesAdded[0];
    parts.push(
      `Preview coach response: I attached a note to "${attached.runName}" (${attached.runDate}).`
    );
  }
  if (parts.length === 0) {
    parts.push(
      `Preview coach response: Configure ${getActiveAiProviderLabel().replace(/`/g, '')} in Settings for full live AI coaching conversations.`
    );
  }
  if (changes.notesAdded.length > 0) {
    parts.push('I also saved a note to Field Notes.');
  }

  return { reply: parts.join(' '), changes };
}

function applyAutoNotes(changes: ChatWorkspaceChanges): {
  memoriesAdded: CoachMemory[];
  memoriesUpdated: CoachMemory[];
} {
  const memoriesUpdated: CoachMemory[] = [];
  const nowIso = new Date().toISOString();
  for (const item of changes.notesUpdated) {
    const existing = getCoachMemoryById(item.id);
    if (!existing) continue;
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

  return { memoriesAdded, memoriesUpdated };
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

export async function runCoachChatTurn(options: {
  message: string;
  sessionId?: string;
  reportId?: string;
  allowDemoFallback?: boolean;
}): Promise<CoachChatTurnResult> {
  const trimmedMessage = options.message.trim();
  if (!trimmedMessage) {
    throw new Error('Message cannot be empty.');
  }

  let session = options.sessionId ? getCoachChatSessionById(options.sessionId) : null;
  const history = session ? listCoachChatMessages(session.id) : [];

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
      maybeTriggerAutoAmendmentForPreviousWeek({
        dataSource: cachedLive.source,
        rawRecentRuns: cachedLive.runs,
      });
    }
  } else {
    syncMatchedRunsToReports({ timezone: schedule.timezone });
  }
  const allReports = listWeeklyReports(8);
  const recentAssessments = listAssessments(8);
  const recentRoadmaps = listRoadmaps(8);
  const activeRoadmap = getActiveRoadmap();
  const reviewDayName = getReviewDayName(schedule.dayOfWeek);

  const activeReport =
    (options.reportId ? getWeeklyReportById(options.reportId) : null) ?? allReports[0] ?? null;
  const persistedRuns = listSyncedRuns({ applyCorrections: false });
  const liveRunsById = new Map<string, StravaRun>();
  for (const run of cachedLive?.runs ?? []) {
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

  const remainingWorkouts: PlannedWorkout[] = activeReport
    ? activeReport.analysis.plan.filter((w) => !isWorkoutCompleted(w) && w.date >= todayIso)
    : [];

  const userCreatedAt = new Date().toISOString();
  const allowFallback = options.allowDemoFallback !== false;

  let replyText = '';
  let changes: ChatWorkspaceChanges;
  let generatorMode: GeneratorMode;
  let modelUsed: string;

  const availability = checkWorkspaceCoachAvailability('coach_chat');
  if (!availability.available) {
    if (allowFallback) {
      const fallback = buildFallbackCoachReply({
        userMessage: trimmedMessage,
        todayIso,
        athlete,
        activeReport,
        remainingWorkouts,
        races,
        schedule,
        memories: existingMemories,
        runs: liveRuns,
        runCorrections,
        runNotes: existingRunNotes,
      });
      replyText = fallback.reply;
      changes = fallback.changes;
      generatorMode = 'demo_fallback';
      modelUsed = availability.previewModelLabel;
    } else {
      throw new Error(availability.unavailableError);
    }
  } else {
    const workspace = createChatWorkspace({
      todayIso,
      timezone: schedule.timezone,
      reviewDayOfWeek: schedule.dayOfWeek,
      athlete,
      activeReport,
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
        todayIso,
        nowLocalDateTime: formatTimestampLocalDateTime(userCreatedAt, schedule.timezone),
        timezone: schedule.timezone,
        athlete,
        report: activeReport,
        activeRoadmap,
        races,
        reviewDayName,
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
      });

      if (!outcome.available) {
        if (allowFallback) {
          const fallback = buildFallbackCoachReply({
            userMessage: trimmedMessage,
            todayIso,
            athlete,
            activeReport,
            remainingWorkouts,
            races,
            schedule,
            memories: existingMemories,
            runs: liveRuns,
            runCorrections,
            runNotes: existingRunNotes,
          });
          replyText = fallback.reply;
          changes = fallback.changes;
          generatorMode = 'demo_fallback';
          modelUsed = outcome.previewModelLabel;
        } else {
          throw new Error(outcome.unavailableError);
        }
      } else {
        replyText = outcome.response;
        changes = workspace.readChanges();
        generatorMode = outcome.generatorMode;
        modelUsed = outcome.modelUsed;
      }
    } finally {
      workspace.cleanup();
    }
  }

  if (!session) {
    session = createCoachChatSession(deriveSessionTitle(trimmedMessage));
  } else if (history.length === 0 && session.title === 'New Chat') {
    session =
      updateCoachChatSession(session.id, { title: deriveSessionTitle(trimmedMessage) }) ?? session;
  }

  // Auto-apply non-destructive Field Notes & Run Notes additions/updates; removals are staged below
  const { memoriesAdded, memoriesUpdated } = applyAutoNotes(changes);
  const { runNotesAdded, runNotesUpdated } = applyAutoRunNotes(changes, session.id);
  const vdotUpdated = changes.vdot
    ? (saveCurrentVdot(changes.vdot, { setBy: 'coach' }) ?? undefined)
    : undefined;

  // Stage plan edits, race edits, run corrections, and note removals as a pending proposal for user approval
  const hasProposal =
    changes.workouts.length > 0 ||
    changes.racesAdded.length > 0 ||
    changes.racesUpdated.length > 0 ||
    changes.racesRemoved.length > 0 ||
    changes.notesRemoved.length > 0 ||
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
        notesRemoved: changes.notesRemoved.length > 0 ? changes.notesRemoved : undefined,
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
    runNotesAdded.length > 0 ||
    runNotesUpdated.length > 0 ||
    vdotUpdated
      ? {
          memoriesAdded: memoriesAdded.length > 0 ? memoriesAdded : undefined,
          memoriesUpdated: memoriesUpdated.length > 0 ? memoriesUpdated : undefined,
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
    const latestReport = listWeeklyReports(1)[0] ?? null;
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
    const latestForSource = listWeeklyReports(1, amendReport.dataSource)[0] ?? null;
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
        existing.distance.trim() !== rem.distance.trim()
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
      if (!existing) {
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
      const nextDistKm = ['rest', 'strength', 'cross'].includes(nextType)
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
        details: normalizeWorkoutDetails(p),
        strengthAddon: nextStrengthAddon,
        rationale: p.rationale.trim(),
      };
      if (!isRunWorkoutType(nextType)) {
        delete nextWorkout.matchedRun;
        if (!isCompletableWorkout({ workoutType: nextType }) || nextWorkout.completionSource === 'synced_run') {
          delete nextWorkout.completionSource;
          nextWorkout.completed = false;
        }
      }
      if (nextType === 'strength' || !nextStrengthAddon) {
        delete nextWorkout.strengthCompleted;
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

      return nextWorkout;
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
      notes: upd.notes?.trim() || undefined,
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
    for (const note of memoriesRemoved) deleteCoachMemory(note.id);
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
    let roadmapUpdated: CoachChatActions['roadmapUpdated'];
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
        roadmapUpdated = {
          id: updatedRoadmap.id,
          title: updatedRoadmap.title,
          startDate: updatedRoadmap.startDate,
          endDate: updatedRoadmap.endDate,
          changeSummary: proposal.roadmap.changeSummary,
        };
      }
    }

    const nextActions: CoachChatActions = {
      ...existingMsg.actions,
      planUpdated:
        appliedWorkoutSummaries.length > 0 || Boolean(reviewAmended)
          ? true
          : existingMsg.actions?.planUpdated,
      updatedWorkouts:
        appliedWorkoutSummaries.length > 0 ? appliedWorkoutSummaries : undefined,
      racesAdded: racesAdded.length > 0 ? racesAdded : undefined,
      racesUpdated: racesUpdated.length > 0 ? racesUpdated : undefined,
      racesRemoved: racesRemoved.length > 0 ? racesRemoved : undefined,
      memoriesRemoved:
        memoriesRemoved.length > 0 ? memoriesRemoved : existingMsg.actions?.memoriesRemoved,
      runNotesRemoved:
        runNotesRemoved.length > 0 ? runNotesRemoved : existingMsg.actions?.runNotesRemoved,
      runCorrectionsApplied:
        runCorrectionsApplied.length > 0 ? runCorrectionsApplied : undefined,
      runCorrectionsRemoved:
        runCorrectionsRemoved.length > 0 ? runCorrectionsRemoved : undefined,
      reviewAmended,
      roadmapUpdated,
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
      const syncedReports = liveSync
        ? syncMatchedRunsToReports({ dataSource: liveSync.source, runs: liveSync.runs })
        : [];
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
    ? maybeTriggerAutoAmendmentForPreviousWeek({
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
