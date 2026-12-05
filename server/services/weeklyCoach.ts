import crypto from 'node:crypto';
import type {
  AthleteProfile,
  CoachMemory,
  GeneratorMode,
  PlannedWorkout,
  RaceEvent,
  ScheduleConfig,
  StravaRun,
  WeeklyReportRecord,
  WeeklyReviewAnalysis,
  WorkoutType,
} from '../../shared/types.js';
import { normalizeStrengthAddon } from '../../shared/workoutUtils.js';
import { getScheduleConfig } from '../db.js';
import { runStructuredCoachPrompt } from './aiProvider.js';

function formatPace(speedMps: number, units: 'mi' | 'km'): string {
  if (!speedMps || speedMps <= 0) return 'N/A';
  const secPerUnit = units === 'mi' ? 1609.344 / speedMps : 1000 / speedMps;
  const min = Math.floor(secPerUnit / 60);
  const sec = Math.round(secPerUnit % 60);
  if (sec === 60) return `${min + 1}:00/${units}`;
  return `${min}:${String(sec).padStart(2, '0')}/${units}`;
}

function formatDist(meters: number, units: 'mi' | 'km'): string {
  return units === 'mi'
    ? `${(meters / 1609.344).toFixed(2)} mi`
    : `${(meters / 1000).toFixed(2)} km`;
}

export function getLocalDateIso(now = new Date(), timezone?: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function getAlignedPlanWeekDates(
  reviewDayOfWeek: number,
  timezone?: string,
  now = new Date()
): Array<{ dayOfWeek: string; date: string }> {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const todayIso = getLocalDateIso(now, timezone);
  const anchor = new Date(`${todayIso}T12:00:00Z`);
  const todayDow = anchor.getUTCDay();

  // Plan week starts the day after reviewDayOfWeek (e.g. Sunday review -> Monday..Sunday plan)
  const normalizedReviewDow = ((Math.floor(reviewDayOfWeek) % 7) + 7) % 7;
  const planStartDow = (normalizedReviewDow + 1) % 7;
  const offsetDays = (planStartDow - todayDow + 7) % 7;

  const result: Array<{ dayOfWeek: string; date: string }> = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(anchor.getTime() + (offsetDays + i) * 86400_000);
    result.push({
      dayOfWeek: days[d.getUTCDay()],
      date: d.toISOString().slice(0, 10),
    });
  }
  return result;
}

function formatWeeksLabel(days: number): string {
  const weeks = days / 7;
  if (Number.isInteger(weeks)) {
    return `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`;
  }
  return `~${weeks.toFixed(1)} weeks`;
}

function buildWeeklyBreakdownLines(
  runs: StravaRun[],
  lookbackDays: number,
  units: 'mi' | 'km'
): string {
  const nowMs = Date.now();
  const bucketCount = Math.max(1, Math.ceil(lookbackDays / 7));
  const lines: string[] = [];

  for (let i = 0; i < bucketCount; i++) {
    const startDaysAgo = i * 7;
    const endDaysAgo = Math.min(lookbackDays, (i + 1) * 7);
    const upperMs = nowMs - startDaysAgo * 86400_000;
    const lowerMs = nowMs - endDaysAgo * 86400_000;
    const bucketRuns = runs.filter((r) => {
      const t = new Date(r.startDate).getTime();
      return t <= upperMs && (i === bucketCount - 1 ? t >= lowerMs - 86400_000 : t > lowerMs);
    });
    const min = Math.round(bucketRuns.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60);
    const meters = bucketRuns.reduce((acc, r) => acc + r.distanceMeters, 0);
    const label = i === 0 ? `Last ${endDaysAgo}d` : `${startDaysAgo + 1}–${endDaysAgo}d ago`;
    lines.push(`- ${label}: ${bucketRuns.length} runs, ${min}m, ${formatDist(meters, units)}`);
  }

  return lines.join('\n');
}

function buildPrompt(
  runs: StravaRun[],
  athlete: AthleteProfile,
  previousReports: WeeklyReportRecord[],
  races: RaceEvent[],
  nextSevenDays: Array<{ dayOfWeek: string; date: string }>,
  lookbackDays = 7,
  isInitialReview = false,
  memories: CoachMemory[] = []
): string {
  const units = athlete.units;
  const unitLabel = units === 'mi' ? 'mi & min/mi' : 'km & min/km';
  const totalMeters = runs.reduce((acc, r) => acc + r.distanceMeters, 0);
  const totalMinutes = Math.round(runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60);
  const totalElev = runs.reduce((acc, r) => acc + r.totalElevationGainMeters, 0);
  const isMultiWeek = lookbackDays > 7;
  const weeksInWindow = Math.max(1, lookbackDays / 7);
  const avgWeeklyMinutes = Math.round(totalMinutes / weeksInWindow);
  const avgWeeklyMeters = totalMeters / weeksInWindow;
  const weeksLabel = formatWeeksLabel(lookbackDays);

  const profileLines: string[] = [
    `- Name: ${athlete.name}`,
    `- Units: ${unitLabel} (use ${units} in text/paces; keep numeric targetDistanceKm in km)`,
    `- Coaching Style & Philosophy: ${athlete.coachingPhilosophy?.trim() || 'Not specified'}`,
  ];
  if (athlete.goalEvent?.trim()) {
    profileLines.push(`- Goal: ${athlete.goalEvent.trim()}`);
  }
  if (athlete.runDaysPerWeek !== null && athlete.runDaysPerWeek !== undefined) {
    profileLines.push(`- Run Days/Week: ${athlete.runDaysPerWeek}`);
  }
  if (athlete.preferredLongRunDay?.trim()) {
    profileLines.push(`- Preferred Long Run Day: ${athlete.preferredLongRunDay.trim()}`);
  }
  if (athlete.injuriesOrConstraints?.trim()) {
    profileLines.push(`- Injuries / Constraints: ${athlete.injuriesOrConstraints.trim()}`);
  }
  if (athlete.strengthDaysPerWeek > 0) {
    const equip = athlete.strengthEquipment?.trim() || 'Bodyweight only';
    const notes = athlete.strengthNotes?.trim();
    profileLines.push(
      `- Strength: ${athlete.strengthDaysPerWeek} sessions/wk | Equipment: ${equip}${notes ? ` | Notes: ${notes}` : ''}`
    );
  } else {
    profileLines.push('- Strength: 0 sessions/wk');
  }

  const runsFormatted =
    runs.length === 0
      ? 'No runs logged in this window.'
      : runs
          .map((r, idx) => {
            const movingMin = Math.round(r.movingTimeSeconds / 60);
            const paceStr = formatPace(r.averageSpeedMps, units);
            const hrStr = r.averageHeartrate
              ? ` | HR ${Math.round(r.averageHeartrate)}${r.maxHeartrate ? `/${Math.round(r.maxHeartrate)}` : ''}`
              : '';
            const splitsSummary = r.splits?.length
              ? ` | Splits: ${r.splits
                  .slice(0, 8)
                  .map(
                    (s) =>
                      `#${s.splitNumber}:${formatPace(s.averageSpeedMps, units)}${s.averageHeartrate ? `@${Math.round(s.averageHeartrate)}` : ''}`
                  )
                  .join(', ')}`
              : '';
            return `${idx + 1}. [${r.startDate.slice(0, 10)}] "${r.name}" (${r.sportType}) ${movingMin}m, ${formatDist(r.distanceMeters, units)} @ ${paceStr}, +${Math.round(r.totalElevationGainMeters)}m${hrStr}${r.sufferScore ? ` | Suffer ${r.sufferScore}` : ''}${r.description ? ` | Notes: "${r.description}"` : ''}${splitsSummary}`;
          })
          .join('\n');

  const todayIso = new Date().toISOString().slice(0, 10);
  const upcomingRaces = races.filter((r) => r.date >= todayIso);
  const calendarList = nextSevenDays.map((d) => `${d.dayOfWeek} (${d.date})`).join(', ');

  const sections: string[] = [
    isInitialReview && isMultiWeek
      ? `You are a running coach conducting an initial baseline review of the last ${lookbackDays} days (${weeksLabel}) of Strava runs and building the next 7-day plan.`
      : `You are a running coach reviewing the last ${lookbackDays} days of Strava runs and building the next 7-day plan.`,
    `## Athlete Config\n${profileLines.join('\n')}`,
  ];

  if (upcomingRaces.length > 0) {
    const racesFormatted = upcomingRaces
      .map((r) => {
        const diffDays = Math.round(
          (new Date(`${r.date}T12:00:00Z`).getTime() -
            new Date(`${todayIso}T12:00:00Z`).getTime()) /
            86400_000
        );
        return `- [${r.date}, in ${diffDays}d] ${r.name || r.distance} (${r.distance})${r.goalTime ? ` | Goal: ${r.goalTime}` : ''}${r.notes ? ` | ${r.notes}` : ''}`;
      })
      .join('\n');
    sections.push(`## Upcoming Races\n${racesFormatted}`);
  }

  if (memories.length > 0) {
    const memoriesFormatted = memories
      .map((m) => `- [${m.category} · ${m.updatedAt.slice(0, 10)}] ${m.content}`)
      .join('\n');
    sections.push(`## Coach's Notebook\n${memoriesFormatted}`);
  }

  if (previousReports.length > 0) {
    const priorContext = previousReports
      .slice(0, 2)
      .map(
        (rep) =>
          `- ${rep.weekStartDate}..${rep.weekEndDate}: ${Math.round(rep.totalMovingSeconds / 60)}m across ${rep.runsCount} runs | Readiness ${rep.analysis.readinessScore} (${rep.analysis.loadStatus})${rep.analysis.nextWeekTargetMinutes ? ` | Next Target ${rep.analysis.nextWeekTargetMinutes}m` : ''} | Focus: ${rep.analysis.nextWeekFocus}`
      )
      .join('\n');
    sections.push(`## Prior Reviews\n${priorContext}`);
  }

  if (isMultiWeek) {
    sections.push(
      `## Weekly Breakdown (Avg ~${avgWeeklyMinutes}m/wk, ${formatDist(avgWeeklyMeters, units)}/wk)\n${buildWeeklyBreakdownLines(runs, lookbackDays, units)}`
    );
  }

  sections.push(
    `## Strava Runs — Last ${lookbackDays}d (${runs.length} runs | ${totalMinutes}m | ${formatDist(totalMeters, units)} | +${Math.round(totalElev)}m)\n${runsFormatted}`
  );

  const rules: string[] = [
    `1. Follow the athlete's Coaching Style & Philosophy in both tone and training design. Respect all profile preferences, injuries/constraints, and Coach's Notebook entries.`,
    `2. Ground the review in the logged runs (durations, paces, HR, splits, notes).`,
    isMultiWeek
      ? `3. Set \`nextWeekTargetMinutes\` for a single 7-day week (note: ${totalMinutes}m spans ${lookbackDays} days, averaging ~${avgWeeklyMinutes}m/wk) equal to the sum of \`targetDurationMinutes\` across running days.`
      : `3. Set \`nextWeekTargetMinutes\` equal to the sum of \`targetDurationMinutes\` across running days.`,
    `4. Account for any Upcoming Races; if a race falls on one of the 7 dates, set \`workoutType: "race"\` on that date.`,
    athlete.strengthDaysPerWeek > 0
      ? `5. Include ${athlete.strengthDaysPerWeek} strength sessions using only listed equipment (${athlete.strengthEquipment?.trim() || 'bodyweight'}), as dedicated \`strength\` days or in \`strengthAddon\` on run days.`
      : `5. Do not schedule strength sessions; set \`strengthAddon\` to \`""\`.`,
    `6. Format \`warmup\`, \`mainSet\`, \`cooldown\`, and \`strengthAddon\` in concise Markdown (\`- \` bullets, \`**bold**\`; for strength routines: bold header + exercise bullets). Set \`strengthAddon\` to \`""\` when unused (including on dedicated \`strength\` days).`,
    `7. Return exactly 7 plan entries for these dates in order: ${calendarList}.`,
  ];

  sections.push(`## Requirements\n${rules.join('\n')}`);
  return sections.join('\n\n');
}

function buildDeterministicPreviewAnalysis(
  runs: StravaRun[],
  athlete: AthleteProfile,
  nextSevenDays: Array<{ dayOfWeek: string; date: string }>,
  lookbackDays = 7,
  isInitialReview = false
): WeeklyReviewAnalysis {
  const totalMin = Math.round(runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60);
  const isMultiWeek = lookbackDays > 7;
  const weeklyBaselineMin = isMultiWeek
    ? Math.round(totalMin / (lookbackDays / 7))
    : totalMin;
  const totalElev = runs.reduce((acc, r) => acc + r.totalElevationGainMeters, 0);
  const hrRuns = runs.filter((r) => r.averageHeartrate);
  const avgHr = hrRuns.length
    ? Math.round(hrRuns.reduce((s, r) => s + (r.averageHeartrate ?? 0), 0) / hrRuns.length)
    : null;
  const longestRun = runs.reduce<StravaRun | null>(
    (best, cur) => (!best || cur.movingTimeSeconds > best.movingTimeSeconds ? cur : best),
    null
  );

  const unit = athlete.units;
  const targetMin = Math.max(120, Math.round((Math.max(180, weeklyBaselineMin) * 1.04) / 5) * 5);

  const longDay = athlete.preferredLongRunDay || 'Sunday';
  const equip = athlete.strengthEquipment || 'bodyweight';
  const planTemplates: Array<{
    type: WorkoutType;
    title: string;
    share: number;
    fixedMin?: number;
    pace: string;
    zone: string;
    warmup: string;
    mainSet: string;
    cooldown: string;
    strengthAddon: string;
    rationale: string;
  }> = [
    {
      type: 'easy',
      title: 'Aerobic Base Run',
      share: 0.16,
      pace: unit === 'mi' ? '8:50–9:15 /mi' : '5:30–5:45 /km',
      zone: 'Zone 2 (138–148 bpm)',
      warmup: '5 min brisk walk + dynamic leg swings',
      mainSet: 'Steady conversational running on flat terrain. Focus on relaxed cadence.',
      cooldown: '5 min easy jog + calf mobility',
      strengthAddon: '',
      rationale: 'Builds aerobic time-on-feet without adding muscular stress.',
    },
    {
      type: 'tempo',
      title: 'Cruise Threshold Intervals',
      share: 0.2,
      pace: unit === 'mi' ? '7:05–7:15 /mi' : '4:24–4:30 /km',
      zone: 'Zone 4 (165–174 bpm)',
      warmup: '15 min easy + 4 x 15s accelerations',
      mainSet: '3 x 10 min at controlled threshold effort with 2 min easy jog recoveries.',
      cooldown: '10 min easy jog',
      strengthAddon: `**20 min post-run runner strength** (${equip})\n- **Bulgarian split squats:** 3x10/side\n- **Eccentric bent-knee calf raises:** 3x15/side\n- **Side planks:** 3x30s/side`,
      rationale: 'Develops lactate clearance while keeping quality & strength stacked on one hard day.',
    },
    {
      type: 'strength',
      title: 'Runner Strength & Stability',
      share: 0,
      fixedMin: 30,
      pace: 'Controlled Tempo',
      zone: 'Strength / RPE 6',
      warmup: '- 5 min hip circles\n- Glute bridges & ankle rocks',
      mainSet: `Using ${equip}:\n- **Single-leg Romanian deadlifts:** 3x10/side\n- **Step-ups:** 3x12/side\n- **Banded monster walks:** 3x15/side\n- **Slow soleus calf raises:** 3x15/side\n- **Dead bugs:** 3x30s`,
      cooldown: '5 min foam rolling & hip flexor stretch',
      strengthAddon: '',
      rationale: 'Builds single-leg stability and calf/Achilles durability without running impact.',
    },
    {
      type: 'easy',
      title: 'Easy Aerobic + Strides',
      share: 0.17,
      pace: unit === 'mi' ? '8:45–9:10 /mi' : '5:26–5:42 /km',
      zone: 'Zone 2 (140–150 bpm)',
      warmup: '5 min easy jog',
      mainSet: 'Relaxed aerobic minutes followed by 4 x 20s smooth strides on flat ground (60s walk back).',
      cooldown: '5 min walk + ankle mobility',
      strengthAddon: '',
      rationale: 'Maintains neuromuscular turnover without high cardiovascular load.',
    },
    {
      type: 'recovery',
      title: 'Short Shakeout Run',
      share: 0.12,
      pace: unit === 'mi' ? '9:10–9:35 /mi' : '5:42–5:58 /km',
      zone: 'Zone 1–2 (<142 bpm)',
      warmup: '5 min dynamic drills',
      mainSet: 'Keep effort strictly conversational; stop early if any calf tightness flares.',
      cooldown: 'Light stretching',
      strengthAddon: '',
      rationale: 'Preps legs for the weekend long run while keeping cumulative fatigue low.',
    },
    {
      type: 'rest',
      title: 'Full Rest & Mobility',
      share: 0,
      fixedMin: 0,
      pace: 'Rest',
      zone: 'Recovery',
      warmup: 'Optional 15 min walk',
      mainSet: 'Full rest day with light hip/calf mobility and hydration.',
      cooldown: 'Prioritize 8h sleep',
      strengthAddon: '',
      rationale: 'Maximizes adaptation and tissue recovery.',
    },
  ];

  let nonLongIndex = 0;
  const plan: PlannedWorkout[] = nextSevenDays.map((day) => {
    if (day.dayOfWeek === longDay) {
      const durMin = Math.round((targetMin * 0.35) / 5) * 5;
      const distKm = Math.round((durMin / 5.7) * 10) / 10;
      return {
        id: crypto.randomUUID(),
        dayOfWeek: day.dayOfWeek,
        date: day.date,
        title: 'Aerobic Endurance Long Run',
        workoutType: 'long',
        targetDistanceKm: distKm,
        targetDurationMinutes: durMin,
        targetPaceDescription: unit === 'mi' ? '8:35–9:05 /mi' : '5:20–5:38 /km',
        targetHrZone: 'Zone 2 → low Zone 3 finish',
        warmup: 'First 15 min deliberately easy',
        mainSet: `Steady ${durMin}-minute aerobic endurance run. Practice fueling: 1 gel every 40 min + electrolytes.`,
        cooldown: '10 min walk + recovery snack within 30 min',
        strengthAddon: '',
        rationale: 'Builds aerobic durability by time-on-feet while practicing fueling.',
        completed: false,
      };
    }

    const tmpl = planTemplates[nonLongIndex % planTemplates.length];
    nonLongIndex++;
    const durMin =
      tmpl.fixedMin !== undefined
        ? tmpl.fixedMin
        : Math.max(20, Math.round((targetMin * tmpl.share) / 5) * 5);
    const distKm = tmpl.share > 0 ? Math.round((durMin / 5.6) * 10) / 10 : 0;
    return {
      id: crypto.randomUUID(),
      dayOfWeek: day.dayOfWeek,
      date: day.date,
      title: tmpl.title,
      workoutType: tmpl.type,
      targetDistanceKm: distKm,
      targetDurationMinutes: durMin,
      targetPaceDescription: tmpl.pace,
      targetHrZone: tmpl.zone,
      warmup: tmpl.warmup,
      mainSet: tmpl.mainSet,
      cooldown: tmpl.cooldown,
      strengthAddon: tmpl.strengthAddon,
      rationale: tmpl.rationale,
      completed: false,
    };
  });

  const sumRunMin = plan
    .filter((p) => !['rest', 'cross', 'strength'].includes(p.workoutType))
    .reduce((acc, p) => acc + p.targetDurationMinutes, 0);
  const sumPlanKm = Math.round(plan.reduce((acc, p) => acc + p.targetDistanceKm, 0) * 10) / 10;

  return {
    headline:
      isInitialReview && isMultiWeek
        ? `Initial ${formatWeeksLabel(lookbackDays)} baseline (~${weeklyBaselineMin} min/wk) — build durability`
        : `Solid ${weeklyBaselineMin}-minute aerobic week — build durability & strength`,
    executiveSummary: isMultiWeek
      ? `Preview summary: Across the past ${lookbackDays} days (${formatWeeksLabel(lookbackDays)}), you logged ${runs.length} runs totaling ${totalMin} min (~${weeklyBaselineMin} min/week average) with +${Math.round(totalElev)}m elevation${avgHr ? ` and avg HR ${avgHr} bpm` : ''}. Next week targets ${sumRunMin} running minutes paired with ${athlete.strengthDaysPerWeek} strength sessions.`
      : `Preview summary: You logged ${runs.length} runs totaling ${totalMin} min (${Math.floor(totalMin / 60)}h ${totalMin % 60}m) with +${Math.round(totalElev)}m elevation${avgHr ? ` and avg HR ${avgHr} bpm` : ''}. Next week targets ${sumRunMin} running minutes paired with ${athlete.strengthDaysPerWeek} strength sessions.`,
    readinessScore: 81,
    loadStatus: weeklyBaselineMin > 340 ? 'building' : 'optimal',
    weeklyVolumeAssessment: isMultiWeek
      ? `Reviewed ${runs.length} runs over ${lookbackDays} days (${totalMin} min total, ~${weeklyBaselineMin} min/wk average). Next week's target is ${sumRunMin} running minutes.`
      : `Logged ${totalMin} min across ${runs.length} runs. Next week's target is ${sumRunMin} running minutes.`,
    intensityDistribution: 'Preview breakdown (run a live review with agy for full analysis).',
    highlights: [
      `Logged ${runs.length} runs (${totalMin} min total).`,
      longestRun
        ? `Longest session: "${longestRun.name}" (${Math.round(longestRun.movingTimeSeconds / 60)} min).`
        : 'Maintained steady rhythm across scheduled sessions.',
      `Accumulated +${Math.round(totalElev)}m of elevation gain.`,
    ],
    watchouts: [
      athlete.injuriesOrConstraints
        ? `Monitor constraint: ${athlete.injuriesOrConstraints}`
        : 'Verify Antigravity CLI (agy) in Settings to generate a live AI review.',
    ],
    recoveryRecommendations: [
      'Prioritize sleep and hydration around key sessions.',
      'Fuel longer sessions appropriately.',
    ],
    nextWeekFocus: 'Consistent execution toward next week targets',
    nextWeekTargetMinutes: sumRunMin,
    nextWeekTargetDistanceKm: sumPlanKm,
    coachSignoff: 'Preview plan ready — run a live review once agy is available.',
    plan,
  };
}

const weeklyReviewJsonSchema: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    headline: {
      type: 'string',
      description: '5-10 word headline summarizing the reviewed period.',
    },
    executiveSummary: {
      type: 'string',
      description: '2-3 sentence evaluation of the reviewed period.',
    },
    readinessScore: {
      type: 'integer',
      minimum: 0,
      maximum: 100,
      description: 'Estimated readiness score (0-100).',
    },
    loadStatus: {
      type: 'string',
      enum: ['undertrained', 'optimal', 'building', 'fatigued', 'overreaching'],
    },
    weeklyVolumeAssessment: { type: 'string' },
    intensityDistribution: { type: 'string' },
    highlights: { type: 'array', items: { type: 'string' } },
    watchouts: { type: 'array', items: { type: 'string' } },
    recoveryRecommendations: { type: 'array', items: { type: 'string' } },
    nextWeekFocus: { type: 'string' },
    nextWeekTargetMinutes: {
      type: 'integer',
      description: 'Sum of targetDurationMinutes across running days.',
    },
    nextWeekTargetDistanceKm: {
      type: 'number',
      description: 'Estimated total planned running distance in km.',
    },
    coachSignoff: {
      type: 'string',
      description: '1-sentence signoff.',
    },
    plan: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          dayOfWeek: { type: 'string' },
          date: { type: 'string' },
          title: { type: 'string' },
          workoutType: {
            type: 'string',
            enum: ['easy', 'recovery', 'tempo', 'intervals', 'long', 'hills', 'race', 'strength', 'cross', 'rest'],
          },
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
          'dayOfWeek',
          'date',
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
  },
  required: [
    'headline',
    'executiveSummary',
    'readinessScore',
    'loadStatus',
    'weeklyVolumeAssessment',
    'intensityDistribution',
    'highlights',
    'watchouts',
    'recoveryRecommendations',
    'nextWeekFocus',
    'nextWeekTargetMinutes',
    'nextWeekTargetDistanceKm',
    'coachSignoff',
    'plan',
  ],
};

export interface GenerateReviewResult {
  analysis: WeeklyReviewAnalysis;
  generatorMode: GeneratorMode;
  modelUsed: string;
}

function normalizeParsedAnalysis(
  parsed: Omit<WeeklyReviewAnalysis, 'plan'> & {
    plan: Array<Omit<PlannedWorkout, 'id' | 'completed'>>;
  },
  nextSevenDays: Array<{ dayOfWeek: string; date: string }>
): WeeklyReviewAnalysis {
  const normalizedPlan: PlannedWorkout[] = parsed.plan.map((item, idx) => ({
    ...item,
    id: crypto.randomUUID(),
    date: nextSevenDays[idx]?.date ?? item.date,
    dayOfWeek: nextSevenDays[idx]?.dayOfWeek ?? item.dayOfWeek,
    strengthAddon: normalizeStrengthAddon(item.strengthAddon),
    completed: false,
  }));

  return {
    ...parsed,
    readinessScore: Math.max(0, Math.min(100, Math.round(parsed.readinessScore))),
    plan: normalizedPlan,
  };
}

export async function generateWeeklyCoachingReview(
  runs: StravaRun[],
  athlete: AthleteProfile,
  previousReports: WeeklyReportRecord[],
  races: RaceEvent[] = [],
  options?: {
    allowDemoFallback?: boolean;
    schedule?: ScheduleConfig;
    lookbackDays?: number;
    isInitialReview?: boolean;
    memories?: CoachMemory[];
  }
): Promise<GenerateReviewResult> {
  const schedule = options?.schedule ?? getScheduleConfig();
  const lookbackDays = options?.lookbackDays ?? schedule.lookbackDays ?? 7;
  const isInitialReview = options?.isInitialReview ?? previousReports.length === 0;
  const nextSevenDays = getAlignedPlanWeekDates(schedule.dayOfWeek, schedule.timezone);
  const prompt = buildPrompt(
    runs,
    athlete,
    previousReports,
    races,
    nextSevenDays,
    lookbackDays,
    isInitialReview,
    options?.memories ?? []
  );

  const outcome = await runStructuredCoachPrompt<
    Omit<WeeklyReviewAnalysis, 'plan'> & {
      plan: Array<Omit<PlannedWorkout, 'id' | 'completed'>>;
    }
  >({
    task: 'weekly_review',
    prompt,
    jsonSchema: weeklyReviewJsonSchema,
    schemaFilename: 'weekly-review.schema.json',
    logLabel: 'weekly coaching review',
  });

  if (!outcome.available) {
    if (options?.allowDemoFallback) {
      return {
        analysis: buildDeterministicPreviewAnalysis(
          runs,
          athlete,
          nextSevenDays,
          lookbackDays,
          isInitialReview
        ),
        generatorMode: 'demo_fallback',
        modelUsed: outcome.previewModelLabel,
      };
    }
    throw new Error(outcome.unavailableError);
  }

  return {
    analysis: normalizeParsedAnalysis(outcome.data, nextSevenDays),
    generatorMode: outcome.generatorMode,
    modelUsed: outcome.modelUsed,
  };
}
