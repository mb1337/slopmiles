import type { LoadStatus, UnitPreference, WorkoutType } from '../../shared/types';

export function formatDistance(km: number, units: UnitPreference): string {
  if (units === 'mi') {
    return `${(km / 1.609344).toFixed(1)} mi`;
  }
  return `${km.toFixed(1)} km`;
}

export function formatDistanceFromMeters(meters: number, units: UnitPreference): string {
  return formatDistance(meters / 1000, units);
}

export function formatPace(speedMps: number, units: UnitPreference): string {
  if (!speedMps || speedMps <= 0) return '—';
  const secondsPerUnit = units === 'mi' ? 1609.344 / speedMps : 1000 / speedMps;
  const min = Math.floor(secondsPerUnit / 60);
  const sec = Math.round(secondsPerUnit % 60);
  if (sec === 60) {
    return `${min + 1}:00 /${units}`;
  }
  return `${min}:${String(sec).padStart(2, '0')} /${units}`;
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round(seconds % 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s > 0 ? `${s}s` : ''}`.trim();
  return `${s}s`;
}

export function formatMinutes(totalMinutes: number): string {
  const rounded = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h 0m`;
  return `${m} min`;
}

export function formatElevation(meters: number, units: UnitPreference): string {
  if (units === 'mi') {
    return `${Math.round(meters * 3.28084)} ft`;
  }
  return `${Math.round(meters)} m`;
}

export function formatShortDate(iso: string): string {
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function getReportSpanDays(weekStartDate: string, weekEndDate: string): number {
  const startMs = new Date(`${weekStartDate}T12:00:00Z`).getTime();
  const endMs = new Date(`${weekEndDate}T12:00:00Z`).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return 7;
  return Math.round((endMs - startMs) / 86400_000) + 1;
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export const WORKOUT_STYLES: Record<
  WorkoutType,
  { label: string; bg: string; text: string; border: string; dot: string }
> = {
  easy: {
    label: 'Easy',
    bg: 'bg-[#C9F9DF]',
    text: 'text-[#1E1B18]',
    border: 'border-[#1E1B18]',
    dot: 'bg-emerald-500',
  },
  recovery: {
    label: 'Recovery',
    bg: 'bg-[#CCFBF1]',
    text: 'text-[#1E1B18]',
    border: 'border-[#1E1B18]',
    dot: 'bg-teal-500',
  },
  tempo: {
    label: 'Tempo',
    bg: 'bg-[#FFD84D]',
    text: 'text-[#1E1B18]',
    border: 'border-[#1E1B18]',
    dot: 'bg-[#FF5D1F]',
  },
  intervals: {
    label: 'Intervals',
    bg: 'bg-[#FFC2E2]',
    text: 'text-[#1E1B18]',
    border: 'border-[#1E1B18]',
    dot: 'bg-rose-500',
  },
  hills: {
    label: 'Hills',
    bg: 'bg-[#FED7AA]',
    text: 'text-[#1E1B18]',
    border: 'border-[#1E1B18]',
    dot: 'bg-amber-600',
  },
  long: {
    label: 'Long Run',
    bg: 'bg-[#BAE6FD]',
    text: 'text-[#1E1B18]',
    border: 'border-[#1E1B18]',
    dot: 'bg-sky-600',
  },
  race: {
    label: 'Race Day',
    bg: 'bg-[#F5D0FE]',
    text: 'text-[#1E1B18]',
    border: 'border-[#1E1B18]',
    dot: 'bg-fuchsia-600',
  },
  strength: {
    label: 'Strength',
    bg: 'bg-[#DDD6FE]',
    text: 'text-[#1E1B18]',
    border: 'border-[#1E1B18]',
    dot: 'bg-violet-600',
  },
  cross: {
    label: 'Cross-Train',
    bg: 'bg-[#E0F2FE]',
    text: 'text-[#1E1B18]',
    border: 'border-[#1E1B18]',
    dot: 'bg-sky-500',
  },
  rest: {
    label: 'Rest',
    bg: 'bg-[#F3EFE2]',
    text: 'text-[#57534E]',
    border: 'border-[#1E1B18]',
    dot: 'bg-stone-400',
  },
};

export const LOAD_STATUS_META: Record<
  LoadStatus,
  { label: string; color: string; bg: string; border: string }
> = {
  undertrained: {
    label: 'Fresh',
    color: 'text-[#1E1B18]',
    bg: 'bg-[#BAE6FD]',
    border: 'border-[#1E1B18]',
  },
  optimal: {
    label: 'Dialed In',
    color: 'text-[#1E1B18]',
    bg: 'bg-[#C9F9DF]',
    border: 'border-[#1E1B18]',
  },
  building: {
    label: 'Building',
    color: 'text-[#1E1B18]',
    bg: 'bg-[#FFD84D]',
    border: 'border-[#1E1B18]',
  },
  fatigued: {
    label: 'Heavy Legs',
    color: 'text-[#1E1B18]',
    bg: 'bg-[#FED7AA]',
    border: 'border-[#1E1B18]',
  },
  overreaching: {
    label: 'Overcooked',
    color: 'text-[#1E1B18]',
    bg: 'bg-[#FFC2E2]',
    border: 'border-[#1E1B18]',
  },
};

export const DAYS_OF_WEEK = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];
