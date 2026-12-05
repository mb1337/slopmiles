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
  RaceUpdateSummary,
  StravaRun,
  WeeklyReportRecord,
  WorkoutAdjustmentSummary,
  WorkoutType,
} from '../../shared/types.js';
import { normalizeStrengthAddon } from '../../shared/workoutUtils.js';
import {
  appendCoachChatMessage,
  deleteCoachMemory,
  getAgyChatModel,
  getAgyCliPath,
  getAiProvider,
  getAthleteProfile,
  getCoachMemoryById,
  getEffectiveGeminiKey,
  getGeminiChatModel,
  getLiveRunsCache,
  getRaceById,
  getScheduleConfig,
  getWeeklyReportById,
  listCoachChatMessages,
  listCoachMemories,
  listRaces,
  listWeeklyReports,
  saveCoachMemory,
  saveRace,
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

interface RawRaceAddition {
  name: string;
  date: string;
  distance: string;
  goalTime: string;
  notes: string;
}

interface RawRaceUpdate {
  id: string;
  changeSummary: string;
  name: string;
  date: string;
  distance: string;
  goalTime: string;
  notes: string;
}

interface RawCoachChatOutput {
  reply: string;
  workoutUpdates: RawWorkoutUpdate[];
  memoriesToAdd: Array<{
    category: CoachMemoryCategory;
    content: string;
  }>;
  memoryIdsToRemove: string[];
  racesToAdd: RawRaceAddition[];
  racesToUpdate: RawRaceUpdate[];
}

const coachChatGeminiSchema = {
  type: Type.OBJECT,
  properties: {
    reply: {
      type: Type.STRING,
      description:
        'Warm, grounded, evidence-based conversational response from the running coach addressing the athlete directly and clearly summarizing any workout adjustments, race calendar additions/edits, or saved memories.',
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
          warmup: {
            type: Type.STRING,
            description:
              'Warm-up instructions in clean Markdown (use `- ` bullets and **bold** for multi-step drills).',
          },
          mainSet: {
            type: Type.STRING,
            description:
              'Main workout instructions in clean Markdown (use `- ` bullets or numbered steps and **bold** for blocks, intervals, or exercises).',
          },
          cooldown: {
            type: Type.STRING,
            description:
              'Cool-down instructions in clean Markdown (use `- ` bullets for multi-step routines).',
          },
          strengthAddon: {
            type: Type.STRING,
            description:
              'Optional strength routine paired with a run day using only available equipment, formatted in clean Markdown with a short bold header line followed by a `- ` bullet list (one exercise per line), or empty string "" if none (never write "None" or "N/A").',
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
    racesToAdd: {
      type: Type.ARRAY,
      description:
        'New races to add to the Race Calendar when the athlete provides a concrete date and distance (leave empty if no new races should be added).',
      items: {
        type: Type.OBJECT,
        properties: {
          name: {
            type: Type.STRING,
            description: 'Race name (e.g., "Lakefront Half Marathon"), or the distance if unnamed.',
          },
          date: {
            type: Type.STRING,
            description: 'Exact race date in YYYY-MM-DD format.',
          },
          distance: {
            type: Type.STRING,
            description: 'Race distance label (e.g., "5K", "10K", "10 Mi", "Half Marathon", "Marathon", "50K", or custom).',
          },
          goalTime: {
            type: Type.STRING,
            description: 'Optional goal finish time (e.g., "1:40:00", "sub-20"), or empty string "" if none specified.',
          },
          notes: {
            type: Type.STRING,
            description: 'Optional race notes (e.g., A-race/B-race priority, course profile, pacing or fueling notes), or empty string "" if none.',
          },
        },
        required: ['name', 'date', 'distance', 'goalTime', 'notes'],
      },
    },
    racesToUpdate: {
      type: Type.ARRAY,
      description:
        'Edits to existing races on the Race Calendar, referenced by exact id. Include all fields, preserving any unchanged values from the existing race. Leave empty if no existing races need changes.',
      items: {
        type: Type.OBJECT,
        properties: {
          id: {
            type: Type.STRING,
            description: 'Exact id of the existing race from the Race Calendar list.',
          },
          changeSummary: {
            type: Type.STRING,
            description:
              'Concise 1-line summary of what changed (e.g., "Set goal time to 1:38:00 and noted hilly back half").',
          },
          name: {
            type: Type.STRING,
            description: 'Full race name (copy existing name if unchanged).',
          },
          date: {
            type: Type.STRING,
            description: 'Full race date in YYYY-MM-DD format (copy existing date if unchanged).',
          },
          distance: {
            type: Type.STRING,
            description: 'Full race distance label (copy existing distance if unchanged).',
          },
          goalTime: {
            type: Type.STRING,
            description: 'Full updated goal time (copy existing goal time if unchanged, or empty string "" if none/cleared).',
          },
          notes: {
            type: Type.STRING,
            description: 'Full updated race notes (preserve/merge existing notes unless replacing or clearing; empty string "" if none/cleared).',
          },
        },
        required: ['id', 'changeSummary', 'name', 'date', 'distance', 'goalTime', 'notes'],
      },
    },
  },
  required: [
    'reply',
    'workoutUpdates',
    'memoriesToAdd',
    'memoryIdsToRemove',
    'racesToAdd',
    'racesToUpdate',
  ],
};

const coachChatJsonSchema: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    reply: {
      type: 'string',
      description:
        'Warm, grounded, evidence-based conversational response from the running coach addressing the athlete directly and clearly summarizing any workout adjustments, race calendar additions/edits, or saved memories.',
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
          warmup: {
            type: 'string',
            description:
              'Warm-up instructions in clean Markdown (use `- ` bullets and **bold** for multi-step drills).',
          },
          mainSet: {
            type: 'string',
            description:
              'Main workout instructions in clean Markdown (use `- ` bullets or numbered steps and **bold** for blocks, intervals, or exercises).',
          },
          cooldown: {
            type: 'string',
            description:
              'Cool-down instructions in clean Markdown (use `- ` bullets for multi-step routines).',
          },
          strengthAddon: {
            type: 'string',
            description:
              'Optional strength routine in clean Markdown with a short bold header line followed by a `- ` bullet list (one exercise per line), or empty string "" if none.',
          },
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
    racesToAdd: {
      type: 'array',
      description:
        'New races to add to the Race Calendar when the athlete shares a race with a concrete date and distance.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          date: { type: 'string' },
          distance: { type: 'string' },
          goalTime: { type: 'string' },
          notes: { type: 'string' },
        },
        required: ['name', 'date', 'distance', 'goalTime', 'notes'],
      },
    },
    racesToUpdate: {
      type: 'array',
      description:
        'Edits to existing races on the Race Calendar referenced by exact id. Always include all fields and preserve unchanged values.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          changeSummary: { type: 'string' },
          name: { type: 'string' },
          date: { type: 'string' },
          distance: { type: 'string' },
          goalTime: { type: 'string' },
          notes: { type: 'string' },
        },
        required: ['id', 'changeSummary', 'name', 'date', 'distance', 'goalTime', 'notes'],
      },
    },
  },
  required: [
    'reply',
    'workoutUpdates',
    'memoriesToAdd',
    'memoryIdsToRemove',
    'racesToAdd',
    'racesToUpdate',
  ],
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

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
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

export function applyCoachRaceActions(input: {
  racesToAdd?: RawRaceAddition[];
  racesToUpdate?: RawRaceUpdate[];
}): {
  racesAdded: RaceEvent[];
  racesUpdated: RaceUpdateSummary[];
} {
  const racesUpdated: RaceUpdateSummary[] = [];
  const racesAdded: RaceEvent[] = [];

  // 1. Apply edits to existing races (deduplicate by id; last patch wins)
  if (Array.isArray(input.racesToUpdate) && input.racesToUpdate.length > 0) {
    const updatesById = new Map<string, RawRaceUpdate>();
    for (const u of input.racesToUpdate) {
      if (u && typeof u.id === 'string' && u.id.trim()) {
        updatesById.set(u.id.trim(), u);
      }
    }

    for (const [id, patch] of updatesById.entries()) {
      const existing = getRaceById(id);
      if (!existing) continue;

      const rawDate = typeof patch.date === 'string' ? patch.date.trim() : '';
      const nextDate = isValidIsoDate(rawDate) ? rawDate : existing.date;
      const rawDistance = typeof patch.distance === 'string' ? patch.distance.trim() : '';
      const nextDistance = rawDistance || existing.distance;
      const rawName = typeof patch.name === 'string' ? patch.name.trim() : '';
      const nextName = rawName || (nextDistance !== existing.distance ? nextDistance : existing.name);
      const nextGoalTime =
        typeof patch.goalTime === 'string'
          ? patch.goalTime.trim() || undefined
          : existing.goalTime;
      const nextNotes =
        typeof patch.notes === 'string' ? patch.notes.trim() || undefined : existing.notes;

      const changed =
        nextName !== existing.name ||
        nextDate !== existing.date ||
        nextDistance !== existing.distance ||
        nextGoalTime !== existing.goalTime ||
        nextNotes !== existing.notes;

      if (!changed) continue;

      const updated: RaceEvent = {
        ...existing,
        name: nextName,
        date: nextDate,
        distance: nextDistance,
        goalTime: nextGoalTime,
        notes: nextNotes,
      };
      saveRace(updated);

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
        changeSummary:
          (typeof patch.changeSummary === 'string' && patch.changeSummary.trim()) ||
          buildRaceChangeSummary(existing, updated),
      });
    }
  }

  // 2. Apply new race additions (validating date + distance and avoiding exact duplicates)
  if (Array.isArray(input.racesToAdd) && input.racesToAdd.length > 0) {
    const raceKey = (r: {
      date: string;
      name: string;
      distance: string;
      goalTime?: string;
      notes?: string;
    }) =>
      [
        r.date,
        r.name.trim().toLowerCase(),
        r.distance.trim().toLowerCase(),
        (r.goalTime ?? '').trim().toLowerCase(),
        (r.notes ?? '').trim().toLowerCase(),
      ].join('|');

    const existingKeys = new Set(listRaces().map(raceKey));
    const nowIso = new Date().toISOString();

    for (const item of input.racesToAdd) {
      if (!item) continue;
      const date = typeof item.date === 'string' ? item.date.trim() : '';
      const distance = typeof item.distance === 'string' ? item.distance.trim() : '';
      if (!isValidIsoDate(date) || !distance) continue;

      const name = (typeof item.name === 'string' && item.name.trim()) || distance;
      const goalTime =
        typeof item.goalTime === 'string' ? item.goalTime.trim() || undefined : undefined;
      const notes = typeof item.notes === 'string' ? item.notes.trim() || undefined : undefined;

      const key = raceKey({ date, name, distance, goalTime, notes });
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);

      const race: RaceEvent = {
        id: crypto.randomUUID(),
        name,
        date,
        distance,
        goalTime,
        notes,
        createdAt: nowIso,
      };
      saveRace(race);
      racesAdded.push(race);
    }
  }

  return { racesAdded, racesUpdated };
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
  const recentPastRaces = races
    .filter((r) => r.date < todayIso)
    .slice(-10)
    .reverse();

  const formatRaceLine = (r: RaceEvent, isPast: boolean) => {
    const diffDays = Math.round(
      (new Date(`${r.date}T12:00:00Z`).getTime() -
        new Date(`${todayIso}T12:00:00Z`).getTime()) /
        86400_000
    );
    const timing = isPast
      ? `${Math.abs(diffDays)}d ago · PAST`
      : diffDays === 0
        ? 'TODAY'
        : `in ${diffDays}d`;
    return `- [id="${r.id}" | ${r.date} — ${timing}] ${r.name} (${r.distance}) | Goal: ${r.goalTime || '(none)'} | Notes: ${r.notes || '(none)'}`;
  };

  const racesSections: string[] = [];
  if (upcomingRaces.length > 0) {
    racesSections.push(upcomingRaces.map((r) => formatRaceLine(r, false)).join('\n'));
  } else {
    racesSections.push('No upcoming races scheduled.');
  }
  if (recentPastRaces.length > 0) {
    racesSections.push(
      `Recent Past Races (also editable by id):\n${recentPastRaces
        .map((r) => formatRaceLine(r, true))
        .join('\n')}`
    );
  }
  const racesText = racesSections.join('\n\n');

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
                  m.actions.racesAdded?.length
                    ? `[Added race: ${m.actions.racesAdded.map((r) => `${r.name} (${r.distance}) on ${r.date}${r.goalTime ? `, goal ${r.goalTime}` : ''}`).join('; ')}]`
                    : '',
                  m.actions.racesUpdated?.length
                    ? `[Updated race: ${m.actions.racesUpdated.map((r) => `${r.name} (${r.distance}) on ${r.date}: ${r.changeSummary}`).join('; ')}]`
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

## Race Calendar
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
1. **Conversational Reply (\`reply\`)**: Respond directly, warmly, and concisely like a real human running coach. Reference actual paces, workouts, races, or memories when relevant. Express paces/distances in the athlete's preferred units (${units}).
2. **Adjusting Remaining Workouts (\`workoutUpdates\`)**:
   - Adjust remaining workouts when the athlete asks to change, move, swap, shorten, skip, or adapt a session, OR when they report fatigue, soreness/injury, illness, travel, or a busy schedule that makes adapting the remaining week the smart coaching call.
   - You may ONLY include dates from the **Remaining Workouts This Week** list above. Never modify past or completed workouts.
   - Only include days that actually change (do NOT emit unchanged days). If you swap two days (e.g., moving a tempo or long run to another remaining day), include BOTH affected dates so the week stays balanced and avoids back-to-back hard days.
   - Fill out every field cleanly for each updated workout (using ONLY equipment in \`${athlete.strengthEquipment || 'bodyweight'}\` for any strength work, using clean Markdown with \`- \` bullet lists and \`**bold**\` emphasis in \`warmup\`, \`mainSet\`, \`cooldown\`, and \`strengthAddon\` whenever there are multiple steps or exercises, and using \`targetDistanceKm: 0\` / \`targetDurationMinutes: 0\` for full rest).
   - If no remaining workouts exist (or none need changing), return \`workoutUpdates: []\`.
3. **Managing Races on the Calendar (\`racesToAdd\` & \`racesToUpdate\`)**:
   - **Add a race (\`racesToAdd\`)** when the athlete tells you about a specific race with a concrete date and distance that is not already on the **Race Calendar** above (e.g., signing up for a race, picking a tune-up race, or asking you to put a race on the calendar). Populate \`name\` (or the distance if unnamed), exact \`date\` (\`YYYY-MM-DD\`), \`distance\`, \`goalTime\` (if discussed/agreed upon, otherwise \`""\`), and helpful \`notes\` (e.g., A-race/B-race priority, course details, pacing/fueling strategy, or \`""\` if none).
   - If the athlete mentions wanting to race sometime without a concrete date (e.g. "maybe a spring half marathon"), do NOT fabricate a date — ask them for the date (or note the general interest in Coach's Notebook if helpful).
   - **Edit an existing race (\`racesToUpdate\`)** using its exact \`id\` from the **Race Calendar** above whenever the conversation changes its date, name, distance, \`goalTime\`, or \`notes\` (for example: setting/adjusting a goal time after discussing fitness, recording course/fueling/priority notes, fixing a date, or clearing a goal time/note if requested).
   - When emitting an entry in \`racesToUpdate\`, ALWAYS include ALL fields (\`id\`, \`changeSummary\`, \`name\`, \`date\`, \`distance\`, \`goalTime\`, \`notes\`) and **preserve any unchanged fields** from the existing Race Calendar entry. When adding new notes to a race that already has notes, merge/preserve useful existing notes rather than overwriting them unless the athlete asks to replace or clear them.
   - If a newly added or edited race falls on one of the **Remaining Workouts This Week** dates, you may also update that day's workout in \`workoutUpdates\` (e.g., \`workoutType: "race"\`) and adapt surrounding sessions accordingly.
   - Avoid duplicating race calendar facts into \`memoriesToAdd\` when they belong cleanly on the Race Calendar entry itself.
   - If no races need to be added or edited, return \`racesToAdd: []\` and \`racesToUpdate: []\`.
4. **Jotting Down Memories (\`memoriesToAdd\` & \`memoryIdsToRemove\`)**:
   - Save a concise, self-contained coaching note to \`memoriesToAdd\` when the athlete shares durable or multi-day relevant context worth remembering in future conversations and future weekly plans — such as injuries/niggles (with date context like "${todayIso}"), recurring schedule constraints, upcoming travel, or training preferences.
   - Do NOT save trivial chit-chat or duplicate an existing memory verbatim.
   - If the athlete's update clearly resolves or supersedes an existing memory (e.g., "my calf is completely healed now" or their recurring busy day changed), include that old memory's \`id\` in \`memoryIdsToRemove\` (and optionally add an updated memory).
   - If no memory needs to be added or removed, return \`memoriesToAdd: []\` and \`memoryIdsToRemove: []\`.
5. **Transparency**: In your \`reply\`, briefly mention any workout changes, race calendar additions/edits, and/or notebook notes you made so the athlete knows exactly what was updated.`;
}

function buildFallbackCoachReply(params: {
  userMessage: string;
  todayIso: string;
  athlete: AthleteProfile;
  remainingWorkouts: PlannedWorkout[];
  races: RaceEvent[];
  memories: CoachMemory[];
}): RawCoachChatOutput {
  const lower = params.userMessage.toLowerCase();
  const units = params.athlete.units;
  const workoutUpdates: RawWorkoutUpdate[] = [];
  const memoriesToAdd: Array<{ category: CoachMemoryCategory; content: string }> = [];
  const racesToAdd: RawRaceAddition[] = [];
  const racesToUpdate: RawRaceUpdate[] = [];

  const mentionsFatigueOrPain =
    /\b(tired|fatigu|heavy|sore|tight|ache|hurt|pain|calf|achilles|knee|shin|hamstring|sick|exhaust|dial back|easier|easy|rest)\b/.test(
      lower
    );
  const mentionsRemember =
    /\b(remember|note|memory|keep in mind|always|usually|every\s+(mon|tue|wed|thu|fri|sat|sun)|travel|prefer|hate|love)\b/.test(
      lower
    );

  // Basic offline preview support for adding or updating a race when explicit details are provided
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
    const goalTime = goalTimeMatch ? goalTimeMatch[1].trim() : '';
    const existingOnDate = params.races.find((r) => r.date === date);
    if (existingOnDate) {
      racesToUpdate.push({
        id: existingOnDate.id,
        changeSummary: goalTime
          ? `Updated ${existingOnDate.name} goal time to ${goalTime}`
          : `Updated ${existingOnDate.name} (${distance})`,
        name: existingOnDate.name,
        date,
        distance,
        goalTime: goalTime || existingOnDate.goalTime || '',
        notes: existingOnDate.notes || '',
      });
    } else {
      racesToAdd.push({
        name: distance,
        date,
        distance,
        goalTime,
        notes: '',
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
      racesToUpdate.push({
        id: targetRace.id,
        changeSummary: `Updated goal time to ${nextGoal}`,
        name: targetRace.name,
        date: targetRace.date,
        distance: targetRace.distance,
        goalTime: nextGoal,
        notes: targetRace.notes || '',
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

  if (
    racesToAdd.length === 0 &&
    racesToUpdate.length === 0 &&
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
  }
  if (racesToAdd.length > 0) {
    const added = racesToAdd[0];
    parts.push(
      `Preview coach response: I added ${added.name} (${added.distance}) on ${added.date}${added.goalTime ? ` with a goal time of ${added.goalTime}` : ''} to your Race Calendar.`
    );
  }
  if (racesToUpdate.length > 0) {
    const upd = racesToUpdate[0];
    parts.push(
      `Preview coach response: I updated ${upd.name} on your Race Calendar (${upd.changeSummary}).`
    );
  }
  if (parts.length === 0) {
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
    racesToAdd,
    racesToUpdate,
  };
}

export interface CoachChatTurnResult {
  userMessage: CoachChatMessage;
  assistantMessage: CoachChatMessage;
  updatedReport: WeeklyReportRecord | null;
  memories: CoachMemory[];
  races: RaceEvent[];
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
    const agyModel = getAgyChatModel();

    if (!isAgyCliInstalled(agyCliPath)) {
      if (allowFallback) {
        rawOutput = buildFallbackCoachReply({
          userMessage: trimmedMessage,
          todayIso,
          athlete,
          remainingWorkouts,
          races,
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
    const model = getGeminiChatModel();

    if (!key) {
      if (allowFallback) {
        rawOutput = buildFallbackCoachReply({
          userMessage: trimmedMessage,
          todayIso,
          athlete,
          remainingWorkouts,
          races,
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

  // Apply race calendar additions and edits
  const { racesAdded, racesUpdated } = applyCoachRaceActions({
    racesToAdd: rawOutput.racesToAdd,
    racesToUpdate: rawOutput.racesToUpdate,
  });

  const actions: CoachChatActions | undefined =
    updatedWorkoutSummaries.length > 0 ||
    memoriesAdded.length > 0 ||
    memoriesRemoved.length > 0 ||
    racesAdded.length > 0 ||
    racesUpdated.length > 0
      ? {
          planUpdated: updatedWorkoutSummaries.length > 0,
          updatedWorkouts: updatedWorkoutSummaries.length > 0 ? updatedWorkoutSummaries : undefined,
          memoriesAdded: memoriesAdded.length > 0 ? memoriesAdded : undefined,
          memoriesRemoved: memoriesRemoved.length > 0 ? memoriesRemoved : undefined,
          racesAdded: racesAdded.length > 0 ? racesAdded : undefined,
          racesUpdated: racesUpdated.length > 0 ? racesUpdated : undefined,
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
    races: listRaces(),
  };
}
