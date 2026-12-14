import type { UnitPreference } from './types.js';

export function formatDistance(km: number, units: UnitPreference, decimals = 1): string {
  if (units === 'mi') {
    return `${(km / 1.609344).toFixed(decimals)} mi`;
  }
  return `${km.toFixed(decimals)} km`;
}

export function formatDistanceFromMeters(
  meters: number,
  units: UnitPreference,
  decimals = 1
): string {
  return formatDistance(meters / 1000, units, decimals);
}

export function formatPace(speedMps: number, units: UnitPreference): string {
  if (!speedMps || speedMps <= 0) return '—';
  return `${formatPaceClock(speedMps, units)} /${units}`;
}

/** Pace without its unit, e.g. "8:53". */
export function formatPaceClock(speedMps: number, units: UnitPreference): string {
  if (!speedMps || speedMps <= 0) return '—';
  const secondsPerUnit = units === 'mi' ? 1609.344 / speedMps : 1000 / speedMps;
  const min = Math.floor(secondsPerUnit / 60);
  const sec = Math.round(secondsPerUnit % 60);
  if (sec === 60) return `${min + 1}:00`;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

/** A stopwatch time: "5:28" or "1:02:05". */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round(seconds % 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m${s > 0 ? ` ${s}s` : ''}`;
  return `${s}s`;
}

export function formatMinutes(totalMinutes: number, showZeroMinutes = true): string {
  const rounded = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return showZeroMinutes ? `${h}h 0m` : `${h}h`;
  return `${m} min`;
}

export function formatElevation(meters: number, units: UnitPreference): string {
  if (units === 'mi') {
    return `${Math.round(meters * 3.28084)} ft`;
  }
  return `${Math.round(meters)} m`;
}
