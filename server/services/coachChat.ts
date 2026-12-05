import crypto from 'node:crypto';
import type {
  AthleteProfile,
  CoachChatActions,
  CoachChatMessage,
  CoachChatSession,
  CoachMemory,
  CoachMemoryCategory,
  GeneratorMode,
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
  createCoachChatSession,
  deleteCoachMemory,
  getAthleteProfile,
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
  updateCoachChatSession,
} from '../db.js';
import { runStructuredCoachPrompt } from './aiProvider.js';
import { getLocalDateIso } from './weeklyCoach.js';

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

const coachChatJsonSchema: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    reply: {
      type: 'string',
      description:
        'Direct reply matching the athlete\'s Coaching Style & Philosophy, noting any workout, race, or notebook updates made.',
    },
    workoutUpdates: {
      type: 'array',
      description: 'Only remaining uncompleted workouts that change; empty if none.',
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
          warmup: { type: 'string', description: 'Concise Markdown.' },
          mainSet: { type: 'string', description: 'Concise Markdown.' },
          cooldown: { type: 'string', description: 'Concise Markdown.' },
          strengthAddon: {
            type: 'string',
            description: 'Markdown strength routine (bold header + bullets) or "" if none.',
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
      description: 'New races with a concrete YYYY-MM-DD date and distance.',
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
        'Edits to existing races by exact id; include all fields and preserve unchanged values.',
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

function formatLockedWorkoutLine(w: PlannedWorkout): string {
  const status = w.completed ? 'COMPLETED' : 'PAST';
  return `- [${w.date} · ${w.dayOfWeek} · ${status}] "${w.title}" (${w.workoutType}, ${w.targetDurationMinutes}m)`;
}

function formatRemainingWorkoutLine(w: PlannedWorkout, units: 'mi' | 'km'): string {
  const distStr =
    w.targetDistanceKm > 0
      ? units === 'mi'
        ? `~${(w.targetDistanceKm / 1.609344).toFixed(1)} mi`
        : `~${w.targetDistanceKm.toFixed(1)} km`
      : '0';
  return `- [${w.date} · ${w.dayOfWeek}] "${w.title}" (${w.workoutType}, ${w.targetDurationMinutes}m, ${distStr}, pace="${w.targetPaceDescription}", zone="${w.targetHrZone}") | Warmup: ${w.warmup} | Main: ${w.mainSet} | Cooldown: ${w.cooldown}${w.strengthAddon ? ` | Strength: ${w.strengthAddon}` : ''}`;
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
    return `- [id="${r.id}" | ${r.date} (${timing})] ${r.name} (${r.distance}) | Goal: ${r.goalTime || '(none)'} | Notes: ${r.notes || '(none)'}`;
  };

  const racesSections: string[] = [];
  if (upcomingRaces.length > 0) {
    racesSections.push(upcomingRaces.map((r) => formatRaceLine(r, false)).join('\n'));
  }
  if (recentPastRaces.length > 0) {
    racesSections.push(
      `Past Races (editable by id):\n${recentPastRaces
        .map((r) => formatRaceLine(r, true))
        .join('\n')}`
    );
  }
  const racesText = racesSections.length > 0 ? racesSections.join('\n\n') : 'None.';

  const memoriesText = memories.length
    ? memories
        .map(
          (m) =>
            `- [id="${m.id}" | ${m.category} | ${m.updatedAt.slice(0, 10)}] ${m.content}`
        )
        .join('\n')
    : 'None.';

  const recentRunsText = recentRuns.length
    ? recentRuns
        .slice(0, 7)
        .map((r) => {
          const min = Math.round(r.movingTimeSeconds / 60);
          const dist =
            units === 'mi'
              ? `${(r.distanceMeters / 1609.344).toFixed(2)} mi`
              : `${(r.distanceMeters / 1000).toFixed(2)} km`;
          const hr = r.averageHeartrate ? ` · HR ${Math.round(r.averageHeartrate)}` : '';
          return `- [${r.startDate.slice(0, 10)}] "${r.name}" ${min}m (${dist}) @ ${formatPace(r.averageSpeedMps, units)}${hr}${r.description ? ` | "${r.description}"` : ''}`;
        })
        .join('\n')
    : 'None.';

  const lockedText = lockedWorkouts.length
    ? lockedWorkouts.map(formatLockedWorkoutLine).join('\n')
    : 'None.';

  const remainingText = remainingWorkouts.length
    ? remainingWorkouts.map((w) => formatRemainingWorkoutLine(w, units)).join('\n')
    : 'None.';

  const historyText = history.length
    ? history
        .map((m) => {
          const speaker = m.role === 'user' ? athlete.name || 'Athlete' : 'Coach';
          const actionTag =
            m.role === 'assistant' && m.actions
              ? [
                  m.actions.updatedWorkouts?.length
                    ? `[Adjusted: ${m.actions.updatedWorkouts.map((u) => `${u.date} -> ${u.newTitle}`).join('; ')}]`
                    : '',
                  m.actions.racesAdded?.length
                    ? `[Added race: ${m.actions.racesAdded.map((r) => `${r.name} (${r.distance}) ${r.date}`).join('; ')}]`
                    : '',
                  m.actions.racesUpdated?.length
                    ? `[Updated race: ${m.actions.racesUpdated.map((r) => `${r.name}: ${r.changeSummary}`).join('; ')}]`
                    : '',
                  m.actions.memoriesAdded?.length
                    ? `[Saved note: ${m.actions.memoriesAdded.map((mem) => mem.content).join('; ')}]`
                    : '',
                ]
                  .filter(Boolean)
                  .join(' ')
              : '';
          return `${speaker} (${m.createdAt.slice(0, 16)}): ${m.content}${actionTag ? ` ${actionTag}` : ''}`;
        })
        .join('\n')
    : '';

  const reportSummary = report
    ? `Plan ${report.planStartDate}..${report.planEndDate} | "${report.analysis.headline}" | Readiness ${report.analysis.readinessScore} (${report.analysis.loadStatus}) | Focus: ${report.analysis.nextWeekFocus}`
    : 'No active weekly plan.';

  const sections: string[] = [
    `You are the athlete's running coach in SlopMiles. Today is ${todayIso}.`,
    `## Athlete Config\n${profileLines.join('\n')}`,
    `## Race Calendar\n${racesText}`,
    `## Coach's Notebook\n${memoriesText}`,
    `## Recent Strava Runs\n${recentRunsText}`,
    `## Weekly Plan\n${reportSummary}\n\n### Locked Workouts (read-only)\n${lockedText}\n\n### Remaining Workouts (editable, >= ${todayIso})\n${remainingText}`,
  ];

  if (historyText) {
    sections.push(`## Conversation History\n${historyText}`);
  }

  sections.push(`## Athlete Message\n${userMessage}`);

  const equipLabel = athlete.strengthEquipment?.trim() || 'bodyweight';
  sections.push(
    `## Rules
1. **Reply (\`reply\`)**: Match the athlete's Coaching Style & Philosophy in tone and advice. Use their preferred units (${units}). Briefly mention any plan, race, or notebook updates made.
2. **Workouts (\`workoutUpdates\`)**: Only edit dates from Remaining Workouts above when asked or warranted; emit only changed dates (include all affected dates when swapping). Use only listed strength equipment (${equipLabel}), concise Markdown (\`- \` bullets, \`**bold**\`) for multi-step fields, \`""\` for unused \`strengthAddon\`, and \`0\` distance/duration for rest.
3. **Races (\`racesToAdd\`, \`racesToUpdate\`)**: Add races only when given a concrete \`YYYY-MM-DD\` date and distance (never invent dates). Edit existing races by exact \`id\`, returning all fields and preserving unchanged values/notes. Avoid duplicating race calendar entries into memories.
4. **Notebook (\`memoriesToAdd\`, \`memoryIdsToRemove\`)**: Save concise durable context (injuries with date \`${todayIso}\`, recurring schedule constraints, travel, preferences); skip small talk or duplicates. Remove IDs of resolved/superseded memories.`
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
      `Preview coach response: Got it! Configure Antigravity CLI (agy) in Settings for full live AI coaching conversations.`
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

function deriveSessionTitle(firstMessage: string): string {
  const cleaned = firstMessage.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New Chat';
  return cleaned.length > 52 ? `${cleaned.slice(0, 49).trimEnd()}...` : cleaned;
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
  let generatorMode: GeneratorMode;
  let modelUsed: string;

  const allowFallback = options.allowDemoFallback !== false;
  const outcome = await runStructuredCoachPrompt<RawCoachChatOutput>({
    task: 'coach_chat',
    prompt,
    jsonSchema: coachChatJsonSchema,
    schemaFilename: 'coach-chat.schema.json',
    logLabel: 'coach chat turn',
  });

  if (!outcome.available) {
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
      modelUsed = outcome.previewModelLabel;
    } else {
      throw new Error(outcome.unavailableError);
    }
  } else {
    rawOutput = outcome.data;
    generatorMode = outcome.generatorMode;
    modelUsed = outcome.modelUsed;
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

  if (!session) {
    session = createCoachChatSession(deriveSessionTitle(trimmedMessage));
  } else if (history.length === 0 && session.title === 'New Chat') {
    session = updateCoachChatSession(session.id, { title: deriveSessionTitle(trimmedMessage) }) ?? session;
  }

  const userMessage: CoachChatMessage = appendCoachChatMessage({
    id: crypto.randomUUID(),
    sessionId: session.id,
    role: 'user',
    content: trimmedMessage,
    createdAt: userCreatedAt,
    reportId: (updatedReport ?? activeReport)?.id,
  });

  const assistantMessage: CoachChatMessage = appendCoachChatMessage({
    id: crypto.randomUUID(),
    sessionId: session.id,
    role: 'assistant',
    content: (rawOutput.reply || 'Got it — let me know how else I can help with your training!').trim(),
    createdAt: new Date().toISOString(),
    modelUsed,
    generatorMode,
    reportId: (updatedReport ?? activeReport)?.id,
    actions,
  });

  const updatedSession = getCoachChatSessionById(session.id) ?? session;

  return {
    session: updatedSession,
    sessions: listCoachChatSessions(),
    userMessage,
    assistantMessage,
    updatedReport,
    memories: listCoachMemories(),
    races: listRaces(),
  };
}
