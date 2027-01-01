import type {
  FitnessHealth,
  FitnessResponse,
  RaceEvent,
  RaceInsight,
  SyncedRun,
  VdotHistoryEntry,
  VdotRecord,
} from '../../shared/types.js';
import { formatClock } from '../../shared/format.js';
import { isHealthDataSource } from '../../shared/dataSources.js';
import { isVdotRaceDistance, parseClockSeconds, parseRaceDistanceMeters } from '../../shared/races.js';
import { athleteZones, type AthleteZones } from '../../shared/targetZones.js';
import { addDaysIso, getWeekStartDow, getWeekStartForDate } from '../../shared/trainingWeeks.js';
import { isVdotStale, predictRaceSeconds, vdotFromRace } from '../../shared/vdot.js';
import { getLocalDateIso, getRunLocalDateIso } from '../../shared/workoutUtils.js';
import {
  getAppleHealthStatus,
  getAthleteProfile,
  getCurrentVdot,
  getDataSource,
  getGarminStatus,
  getScheduleConfig,
  listRaces,
  listRunCorrections,
  listSyncedRuns,
  listVdotHistory,
} from '../db.js';
import { buildHealthCoachContext, type HealthCoachContext } from './appleHealth.js';

const TREND_DAYS = 26 * 7;
const ZONE_WEEKS = 12;
/** Decoupling only says something about endurance on longer runs that stayed easy. */
const DECOUPLING_MIN_SECONDS = 45 * 60;
const DECOUPLING_MIN_EASY_SHARE = 0.7;

const PREDICTED_DISTANCES = ['5K', '10K', 'Half Marathon', 'Marathon'];

/** Watches measure races a little long, and rarely short. */
const isRaceLength = (runMeters: number, raceMeters: number) =>
  runMeters >= raceMeters * 0.97 && runMeters <= raceMeters * 1.06;

export function buildRaceInsight(options: {
  race: RaceEvent;
  todayIso: string;
  timezone?: string;
  currentVdot: VdotRecord | null;
  runs: SyncedRun[];
}): RaceInsight {
  const { race, todayIso, timezone, currentVdot, runs } = options;
  const insight: RaceInsight = { raceId: race.id };
  const meters = parseRaceDistanceMeters(race.distance);
  const goalSeconds = race.goalTime ? parseClockSeconds(race.goalTime) : null;
  if (goalSeconds !== null) insight.goalSeconds = goalSeconds;

  const finishSeconds = race.finishTime ? parseClockSeconds(race.finishTime) : null;
  if (finishSeconds !== null) {
    insight.finishSeconds = finishSeconds;
    const value = isVdotRaceDistance(meters) ? vdotFromRace(meters, finishSeconds) : null;
    if (value !== null) {
      insight.resultVdot = value;
      const usedAlready =
        currentVdot !== null &&
        (currentVdot.effortDate > race.date ||
          (currentVdot.effortDate === race.date &&
            currentVdot.source === 'race' &&
            currentVdot.value === value));
      if (!usedAlready && !isVdotStale({ effortDate: race.date }, todayIso)) {
        const name = race.name.toLowerCase().includes(race.distance.toLowerCase())
          ? race.name
          : `${race.name} ${race.distance}`;
        insight.vdotSuggestion = {
          value,
          source: 'race',
          detail: `${name} in ${race.finishTime}`,
          effortDate: race.date,
          ...(race.finishRunId ? { runId: race.finishRunId } : {}),
        };
      }
    }
    return insight;
  }

  if (race.date <= todayIso && meters !== null) {
    const match = runs
      .filter(
        (run) =>
          !run.isIndoor &&
          isRaceLength(run.distanceMeters, meters) &&
          getRunLocalDateIso(run.startDate, timezone, run.startDateLocal) === race.date
      )
      .toSorted(
        (a, b) => Math.abs(a.distanceMeters - meters) - Math.abs(b.distanceMeters - meters)
      )[0];
    if (match) {
      insight.suggestedResult = {
        runId: match.id,
        runName: match.name,
        distanceMeters: match.distanceMeters,
        // Race clocks don't stop, so count the pauses too.
        finishTime: formatClock(match.elapsedTimeSeconds),
      };
    }
  }
  if (race.date >= todayIso && currentVdot && isVdotRaceDistance(meters)) {
    insight.predictedSeconds = predictRaceSeconds(currentVdot.value, meters);
  }
  return insight;
}

export function buildFitnessHealth(
  context: HealthCoachContext,
  options: { todayIso: string; weekStartDow: number }
): FitnessHealth {
  const { todayIso, weekStartDow } = options;
  const since = addDaysIso(todayIso, -(TREND_DAYS - 1));
  const firstLoad = context.load.findIndex((day) => day.trimp > 0);

  const thisWeek = getWeekStartForDate(todayIso, weekStartDow);
  const zoneWeeks = Array.from({ length: ZONE_WEEKS }, (_, i) => ({
    weekStartDate: addDaysIso(thisWeek, -7 * (ZONE_WEEKS - 1 - i)),
    zoneSeconds: [0, 0, 0, 0, 0],
  }));
  const weekByStart = new Map(zoneWeeks.map((week) => [week.weekStartDate, week]));
  const decoupling: FitnessHealth['decoupling'] = [];
  for (const workout of context.workouts) {
    const zones = workout.hrZoneSeconds;
    if (!workout.isRun || !zones) continue;
    const week = weekByStart.get(getWeekStartForDate(workout.date, weekStartDow));
    if (week) zones.forEach((seconds, i) => (week.zoneSeconds[i] += seconds));
    const total = zones.reduce((a, b) => a + b, 0);
    if (
      workout.aerobicDecouplingPct !== undefined &&
      !workout.isIndoor &&
      workout.date >= since &&
      workout.movingSeconds >= DECOUPLING_MIN_SECONDS &&
      total > 0 &&
      zones[0] + zones[1] >= total * DECOUPLING_MIN_EASY_SHARE
    ) {
      decoupling.push({ runId: workout.id, date: workout.date, pct: workout.aerobicDecouplingPct });
    }
  }

  return {
    load: (firstLoad < 0 ? [] : context.load.slice(firstLoad))
      .filter((day) => day.date >= since)
      .map((day) => ({ date: day.date, fitness: day.ctl, fatigue: day.atl, form: day.form })),
    zoneWeeks: zoneWeeks.some((week) => week.zoneSeconds.some((s) => s > 0)) ? zoneWeeks : [],
    zones: context.heartRateProfile.zones.map(({ zone, minBpm, maxBpm }) => ({ zone, minBpm, maxBpm })),
    ...(context.heartRateProfile.appleZoneStarts ? { zonesSource: 'apple_health' as const } : {}),
    ...(context.heartRateProfile.maxHrSource !== 'default' ? { maxHeartRate: context.heartRateProfile.maxHr } : {}),
    decoupling: decoupling.toSorted((a, b) => a.date.localeCompare(b.date)),
    vo2Max: context.daily
      .filter((day) => day.date >= since && day.vo2Max !== undefined)
      .map((day) => ({ date: day.date, value: day.vo2Max as number })),
  };
}

function buildVdotTrend(history: VdotHistoryEntry[], todayIso: string): FitnessResponse['vdotTrend'] {
  const byDate = new Map<string, number>();
  // Newest entry first, so the last word on an effort wins.
  for (const { effortDate, value } of history) {
    if (effortDate && value !== null && !byDate.has(effortDate)) byDate.set(effortDate, value);
  }
  const since = addDaysIso(todayIso, -(TREND_DAYS - 1));
  const points = Array.from(byDate, ([date, value]) => ({ date, value })).toSorted((a, b) =>
    a.date.localeCompare(b.date)
  );
  const before = points.findLast((point) => point.date < since);
  return [
    ...(before ? [{ date: since, value: before.value }] : []),
    ...points.filter((point) => point.date >= since),
  ];
}

/** Reading a year of workouts takes a moment, so keep the answer until its inputs change. */
let cachedHealth: { key: string; health: FitnessHealth | null } | null = null;

function getFitnessHealth(todayIso: string): FitnessHealth | null {
  const source = getDataSource();
  if (!isHealthDataSource(source)) return null;
  const schedule = getScheduleConfig();
  const corrections = listRunCorrections();
  const { lastSyncAt, workoutsCount, dailyMetricsCount } =
    source === 'garmin' ? getGarminStatus() : getAppleHealthStatus();
  const key = JSON.stringify([
    source,
    todayIso,
    schedule.timezone,
    schedule.dayOfWeek,
    lastSyncAt,
    workoutsCount,
    dailyMetricsCount,
    getAthleteProfile().maxHeartRate,
    corrections.map((c) => [c.runId, c.updatedAt]),
  ]);
  if (cachedHealth?.key !== key) {
    const context = buildHealthCoachContext({
      source,
      todayIso,
      timezone: schedule.timezone,
      active: true,
      seriesDays: 0,
    });
    const weekStartDow = getWeekStartDow(schedule.dayOfWeek);
    cachedHealth = {
      key,
      health: context && buildFitnessHealth(context, { todayIso, weekStartDow }),
    };
  }
  return cachedHealth.health;
}

/** What the athlete's paces and heart rates of a zone are worked out from now. */
export function getAthleteZones(): AthleteZones {
  const todayIso = getLocalDateIso(new Date(), getScheduleConfig().timezone);
  return athleteZones(getCurrentVdot()?.value, getAthleteProfile().maxHeartRate, getFitnessHealth(todayIso));
}

export function buildFitness(): FitnessResponse {
  const { timezone } = getScheduleConfig();
  const todayIso = getLocalDateIso(new Date(), timezone);
  const currentVdot = getCurrentVdot();
  const vdotHistory = listVdotHistory();
  const runs = listSyncedRuns({ applyCorrections: true });
  const races = listRaces().toSorted((x, y) => x.date.localeCompare(y.date));
  const insights = races.map((race) =>
    buildRaceInsight({ race, todayIso, timezone, currentVdot, runs })
  );
  // Only the latest result says what the athlete is worth now.
  const latest = insights.findLast((insight) => insight.vdotSuggestion);
  for (const insight of insights) if (insight !== latest) delete insight.vdotSuggestion;
  return {
    todayIso,
    currentVdot,
    vdotHistory,
    vdotTrend: buildVdotTrend(vdotHistory, todayIso),
    predictions: currentVdot
      ? PREDICTED_DISTANCES.map((label) => {
          const distanceMeters = parseRaceDistanceMeters(label) as number;
          return { label, distanceMeters, seconds: predictRaceSeconds(currentVdot.value, distanceMeters) };
        })
      : [],
    races: insights,
    health: getFitnessHealth(todayIso),
  };
}
