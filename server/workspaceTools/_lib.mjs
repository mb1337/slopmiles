import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MILE = 1609.344;
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function readJson(relOrAbs, fallback = null) {
  const p = path.isAbsolute(relOrAbs) ? relOrAbs : path.join(root, relOrAbs);
  try {
    return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fallback;
  } catch {
    return fallback;
  }
}

export const config = readJson(path.join('context', 'tool_config.json'), {}) || {};
export const profile = readJson('profile.json', {}) || {};
export const units = profile.units === 'km' ? 'km' : 'mi';
export const TODAY_ISO = config.todayIso || '';
export const WEEK_START_DOW = typeof config.weekStartDow === 'number' ? config.weekStartDow : 1;

export function parseCliArgs(argv = process.argv.slice(2)) {
  const hasFlag = (f) => argv.includes(f);
  const getOpt = (f) => {
    const idx = argv.indexOf(f);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : null;
  };
  const numOpt = (f, fallback) => {
    const v = Number(getOpt(f));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  };
  return { args: argv, hasFlag, getOpt, numOpt };
}

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function addDaysIso(dateIso, delta) {
  const d = new Date(`${dateIso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

export function getWeekStartIso(dateIso, weekStartDow = WEEK_START_DOW) {
  const d = new Date(`${dateIso}T12:00:00Z`);
  const offset = (d.getUTCDay() - weekStartDow + 7) % 7;
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

export function fmtDist(meters, empty = null) {
  if (empty !== null && (!isNum(meters) || meters <= 0)) return empty;
  return units === 'mi'
    ? `${(meters / MILE).toFixed(2)} mi`
    : `${(meters / 1000).toFixed(2)} km`;
}

export function fmtDistKm(km) {
  return units === 'mi' ? `${(km / 1.609344).toFixed(1)} mi` : `${km.toFixed(1)} km`;
}

export function fmtPace(mps, empty = 'N/A') {
  if (!isNum(mps) || mps <= 0) return empty;
  const sec = (units === 'mi' ? MILE : 1000) / mps;
  let m = Math.floor(sec / 60);
  let s = Math.round(sec % 60);
  if (s === 60) {
    m += 1;
    s = 0;
  }
  return `${m}:${String(s).padStart(2, '0')}/${units}`;
}

export function fmtClock(totalSeconds) {
  const t = Math.round(totalSeconds);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function fmtHm(min) {
  if (!isNum(min)) return '-';
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}` : `${m}m`;
}

export function fmtElev(meters) {
  return units === 'mi'
    ? `+${Math.round(meters * 3.28084)} ft`
    : `+${Math.round(meters)}m`;
}

export function fmtElevDiff(meters) {
  const val = units === 'mi' ? Math.round(meters * 3.28084) : Math.round(meters);
  const suffix = units === 'mi' ? 'ft' : 'm';
  return `${val >= 0 ? '+' : ''}${val}${suffix}`;
}

export function fmtTemp(celsius, empty = '-') {
  if (!isNum(celsius)) return empty;
  return units === 'mi' ? `${Math.round((celsius * 9) / 5 + 32)}F` : `${Math.round(celsius)}C`;
}

/** "84F, 70% humidity", with whichever parts were recorded. Empty when neither was. */
export function fmtWeather({ temperatureC, humidityPercent }) {
  return [
    fmtTemp(temperatureC, ''),
    isNum(humidityPercent) ? `${Math.round(humidityPercent)}% humidity` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

export function printTable(headers, rows) {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => String(r[i] ?? '').length))
  );
  const line = (cells) =>
    cells.map((c, i) => String(c ?? '').padEnd(widths[i])).join('  ').trimEnd();
  console.log(line(headers));
  for (const r of rows) console.log(line(r));
}
