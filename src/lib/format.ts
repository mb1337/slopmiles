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

export function formatTimeAgo(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 45) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return formatDateTime(iso);
}

export function getTodayIsoInTimezone(timezone?: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export const WORKOUT_STYLES: Record<
  WorkoutType,
  {
    label: string;
    bg: string;
    text: string;
    border: string;
    dot: string;
    hex: string;
    tintHex: string;
  }
> = {
  easy: {
    label: 'Easy',
    bg: 'bg-emerald-50',
    text: 'text-emerald-800',
    border: 'border-emerald-200',
    dot: 'bg-emerald-500',
    hex: '#10B981',
    tintHex: '#E7FBEF',
  },
  recovery: {
    label: 'Recovery',
    bg: 'bg-teal-50',
    text: 'text-teal-800',
    border: 'border-teal-200',
    dot: 'bg-teal-500',
    hex: '#14B8A6',
    tintHex: '#E6FBF8',
  },
  tempo: {
    label: 'Tempo',
    bg: 'bg-amber-50',
    text: 'text-amber-900',
    border: 'border-amber-200',
    dot: 'bg-amber-500',
    hex: '#F59E0B',
    tintHex: '#FFF6D8',
  },
  intervals: {
    label: 'Intervals',
    bg: 'bg-rose-50',
    text: 'text-rose-800',
    border: 'border-rose-200',
    dot: 'bg-rose-500',
    hex: '#F43F5E',
    tintHex: '#FFE8F0',
  },
  hills: {
    label: 'Hills',
    bg: 'bg-orange-50',
    text: 'text-orange-900',
    border: 'border-orange-200',
    dot: 'bg-orange-500',
    hex: '#EA580C',
    tintHex: '#FFEDD8',
  },
  long: {
    label: 'Long Run',
    bg: 'bg-sky-50',
    text: 'text-sky-900',
    border: 'border-sky-200',
    dot: 'bg-sky-600',
    hex: '#0284C7',
    tintHex: '#E4F4FF',
  },
  race: {
    label: 'Race Day',
    bg: 'bg-fuchsia-50',
    text: 'text-fuchsia-900',
    border: 'border-fuchsia-200',
    dot: 'bg-fuchsia-600',
    hex: '#C026D3',
    tintHex: '#FAE8FF',
  },
  strength: {
    label: 'Strength',
    bg: 'bg-violet-50',
    text: 'text-violet-900',
    border: 'border-violet-200',
    dot: 'bg-violet-600',
    hex: '#7C3AED',
    tintHex: '#EFEAFF',
  },
  cross: {
    label: 'Cross-Train',
    bg: 'bg-cyan-50',
    text: 'text-cyan-900',
    border: 'border-cyan-200',
    dot: 'bg-cyan-500',
    hex: '#0891B2',
    tintHex: '#E0F7FA',
  },
  rest: {
    label: 'Rest',
    bg: 'bg-stone-100',
    text: 'text-stone-600',
    border: 'border-stone-200',
    dot: 'bg-stone-400',
    hex: '#A8A29E',
    tintHex: '#F2EFE9',
  },
};

export const LOAD_STATUS_META: Record<
  LoadStatus,
  { label: string; color: string; bg: string; border: string }
> = {
  undertrained: {
    label: 'Fresh',
    color: 'text-sky-900',
    bg: 'bg-sky-100',
    border: 'border-sky-200',
  },
  optimal: {
    label: 'Dialed In',
    color: 'text-emerald-900',
    bg: 'bg-emerald-100',
    border: 'border-emerald-200',
  },
  building: {
    label: 'Building',
    color: 'text-amber-900',
    bg: 'bg-amber-100',
    border: 'border-amber-200',
  },
  fatigued: {
    label: 'Heavy Legs',
    color: 'text-orange-900',
    bg: 'bg-orange-100',
    border: 'border-orange-200',
  },
  overreaching: {
    label: 'Overcooked',
    color: 'text-rose-900',
    bg: 'bg-rose-100',
    border: 'border-rose-200',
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
