import type {
  DataSourceMode,
  MatchedSyncedRun,
  PlannedWorkout,
  StravaRun,
  WorkoutType,
} from './types.js';

const EMPTY_STRENGTH_ADDON_RE =
  /^(none|n\/?a|nil|null|[-–—]+|no\s+strength(\s+(add-?on|routine|training|session|work|today))?|none\s*([—–\-:(,].*|\b(today|scheduled|needed|required|planned)\b.*))\.?$/i;

const NON_RUN_WORKOUT_TYPES: ReadonlySet<WorkoutType> = new Set([
  'rest',
  'cross',
  'strength',
]);

const RUNNING_SPORT_TYPES: ReadonlySet<string> = new Set([
  'Run',
  'TrailRun',
  'VirtualRun',
  'TrackRun',
  'Treadmill',
]);

const MIN_MATCH_MOVING_SECONDS = 180; // 3 minutes
const MIN_MATCH_DISTANCE_METERS = 400; // ~0.25 mi

export function normalizeStrengthAddon(value?: string | null): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (EMPTY_STRENGTH_ADDON_RE.test(trimmed)) return '';
  return trimmed;
}

export interface LegacyWorkoutSections {
  details?: string | null;
  warmup?: string | null;
  mainSet?: string | null;
  cooldown?: string | null;
}

export function normalizeWorkoutDetails(workout: LegacyWorkoutSections): string {
  if (typeof workout.details === 'string') {
    return workout.details.replace(/\r\n/g, '\n').trim();
  }
  const warmup =
    typeof workout.warmup === 'string' ? workout.warmup.replace(/\r\n/g, '\n').trim() : '';
  const mainSet =
    typeof workout.mainSet === 'string' ? workout.mainSet.replace(/\r\n/g, '\n').trim() : '';
  const cooldown =
    typeof workout.cooldown === 'string' ? workout.cooldown.replace(/\r\n/g, '\n').trim() : '';

  const nonEmptyCount = [warmup, mainSet, cooldown].filter(Boolean).length;
  if (nonEmptyCount === 0) return '';
  if (nonEmptyCount === 1 && mainSet) return mainSet;

  const parts: string[] = [];
  if (warmup) parts.push(`### Warm-up\n${warmup}`);
  if (mainSet) parts.push(`### Main Set\n${mainSet}`);
  if (cooldown) parts.push(`### Cool-down\n${cooldown}`);
  return parts.join('\n\n');
}

export function isRunWorkoutType(workoutType: WorkoutType): boolean {
  return !NON_RUN_WORKOUT_TYPES.has(workoutType);
}

export function isCompletableWorkout(workout: Pick<PlannedWorkout, 'workoutType'>): boolean {
  return workout.workoutType !== 'rest';
}

export function isWorkoutCompleted(
  workout: Pick<PlannedWorkout, 'workoutType' | 'completed'>
): boolean {
  return isCompletableWorkout(workout) && Boolean(workout.completed);
}

export function hasSeparateStrengthAddon(
  workout: Pick<PlannedWorkout, 'workoutType' | 'strengthAddon'>
): boolean {
  return workout.workoutType !== 'strength' && Boolean(normalizeStrengthAddon(workout.strengthAddon));
}

export function isStrengthTrainingCompleted(
  workout: Pick<PlannedWorkout, 'workoutType' | 'completed' | 'strengthCompleted'>
): boolean {
  return workout.workoutType === 'strength'
    ? Boolean(workout.completed)
    : Boolean(workout.strengthCompleted);
}

export function isWorkoutFullyComplete(
  workout: Pick<PlannedWorkout, 'workoutType' | 'strengthAddon' | 'completed' | 'strengthCompleted'>
): boolean {
  if (!isCompletableWorkout(workout)) {
    return false;
  }
  if (hasSeparateStrengthAddon(workout)) {
    return Boolean(workout.completed) && Boolean(workout.strengthCompleted);
  }
  return Boolean(workout.completed);
}

export function isRunningSportType(sportType?: string | null): boolean {
  if (!sportType) return false;
  const trimmed = sportType.trim();
  if (!trimmed) return false;
  return RUNNING_SPORT_TYPES.has(trimmed) || trimmed.toLowerCase().includes('run');
}

export function isEligibleSyncedRun(run: StravaRun): boolean {
  if (!isRunningSportType(run.sportType)) return false;
  return (
    run.movingTimeSeconds >= MIN_MATCH_MOVING_SECONDS ||
    run.distanceMeters >= MIN_MATCH_DISTANCE_METERS
  );
}

export interface RunLocalTimestamp {
  date: string; // Local YYYY-MM-DD (or '' if unparseable)
  time: string; // Local 24h HH:MM (e.g. '20:30', or '' if unavailable)
  dateTime: string; // Clean wall-clock local ISO without trailing 'Z' (e.g. '2026-12-03T20:30:00')
}

function formatDateInTimezone(date: Date, timezone?: string): RunLocalTimestamp {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((p) => p.type === type)?.value ?? '';
    const year = get('year');
    const month = get('month');
    const day = get('day');
    const rawHour = get('hour');
    const hour = rawHour === '24' ? '00' : rawHour;
    const minute = get('minute');
    const second = get('second') || '00';
    if (year && month && day) {
      const dateStr = `${year}-${month}-${day}`;
      if (hour && minute) {
        const timeStr = `${hour}:${minute}`;
        return {
          date: dateStr,
          time: timeStr,
          dateTime: `${dateStr}T${timeStr}:${second}`,
        };
      }
      return { date: dateStr, time: '', dateTime: dateStr };
    }
  } catch {
    // Fall through to UTC ISO fallback when timezone is invalid
  }
  const iso = date.toISOString();
  const dateStr = iso.slice(0, 10);
  const timeStr = iso.slice(11, 16);
  return {
    date: dateStr,
    time: timeStr,
    dateTime: iso.slice(0, 19),
  };
}

export function getRunLocalTimestamp(
  startDate: string,
  timezone?: string,
  startDateLocal?: string
): RunLocalTimestamp {
  // Prefer Strava's local wall-clock timestamp when available so travel runs keep the
  // date & time where they occurred. Strip Strava's misleading trailing 'Z'.
  if (startDateLocal) {
    const match = startDateLocal
      .trim()
      .match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (match) {
      const dateStr = match[1];
      if (match[2] !== undefined && match[3] !== undefined) {
        const hour = match[2] === '24' ? '00' : match[2];
        const minute = match[3];
        const second = match[4] ?? '00';
        const timeStr = `${hour}:${minute}`;
        return {
          date: dateStr,
          time: timeStr,
          dateTime: `${dateStr}T${timeStr}:${second}`,
        };
      }
      return { date: dateStr, time: '', dateTime: dateStr };
    }
  }

  const parsed = new Date(startDate);
  if (Number.isNaN(parsed.getTime())) {
    const dateOnly = /^\d{4}-\d{2}-\d{2}/.test(startDate) ? startDate.slice(0, 10) : '';
    return { date: dateOnly, time: '', dateTime: dateOnly };
  }
  return formatDateInTimezone(parsed, timezone);
}

export function getRunLocalDateIso(
  startDate: string,
  timezone?: string,
  startDateLocal?: string
): string {
  return getRunLocalTimestamp(startDate, timezone, startDateLocal).date;
}

export function formatTimestampLocalDate(iso: string, timezone?: string): string {
  const trimmed = (iso ?? '').trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : '';
  }
  return formatDateInTimezone(parsed, timezone).date;
}

export function formatTimestampLocalDateTime(iso: string, timezone?: string): string {
  const trimmed = (iso ?? '').trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : trimmed;
  }
  const local = formatDateInTimezone(parsed, timezone);
  return local.time ? `${local.date} ${local.time}` : local.date;
}

export function toMatchedSyncedRun(run: StravaRun): MatchedSyncedRun {
  return {
    runId: run.id,
    name: run.name,
    sportType: run.sportType,
    startDate: run.startDate,
    distanceMeters: run.distanceMeters,
    movingTimeSeconds: run.movingTimeSeconds,
    averageSpeedMps: run.averageSpeedMps,
    ...(typeof run.averageHeartrate === 'number'
      ? { averageHeartrate: run.averageHeartrate }
      : {}),
  };
}

function matchedRunsEqual(a?: MatchedSyncedRun, b?: MatchedSyncedRun): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.runId === b.runId &&
    a.name === b.name &&
    a.sportType === b.sportType &&
    a.startDate === b.startDate &&
    Math.abs(a.distanceMeters - b.distanceMeters) < 0.5 &&
    Math.round(a.movingTimeSeconds) === Math.round(b.movingTimeSeconds) &&
    Math.abs(a.averageSpeedMps - b.averageSpeedMps) < 0.001 &&
    Math.round(a.averageHeartrate ?? -1) === Math.round(b.averageHeartrate ?? -1)
  );
}

function pickBestMatchingRun(candidates: StravaRun[], workout: PlannedWorkout): StravaRun {
  if (candidates.length === 1) return candidates[0];

  const targetSec = workout.targetDurationMinutes > 0 ? workout.targetDurationMinutes * 60 : 0;
  const targetMeters = workout.targetDistanceKm > 0 ? workout.targetDistanceKm * 1000 : 0;

  return candidates.toSorted((a, b) => {
    if (targetSec > 0) {
      const diffA = Math.abs(a.movingTimeSeconds - targetSec);
      const diffB = Math.abs(b.movingTimeSeconds - targetSec);
      if (diffA !== diffB) return diffA - diffB;
    } else if (targetMeters > 0) {
      const diffA = Math.abs(a.distanceMeters - targetMeters);
      const diffB = Math.abs(b.distanceMeters - targetMeters);
      if (diffA !== diffB) return diffA - diffB;
    }
    if (b.movingTimeSeconds !== a.movingTimeSeconds) {
      return b.movingTimeSeconds - a.movingTimeSeconds;
    }
    return a.id.localeCompare(b.id);
  })[0];
}

export function matchSyncedRunsToPlan(
  plan: PlannedWorkout[],
  runs: StravaRun[],
  options?: {
    timezone?: string;
    dataSource?: DataSourceMode;
    deletedRunIds?: ReadonlySet<string>;
  }
): {
  plan: PlannedWorkout[];
  changed: boolean;
  newlyCompletedCount: number;
} {
  const sourceRuns = options?.dataSource
    ? runs.filter((r) => r.source === options.dataSource)
    : runs;
  const deletedRunIds = options?.deletedRunIds;

  // Note: when sourceRuns is empty (and no explicit deletedRunIds were detected in a reconciled window),
  // existing matches are intentionally preserved because we cannot distinguish a run that left
  // the lookback window from one deleted upstream on Strava.
  if (plan.length === 0 || (sourceRuns.length === 0 && !deletedRunIds?.size)) {
    return { plan, changed: false, newlyCompletedCount: 0 };
  }

  const timezone = options?.timezone;
  const runsById = new Map<string, StravaRun>();
  const eligibleByDate = new Map<string, StravaRun[]>();

  for (const run of sourceRuns) {
    runsById.set(run.id, run);
    if (!isEligibleSyncedRun(run)) continue;
    const dateIso = getRunLocalDateIso(run.startDate, timezone, run.startDateLocal);
    if (!dateIso) continue;
    const list = eligibleByDate.get(dateIso);
    if (list) {
      list.push(run);
    } else {
      eligibleByDate.set(dateIso, [run]);
    }
  }

  let changed = false;
  let newlyCompletedCount = 0;

  // Track claimed run IDs across the plan so a single synced run cannot complete two workouts on the same day.
  const claimedRunIds = new Set<string>();
  const needsPass2 = new Set<number>();

  // Pass 1: preserve or refresh workouts that already hold a valid matchedRun, claiming their run IDs first.
  const pass1Plan = plan.map((workout, idx) => {
    if (!isRunWorkoutType(workout.workoutType)) {
      return workout;
    }

    if (!workout.matchedRun) {
      needsPass2.add(idx);
      return workout;
    }

    const existingId = workout.matchedRun.runId;
    const dismissed = new Set(workout.dismissedMatchedRunIds ?? []);
    const dayRuns = eligibleByDate.get(workout.date) ?? [];
    const existingInEligible =
      !dismissed.has(existingId) && !claimedRunIds.has(existingId)
        ? dayRuns.find((r) => r.id === existingId)
        : undefined;

    if (existingInEligible) {
      claimedRunIds.add(existingId);
      const refreshed = toMatchedSyncedRun(existingInEligible);
      if (!workout.completed || !matchedRunsEqual(workout.matchedRun, refreshed)) {
        changed = true;
        if (!workout.completed) newlyCompletedCount++;
        return {
          ...workout,
          completed: true,
          completionSource: workout.completionSource ?? 'synced_run',
          matchedRun: refreshed,
        };
      }
      return workout;
    }

    // If the previously matched run is still in the sync payload (edited/invalidated),
    // already claimed by another workout, or confirmed deleted in the synced window,
    // handle replacement or clearing in Pass 2.
    if (runsById.has(existingId) || claimedRunIds.has(existingId) || deletedRunIds?.has(existingId)) {
      needsPass2.add(idx);
      return workout;
    }

    // Previously matched run is outside the current sync window — preserve as-is.
    claimedRunIds.add(existingId);
    return workout;
  });

  // Pass 2: match remaining run workouts (and replace/clear invalidated ones) from unclaimed runs.
  const nextPlan = pass1Plan.map((workout, idx) => {
    if (!needsPass2.has(idx)) {
      return workout;
    }

    const dismissed = new Set(workout.dismissedMatchedRunIds ?? []);
    const dayRuns = eligibleByDate.get(workout.date) ?? [];
    const availableRuns = dayRuns.filter((r) => !dismissed.has(r.id) && !claimedRunIds.has(r.id));

    if (availableRuns.length > 0) {
      const best = pickBestMatchingRun(availableRuns, workout);
      claimedRunIds.add(best.id);
      const matched = toMatchedSyncedRun(best);
      changed = true;

      if (!workout.completed) {
        newlyCompletedCount++;
        return {
          ...workout,
          completed: true,
          completionSource: 'synced_run' as const,
          matchedRun: matched,
        };
      }

      return {
        ...workout,
        completionSource: workout.completionSource ?? ('manual' as const),
        matchedRun: matched,
      };
    }

    // No unclaimed replacement available; if this workout had an invalidated matchedRun, clear it.
    if (workout.matchedRun) {
      changed = true;
      const { matchedRun: _removedMatch, completionSource: _removedSource, ...rest } = workout;
      if (workout.completionSource === 'synced_run') {
        return {
          ...rest,
          completed: false,
        };
      }
      return {
        ...rest,
        ...(workout.completed ? { completionSource: 'manual' as const } : {}),
      };
    }

    return workout;
  });

  return {
    plan: changed ? nextPlan : plan,
    changed,
    newlyCompletedCount,
  };
}
