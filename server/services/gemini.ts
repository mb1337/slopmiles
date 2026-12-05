import { GoogleGenAI, Type } from '@google/genai';
import crypto from 'node:crypto';
import type {
  AthleteProfile,
  CoachMemory,
  PlannedWorkout,
  RaceEvent,
  ScheduleConfig,
  StravaRun,
  WeeklyReportRecord,
  WeeklyReviewAnalysis,
  WorkoutType,
} from '../../shared/types.js';
import { normalizeStrengthAddon } from '../../shared/workoutUtils.js';
import {
  getAgyCliPath,
  getAgyModel,
  getAiProvider,
  getEffectiveGeminiKey,
  getGeminiModel,
  getScheduleConfig,
} from '../db.js';
import {
  getModelDisplayLabel,
  isAgyCliInstalled,
  runAgyStructuredPrompt,
} from './agyCli.js';

function formatPacePerKm(speedMps: number): string {
  if (!speedMps || speedMps <= 0) return 'N/A';
  const secPerKm = 1000 / speedMps;
  const min = Math.floor(secPerKm / 60);
  const sec = Math.round(secPerKm % 60);
  return `${min}:${String(sec).padStart(2, '0')}/km`;
}

function formatPacePerMile(speedMps: number): string {
  if (!speedMps || speedMps <= 0) return 'N/A';
  const secPerMi = 1609.344 / speedMps;
  const min = Math.floor(secPerMi / 60);
  const sec = Math.round(secPerMi % 60);
  return `${min}:${String(sec).padStart(2, '0')}/mi`;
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

const weeklyReviewResponseSchema = {
  type: Type.OBJECT,
  properties: {
    headline: {
      type: Type.STRING,
      description: 'Crisp 5-10 word coaching headline summarizing the past week.',
    },
    executiveSummary: {
      type: Type.STRING,
      description: '2-3 sentence cohesive evaluation of training consistency, effort, and progression.',
    },
    readinessScore: {
      type: Type.INTEGER,
      description: 'Estimated athlete readiness score from 0 to 100 based on load, HR trends, and recovery.',
    },
    loadStatus: {
      type: Type.STRING,
      enum: ['undertrained', 'optimal', 'building', 'fatigued', 'overreaching'],
      description: 'Current training load state.',
    },
    weeklyVolumeAssessment: {
      type: Type.STRING,
      description: 'Assessment of weekly mileage vs target and safe progression.',
    },
    intensityDistribution: {
      type: Type.STRING,
      description: 'Assessment of easy/aerobic vs moderate/hard effort balance (80/20 polarization).',
    },
    highlights: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '3-4 specific positive takeaways citing actual runs and numbers.',
    },
    watchouts: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '2-3 specific risks or areas to monitor (cardiac drift, mileage spike, calf tightness, etc.).',
    },
    recoveryRecommendations: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '3 actionable recovery, mobility, sleep, or fueling tips for next week.',
    },
    nextWeekFocus: {
      type: Type.STRING,
      description: 'Single clear training theme for next week.',
    },
    nextWeekTargetMinutes: {
      type: Type.INTEGER,
      description: 'Total planned running volume for next week in minutes (sum of targetDurationMinutes across running days).',
    },
    nextWeekTargetDistanceKm: {
      type: Type.NUMBER,
      description: 'Estimated total planned running distance for next week in kilometers.',
    },
    coachSignoff: {
      type: Type.STRING,
      description: 'Short motivating 1-sentence signoff.',
    },
    plan: {
      type: Type.ARRAY,
      description: 'Exactly 7 daily entries covering the next 7 dates in chronological order.',
      items: {
        type: Type.OBJECT,
        properties: {
          dayOfWeek: { type: Type.STRING },
          date: { type: Type.STRING, description: 'YYYY-MM-DD' },
          title: { type: Type.STRING },
          workoutType: {
            type: Type.STRING,
            enum: ['easy', 'recovery', 'tempo', 'intervals', 'long', 'hills', 'race', 'strength', 'cross', 'rest'],
          },
          targetDistanceKm: {
            type: Type.NUMBER,
            description: 'Estimated distance in kilometers (0 for rest, strength, or cross-training).',
          },
          targetDurationMinutes: {
            type: Type.INTEGER,
            description: 'Primary planned session duration in minutes (0 for full rest).',
          },
          targetPaceDescription: {
            type: Type.STRING,
            description: 'Target pace range formatted in the athlete preferred units (or effort description for strength/rest).',
          },
          targetHrZone: {
            type: Type.STRING,
            description: 'Target heart rate zone or RPE description (e.g., Zone 2 / RPE 3-4).',
          },
          warmup: {
            type: Type.STRING,
            description:
              'Warm-up instructions in clean Markdown (use concise bullet points `- ` and **bold** emphasis for multi-step drills).',
          },
          mainSet: {
            type: Type.STRING,
            description:
              'Main workout instructions in clean Markdown (use `- ` bullets or numbered steps and **bold** for key paces/exercises/blocks).',
          },
          cooldown: {
            type: Type.STRING,
            description:
              'Cool-down instructions in clean Markdown (use concise bullet points `- ` when there are multiple steps).',
          },
          strengthAddon: {
            type: Type.STRING,
            description:
              'Optional strength/stability routine paired with a run day using only available equipment, formatted in clean Markdown with a short bold header line followed by a bullet list of exercises (e.g. "**20 min** (Dumbbells, bands)\\n- **Bulgarian split squats:** 3x10/side\\n- **Eccentric calf raises:** 3x15/side"), or empty string "" if none (never write "None" or "N/A").',
          },
          rationale: {
            type: Type.STRING,
            description: 'Why this session fits into the week based on the reviewed Strava runs.',
          },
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

function formatWeeksLabel(days: number): string {
  const weeks = days / 7;
  if (Number.isInteger(weeks)) {
    return `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`;
  }
  return `~${weeks.toFixed(1)} weeks`;
}

function buildWeeklyBreakdownLines(runs: StravaRun[], lookbackDays: number): string {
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
    const km = bucketRuns.reduce((acc, r) => acc + r.distanceMeters / 1000, 0);
    const mi = km / 1.609344;
    const label =
      i === 0 ? `Most recent ${endDaysAgo} days` : `${startDaysAgo + 1}–${endDaysAgo} days ago`;
    lines.push(
      `- ${label}: ${bucketRuns.length} ${bucketRuns.length === 1 ? 'run' : 'runs'} | ${min} min | ${km.toFixed(1)} km / ${mi.toFixed(1)} mi`
    );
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
  const unitLabel = athlete.units === 'mi' ? 'miles (mi) and min/mi' : 'kilometers (km) and min/km';
  const totalKm = runs.reduce((acc, r) => acc + r.distanceMeters / 1000, 0);
  const totalMinutes = Math.round(runs.reduce((acc, r) => acc + r.movingTimeSeconds, 0) / 60);
  const totalElev = runs.reduce((acc, r) => acc + r.totalElevationGainMeters, 0);
  const isMultiWeek = lookbackDays > 7;
  const weeksInWindow = Math.max(1, lookbackDays / 7);
  const avgWeeklyMinutes = Math.round(totalMinutes / weeksInWindow);
  const avgWeeklyKm = totalKm / weeksInWindow;
  const weeksLabel = formatWeeksLabel(lookbackDays);

  const runsFormatted =
    runs.length === 0
      ? 'No runs logged in this lookback window.'
      : runs
          .map((r, idx) => {
            const distKm = (r.distanceMeters / 1000).toFixed(2);
            const distMi = (r.distanceMeters / 1609.344).toFixed(2);
            const movingMin = Math.round(r.movingTimeSeconds / 60);
            const paceStr =
              athlete.units === 'mi'
                ? formatPacePerMile(r.averageSpeedMps)
                : formatPacePerKm(r.averageSpeedMps);
            const hrStr = r.averageHeartrate
              ? `Avg HR ${Math.round(r.averageHeartrate)} bpm${r.maxHeartrate ? ` (Max ${Math.round(r.maxHeartrate)})` : ''}`
              : 'HR N/A';
            const splitsSummary = r.splits?.length
              ? ` | Splits: ${r.splits
                  .slice(0, 8)
                  .map(
                    (s) =>
                      `#${s.splitNumber}:${athlete.units === 'mi' ? formatPacePerMile(s.averageSpeedMps) : formatPacePerKm(s.averageSpeedMps)}${s.averageHeartrate ? `@${Math.round(s.averageHeartrate)}bpm` : ''}`
                  )
                  .join(', ')}`
              : '';
            return `${idx + 1}. [${r.startDate.slice(0, 10)}] "${r.name}" (${r.sportType}) — ${movingMin} min (${distMi} mi / ${distKm} km) | Pace: ${paceStr} | Elev: +${Math.round(r.totalElevationGainMeters)}m | ${hrStr}${r.sufferScore ? ` | Suffer: ${r.sufferScore}` : ''}${r.description ? ` | Notes: "${r.description}"` : ''}${splitsSummary}`;
          })
          .join('\n');

  const priorContext =
    previousReports.length > 0
      ? previousReports
          .slice(0, 2)
          .map(
            (rep) =>
              `- Prior review (${rep.weekStartDate} to ${rep.weekEndDate}): ${Math.round(rep.totalMovingSeconds / 60)} min (${rep.totalDistanceKm.toFixed(1)} km) across ${rep.runsCount} runs, Readiness ${rep.analysis.readinessScore}/100 (${rep.analysis.loadStatus}), Focus: ${rep.analysis.nextWeekFocus}`
          )
          .join('\n')
      : 'None (this is the first weekly review).';

  const todayIso = new Date().toISOString().slice(0, 10);
  const upcomingRaces = races.filter((r) => r.date >= todayIso);
  const racesFormatted =
    upcomingRaces.length > 0
      ? upcomingRaces
          .map((r) => {
            const diffDays = Math.round(
              (new Date(`${r.date}T12:00:00Z`).getTime() -
                new Date(`${todayIso}T12:00:00Z`).getTime()) /
                86400_000
            );
            const weeksAway = (diffDays / 7).toFixed(1);
            return `- [${r.date} — in ${diffDays} days / ~${weeksAway} weeks] ${r.name || r.distance} (Distance: ${r.distance})${r.goalTime ? ` | Goal Time: ${r.goalTime}` : ''}${r.notes ? ` | Notes: ${r.notes}` : ''}`;
          })
          .join('\n')
      : 'No races currently scheduled on the Race Calendar.';

  const memoriesFormatted =
    memories.length > 0
      ? memories
          .map((m) => `- [${m.category.toUpperCase()} · ${m.updatedAt.slice(0, 10)}] ${m.content}`)
          .join('\n')
      : 'No saved coach memories yet.';

  const calendarList = nextSevenDays.map((d) => `${d.dayOfWeek} (${d.date})`).join(', ');
  const priorCoachTargetMin = previousReports[0]?.analysis?.nextWeekTargetMinutes;
  const goalSummary = athlete.goalEvent?.trim()
    ? athlete.goalEvent.trim()
    : 'Not specified (focus on upcoming Race Calendar if any, or general aerobic development and durability)';
  const runDaysLine =
    athlete.runDaysPerWeek !== null && athlete.runDaysPerWeek !== undefined
      ? `${athlete.runDaysPerWeek} days/week`
      : 'Flexible (Coach chooses optimal number of running days based on recent load and readiness)';
  const longRunDayLine = athlete.preferredLongRunDay?.trim()
    ? athlete.preferredLongRunDay.trim()
    : 'No preference (Coach places the long run on whichever day fits best)';

  const introLine =
    isInitialReview && isMultiWeek
      ? `You are an elite, evidence-based running coach (certified exercise physiologist) conducting an athlete's **initial baseline review** across the past **${lookbackDays} days (${weeksLabel})** of Strava runs (no prior coaching reports exist yet) and prescribing their first 7 days of training.`
      : `You are an elite, evidence-based running coach (certified exercise physiologist) reviewing an athlete's Strava running log over the past **${lookbackDays} days** and prescribing their next 7 days of training.`;

  const volumeTargetLine = isMultiWeek
    ? `**Set by YOU (the coach)** in minutes (time-on-feet) for a single 7-day week, based on the athlete's weekly baseline (~${avgWeeklyMinutes} min/week average across the last ${lookbackDays} days; ${totalMinutes} min cumulative total${priorCoachTargetMin ? `; prior coach target was ${priorCoachTargetMin} min` : ''}), week-by-week trend, readiness, upcoming race timeline, and injury signals.`
    : `**Set by YOU (the coach)** in minutes (time-on-feet) based on the athlete's recent Strava volume (${totalMinutes} min logged this window${priorCoachTargetMin ? `; prior coach target was ${priorCoachTargetMin} min` : ''}), readiness, upcoming race timeline, and injury signals.`;

  const weeklyBreakdownSection = isMultiWeek
    ? `\n## Week-by-Week Baseline Breakdown (Last ${lookbackDays} Days · Avg ~${avgWeeklyMinutes} min/wk, ${avgWeeklyKm.toFixed(1)} km / ${(avgWeeklyKm / 1.609344).toFixed(1)} mi/wk)\n${buildWeeklyBreakdownLines(runs, lookbackDays)}\n`
    : '';

  const volumeRuleLine = isMultiWeek
    ? `2. **You set the weekly volume target in minutes**: evaluate the athlete's **weekly baseline** (~${avgWeeklyMinutes} min/week average across the ${lookbackDays}-day window plus the week-by-week trend and most recent 7 days — do **NOT** treat the ${totalMinutes}-minute cumulative multi-week total as a single week's volume)${priorCoachTargetMin ? ` against your previous ${priorCoachTargetMin} min target` : ''} and prescribe the optimal \`nextWeekTargetMinutes\` for the upcoming 7-day week (building safely ~5-10% over sustainable recent weekly volume when absorbing well, consolidating or cutting back 10-20% when fatigued, injured, or tapering for a race). Ensure \`nextWeekTargetMinutes\` equals the sum of \`targetDurationMinutes\` across all running days.`
    : `2. **You set the weekly volume target in minutes**: evaluate the logged ${totalMinutes} min${priorCoachTargetMin ? ` against your previous ${priorCoachTargetMin} min target` : ''} and prescribe the optimal \`nextWeekTargetMinutes\` (building safely ~5-10% when absorbing well, consolidating or cutting back 10-20% when fatigued, injured, or tapering for a race). Ensure \`nextWeekTargetMinutes\` equals the sum of \`targetDurationMinutes\` across all running days.`;

  return `${introLine}

## Athlete Profile
- Name: ${athlete.name}
- General Training Goal: ${goalSummary}
- Weekly Running Volume Target: ${volumeTargetLine}
- Preferred Run Days/Week: ${runDaysLine}
- Preferred Long Run Day: ${longRunDayLine}
- Preferred Pace/Distance Display Units: ${unitLabel} (express pace targets in ${athlete.units}; keep numeric JSON targetDistanceKm as an approximate km estimate for reference)
- Coaching Philosophy: ${athlete.coachingPhilosophy || 'Evidence-based polarized aerobic development with sustainable progression.'}
- Injuries / Constraints / Notes: ${athlete.injuriesOrConstraints || 'None reported'}

## Race Calendar (Upcoming Races)
${racesFormatted}

## Coach's Notebook (Saved Memories from Prior Conversations)
${memoriesFormatted}

## Strength & Stability Training Preferences
- Desired Strength/Stability Sessions per Week: ${athlete.strengthDaysPerWeek}
- Available Equipment: ${athlete.strengthEquipment || 'Bodyweight only'}
- Strength & Mobility Focus: ${athlete.strengthNotes || 'Runner-specific single-leg stability, glute/hip strength, calf/Achilles durability, and core.'}

## Recent Weekly History
${priorContext}
${weeklyBreakdownSection}
## Strava Runs This Review Window — Last ${lookbackDays} Days (${runs.length} runs | ${totalMinutes} min total | ${totalKm.toFixed(1)} km / ${(totalKm / 1.609344).toFixed(1)} mi | +${Math.round(totalElev)}m elevation)
${runsFormatted}

## Coaching Rules
1. Follow the athlete's **Coaching Philosophy** faithfully in both your review and next week's structure.
${volumeRuleLine}
3. **Honor the Race Calendar**: periodize training around upcoming races (specificity, peak, taper, race-week shakeout, and recovery). If a race falls on one of the next 7 dates, schedule \`workoutType: "race"\` on that exact date!
4. Be concrete and data-grounded: reference specific run names, durations, paces, heart-rate drift, splits, and athlete notes.
5. Respect any injury/tightness notes AND any saved notes in the **Coach's Notebook** (e.g., calf tightness -> limit steep hill sprints, prioritize flatter surfaces and eccentric soleus/calf loading; travel or schedule notes -> adapt those days accordingly).
6. ${athlete.preferredLongRunDay?.trim() ? `Place the long run on ${athlete.preferredLongRunDay.trim()} unless there is a compelling race or recovery reason.` : 'Place the long run on whichever day balances recovery and any upcoming races best.'}
7. ${athlete.runDaysPerWeek ? `Schedule ${athlete.runDaysPerWeek} running days` : 'Choose the optimal number of running days for the athlete’s current readiness'}, and integrate ${athlete.strengthDaysPerWeek} concrete strength/stability sessions using **ONLY** the athlete's available equipment (${athlete.strengthEquipment || 'bodyweight'}). Either schedule dedicated 'strength' days on non-run days OR attach a concrete exercise routine (sets × reps) in the \`strengthAddon\` field on appropriate run days (never prescribe equipment they don't own). Use **clean Markdown** in \`warmup\`, \`mainSet\`, \`cooldown\`, and \`strengthAddon\` (the UI renders Markdown: \`- \` bullets, numbered steps \`1. \`, and \`**bold**\` emphasis). For every strength routine (both \`strengthAddon\` and \`mainSet\` on dedicated \`strength\` days), start with a short header line (duration/equipment) followed by a Markdown bullet list with one exercise per line (e.g., \`- **Eccentric calf raises:** 3x15/side\`) rather than one semicolon-separated line. Likewise, use Markdown bullets when \`warmup\`, \`mainSet\`, or \`cooldown\` has multiple distinct steps, intervals, or drills. Set \`strengthAddon\` to an empty string \`""\` (never \`"None"\` or \`"N/A"\`) on days without a strength add-on, including dedicated \`strength\` days whose routine is already in \`mainSet\`.
8. Produce exactly 7 plan items matching these exact upcoming dates in order: ${calendarList}.`;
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
      ? `Preview summary: Across the past ${lookbackDays} days (${formatWeeksLabel(lookbackDays)}), you logged ${runs.length} runs totaling ${totalMin} min (~${weeklyBaselineMin} min/week average) with +${Math.round(totalElev)}m elevation${avgHr ? ` and avg HR ${avgHr} bpm` : ''}. Next week targets ${sumRunMin} running minutes paired with ${athlete.strengthDaysPerWeek} runner strength/stability sessions.`
      : `Preview summary: You logged ${runs.length} runs totaling ${totalMin} min (${Math.floor(totalMin / 60)}h ${totalMin % 60}m) with +${Math.round(totalElev)}m elevation${avgHr ? ` and avg HR ${avgHr} bpm` : ''}. Next week targets ${sumRunMin} running minutes paired with ${athlete.strengthDaysPerWeek} runner strength/stability sessions.`,
    readinessScore: 81,
    loadStatus: weeklyBaselineMin > 340 ? 'building' : 'optimal',
    weeklyVolumeAssessment: isMultiWeek
      ? `Reviewed ${runs.length} runs over ${lookbackDays} days (${totalMin} min total, ~${weeklyBaselineMin} min/wk average). Next week's coach-prescribed target is ${sumRunMin} running minutes.`
      : `Logged ${totalMin} min across ${runs.length} runs. Next week's coach-prescribed target is ${sumRunMin} running minutes.`,
    intensityDistribution:
      'Strong aerobic base with targeted threshold work; keep easy days strictly in Zone 2.',
    highlights: [
      `Consistent time-on-feet across ${runs.length} runs (${totalMin} min total).`,
      longestRun
        ? `Anchored the week with "${longestRun.name}" (${Math.round(longestRun.movingTimeSeconds / 60)} min).`
        : 'Maintained steady aerobic rhythm across scheduled sessions.',
      `Accumulated +${Math.round(totalElev)}m of elevation gain.`,
    ],
    watchouts: [
      'Late-run heart-rate drift on the long run suggests starting the first 15 minutes easier and fueling earlier.',
      athlete.injuriesOrConstraints
        ? `Monitor constraint: ${athlete.injuriesOrConstraints}`
        : 'Avoid stacking back-to-back hard sessions without recovery.',
    ],
    recoveryRecommendations: [
      'Keep eccentric bent-knee and straight-knee calf raises in your strength sessions.',
      'Fuel long runs over 75 minutes with 30–50g carbs/hour plus sodium.',
      'Aim for 7.5–8.5 hours of sleep around threshold and long-run days.',
    ],
    nextWeekFocus: 'Time-on-feet aerobic consistency + single-leg strength durability',
    nextWeekTargetMinutes: sumRunMin,
    nextWeekTargetDistanceKm: sumPlanKm,
    coachSignoff: 'Keep easy days genuinely easy so both your running and strength sessions absorb cleanly.',
    plan,
  };
}

const weeklyReviewJsonSchema: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    headline: {
      type: 'string',
      description: 'Crisp 5-10 word coaching headline summarizing the past week.',
    },
    executiveSummary: {
      type: 'string',
      description: '2-3 sentence cohesive evaluation of training consistency, effort, and progression.',
    },
    readinessScore: {
      type: 'integer',
      minimum: 0,
      maximum: 100,
      description: 'Estimated athlete readiness score from 0 to 100 based on load, HR trends, and recovery.',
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
    nextWeekTargetMinutes: { type: 'integer' },
    nextWeekTargetDistanceKm: { type: 'number' },
    coachSignoff: { type: 'string' },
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
              'Optional strength/stability routine in clean Markdown with a short bold header line followed by a `- ` bullet list (one exercise per line), or empty string "" if none (never "None" or "N/A").',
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
  generatorMode: 'antigravity_cli' | 'gemini' | 'demo_fallback';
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
  const provider = getAiProvider();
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

  // 1. Primary personal mode: Antigravity CLI (Google AI Pro plan + Gemini 4 Neon)
  if (provider === 'antigravity_cli') {
    const agyCliPath = getAgyCliPath();
    const agyModel = getAgyModel();

    if (!isAgyCliInstalled(agyCliPath)) {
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
          modelUsed: 'local-preview (agy CLI not found)',
        };
      }
      throw new Error(
        `Antigravity CLI not found at "${agyCliPath}". Install agy or update its path in Config.`
      );
    }

    const { data } = await runAgyStructuredPrompt<
      Omit<WeeklyReviewAnalysis, 'plan'> & {
        plan: Array<Omit<PlannedWorkout, 'id' | 'completed'>>;
      }
    >({
      prompt,
      jsonSchema: weeklyReviewJsonSchema,
      model: agyModel,
      agyCliPath,
    });

    return {
      analysis: normalizeParsedAnalysis(data, nextSevenDays),
      generatorMode: 'antigravity_cli',
      modelUsed: getModelDisplayLabel(agyModel),
    };
  }

  // 2. Optional fallback: Gemini Developer API (@google/genai)
  const { key } = getEffectiveGeminiKey();
  const model = getGeminiModel();

  if (!key) {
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
        modelUsed: 'local-preview (no GEMINI_API_KEY)',
      };
    }
    throw new Error(
      'GEMINI_API_KEY is not configured. Switch to Antigravity CLI (Google AI Pro) or add a Gemini API key in Config.'
    );
  }

  const ai = new GoogleGenAI({ apiKey: key });

  const response = await ai.models.generateContent({
    model,
    contents: prompt,
    config: {
      temperature: 0.4,
      responseMimeType: 'application/json',
      responseSchema: weeklyReviewResponseSchema,
    },
  });

  if (!response.text) {
    throw new Error('Gemini returned an empty response.');
  }

  const parsed = JSON.parse(response.text) as Omit<WeeklyReviewAnalysis, 'plan'> & {
    plan: Array<Omit<PlannedWorkout, 'id' | 'completed'>>;
  };

  return {
    analysis: normalizeParsedAnalysis(parsed, nextSevenDays),
    generatorMode: 'gemini',
    modelUsed: model,
  };
}
