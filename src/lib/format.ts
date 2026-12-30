import {
  formatDistance,
  formatDistanceFromMeters,
  formatDuration,
  formatElevation,
  formatMinutes,
  formatPace,
} from '../../shared/format';
import type {
  MacrocyclePhaseType,
  WorkoutType,
} from '../../shared/types';

export {
  formatDistance,
  formatDistanceFromMeters,
  formatDuration,
  formatElevation,
  formatMinutes,
  formatPace,
};

export function formatShortDate(iso: string): string {
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** A short date that names its year unless it's this year, for lists and ranges that go back further. */
export function formatDateWithYear(iso: string): string {
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  if (d.getFullYear() === new Date().getFullYear()) return formatShortDate(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function getReportSpanDays(weekStartDate: string, weekEndDate: string): number {
  const startMs = new Date(`${weekStartDate}T12:00:00Z`).getTime();
  const endMs = new Date(`${weekEndDate}T12:00:00Z`).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return 7;
  return Math.round((endMs - startMs) / 86400_000) + 1;
}

export function formatDateTime(
  iso: string,
  options?: { timeZone?: string; showZone?: boolean }
): string {
  const d = new Date(iso);
  const base: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(options?.showZone ? { timeZoneName: 'short' } : {}),
  };
  if (options?.timeZone) {
    try {
      return d.toLocaleString(undefined, { ...base, timeZone: options.timeZone });
    } catch {
      // Invalid zone: fall back to the device's own zone below.
    }
  }
  return d.toLocaleString(undefined, base);
}

/** All IANA zones the browser knows, with `current` kept even if the browser omits it. */
export function listTimeZones(current?: string): string[] {
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = [];
  }
  if (current && !zones.includes(current)) zones = [current, ...zones];
  return zones;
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
  /** `tint` is a quiet button in the workout's color. */
  { label: string; bg: string; text: string; tint: string; hex: string }
> = {
  easy: {
    label: 'Easy',
    bg: 'bg-emerald-50 dark:bg-emerald-500/15',
    text: 'text-emerald-800 dark:text-emerald-300',
    tint: 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-300 dark:hover:bg-emerald-500/30',
    hex: '#10B981',
  },
  recovery: {
    label: 'Recovery',
    bg: 'bg-teal-50 dark:bg-teal-500/15',
    text: 'text-teal-800 dark:text-teal-300',
    tint: 'bg-teal-100 text-teal-800 hover:bg-teal-200 dark:bg-teal-500/20 dark:text-teal-300 dark:hover:bg-teal-500/30',
    hex: '#14B8A6',
  },
  tempo: {
    label: 'Tempo',
    bg: 'bg-amber-50 dark:bg-amber-500/15',
    text: 'text-amber-900 dark:text-amber-300',
    tint: 'bg-amber-100 text-amber-900 hover:bg-amber-200 dark:bg-amber-500/20 dark:text-amber-300 dark:hover:bg-amber-500/30',
    hex: '#F59E0B',
  },
  intervals: {
    label: 'Intervals',
    bg: 'bg-rose-50 dark:bg-rose-500/15',
    text: 'text-rose-800 dark:text-rose-300',
    tint: 'bg-rose-100 text-rose-800 hover:bg-rose-200 dark:bg-rose-500/20 dark:text-rose-300 dark:hover:bg-rose-500/30',
    hex: '#F43F5E',
  },
  hills: {
    label: 'Hills',
    bg: 'bg-orange-50 dark:bg-orange-500/15',
    text: 'text-orange-900 dark:text-orange-300',
    tint: 'bg-orange-100 text-orange-900 hover:bg-orange-200 dark:bg-orange-500/20 dark:text-orange-300 dark:hover:bg-orange-500/30',
    hex: '#EA580C',
  },
  long: {
    label: 'Long Run',
    bg: 'bg-sky-50 dark:bg-sky-500/15',
    text: 'text-sky-900 dark:text-sky-300',
    tint: 'bg-sky-100 text-sky-900 hover:bg-sky-200 dark:bg-sky-500/20 dark:text-sky-300 dark:hover:bg-sky-500/30',
    hex: '#0284C7',
  },
  race: {
    label: 'Race Day',
    bg: 'bg-fuchsia-50 dark:bg-fuchsia-500/15',
    text: 'text-fuchsia-900 dark:text-fuchsia-300',
    tint: 'bg-fuchsia-100 text-fuchsia-900 hover:bg-fuchsia-200 dark:bg-fuchsia-500/20 dark:text-fuchsia-300 dark:hover:bg-fuchsia-500/30',
    hex: '#C026D3',
  },
  strength: {
    label: 'Strength',
    bg: 'bg-violet-50 dark:bg-violet-500/15',
    text: 'text-violet-900 dark:text-violet-300',
    tint: 'bg-violet-100 text-violet-900 hover:bg-violet-200 dark:bg-violet-500/20 dark:text-violet-300 dark:hover:bg-violet-500/30',
    hex: '#7C3AED',
  },
  cross: {
    label: 'Cross-Train',
    bg: 'bg-cyan-50 dark:bg-cyan-500/15',
    text: 'text-cyan-900 dark:text-cyan-300',
    tint: 'bg-cyan-100 text-cyan-900 hover:bg-cyan-200 dark:bg-cyan-500/20 dark:text-cyan-300 dark:hover:bg-cyan-500/30',
    hex: '#0891B2',
  },
  rest: {
    label: 'Rest',
    bg: 'bg-stone-100 dark:bg-white/[0.08]',
    text: 'text-stone-600 dark:text-stone-400',
    tint: 'bg-stone-100 text-stone-700 hover:bg-stone-200 dark:bg-white/[0.08] dark:text-stone-300 dark:hover:bg-white/[0.14]',
    hex: '#A8A29E',
  },
};

export const PHASE_STYLES: Record<
  MacrocyclePhaseType,
  { label: string; bg: string; text: string; hex: string }
> = {
  base: {
    label: 'Base',
    bg: 'bg-emerald-50 dark:bg-emerald-500/15',
    text: 'text-emerald-800 dark:text-emerald-300',
    hex: '#10B981',
  },
  build: {
    label: 'Build',
    bg: 'bg-amber-50 dark:bg-amber-500/15',
    text: 'text-amber-900 dark:text-amber-300',
    hex: '#F59E0B',
  },
  peak: {
    label: 'Peak',
    bg: 'bg-orange-50 dark:bg-orange-500/15',
    text: 'text-orange-900 dark:text-orange-300',
    hex: '#EA580C',
  },
  taper: {
    label: 'Taper',
    bg: 'bg-sky-50 dark:bg-sky-500/15',
    text: 'text-sky-900 dark:text-sky-300',
    hex: '#0284C7',
  },
  race: {
    label: 'Race',
    bg: 'bg-fuchsia-50 dark:bg-fuchsia-500/15',
    text: 'text-fuchsia-900 dark:text-fuchsia-300',
    hex: '#C026D3',
  },
  recovery: {
    label: 'Recovery',
    bg: 'bg-teal-50 dark:bg-teal-500/15',
    text: 'text-teal-800 dark:text-teal-300',
    hex: '#14B8A6',
  },
  transition: {
    label: 'Transition',
    bg: 'bg-stone-100 dark:bg-white/[0.08]',
    text: 'text-stone-700 dark:text-stone-300',
    hex: '#78716C',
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
