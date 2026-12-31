#!/usr/bin/env node
import path from 'node:path';
import {
  TODAY_ISO,
  addDaysIso,
  fmtDist,
  fmtElev,
  fmtElevDiff,
  fmtPace,
  fmtWeather,
  getWeekStartIso,
  parseCliArgs,
  readJson,
  units,
} from './_lib.mjs';

const runs = readJson(path.join('context', 'runs.json'), []) || [];
const { hasFlag, getOpt } = parseCliArgs();

// Runs may be tagged with one of these (demo runs are); anything else is an untagged run.
const RUN_TAGS = { race: 'race', long: 'long run', workout: 'workout' };

function getRunDate(r) {
  return r.date || (r.startDateLocal || '').slice(0, 10);
}

let filtered = runs;
if (hasFlag('--window')) {
  filtered = filtered.filter((r) => r.inReviewWindow);
}
if (hasFlag('--new')) {
  filtered = filtered.filter((r) => r.addedSinceInitial || r.updatedSinceInitial);
}
const daysOpt = getOpt('--days');
if (daysOpt) {
  const days = Number(daysOpt);
  if (Number.isFinite(days) && days > 0) {
    const baseToday = TODAY_ISO || new Date().toISOString().slice(0, 10);
    const cutoffDate = addDaysIso(baseToday, -(Math.max(1, Math.floor(days)) - 1));
    filtered = filtered.filter((r) => {
      const rd = getRunDate(r);
      return rd && rd >= cutoffDate;
    });
  }
}
const searchOpt = getOpt('--search');
if (searchOpt) {
  const q = searchOpt.toLowerCase();
  filtered = filtered.filter(
    (r) =>
      (r.name || '').toLowerCase().includes(q) ||
      (r.description || '').toLowerCase().includes(q) ||
      (r.sportType || '').toLowerCase().includes(q) ||
      getRunDate(r).toLowerCase().includes(q) ||
      (r.dayOfWeek || '').toLowerCase().includes(q) ||
      (Array.isArray(r.notes) && r.notes.some((n) => (n.content || '').toLowerCase().includes(q)))
  );
}
const idOpt = getOpt('--id');
if (idOpt) {
  filtered = filtered.filter((r) => r.id === idOpt);
}

if (hasFlag('--summary')) {
  const totalMin = Math.round(filtered.reduce((a, r) => a + r.movingTimeSeconds, 0) / 60);
  const totalMeters = filtered.reduce((a, r) => a + r.distanceMeters, 0);
  const totalElev = filtered.reduce((a, r) => a + r.totalElevationGainMeters, 0);
  const hrRuns = filtered.filter((r) => typeof r.averageHeartrate === 'number');
  const avgHr = hrRuns.length
    ? Math.round(hrRuns.reduce((a, r) => a + r.averageHeartrate, 0) / hrRuns.length)
    : null;
  console.log(
    `Runs: ${filtered.length} | Time: ${totalMin}m | Distance: ${fmtDist(totalMeters)} | Elev: ${fmtElev(totalElev)}${avgHr ? ` | Avg HR: ${avgHr} bpm` : ''}`
  );
  const byWeek = new Map();
  for (const r of filtered) {
    const rd = getRunDate(r);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rd)) continue;
    const key = getWeekStartIso(rd);
    const cur = byWeek.get(key) || { count: 0, sec: 0, meters: 0 };
    cur.count += 1;
    cur.sec += r.movingTimeSeconds;
    cur.meters += r.distanceMeters;
    byWeek.set(key, cur);
  }
  // Averages over finished weeks only, counting weeks without runs, so nobody has to add them up.
  if (filtered.length > 0 && TODAY_ISO) {
    const firstWeek = Array.from(byWeek.keys()).sort()[0];
    const currentWeek = getWeekStartIso(TODAY_ISO);
    const lastWeek = addDaysIso(currentWeek, 6) === TODAY_ISO ? currentWeek : addDaysIso(currentWeek, -7);
    for (const weeks of [4, 8, 12]) {
      const from = addDaysIso(lastWeek, -7 * (weeks - 1));
      // The first logged week may be cut off by the start of the history.
      if (!firstWeek || from <= firstWeek) break;
      const inRange = Array.from(byWeek.entries()).filter(([wk]) => wk >= from && wk <= lastWeek);
      const total = (pick) => inRange.reduce((a, [, st]) => a + pick(st), 0) / weeks;
      console.log(
        `Last ${weeks} full weeks, per week: ${total((st) => st.count).toFixed(1)} runs, ${Math.round(total((st) => st.sec) / 60)}m, ${fmtDist(total((st) => st.meters))}`
      );
    }
  }
  for (const [wk, st] of Array.from(byWeek.entries()).sort((a, b) => b[0].localeCompare(a[0]))) {
    console.log(
      `- Week of ${wk}..${addDaysIso(wk, 6)}: ${st.count} runs, ${Math.round(st.sec / 60)}m, ${fmtDist(st.meters)}`
    );
  }
  process.exit(0);
}

const limit = Number(getOpt('--limit')) || (idOpt ? 1 : 20);
const showSplits = hasFlag('--splits') || Boolean(idOpt);
const slice = filtered.slice(0, limit);

if (slice.length === 0) {
  console.log('No matching runs found.');
  process.exit(0);
}

for (const r of slice) {
  const min = Math.round(r.movingTimeSeconds / 60);
  const hr = r.averageHeartrate
    ? ` | HR ${Math.round(r.averageHeartrate)}${r.maxHeartrate ? `/${Math.round(r.maxHeartrate)}` : ''}`
    : '';
  const cadence = typeof r.cadenceSpm === 'number' ? ` | Cadence ${r.cadenceSpm} spm` : '';
  const effort = r.perceivedExertion > 0 ? ` | RPE ${r.perceivedExertion}/10` : '';
  const weather = fmtWeather(r);
  const tag = RUN_TAGS[r.workoutType] ? `, tagged ${RUN_TAGS[r.workoutType]}` : '';
  const flags = [
    r.inReviewWindow ? 'window' : '',
    r.addedSinceInitial ? 'NEW' : r.updatedSinceInitial ? 'UPDATED' : '',
    r.correction ? 'CORRECTED' : '',
  ]
    .filter(Boolean)
    .join(', ');
  const dateStamp = [
    getRunDate(r),
    r.dayOfWeek ? r.dayOfWeek.slice(0, 3) : '',
    r.startTimeLocal || '',
  ]
    .filter(Boolean)
    .join(' ');
  console.log(
    `[${dateStamp}] (id=${r.id}${flags ? `, ${flags}` : ''}) "${r.name}" (${r.sportType}${tag}) ${min}m, ${fmtDist(r.distanceMeters)} @ ${fmtPace(r.averageSpeedMps)}, ${fmtElev(r.totalElevationGainMeters)}${hr}${cadence}${effort}${weather ? ` | ${weather}` : ''}`
  );
  if (r.correction) {
    const orig = r.correction.original;
    const origMin = Math.round(orig.movingTimeSeconds / 60);
    const origHr = orig.averageHeartrate
      ? ` | HR ${Math.round(orig.averageHeartrate)}${orig.maxHeartrate ? `/${Math.round(orig.maxHeartrate)}` : ''}`
      : '';
    console.log(`  Correction: ${r.correction.reason}`);
    console.log(
      `  Original (synced): ${origMin}m, ${fmtDist(orig.distanceMeters)} @ ${fmtPace(orig.averageSpeedMps)}, ${fmtElev(orig.totalElevationGainMeters)}${origHr}`
    );
  }
  if (idOpt) {
    console.log(
      `  Exact: distanceMeters=${Math.round(r.distanceMeters)}, movingTimeSeconds=${Math.round(r.movingTimeSeconds)}, elapsedTimeSeconds=${Math.round(r.elapsedTimeSeconds)}, totalElevationGainMeters=${Math.round(r.totalElevationGainMeters)}`
    );
    if (r.correction?.original) {
      const orig = r.correction.original;
      console.log(
        `  Exact Original: distanceMeters=${Math.round(orig.distanceMeters)}, movingTimeSeconds=${Math.round(orig.movingTimeSeconds)}, elapsedTimeSeconds=${Math.round(orig.elapsedTimeSeconds)}, totalElevationGainMeters=${Math.round(orig.totalElevationGainMeters)}`
      );
    }
  }
  if (r.ownWorkout) {
    const { title, workoutType, steps, stepResults } = r.ownWorkout;
    console.log(`  Own workout: "${title}" (${workoutType})${steps ? `: ${steps.join('; ')}` : ''}`);
    for (const line of stepResults || []) console.log(`    ${line}`);
  }
  if (r.description) {
    console.log(`  Notes: ${r.description}`);
  }
  if (Array.isArray(r.notes) && r.notes.length > 0) {
    for (const n of r.notes) {
      const dt = n.date || '';
      console.log(`  Run Note (id=${n.id}${dt ? `, ${dt}` : ''}): ${n.content}`);
    }
  }
  const perMile = units === 'mi' && Array.isArray(r.mileSplits) && r.mileSplits.length > 0;
  const splits = perMile ? r.mileSplits : r.splits;
  if (showSplits && Array.isArray(splits) && splits.length > 0) {
    const parts = splits.map(
      (s) =>
        `#${s.splitNumber}:${fmtPace(s.averageSpeedMps)}${s.averageHeartrate ? `@${Math.round(s.averageHeartrate)}` : ''}${typeof s.elevationDiffMeters === 'number' ? `(${fmtElevDiff(s.elevationDiffMeters)})` : ''}`
    );
    const splitsLabel =
      r.correction &&
      (r.correction.overrides?.distanceMeters !== undefined ||
        r.correction.overrides?.movingTimeSeconds !== undefined)
        ? `Splits per ${perMile ? 'mile' : 'km'} (raw watch)`
        : `Splits per ${perMile ? 'mile' : 'km'}`;
    console.log(`  ${splitsLabel}: ${parts.join(', ')}`);
  }
}
