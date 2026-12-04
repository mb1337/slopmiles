import { GoogleGenAI, Type } from '@google/genai';
import crypto from 'node:crypto';
import type {
  AthleteProfile,
  CoachChatActions,
  CoachChatMessage,
  CoachMemory,
  CoachMemoryCategory,
  PlannedWorkout,
  RaceEvent,
  StravaRun,
  WeeklyReportRecord,
  WorkoutAdjustmentSummary,
  WorkoutType,
} from '../../shared/types.js';
import { normalizeStrengthAddon } from '../../shared/workoutUtils.js';
import {
  appendCoachChatMessage,
  deleteCoachMemory,
  getAgyCliPath,
  getAgyModel,
  getAiProvider,
  getAthleteProfile,
  getCoachMemoryById,
  getEffectiveGeminiKey,
  getGeminiModel,
  getLiveRunsCache,
  getScheduleConfig,
  getWeeklyReportById,
  listCoachChatMessages,
  listCoachMemories,
  listRaces,
  listWeeklyReports,
  saveCoachMemory,
  saveWeeklyReport,
} from '../db.js';
import {
  getModelDisplayLabel,
  isAgyCliInstalled,
  runAgyStructuredPrompt,
} from './agyCli.js';
import { getLocalDateIso } from './gemini.js';

const VALID_WORKOUT_TYPES: WorkoutType[] = [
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

const VALID_MEMORY_CATEGORIES: CoachMemoryCategory[] = [
  'injury',
  'schedule',
  'preference',
  'goal',
  'general',
];

interface RawWorkoutUpdate {
  date: string;
  changeSummary: string;
  title: string;
  workoutType: WorkoutType;
  targetDistanceKm: number;
  targetDurationMinutes: number;
  targetPaceDescription: string;
  targetHrZone: string;
  warmup: string;
  mainSet: string;
  cooldown: string;
  strengthAddon: string;
  rationale: string;
}

interface RawCoachChatOutput {
  reply: string;
  workoutUpdates: RawWorkoutUpdate[];
  memoriesToAdd: Array<{
    category: CoachMemoryCategory;
    content: string;
  }>;
  memoryIdsToRemove: string[];
}

const coachChatGeminiSchema = {
  type: Type.OBJECT,
  properties: {
    reply: {
      type: Type.STRING,
      description:
        'Warm, grounded, evidence-based conversational response from the running coach addressing the athlete directly and clearly summarizing any workout adjustments or saved memories.',
    },
    workoutUpdates: {
      type: Type.ARRAY,
      description:
        'List of remaining uncompleted workouts to modify (only include dates that actually change; leave empty if no plan changes are needed).',
      items: {
        type: Type.OBJECT,
        properties: {
          date: {
            type: Type.STRING,
            description: 'Exact YYYY-MM-DD date from the Remaining Workouts list.',
          },
          changeSummary: {
            type: Type.STRING,
            description:
              'Concise 1-line summary of what changed and why (e.g., "Swapped Tempo for 30 min Easy due to heavy legs").',
          },
          title: { type: Type.STRING },
          workoutType: {
            type: Type.STRING,
            enum: VALID_WORKOUT_TYPES,
          },
          targetDistanceKm: {
            type: Type.NUMBER,
            description: 'Estimated distance in km (0 for rest, strength, or cross).',
          },
          targetDurationMinutes: {
            type: Type.INTEGER,
            description: 'Session duration in minutes (0 for full rest).',
          },
          targetPaceDescription: { type: Type.STRING },
          targetHrZone: { type: Type.STRING },
          warmup: { type: Type.STRING },
          mainSet: { type: Type.STRING },
          cooldown: { type: Type.STRING },
          strengthAddon: {
            type: Type.STRING,
            description:
              'Optional strength routine paired with a run day using only available equipment, or empty string "" if none (never write "None" or "N/A").',
          },
          rationale: { type: Type.STRING },
        },
        required: [
          'date',
          'changeSummary',
          'title',
          'workoutType',
          'targetDistanceKm',
          'targetDurationMinutes',
          'targetPaceDescription',
          'targetHrZone',
          'warmup',
          'mainSet',
          'cooldown',
          'strengthAddon',
          'rationale',
        ],
      },
    },
    memoriesToAdd: {
      type: Type.ARRAY,
      description:
        'Durable coaching notes worth remembering for future conversations and future weekly training plans (leave empty if nothing durable was shared).',
      items: {
        type: Type.OBJECT,
        properties: {
          category: {
            type: Type.STRING,
            enum: VALID_MEMORY_CATEGORIES,
          },
          content: {
            type: Type.STRING,
            description: 'Concise, self-contained 1-2 sentence coaching note.',
          },
        },
        required: ['category', 'content'],
      },
    },
    memoryIdsToRemove: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        'IDs of existing saved memories that are now resolved, outdated, or replaced by a new memory. Leave empty unless clearly superseded.',
    },
  },
  required: ['reply', 'workoutUpdates', 'memoriesToAdd', 'memoryIdsToRemove'],
};

const coachChatJsonSchema: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    reply: {
      type: 'string',
      description:
        'Warm, grounded, evidence-based conversational response from the running coach addressing the athlete directly and clearly summarizing any workout adjustments or saved memories.',
    },
    workoutUpdates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          date: { type: 'string' },
          changeSummary: { type: 'string' },
          title: { type: 'string' },
          workoutType: { type: 'string', enum: VALID_WORKOUT_TYPES },
          targetDistanceKm: { type: 'number' },
          targetDurationMinutes: { type: 'integer' },
          targetPaceDescription: { type: 'string' },
          targetHrZone: { type: 'string' },
          warmup: { type: 'string' },
          mainSet: { type: 'string' },
          cooldown: { type: 'string' },
          strengthAddon: { type: 'string' },
          rationale: { type: 'string' },
        },
        required: [
          'date',
          'changeSummary',
          'title',
          'workoutType',
          'targetDistanceKm',
          'targetDurationMinutes',
          'targetPaceDescription',
          'targetHrZone',
          'warmup',
          'mainSet',
          'cooldown',
          'strengthAddon',
          'rationale',
        ],
      },
    },
    memoriesToAdd: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          category: { type: 'string', enum: VALID_MEMORY_CATEGORIES },
          content: { type: 'string' },
        },
        required: ['category', 'content'],
      },
    },
    memoryIdsToRemove: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: ['reply', 'workoutUpdates', 'memoriesToAdd', 'memoryIdsToRemove'],
};

function formatPace(speedMps: number, units: 'mi' | 'km'): string {
  if (!speedMps || speedMps <= 0) return 'N/A';
  const secPerUnit = units === 'mi' ? 1609.344 / speedMps : 1000 / speedMps;
  const min = Math.floor(secPerUnit / 60);
  const sec = Math.round(secPerUnit % 60);
  if (sec === 60) return `${min + 1}:00/${units}`;
  return `${min}:${String(sec).padStart(2, '0')}/${units}`;
}

function formatWorkoutLine(w: PlannedWorkout, units: 'mi' | 'km'): string {
  const distStr =
    w.targetDistanceKm > 0
      ? units === 'mi'
        ? `~${(w.targetDistanceKm / 1.609344).toFixed(1)} mi`
        : `~${w.targetDistanceKm.toFixed(1)} km`
      : '0';
  const status = w.completed ? 'COMPLETED' : 'PENDING';
  return `- [${w.date} · ${w.dayOfWeek} · ${status}] "${w.title}" (type=${w.workoutType}, ${w.targetDurationMinutes} min, ${distStr}, pace="${w.targetPaceDescription}", zone="${w.targetHrZone}") | Warmup: ${w.warmup} | Main: ${w.mainSet} | Cooldown: ${w.cooldown}${w.strengthAddon ? ` | Strength: ${w.strengthAddon}` : ''}`;
}

function buildCoachChatPrompt(params: {
  todayIso: string;
  athlete: AthleteProfile;
  report: WeeklyReportRecord | null;
  remainingWorkouts: PlannedWorkout[];
  lockedWorkouts: PlannedWorkout[];
  recentRuns: StravaRun[];
  races: RaceEvent[];
  memories: CoachMemory[];
  history: CoachChatMessage[];
  userMessage: string;
}): string {
  const {
    todayIso,
    athlete,
    report,
    remainingWorkouts,
    lockedWorkouts,
    recentRuns,
    races,
    memories,
    history,
    userMessage,
  } = params;

  const units = athlete.units;
  const unitLabel = units === 'mi' ? 'miles (mi) and min/mi' : 'kilometers (km) and min/km';

  const upcomingRaces = races.filter((r) => r.date >= todayIso);
  const racesText = upcomingRaces.length
    ? upcomingRaces
        .map((r) => {
          const diffDays = Math.round(
            (new Date(`${r.date}T12:00:00Z`).getTime() -
              new Date(`${todayIso}T12:00:00Z`).getTime()) /
              86400_000
          );
          return `- [${r.date} — in ${diffDays}d] ${r.name} (${r.distance})${r.goalTime ? ` | Goal: ${r.goalTime}` : ''}${r.notes ? ` | Notes: ${r.notes}` : ''}`;
        })
        .join('\n')
    : 'None scheduled.';

  const memoriesText = memories.length
    ? memories
        .map(
          (m) =>
            `- [id="${m.id}" | ${m.category.toUpperCase()} | saved ${m.updatedAt.slice(0, 10)}] ${m.content}`
        )
        .join('\n')
    : 'No saved memories yet.';

  const recentRunsText = recentRuns.length
    ? recentRuns
        .slice(0, 7)
        .map((r) => {
          const min = Math.round(r.movingTimeSeconds / 60);
          const dist =
            units === 'mi'
              ? `${(r.distanceMeters / 1609.344).toFixed(2)} mi`
              : `${(r.distanceMeters / 1000).toFixed(2)} km`;
          const hr = r.averageHeartrate ? ` · Avg HR ${Math.round(r.averageHeartrate)} bpm` : '';
          return `- [${r.startDate.slice(0, 10)}] "${r.name}" — ${min} min (${dist}) @ ${formatPace(r.averageSpeedMps, units)}${hr}${r.description ? ` | Note: "${r.description}"` : ''}`;
        })
        .join('\n')
    : 'No recent runs synced.';

  const lockedText = lockedWorkouts.length
    ? lockedWorkouts.map((w) => formatWorkoutLine(w, units)).join('\n')
    : 'None.';

  const remainingText = remainingWorkouts.length
    ? remainingWorkouts.map((w) => formatWorkoutLine(w, units)).join('\n')
    : 'None (either no active weekly plan exists yet, or all scheduled days in the current plan are already completed or in the past).';

  const historyText = history.length
    ? history
        .map((m) => {
          const speaker = m.role === 'user' ? athlete.name || 'Athlete' : 'Coach';
          const actionTag =
            m.role === 'assistant' && m.actions
              ? [
                  m.actions.updatedWorkouts?.length
                    ? `[Adjusted: ${m.actions.updatedWorkouts.map((u) => `${u.dayOfWeek} (${u.date}) -> ${u.newTitle}`).join('; ')}]`
                    : '',
                  m.actions.memoriesAdded?.length
                    ? `[Saved memory: ${m.actions.memoriesAdded.map((mem) => mem.content).join('; ')}]`
                    : '',
                ]
                  .filter(Boolean)
                  .join(' ')
              : '';
          return `${speaker} (${m.createdAt.slice(0, 16)}): ${m.content}${actionTag ? ` ${actionTag}` : ''}`;
        })
        .join('\n')
    : 'No prior messages in this chat.';

  const reportSummary = report
    ? `Active plan covers ${report.planStartDate} to ${report.planEndDate}. Headline: "${report.analysis.headline}" | Readiness: ${report.analysis.readinessScore}/100 (${report.analysis.loadStatus}) | Focus: ${report.analysis.nextWeekFocus}`
    : 'No active weekly plan yet.';

  return `You are an elite, empathetic, evidence-based personal running coach chatting 1-on-1 with your athlete inside SlopMiles.
Today's local date is **${todayIso}**.

## Athlete Profile
- Name: ${athlete.name}
- General Goal: ${athlete.goalEvent || 'General aerobic development & durability'}
- Preferred Units: ${unitLabel}
- Coaching Philosophy: ${athlete.coachingPhilosophy || 'Evidence-based polarized aerobic development with sustainable progression.'}
- Injuries / Constraints: ${athlete.injuriesOrConstraints || 'None listed'}
- Strength Equipment Available: ${athlete.strengthEquipment || 'Bodyweight only'} (Target ${athlete.strengthDaysPerWeek} strength sessions/wk)
- Strength Focus: ${athlete.strengthNotes || 'Runner durability and single-leg stability'}

## Upcoming Races
${racesText}

## Coach's Notebook (Currently Saved Memories)
${memoriesText}

## Recent Strava Runs
${recentRunsText}

## Current Weekly Plan Context
${reportSummary}

### Past or Completed Workouts (READ-ONLY — DO NOT MODIFY)
${lockedText}

### Remaining Workouts This Week (ADJUSTABLE — dates >= ${todayIso} and not completed)
${remainingText}

## Recent Conversation History
${historyText}

## Athlete's New Message
${userMessage}

## Coach Capabilities & Rules
1. **Conversational Reply (\`reply\`)**: Respond directly, warmly, and concisely like a real human running coach. Reference actual paces, workouts, or memories when relevant. Express paces/distances in the athlete's preferred units (${units}).
2. **Adjusting Remaining Workouts (\`workoutUpdates\`)**:
   - Adjust remaining workouts when the athlete asks to change, move, swap, shorten, skip, or adapt a session, OR when they report fatigue, soreness/injury, illness, travel, or a busy schedule that makes adapting the remaining week the smart coaching call.
   - You may ONLY include dates from the **Remaining Workouts This Week** list above. Never modify past or completed workouts.
   - Only include days that actually change (do NOT emit unchanged days). If you swap two days (e.g., moving a tempo or long run to another remaining day), include BOTH affected dates so the week stays balanced and avoids back-to-back hard days.
   - Fill out every field cleanly for each updated workout (using ONLY equipment in \`${athlete.strengthEquipment || 'bodyweight'}\` for any strength work, and \`targetDistanceKm: 0\` / \`targetDurationMinutes: 0\` for full rest).
   - If no remaining workouts exist (or none need changing), return \`workoutUpdates: []\`.
3. **Jotting Down Memories (\`memoriesToAdd\` & \`memoryIdsToRemove\`)**:
   - Save a concise, self-contained coaching note to \`memoriesToAdd\` when the athlete shares durable or multi-day relevant context worth remembering in future conversations and future weekly plans — such as injuries/niggles (with date context like "${todayIso}"), recurring schedule constraints, upcoming travel, training preferences, or race/goal updates.
   - Do NOT save trivial chit-chat or duplicate an existing memory verbatim.
   - If the athlete's update clearly resolves or supersedes an existing memory (e.g., "my calf is completely healed now" or their recurring busy day changed), include that old memory's \`id\` in \`memoryIdsToRemove\` (and optionally add an updated memory).
   - If no memory needs to be added or removed, return \`memoriesToAdd: []\` and \`memoryIdsToRemove: []\`.
4. **Transparency**: In your \`reply\`, briefly mention any workout changes you made and/or any note you jotted down in your notebook so the athlete knows what happened.`;
}

function buildFallbackCoachReply(params: {
  userMessage: string;
  todayIso: string;
  athlete: AthleteProfile;
  remainingWorkouts: PlannedWorkout[];
  memories: CoachMemory[];
}): RawCoachChatOutput {
  const lower = params.userMessage.toLowerCase();
  const units = params.athlete.units;
  const workoutUpdates: RawWorkoutUpdate[] = [];
  const memoriesToAdd: Array<{ category: CoachMemoryCategory; content: string }> = [];

  const mentionsFatigueOrPain =
    /\b(tired|fatigu|heavy|sore|tight|ache|hurt|pain|calf|achilles|knee|shin|hamstring|sick|exhaust|dial back|easier|easy|rest)\b/.test(
      lower
    );
  const mentionsRemember =
    /\b(remember|note|memory|keep in mind|always|usually|every\s+(mon|tue|wed|thu|fri|sat|sun)|travel|prefer|hate|love)\b/.test(
      lower
    );

  if (mentionsFatigueOrPain && params.remainingWorkouts.length > 0) {
    const nextRun =
      params.remainingWorkouts.find(
        (w) => !['rest', 'recovery', 'strength', 'cross'].includes(w.workoutType)
      ) ?? params.remainingWorkouts[0];

    if (nextRun && nextRun.workoutType !== 'rest') {
      const reducedMinutes = Math.max(20, Math.round((nextRun.targetDurationMinutes * 0.7) / 5) * 5);
      const reducedKm = Math.round((reducedMinutes / 6.0) * 10) / 10;
      workoutUpdates.push({
        date: nextRun.date,
        changeSummary: `Dialed back ${nextRun.title} to a ${reducedMinutes}-min Recovery Shakeout to protect recovery`,
        title: 'Easy Recovery Shakeout',
        workoutType: 'recovery',
        targetDistanceKm: reducedKm,
        targetDurationMinutes: reducedMinutes,
        targetPaceDescription: units === 'mi' ? '9:15–9:45 /mi' : '5:45–6:05 /km',
        targetHrZone: 'Zone 1–2 (<142 bpm / RPE 3)',
        warmup: '5 min brisk walk + gentle mobility',
        mainSet: `${reducedMinutes} min strictly conversational easy running on flat ground. Cut it short if discomfort builds.`,
        cooldown: '5 min walk + light stretching',
        strengthAddon: '',
        rationale:
          'Adjusted based on our chat to absorb fatigue and protect tissue durability while keeping light aerobic blood flow.',
      });
    }
  }

  if (mentionsRemember || /\b(calf|achilles|knee|shin|hamstring|injury|pain|travel)\b/.test(lower)) {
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
      memoriesToAdd.push({
        category,
        content: `[${params.todayIso}] ${snippet}`,
      });
    }
  }

  const parts: string[] = [];
  if (workoutUpdates.length > 0) {
    parts.push(
      `Preview coach response: I hear you — I dialed back ${workoutUpdates[0].date} to a ${workoutUpdates[0].targetDurationMinutes}-minute Easy Recovery Shakeout so you can absorb load safely.`
    );
  } else {
    parts.push(
      `Preview coach response: Got it! Connect Antigravity CLI or add a Gemini API key in Settings for full live AI coaching conversations.`
    );
  }

  if (memoriesToAdd.length > 0) {
    parts.push(`I also jotted that down in my coach notebook so I keep it in mind going forward.`);
  }

  return {
    reply: parts.join(' '),
    workoutUpdates,
    memoriesToAdd,
    memoryIdsToRemove: [],
  };
}

export interface CoachChatTurnResult {
  userMessage: CoachChatMessage;
  assistantMessage: CoachChatMessage;
  updatedReport: WeeklyReportRecord | null;
  memories: CoachMemory[];
}

export async function runCoachChatTurn(options: {
  message: string;
  reportId?: string;
  allowDemoFallback?: boolean;
}): Promise<CoachChatTurnResult> {
  const trimmedMessage = options.message.trim();
  if (!trimmedMessage) {
    throw new Error('Message cannot be empty.');
  }

  const schedule = getScheduleConfig();
  const todayIso = getLocalDateIso(new Date(), schedule.timezone);
  const athlete = getAthleteProfile();
  const races = listRaces();
  const existingMemories = listCoachMemories();
  const history = listCoachChatMessages(20);

  const activeReport =
    (options.reportId ? getWeeklyReportById(options.reportId) : null) ??
    listWeeklyReports(1)[0] ??
    null;

  const liveRuns = getLiveRunsCache()?.runs ?? activeReport?.runsSnapshot ?? [];

  const remainingWorkouts: PlannedWorkout[] = [];
  const lockedWorkouts: PlannedWorkout[] = [];
  if (activeReport) {
    for (const w of activeReport.analysis.plan) {
      if (!w.completed && w.date >= todayIso) {
        remainingWorkouts.push(w);
      } else {
        lockedWorkouts.push(w);
      }
    }
  }

  const userCreatedAt = new Date().toISOString();

  const prompt = buildCoachChatPrompt({
    todayIso,
    athlete,
    report: activeReport,
    remainingWorkouts,
    lockedWorkouts,
    recentRuns: liveRuns,
    races,
    memories: existingMemories,
    history,
    userMessage: trimmedMessage,
  });

  let rawOutput: RawCoachChatOutput;
  let generatorMode: 'antigravity_cli' | 'gemini' | 'demo_fallback';
  let modelUsed: string;

  const provider = getAiProvider();
  const allowFallback = options.allowDemoFallback !== false;

  if (provider === 'antigravity_cli') {
    const agyCliPath = getAgyCliPath();
    const agyModel = getAgyModel();

    if (!isAgyCliInstalled(agyCliPath)) {
      if (allowFallback) {
        rawOutput = buildFallbackCoachReply({
          userMessage: trimmedMessage,
          todayIso,
          athlete,
          remainingWorkouts,
          memories: existingMemories,
        });
        generatorMode = 'demo_fallback';
        modelUsed = 'local-preview (agy CLI not found)';
      } else {
        throw new Error(
          `Antigravity CLI not found at "${agyCliPath}". Install agy or update its path in Settings.`
        );
      }
    } else {
      const { data } = await runAgyStructuredPrompt<RawCoachChatOutput>({
        prompt,
        jsonSchema: coachChatJsonSchema,
        model: agyModel,
        agyCliPath,
        schemaFilename: 'coach-chat.schema.json',
        logLabel: 'coach chat turn',
      });
      rawOutput = data;
      generatorMode = 'antigravity_cli';
      modelUsed = getModelDisplayLabel(agyModel);
    }
  } else {
    const { key } = getEffectiveGeminiKey();
    const model = getGeminiModel();

    if (!key) {
      if (allowFallback) {
        rawOutput = buildFallbackCoachReply({
          userMessage: trimmedMessage,
          todayIso,
          athlete,
          remainingWorkouts,
          memories: existingMemories,
        });
        generatorMode = 'demo_fallback';
        modelUsed = 'local-preview (no GEMINI_API_KEY)';
      } else {
        throw new Error(
          'GEMINI_API_KEY is not configured. Switch to Antigravity CLI or add a Gemini API key in Settings.'
        );
      }
    } else {
      const ai = new GoogleGenAI({ apiKey: key });
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          temperature: 0.45,
          responseMimeType: 'application/json',
          responseSchema: coachChatGeminiSchema,
        },
      });
      if (!response.text) {
        throw new Error('Gemini returned an empty response.');
      }
      rawOutput = JSON.parse(response.text) as RawCoachChatOutput;
      generatorMode = 'gemini';
      modelUsed = model;
    }
  }

  // Apply valid workout updates ONLY to remaining uncompleted workouts
  const remainingDateSet = new Set(remainingWorkouts.map((w) => w.date));
  const updatedWorkoutSummaries: WorkoutAdjustmentSummary[] = [];
  let updatedReport: WeeklyReportRecord | null = null;

  if (
    activeReport &&
    Array.isArray(rawOutput.workoutUpdates) &&
    rawOutput.workoutUpdates.length > 0
  ) {
    const updatesByDate = new Map<string, RawWorkoutUpdate>();
    for (const u of rawOutput.workoutUpdates) {
      if (u && typeof u.date === 'string' && remainingDateSet.has(u.date)) {
        updatesByDate.set(u.date, u);
      }
    }

    if (updatesByDate.size > 0) {
      const nextPlan: PlannedWorkout[] = activeReport.analysis.plan.map((existing) => {
        const patch = updatesByDate.get(existing.date);
        if (!patch || existing.completed || existing.date < todayIso) {
          return existing;
        }

        const nextType: WorkoutType = VALID_WORKOUT_TYPES.includes(patch.workoutType)
          ? patch.workoutType
          : existing.workoutType;
        const nextDuration =
          nextType === 'rest'
            ? 0
            : Math.max(0, Math.round(Number(patch.targetDurationMinutes) || 0));
        const nextDistKm = ['rest', 'strength', 'cross'].includes(nextType)
          ? 0
          : Math.max(0, Math.round((Number(patch.targetDistanceKm) || 0) * 10) / 10);

        const nextWorkout: PlannedWorkout = {
          ...existing,
          title: (patch.title || existing.title).trim(),
          workoutType: nextType,
          targetDistanceKm: nextDistKm,
          targetDurationMinutes: nextDuration,
          targetPaceDescription: (patch.targetPaceDescription || existing.targetPaceDescription).trim(),
          targetHrZone: (patch.targetHrZone || existing.targetHrZone).trim(),
          warmup: (patch.warmup ?? existing.warmup).trim(),
          mainSet: (patch.mainSet ?? existing.mainSet).trim(),
          cooldown: (patch.cooldown ?? existing.cooldown).trim(),
          strengthAddon: normalizeStrengthAddon(patch.strengthAddon),
          rationale: (patch.rationale || existing.rationale).trim(),
        };

        updatedWorkoutSummaries.push({
          date: existing.date,
          dayOfWeek: existing.dayOfWeek,
          previousTitle: existing.title,
          newTitle: nextWorkout.title,
          previousType: existing.workoutType,
          newType: nextWorkout.workoutType,
          previousDurationMinutes: existing.targetDurationMinutes,
          newDurationMinutes: nextWorkout.targetDurationMinutes,
          changeSummary:
            patch.changeSummary?.trim() ||
            `Updated ${existing.title} to ${nextWorkout.title} (${nextWorkout.targetDurationMinutes} min)`,
        });

        return nextWorkout;
      });

      if (updatedWorkoutSummaries.length > 0) {
        const sumRunMin = nextPlan
          .filter((p) => !['rest', 'cross', 'strength'].includes(p.workoutType))
          .reduce((acc, p) => acc + (p.targetDurationMinutes || 0), 0);
        const sumDistKm =
          Math.round(nextPlan.reduce((acc, p) => acc + (p.targetDistanceKm || 0), 0) * 10) / 10;

        updatedReport = {
          ...activeReport,
          analysis: {
            ...activeReport.analysis,
            plan: nextPlan,
            nextWeekTargetMinutes: sumRunMin,
            nextWeekTargetDistanceKm: sumDistKm,
          },
        };
        saveWeeklyReport(updatedReport);
      }
    }
  }

  // Apply memory removals
  const memoriesRemoved: Array<{ id: string; content: string }> = [];
  if (Array.isArray(rawOutput.memoryIdsToRemove)) {
    for (const id of rawOutput.memoryIdsToRemove) {
      if (typeof id !== 'string' || !id.trim()) continue;
      const existing = getCoachMemoryById(id.trim());
      if (existing && deleteCoachMemory(existing.id)) {
        memoriesRemoved.push({ id: existing.id, content: existing.content });
      }
    }
  }

  // Apply memory additions (with basic deduplication)
  const memoriesAdded: CoachMemory[] = [];
  if (Array.isArray(rawOutput.memoriesToAdd)) {
    const currentAfterRemoval = listCoachMemories();
    const existingNormalized = new Set(
      currentAfterRemoval.map((m) => m.content.trim().toLowerCase())
    );
    const nowIso = new Date().toISOString();

    for (const item of rawOutput.memoriesToAdd) {
      const content = typeof item?.content === 'string' ? item.content.trim() : '';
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
  }

  const actions: CoachChatActions | undefined =
    updatedWorkoutSummaries.length > 0 || memoriesAdded.length > 0 || memoriesRemoved.length > 0
      ? {
          planUpdated: updatedWorkoutSummaries.length > 0,
          updatedWorkouts: updatedWorkoutSummaries.length > 0 ? updatedWorkoutSummaries : undefined,
          memoriesAdded: memoriesAdded.length > 0 ? memoriesAdded : undefined,
          memoriesRemoved: memoriesRemoved.length > 0 ? memoriesRemoved : undefined,
        }
      : undefined;

  const userMessage: CoachChatMessage = appendCoachChatMessage({
    id: crypto.randomUUID(),
    role: 'user',
    content: trimmedMessage,
    createdAt: userCreatedAt,
    reportId: (updatedReport ?? activeReport)?.id,
  });

  const assistantMessage: CoachChatMessage = appendCoachChatMessage({
    id: crypto.randomUUID(),
    role: 'assistant',
    content: (rawOutput.reply || 'Got it — let me know how else I can help with your training!').trim(),
    createdAt: new Date().toISOString(),
    modelUsed,
    generatorMode,
    reportId: (updatedReport ?? activeReport)?.id,
    actions,
  });

  return {
    userMessage,
    assistantMessage,
    updatedReport,
    memories: listCoachMemories(),
  };
}
