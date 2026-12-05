import crypto from 'node:crypto';
import type {
  AthleteProfile,
  CoachChatActions,
  CoachChatMessage,
  CoachChatProposal,
  CoachChatSession,
  CoachMemory,
  CoachMemoryCategory,
  GeneratorMode,
  PlannedWorkout,
  ProposedRaceAddition,
  ProposedRaceRemoval,
  ProposedWorkoutChange,
  RaceEvent,
  RaceUpdateSummary,
  WeeklyReportRecord,
  WorkoutAdjustmentSummary,
  WorkoutType,
} from '../../shared/types.js';
import { normalizeStrengthAddon } from '../../shared/workoutUtils.js';
import {
  appendCoachChatMessage,
  createCoachChatSession,
  deleteCoachMemory,
  deleteRace,
  getAthleteProfile,
  getCoachChatMessageById,
  getCoachChatSessionById,
  getCoachMemoryById,
  getLiveRunsCache,
  getRaceById,
  getScheduleConfig,
  getWeeklyReportById,
  listCoachChatMessages,
  listCoachChatSessions,
  listCoachMemories,
  listRaces,
  listWeeklyReports,
  saveCoachMemory,
  saveRace,
  saveWeeklyReport,
  updateCoachChatMessageActions,
  updateCoachChatSession,
} from '../db.js';
import { runWorkspaceCoachPrompt } from './aiProvider.js';
import {
  type ChatWorkspaceChanges,
  createChatWorkspace,
  isValidIsoDate,
  VALID_MEMORY_CATEGORIES,
  VALID_WORKOUT_TYPES,
} from './coachWorkspace.js';
import { getLocalDateIso } from './weeklyCoach.js';

function deriveSessionTitle(firstMessage: string): string {
  const cleaned = firstMessage.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New Chat';
  return cleaned.length > 52 ? `${cleaned.slice(0, 49).trimEnd()}...` : cleaned;
}

function buildCoachChatPrompt(params: {
  todayIso: string;
  athlete: AthleteProfile;
  report: WeeklyReportRecord | null;
  races: RaceEvent[];
  memoriesCount: number;
  runsCount: number;
  history: CoachChatMessage[];
  userMessage: string;
}): string {
  const { todayIso, athlete, report, races, memoriesCount, runsCount, history, userMessage } = params;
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
        const state = w.completed ? 'DONE' : w.date < todayIso ? 'PAST' : 'EDITABLE';
        return `- [${w.date} ${w.dayOfWeek.slice(0, 3)} · ${state}] ${w.title} (${w.workoutType}, ${w.targetDurationMinutes}m)`;
      })
      .join('\n');
    planSnapshot = `Plan ${report.planStartDate}..${report.planEndDate} | Readiness ${report.analysis.readinessScore} (${report.analysis.loadStatus}) | Focus: ${report.analysis.nextWeekFocus}\n${days}`;
  }

  const historyText = history.length
    ? history
        .map((m) => {
          const speaker = m.role === 'user' ? athlete.name || 'Athlete' : 'Coach';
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
          }
          return `${speaker} (${m.createdAt.slice(0, 16)}): ${m.content}${tags.length ? ` ${tags.join(' ')}` : ''}`;
        })
        .join('\n')
    : '';

  const sections: string[] = [
    `You are the athlete's running coach in SlopMiles. Today is ${todayIso}. Read \`INSTRUCTIONS.md\` in this workspace before using tools or editing files.`,
    `## Athlete Config\n${profileLines.join('\n')}`,
    `## Current Snapshot\n- ${nextRaceLine}\n- Field Notes in \`notes.json\`: ${memoriesCount}\n- Runs available via \`node tools/runs.mjs\`: ${runsCount}\n\n${planSnapshot}`,
  ];

  if (historyText) {
    sections.push(`## Session History\n${historyText}`);
  }

  sections.push(`## Athlete Message\n${userMessage}`);
  sections.push(
    `## Action Rules
- Use \`node tools/runs.mjs\` or \`node tools/reports.mjs\`, or read \`notes.json\`, \`races.json\`, \`plan/workouts/<date>.md\`, only when needed to answer accurately.
- Edit \`notes.json\` for durable Field Notes (saved automatically).
- Edit \`plan/schedule.json\`, \`plan/workouts/<date>.md\`, or \`races.json\` only when proposing plan or race changes (staged for the athlete to Apply or Discard). Never edit \`readOnly: true\` days.
- If you edited any file, run \`node tools/validate.mjs\` before replying.
- Respond directly in plain text matching the athlete's Coaching Style & Philosophy and preferred units (${units}), briefly summarizing any proposed changes or saved notes.`
  );

  return sections.join('\n\n');
}

function buildFallbackCoachReply(params: {
  userMessage: string;
  todayIso: string;
  athlete: AthleteProfile;
  remainingWorkouts: PlannedWorkout[];
  races: RaceEvent[];
  memories: CoachMemory[];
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
    noteIdsRemoved: [],
  };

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
          warmup: '5 min brisk walk + gentle mobility',
          mainSet: `${reducedMinutes} min easy conversational running on flat ground.`,
          cooldown: '5 min walk + light stretching',
          strengthAddon: '',
          rationale: 'Proposed adjustment based on chat to manage fatigue.',
        },
      });
    }
  }

  if (
    changes.racesAdded.length === 0 &&
    changes.racesUpdated.length === 0 &&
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
  if (parts.length === 0) {
    parts.push(
      `Preview coach response: Configure Antigravity CLI (agy) in Settings for full live AI coaching conversations.`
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
  memoriesRemoved: Array<{ id: string; content: string }>;
} {
  const memoriesRemoved: Array<{ id: string; content: string }> = [];
  for (const id of changes.noteIdsRemoved) {
    const existing = getCoachMemoryById(id);
    if (existing && deleteCoachMemory(existing.id)) {
      memoriesRemoved.push({ id: existing.id, content: existing.content });
    }
  }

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

  return { memoriesAdded, memoriesUpdated, memoriesRemoved };
}

export interface CoachChatTurnResult {
  session: CoachChatSession;
  sessions: CoachChatSession[];
  userMessage: CoachChatMessage;
  assistantMessage: CoachChatMessage;
  updatedReport: WeeklyReportRecord | null;
  memories: CoachMemory[];
  races: RaceEvent[];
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
  const allReports = listWeeklyReports(8);

  const activeReport =
    (options.reportId ? getWeeklyReportById(options.reportId) : null) ?? allReports[0] ?? null;
  const liveRuns = getLiveRunsCache()?.runs ?? activeReport?.runsSnapshot ?? [];

  const remainingWorkouts: PlannedWorkout[] = activeReport
    ? activeReport.analysis.plan.filter((w) => !w.completed && w.date >= todayIso)
    : [];

  const userCreatedAt = new Date().toISOString();

  const workspace = createChatWorkspace({
    todayIso,
    athlete,
    activeReport,
    allReports,
    liveRuns,
    races,
    memories: existingMemories,
  });

  let replyText = '';
  let changes: ChatWorkspaceChanges;
  let generatorMode: GeneratorMode;
  let modelUsed: string;

  try {
    const totalContextRuns = new Set([
      ...liveRuns.map((r) => r.id),
      ...allReports.flatMap((rep) => (rep.runsSnapshot ?? []).map((r) => r.id)),
    ]).size;

    const prompt = buildCoachChatPrompt({
      todayIso,
      athlete,
      report: activeReport,
      races,
      memoriesCount: existingMemories.length,
      runsCount: totalContextRuns,
      history,
      userMessage: trimmedMessage,
    });

    const allowFallback = options.allowDemoFallback !== false;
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
          remainingWorkouts,
          races,
          memories: existingMemories,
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

  // Auto-apply Field Notes changes immediately
  const { memoriesAdded, memoriesUpdated, memoriesRemoved } = applyAutoNotes(changes);

  // Stage plan & race changes as a pending proposal for user approval
  const hasProposal =
    changes.workouts.length > 0 ||
    changes.racesAdded.length > 0 ||
    changes.racesUpdated.length > 0 ||
    changes.racesRemoved.length > 0;

  const proposal: CoachChatProposal | undefined = hasProposal
    ? {
        status: 'pending',
        reportId: activeReport?.id,
        workouts: changes.workouts.length > 0 ? changes.workouts : undefined,
        racesAdded: changes.racesAdded.length > 0 ? changes.racesAdded : undefined,
        racesUpdated: changes.racesUpdated.length > 0 ? changes.racesUpdated : undefined,
        racesRemoved: changes.racesRemoved.length > 0 ? changes.racesRemoved : undefined,
      }
    : undefined;

  const actions: CoachChatActions | undefined =
    proposal ||
    memoriesAdded.length > 0 ||
    memoriesUpdated.length > 0 ||
    memoriesRemoved.length > 0
      ? {
          memoriesAdded: memoriesAdded.length > 0 ? memoriesAdded : undefined,
          memoriesUpdated: memoriesUpdated.length > 0 ? memoriesUpdated : undefined,
          memoriesRemoved: memoriesRemoved.length > 0 ? memoriesRemoved : undefined,
          proposal,
        }
      : undefined;

  if (!session) {
    session = createCoachChatSession(deriveSessionTitle(trimmedMessage));
  } else if (history.length === 0 && session.title === 'New Chat') {
    session =
      updateCoachChatSession(session.id, { title: deriveSessionTitle(trimmedMessage) }) ?? session;
  }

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

  return {
    session: updatedSession,
    sessions: listCoachChatSessions(),
    userMessage,
    assistantMessage,
    updatedReport: null, // plan changes are staged until user clicks Apply
    memories: listCoachMemories(),
    races: listRaces(),
  };
}

export function applyCoachChatProposal(messageId: string): {
  message: CoachChatMessage;
  updatedReport: WeeklyReportRecord | null;
  races: RaceEvent[];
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

  const schedule = getScheduleConfig();
  const todayIso = getLocalDateIso(new Date(), schedule.timezone);

  // 1. Apply workout updates onto current report (still guarding completed/past workouts)
  let updatedReport: WeeklyReportRecord | null = null;
  const appliedWorkoutSummaries: WorkoutAdjustmentSummary[] = [];

  if (proposal.workouts && proposal.workouts.length > 0) {
    const targetReport =
      (proposal.reportId ? getWeeklyReportById(proposal.reportId) : null) ??
      listWeeklyReports(1)[0] ??
      null;

    if (targetReport) {
      const patchesByDate = new Map<string, ProposedWorkoutChange>(
        proposal.workouts.map((w) => [w.date, w])
      );

      const nextPlan: PlannedWorkout[] = targetReport.analysis.plan.map((existing) => {
        const change = patchesByDate.get(existing.date);
        if (!change || existing.completed || existing.date < todayIso) {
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

        const nextWorkout: PlannedWorkout = {
          ...existing,
          title: p.title.trim() || existing.title,
          workoutType: nextType,
          targetDistanceKm: nextDistKm,
          targetDurationMinutes: nextDuration,
          targetPaceDescription: p.targetPaceDescription.trim(),
          targetHrZone: p.targetHrZone.trim(),
          warmup: p.warmup.trim(),
          mainSet: p.mainSet.trim(),
          cooldown: p.cooldown.trim(),
          strengthAddon: normalizeStrengthAddon(p.strengthAddon),
          rationale: p.rationale.trim(),
        };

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

        updatedReport = {
          ...targetReport,
          analysis: {
            ...targetReport.analysis,
            plan: nextPlan,
            nextWeekTargetMinutes: sumRunMin,
            nextWeekTargetDistanceKm: sumDistKm,
          },
        };
        saveWeeklyReport(updatedReport);
      }
    }
  }

  // 2. Apply race removals
  const racesRemoved: ProposedRaceRemoval[] = [];
  if (proposal.racesRemoved?.length) {
    for (const rem of proposal.racesRemoved) {
      if (deleteRace(rem.id)) {
        racesRemoved.push(rem);
      }
    }
  }

  // 3. Apply race updates
  const racesUpdated: RaceUpdateSummary[] = [];
  if (proposal.racesUpdated?.length) {
    for (const upd of proposal.racesUpdated) {
      const existing = getRaceById(upd.id);
      if (!existing) continue;
      const next: RaceEvent = {
        ...existing,
        name: upd.name.trim() || existing.name,
        date: isValidIsoDate(upd.date) ? upd.date : existing.date,
        distance: upd.distance.trim() || existing.distance,
        goalTime: upd.goalTime?.trim() || undefined,
        notes: upd.notes?.trim() || undefined,
      };
      saveRace(next);
      racesUpdated.push(upd);
    }
  }

  // 4. Apply race additions
  const racesAdded: RaceEvent[] = [];
  if (proposal.racesAdded?.length) {
    const raceKey = (r: { date: string; name: string; distance: string }) =>
      [r.date, r.name.trim().toLowerCase(), r.distance.trim().toLowerCase()].join('|');
    const existingKeys = new Set(listRaces().map(raceKey));
    const nowIso = new Date().toISOString();

    for (const item of proposal.racesAdded) {
      if (!isValidIsoDate(item.date) || !item.distance.trim()) continue;
      const name = item.name.trim() || item.distance.trim();
      const key = raceKey({ date: item.date, name, distance: item.distance });
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);

      const created: RaceEvent = {
        id: crypto.randomUUID(),
        name,
        date: item.date,
        distance: item.distance.trim(),
        goalTime: item.goalTime?.trim() || undefined,
        notes: item.notes?.trim() || undefined,
        createdAt: nowIso,
      };
      saveRace(created);
      racesAdded.push(created);
    }
  }

  const nextActions: CoachChatActions = {
    ...existingMsg.actions,
    planUpdated: appliedWorkoutSummaries.length > 0 ? true : existingMsg.actions?.planUpdated,
    updatedWorkouts:
      appliedWorkoutSummaries.length > 0 ? appliedWorkoutSummaries : undefined,
    racesAdded: racesAdded.length > 0 ? racesAdded : undefined,
    racesUpdated: racesUpdated.length > 0 ? racesUpdated : undefined,
    racesRemoved: racesRemoved.length > 0 ? racesRemoved : undefined,
    proposal: {
      ...proposal,
      status: 'applied',
      decidedAt: new Date().toISOString(),
    },
  };

  const updatedMsg = updateCoachChatMessageActions(existingMsg.id, nextActions) ?? {
    ...existingMsg,
    actions: nextActions,
  };

  return {
    message: updatedMsg,
    updatedReport,
    races: listRaces(),
  };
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
