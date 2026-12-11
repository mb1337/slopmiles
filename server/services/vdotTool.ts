/**
 * Source for the coach workspace's `tools/vdot.mjs` lookup tool.
 *
 * VDOT math is based on "Oxygen Power: Performance Tables for Distance Runners"
 * by Jack Daniels and Jimmy Gilbert (ported from slopmiles-old2 packages/domain/src/vdot.ts).
 *
 * The script is plain JavaScript written without template literals so it can live in
 * String.raw. It is a self-contained ES module that reads `profile.json` (for units),
 * `vdot.json` (the saved VDOT), and `context/runs.json` (for `--run`) from the workspace root.
 */
export function buildVdotToolSource(options: { todayIso: string; staleDays: number }): string {
  return [
    '#!/usr/bin/env node',
    `const TODAY_ISO = ${JSON.stringify(options.todayIso)};`,
    `const STALE_DAYS = ${JSON.stringify(options.staleDays)};`,
    VDOT_TOOL_BODY,
  ].join('\n');
}

const VDOT_TOOL_BODY = String.raw`
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (rel, fallback) => {
  const p = path.join(root, rel);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fallback;
};
const profile = readJson('profile.json', {});
const saved = (() => {
  try {
    const v = readJson('vdot.json', {});
    return v && typeof v.value === 'number' ? v : null;
  } catch {
    return null;
  }
})();
const units = profile.units === 'km' ? 'km' : 'mi';
const MILE = 1609.344;
const UNIT_METERS = units === 'mi' ? MILE : 1000;

// ---------------------------------------------------------------------------
// Daniels/Gilbert VDOT model. Distances in meters, times in minutes internally.
// ---------------------------------------------------------------------------
const C = {
  vo2Cost: { a: 0.000104, b: 0.182258, c: -4.6 },
  intensity: { p0: 0.8, p1: 0.2989558, p2: 0.1894393, k1: -0.1932605, k2: -0.012778 },
  velocity: { a: -0.007546, b: 5.000663, c: 29.54 },
};

const ZONES = [
  { key: 'E', label: 'Easy', intensity: 0.62 },
  { key: 'C', label: 'Cruise', intensity: 0.7 },
  { key: 'M', label: 'Marathon', intensity: 0.82 },
  { key: 'T', label: 'Threshold', intensity: 0.88 },
  { key: 'I', label: 'Interval', intensity: 0.97 },
  { key: 'R', label: 'Repetition', intensity: 1.06 },
];

function vo2CostByVelocity(v) {
  return C.vo2Cost.a * v * v + C.vo2Cost.b * v + C.vo2Cost.c;
}
function vo2Cost(d, t) {
  return vo2CostByVelocity(d / t);
}
function vo2CostDt(d, t) {
  return (-2 * C.vo2Cost.a * d * d) / Math.pow(t, 3) - (C.vo2Cost.b * d) / (t * t);
}
function intensityAt(t) {
  const k = C.intensity;
  return k.p1 * Math.exp(k.k1 * t) + k.p2 * Math.exp(k.k2 * t) + k.p0;
}
function intensityDt(t) {
  const k = C.intensity;
  return k.k1 * k.p1 * Math.exp(k.k1 * t) + k.k2 * k.p2 * Math.exp(k.k2 * t);
}
function velocityAt(vdot, intensity) {
  const vo2 = vdot * intensity;
  return C.velocity.a * vo2 * vo2 + C.velocity.b * vo2 + C.velocity.c;
}

function vdotFromRace(distanceMeters, timeSeconds) {
  const t = timeSeconds / 60;
  return vo2Cost(distanceMeters, t) / intensityAt(t);
}

function vdotFromPace(secondsPerMeter, zoneKey) {
  const zone = ZONES.find((z) => z.key === zoneKey);
  return vo2CostByVelocity(60 / secondsPerMeter) / zone.intensity;
}

// Seconds per meter.
function zonePace(vdot, intensity) {
  return 60 / velocityAt(vdot, intensity);
}

// Newton's method on vo2Cost(d, t) / vdot - intensity(t) = 0. Returns seconds.
function projectedRaceSeconds(vdot, d) {
  let t = d / 280;
  for (let i = 0; i < 1000; i += 1) {
    const check = vo2Cost(d, t) / vdot - intensityAt(t);
    if (Math.abs(check) < 0.0001) return t * 60;
    const deriv = vo2CostDt(d, t) / vdot - intensityDt(t);
    if (!Number.isFinite(deriv) || deriv === 0) break;
    const diff = check / deriv;
    t -= diff;
    if (t <= 0 || !Number.isFinite(t)) t = 0.1;
    if (Math.abs(diff) < 0.001) return t * 60;
  }
  throw new Error('Failed to converge on a projected race time');
}

// ---------------------------------------------------------------------------
// Parsing & formatting
// ---------------------------------------------------------------------------
const NAMED_DISTANCES = [
  { names: ['1500', '1500m'], meters: 1500, label: '1500m' },
  { names: ['mile', '1mi', '1mile'], meters: MILE, label: 'Mile' },
  { names: ['3k', '3000', '3000m'], meters: 3000, label: '3K' },
  { names: ['2mi', '2mile'], meters: 2 * MILE, label: '2 Mile' },
  { names: ['5k', '5000', '5000m'], meters: 5000, label: '5K' },
  { names: ['8k'], meters: 8000, label: '8K' },
  { names: ['5mi', '5mile'], meters: 5 * MILE, label: '5 Mile' },
  { names: ['10k', '10000', '10000m'], meters: 10000, label: '10K' },
  { names: ['15k'], meters: 15000, label: '15K' },
  { names: ['10mi', '10mile'], meters: 10 * MILE, label: '10 Mile' },
  { names: ['half', 'halfmarathon', 'hm', '13.1', '13.1mi', '21.1k', '21.0975k'], meters: 21097.5, label: 'Half Marathon' },
  { names: ['marathon', 'full', 'fm', '26.2', '26.2mi', '42.2k', '42.195k'], meters: 42195, label: 'Marathon' },
];
const EQUIVALENT_LABELS = ['1500m', 'Mile', '3K', '5K', '8K', '10K', '15K', '10 Mile', 'Half Marathon', 'Marathon'];

function parseDistance(raw) {
  const s = String(raw).trim().toLowerCase().replace(/[\s_-]+/g, '');
  const named = NAMED_DISTANCES.find((d) => d.names.includes(s));
  if (named) return named.meters;
  const m = s.match(/^(\d+(?:\.\d+)?)(m|meters?|km|k|mi|miles?)$/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2];
  if (unit === 'm' || unit.startsWith('meter')) return n;
  if (unit === 'km' || unit === 'k') return n * 1000;
  return n * MILE;
}

// Accepts h:mm:ss, mm:ss, or plain seconds.
function parseDuration(raw) {
  const s = String(raw).trim();
  if (!/^\d+(?::\d{1,2}(?:\.\d+)?){0,2}$|^\d+(?:\.\d+)?$/.test(s)) return null;
  const parts = s.split(':').map(Number);
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

// Pace like "7:30", "7:30/mi", "4:40/km". Returns seconds per meter.
function parsePace(raw) {
  const m = String(raw).trim().toLowerCase().match(/^([\d:.]+)\s*(?:\/\s*(mi|mile|km|k))?$/);
  if (!m) return null;
  const secs = parseDuration(m[1]);
  if (!secs || secs <= 0) return null;
  const unit = m[2] ? (m[2].startsWith('k') ? 'km' : 'mi') : units;
  return secs / (unit === 'mi' ? MILE : 1000);
}

function fmtClock(totalSeconds) {
  const t = Math.round(totalSeconds);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? h + ':' + String(m).padStart(2, '0') + ':' + ss : m + ':' + ss;
}
function fmtPace(secondsPerMeter) {
  return fmtClock(secondsPerMeter * UNIT_METERS) + '/' + units;
}
function fmtDist(meters) {
  return units === 'mi' ? (meters / MILE).toFixed(2) + ' mi' : (meters / 1000).toFixed(2) + ' km';
}

function printReport(vdot) {
  console.log('VDOT: ' + vdot.toFixed(1));
  console.log('');
  console.log('Training paces (per ' + units + '; T/I/R also per 400m):');
  for (const z of ZONES) {
    const pace = zonePace(vdot, z.intensity);
    const per400 = z.key === 'I' || z.key === 'R' || z.key === 'T' ? '  (' + fmtClock(pace * 400) + '/400m)' : '';
    console.log('  ' + z.key + ' ' + (z.label + ':').padEnd(12) + fmtPace(pace) + per400);
  }
  console.log('');
  console.log('Equivalent race times:');
  for (const label of EQUIVALENT_LABELS) {
    const d = NAMED_DISTANCES.find((x) => x.label === label);
    const secs = projectedRaceSeconds(vdot, d.meters);
    console.log('  ' + (label + ':').padEnd(15) + fmtClock(secs).padStart(8) + '  (' + fmtPace(secs / d.meters) + ')');
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const USAGE = [
  'Usage (paces print in ' + units + ' per profile.json):',
  '  node tools/vdot.mjs',
  '      Saved VDOT from vdot.json with its training paces and equivalent race times',
  '  node tools/vdot.mjs --history',
  '      Past VDOT changes, newest first (local time)',
  '  node tools/vdot.mjs --distance <5k|10k|half|marathon|mile|8km|10mi|...> --time <h:mm:ss|mm:ss>',
  '      VDOT from a race result, plus training paces and equivalent race times',
  '  node tools/vdot.mjs --run <runId> [--elapsed]',
  '      VDOT from a logged run (moving time by default; --elapsed uses elapsed time)',
  '  node tools/vdot.mjs --vdot <number>',
  '      Training paces and equivalent race times for a VDOT',
  '  node tools/vdot.mjs --pace <m:ss[/mi|/km]> --zone <E|C|M|T|I|R>',
  '      VDOT implied by running a given pace in a training zone',
  '  node tools/vdot.mjs --vdot <number> --predict <distance>',
  '      Projected finish time for one distance',
].join('\n');

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getOpt = (f) => {
  const idx = args.indexOf(f);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
};
function fail(msg) {
  console.error('Error: ' + msg + '\n\n' + USAGE);
  process.exit(1);
}
function ensureReasonable(vdot) {
  if (!Number.isFinite(vdot) || vdot < 20 || vdot > 90) {
    fail('Computed VDOT ' + (Number.isFinite(vdot) ? vdot.toFixed(1) : String(vdot)) + ' is outside the supported 20–90 range; check the inputs.');
  }
  return vdot;
}

function ageDays(dateIso) {
  if (!TODAY_ISO || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateIso))) return null;
  return Math.round((Date.parse(TODAY_ISO + 'T12:00:00Z') - Date.parse(dateIso + 'T12:00:00Z')) / 86400000);
}
function describeSaved() {
  const age = ageDays(saved.effortDate);
  const ageText = age === null ? '' : ', ' + age + ' days ago';
  let line = 'Saved VDOT: ' + saved.value.toFixed(1) + ' (' + saved.source + ': ' + saved.detail + ', ' + saved.effortDate + ageText + ')';
  if (age !== null && age > STALE_DAYS) {
    line += '\nWarning: based on an effort more than ' + Math.round(STALE_DAYS / 7) + ' weeks old; consider updating it from a recent race, time trial, or workouts.';
  }
  return line;
}

if (hasFlag('--help') || hasFlag('-h')) {
  console.log(USAGE);
  process.exit(0);
}
if (hasFlag('--history')) {
  const history = readJson(path.join('context', 'vdot_history.json'), []);
  if (!Array.isArray(history) || history.length === 0) {
    console.log('No VDOT changes recorded yet.');
    process.exit(0);
  }
  console.log('VDOT history (newest first):');
  history.forEach((h, i) => {
    const who = 'set by ' + (h.setBy === 'athlete' ? 'athlete' : 'coach');
    if (typeof h.value !== 'number') {
      console.log('  ' + h.recordedAt + '  cleared (' + (h.setBy === 'athlete' ? 'by athlete' : 'by coach') + ')');
      return;
    }
    const older = history.slice(i + 1).find((x) => typeof x.value === 'number');
    const delta = older ? ' (' + (h.value - older.value >= 0 ? '+' : '') + (h.value - older.value).toFixed(1) + ')' : '';
    console.log(
      '  ' + h.recordedAt + '  ' + h.value.toFixed(1) + delta + '  ' + (h.source || '?') + ': ' + (h.detail || '') +
        (h.effortDate ? ', effort ' + h.effortDate : '') + (h.runId ? ', run ' + h.runId : '') + ' · ' + who
    );
  });
  process.exit(0);
}

if (args.length === 0) {
  if (!saved) {
    console.log('No VDOT saved yet (vdot.json is empty).\n\n' + USAGE);
    process.exit(0);
  }
  console.log(describeSaved());
  console.log('');
  printReport(saved.value);
  process.exit(0);
}

let vdot = null;
const vdotOpt = getOpt('--vdot');
const runOpt = getOpt('--run');
const distanceOpt = getOpt('--distance');
const timeOpt = getOpt('--time');
const paceOpt = getOpt('--pace');
const predictOpt = getOpt('--predict');

if (vdotOpt !== null) {
  vdot = Number(vdotOpt);
  if (!Number.isFinite(vdot) || vdot < 20 || vdot > 90) fail('--vdot must be a number between 20 and 90');
} else if (runOpt !== null) {
  const runs = readJson(path.join('context', 'runs.json'), []);
  const run = runs.find((r) => r.id === runOpt);
  if (!run) fail('No run with id "' + runOpt + '" (look up exact ids with node tools/runs.mjs)');
  const useElapsed = hasFlag('--elapsed');
  const secs = useElapsed ? run.elapsedTimeSeconds : run.movingTimeSeconds;
  if (!(run.distanceMeters > 0) || !(secs > 0)) fail('Run ' + runOpt + ' is missing distance or time');
  console.log(
    'Run: ' + (run.date || '') + ' ' + (run.name || '') + ' (id=' + run.id + ')' + (run.correction ? ' [CORRECTED]' : '')
  );
  console.log(
    'Using ' + fmtDist(run.distanceMeters) + ' in ' + fmtClock(secs) + ' (' + (useElapsed ? 'elapsed' : 'moving') + ' time' +
      (!useElapsed && run.elapsedTimeSeconds > secs ? '; elapsed was ' + fmtClock(run.elapsedTimeSeconds) + ', use --elapsed for races' : '') +
      ')'
  );
  console.log('Note: VDOT is only meaningful for all-out efforts (races, time trials). Training runs understate fitness.');
  console.log('');
  vdot = ensureReasonable(vdotFromRace(run.distanceMeters, secs));
} else if (distanceOpt !== null || timeOpt !== null) {
  if (distanceOpt === null || timeOpt === null) fail('--distance and --time must be given together');
  const meters = parseDistance(distanceOpt);
  if (!meters || meters <= 0) fail('Unrecognized distance "' + distanceOpt + '"');
  const secs = parseDuration(timeOpt);
  if (!secs || secs <= 0) fail('Unrecognized time "' + timeOpt + '" (use h:mm:ss or mm:ss)');
  console.log('Race: ' + fmtDist(meters) + ' in ' + fmtClock(secs) + ' (' + fmtPace(secs / meters) + ')');
  console.log('');
  vdot = ensureReasonable(vdotFromRace(meters, secs));
} else if (paceOpt !== null) {
  const zoneKey = String(getOpt('--zone') || '').trim().toUpperCase();
  if (!ZONES.some((z) => z.key === zoneKey)) fail('--pace requires --zone E|C|M|T|I|R');
  const spm = parsePace(paceOpt);
  if (!spm) fail('Unrecognized pace "' + paceOpt + '" (use m:ss, m:ss/mi, or m:ss/km)');
  console.log('Pace: ' + fmtPace(spm) + ' as ' + zoneKey + ' pace');
  console.log('');
  vdot = ensureReasonable(vdotFromPace(spm, zoneKey));
} else {
  fail('Provide one of --distance/--time, --run, --vdot, or --pace/--zone');
}

if (saved && vdotOpt === null) {
  const delta = vdot - saved.value;
  console.log('Compared to saved VDOT ' + saved.value.toFixed(1) + ': ' + (delta >= 0 ? '+' : '') + delta.toFixed(1));
  console.log('');
}

if (predictOpt !== null) {
  const meters = parseDistance(predictOpt);
  if (!meters || meters <= 0) fail('Unrecognized distance "' + predictOpt + '"');
  const secs = projectedRaceSeconds(vdot, meters);
  console.log('VDOT ' + vdot.toFixed(1) + ' → ' + fmtDist(meters) + ': ' + fmtClock(secs) + ' (' + fmtPace(secs / meters) + ')');
} else {
  printReport(vdot);
}
`;
