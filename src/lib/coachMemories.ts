import type { CoachMemoryCategory } from '../../shared/types';

/** Labels and colors for coach memory categories (Chat's Field Notes and Settings → Coach). */
export const MEMORY_CATEGORY_META: Record<
  CoachMemoryCategory,
  { label: string; spine: string; badgeClass: string }
> = {
  injury: {
    label: 'Body',
    spine: '#E11D48',
    badgeClass: 'bg-rose-50 text-rose-800 dark:bg-rose-500/15 dark:text-rose-300',
  },
  schedule: {
    label: 'Schedule',
    spine: '#0284C7',
    badgeClass: 'bg-sky-50 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300',
  },
  goal: {
    label: 'Goal',
    spine: '#D97706',
    badgeClass: 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  },
  preference: {
    label: 'Pref',
    spine: '#7C3AED',
    badgeClass: 'bg-violet-50 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300',
  },
  general: {
    label: 'Note',
    spine: '#059669',
    badgeClass: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300',
  },
};

export const MEMORY_CATEGORY_ORDER: CoachMemoryCategory[] = [
  'injury',
  'schedule',
  'goal',
  'preference',
  'general',
];
