import type { StravaRun } from '../../shared/types.js';

function daysAgoIso(daysAgo: number, hour: number, minute = 0): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

export const DEMO_UNAVAILABLE_IN_PRODUCTION_MESSAGE =
  'Demo data is not available in production.';

/** Synthetic demo runs are only available outside production (local development and tests). */
export function isDemoDataAvailable(): boolean {
  return process.env.NODE_ENV !== 'production';
}

export function getDemoRuns(lookbackDays = 7): StravaRun[] {
  if (!isDemoDataAvailable()) {
    throw new Error(DEMO_UNAVAILABLE_IN_PRODUCTION_MESSAGE);
  }
  const allDemoRuns: StravaRun[] = [
    {
      id: 'demo-run-1',
      name: 'Monday Aerobic Shakeout',
      sportType: 'Run',
      startDate: daysAgoIso(6, 6, 45),
      distanceMeters: 7420,
      movingTimeSeconds: 2490,
      elapsedTimeSeconds: 2530,
      totalElevationGainMeters: 42,
      averageSpeedMps: 7420 / 2490,
      maxSpeedMps: 3.65,
      averageHeartrate: 141,
      maxHeartrate: 153,
      averageCadence: 86,
      sufferScore: 34,
      workoutType: 'easy',
      description: 'Legs felt a bit heavy for the first mile, settled into smooth Zone 2 rhythm.',
      perceivedExertion: 4,
      splits: [
        { splitNumber: 1, distanceMeters: 1609, elapsedSeconds: 552, averageSpeedMps: 2.91, elevationDiffMeters: 8, averageHeartrate: 134 },
        { splitNumber: 2, distanceMeters: 1609, elapsedSeconds: 540, averageSpeedMps: 2.98, elevationDiffMeters: 12, averageHeartrate: 140 },
        { splitNumber: 3, distanceMeters: 1609, elapsedSeconds: 536, averageSpeedMps: 3.00, elevationDiffMeters: -6, averageHeartrate: 143 },
        { splitNumber: 4, distanceMeters: 1609, elapsedSeconds: 531, averageSpeedMps: 3.03, elevationDiffMeters: 15, averageHeartrate: 146 },
      ],
      source: 'demo',
    },
    {
      id: 'demo-run-2',
      name: 'Threshold Cruise Intervals (4 x 1 mi)',
      sportType: 'Run',
      startDate: daysAgoIso(5, 7, 5),
      distanceMeters: 11260,
      movingTimeSeconds: 3250,
      elapsedTimeSeconds: 3520,
      totalElevationGainMeters: 54,
      averageSpeedMps: 11260 / 3250,
      maxSpeedMps: 4.48,
      averageHeartrate: 164,
      maxHeartrate: 181,
      averageCadence: 90,
      sufferScore: 98,
      workoutType: 'workout',
      description: '1.5 mi warmup, 4 x 1 mi @ ~7:05/mi w/ 90s jog recovery, 1.5 mi cooldown. Rep 4 drifted slightly.',
      perceivedExertion: 8,
      splits: [
        { splitNumber: 1, distanceMeters: 1609, elapsedSeconds: 530, averageSpeedMps: 3.04, elevationDiffMeters: 4, averageHeartrate: 142 },
        { splitNumber: 2, distanceMeters: 1609, elapsedSeconds: 422, averageSpeedMps: 3.81, elevationDiffMeters: 6, averageHeartrate: 168 },
        { splitNumber: 3, distanceMeters: 1609, elapsedSeconds: 425, averageSpeedMps: 3.79, elevationDiffMeters: 10, averageHeartrate: 172 },
        { splitNumber: 4, distanceMeters: 1609, elapsedSeconds: 428, averageSpeedMps: 3.76, elevationDiffMeters: 8, averageHeartrate: 176 },
        { splitNumber: 5, distanceMeters: 1609, elapsedSeconds: 436, averageSpeedMps: 3.69, elevationDiffMeters: 12, averageHeartrate: 179 },
      ],
      source: 'demo',
    },
    {
      id: 'demo-run-3',
      name: 'Midweek Recovery Loop + 4 Strides',
      sportType: 'Run',
      startDate: daysAgoIso(3, 17, 30),
      distanceMeters: 8360,
      movingTimeSeconds: 2770,
      elapsedTimeSeconds: 2815,
      totalElevationGainMeters: 68,
      averageSpeedMps: 8360 / 2770,
      maxSpeedMps: 4.92,
      averageHeartrate: 145,
      maxHeartrate: 165,
      averageCadence: 87,
      sufferScore: 46,
      workoutType: 'easy',
      description: 'Felt snappy on the 20s strides at the end; slight tightness in left calf on the last uphill.',
      perceivedExertion: 5,
      source: 'demo',
    },
    {
      id: 'demo-run-4',
      name: 'Park Rolling Hills Progression',
      sportType: 'TrailRun',
      startDate: daysAgoIso(2, 7, 15),
      distanceMeters: 9650,
      movingTimeSeconds: 3040,
      elapsedTimeSeconds: 3110,
      totalElevationGainMeters: 185,
      averageSpeedMps: 9650 / 3040,
      maxSpeedMps: 4.15,
      averageHeartrate: 156,
      maxHeartrate: 174,
      averageCadence: 88,
      sufferScore: 79,
      workoutType: 'default',
      description: 'Started easy and closed final 2 miles at half-marathon effort over rolling trails.',
      perceivedExertion: 7,
      source: 'demo',
    },
    {
      id: 'demo-run-5',
      name: 'Sunday Long Run — Riverfront Trail',
      sportType: 'Run',
      startDate: daysAgoIso(1, 7, 30),
      distanceMeters: 17700,
      movingTimeSeconds: 5760,
      elapsedTimeSeconds: 5910,
      totalElevationGainMeters: 126,
      averageSpeedMps: 17700 / 5760,
      maxSpeedMps: 3.92,
      averageHeartrate: 152,
      maxHeartrate: 169,
      averageCadence: 87,
      sufferScore: 124,
      workoutType: 'long',
      description: 'Fueled with 1 gel at 45 min. Held steady aerobic effort until mile 9 where HR drifted up ~7 bpm.',
      perceivedExertion: 7,
      splits: [
        { splitNumber: 1, distanceMeters: 1609, elapsedSeconds: 545, averageSpeedMps: 2.95, elevationDiffMeters: 5, averageHeartrate: 138 },
        { splitNumber: 2, distanceMeters: 1609, elapsedSeconds: 534, averageSpeedMps: 3.01, elevationDiffMeters: 10, averageHeartrate: 144 },
        { splitNumber: 3, distanceMeters: 1609, elapsedSeconds: 526, averageSpeedMps: 3.06, elevationDiffMeters: 14, averageHeartrate: 148 },
        { splitNumber: 4, distanceMeters: 1609, elapsedSeconds: 522, averageSpeedMps: 3.08, elevationDiffMeters: 18, averageHeartrate: 153 },
        { splitNumber: 5, distanceMeters: 1609, elapsedSeconds: 519, averageSpeedMps: 3.10, elevationDiffMeters: 12, averageHeartrate: 159 },
        { splitNumber: 6, distanceMeters: 1609, elapsedSeconds: 524, averageSpeedMps: 3.07, elevationDiffMeters: 9, averageHeartrate: 164 },
      ],
      source: 'demo',
    },
    // Earlier weeks runs (for 14-day & 21-day initial baseline lookback support)
    {
      id: 'demo-run-prev-0',
      name: 'Prior Week Easy Aerobic Loop',
      sportType: 'Run',
      startDate: daysAgoIso(13, 6, 50),
      distanceMeters: 7800,
      movingTimeSeconds: 2640,
      elapsedTimeSeconds: 2700,
      totalElevationGainMeters: 48,
      averageSpeedMps: 7800 / 2640,
      averageHeartrate: 143,
      maxHeartrate: 155,
      averageCadence: 86,
      sufferScore: 36,
      workoutType: 'easy',
      source: 'demo',
    },
    {
      id: 'demo-run-prev-1',
      name: 'Prior Week Tempo Builder',
      sportType: 'Run',
      startDate: daysAgoIso(11, 7, 0),
      distanceMeters: 9800,
      movingTimeSeconds: 2940,
      elapsedTimeSeconds: 3010,
      totalElevationGainMeters: 62,
      averageSpeedMps: 9800 / 2940,
      averageHeartrate: 161,
      maxHeartrate: 177,
      averageCadence: 89,
      sufferScore: 84,
      workoutType: 'workout',
      source: 'demo',
    },
    {
      id: 'demo-run-prev-2',
      name: 'Prior Week Long Aerobic Run',
      sportType: 'Run',
      startDate: daysAgoIso(8, 8, 0),
      distanceMeters: 16100,
      movingTimeSeconds: 5340,
      elapsedTimeSeconds: 5450,
      totalElevationGainMeters: 110,
      averageSpeedMps: 16100 / 5340,
      averageHeartrate: 149,
      maxHeartrate: 164,
      averageCadence: 86,
      sufferScore: 108,
      workoutType: 'long',
      source: 'demo',
    },
    {
      id: 'demo-run-w3-1',
      name: '3 Weeks Ago Easy Out-and-Back',
      sportType: 'Run',
      startDate: daysAgoIso(19, 7, 10),
      distanceMeters: 8050,
      movingTimeSeconds: 2760,
      elapsedTimeSeconds: 2810,
      totalElevationGainMeters: 52,
      averageSpeedMps: 8050 / 2760,
      averageHeartrate: 144,
      maxHeartrate: 157,
      averageCadence: 86,
      sufferScore: 39,
      workoutType: 'easy',
      source: 'demo',
    },
    {
      id: 'demo-run-w3-2',
      name: '3 Weeks Ago Progression Run',
      sportType: 'Run',
      startDate: daysAgoIso(17, 6, 45),
      distanceMeters: 10460,
      movingTimeSeconds: 3240,
      elapsedTimeSeconds: 3300,
      totalElevationGainMeters: 74,
      averageSpeedMps: 10460 / 3240,
      averageHeartrate: 158,
      maxHeartrate: 174,
      averageCadence: 88,
      sufferScore: 76,
      workoutType: 'workout',
      source: 'demo',
    },
    {
      id: 'demo-run-w3-3',
      name: '3 Weeks Ago Sunday Long Run',
      sportType: 'Run',
      startDate: daysAgoIso(15, 7, 45),
      distanceMeters: 14800,
      movingTimeSeconds: 4980,
      elapsedTimeSeconds: 5100,
      totalElevationGainMeters: 98,
      averageSpeedMps: 14800 / 4980,
      averageHeartrate: 148,
      maxHeartrate: 163,
      averageCadence: 86,
      sufferScore: 96,
      workoutType: 'long',
      source: 'demo',
    },
  ];

  // Synthesize deterministic older weeks (weeks 4..24) when longer assessment lookbacks are requested
  const totalWeeksNeeded = Math.min(24, Math.ceil(lookbackDays / 7));
  for (let weekIdx = 4; weekIdx <= totalWeeksNeeded; weekIdx++) {
    const baseDaysAgo = (weekIdx - 1) * 7;
    const isCutback = weekIdx % 4 === 0;
    const scale = isCutback ? 0.8 : Math.max(0.72, 1 - (weekIdx - 3) * 0.025);
    const weeklyTemplates = [
      {
        dayOffset: 5,
        name: `Week -${weekIdx} Aerobic Base Run`,
        dist: Math.round(7800 * scale),
        speed: 2.95,
        hr: 144,
        elev: 45,
        workoutType: 'easy',
      },
      {
        dayOffset: 3,
        name: `Week -${weekIdx} Tempo / Strides`,
        dist: Math.round(9800 * scale),
        speed: 3.3,
        hr: 160,
        elev: 62,
        workoutType: 'workout',
      },
      {
        dayOffset: 1,
        name: `Week -${weekIdx} Sunday Long Run`,
        dist: Math.round(15200 * scale),
        speed: 3.0,
        hr: 150,
        elev: 105,
        workoutType: 'long',
      },
    ];
    for (let j = 0; j < weeklyTemplates.length; j++) {
      const t = weeklyTemplates[j];
      const movingSec = Math.round(t.dist / t.speed);
      allDemoRuns.push({
        id: `demo-run-w${weekIdx}-${j + 1}`,
        name: t.name,
        sportType: 'Run',
        startDate: daysAgoIso(baseDaysAgo + t.dayOffset, 7, 15),
        distanceMeters: t.dist,
        movingTimeSeconds: movingSec,
        elapsedTimeSeconds: movingSec + 60,
        totalElevationGainMeters: t.elev,
        averageSpeedMps: t.dist / movingSec,
        averageHeartrate: t.hr,
        maxHeartrate: t.hr + 14,
        averageCadence: 86,
        sufferScore: Math.round(movingSec / 55),
        workoutType: t.workoutType,
        source: 'demo',
      });
    }
  }

  const cutoff = Date.now() - lookbackDays * 86400_000;
  return allDemoRuns
    .filter((r) => new Date(r.startDate).getTime() >= cutoff)
    .sort((a, b) => new Date(b.startDate).getTime() - new Date(a.startDate).getTime());
}
