import { useEffect, useRef, useState } from 'react';
import { Calendar, Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import type { UnitPreference } from '../../shared/types';
import type { TrainingWeek } from '../../shared/trainingWeeks';
import { formatDistance, formatShortDate } from '../lib/format';

interface WeekSelectorProps {
  weeks: TrainingWeek[];
  selectedWeek: TrainingWeek;
  defaultWeekId: string | null;
  units: UnitPreference;
  hasOlderWeek: boolean;
  hasNewerWeek: boolean;
  onStepWeek: (direction: 'older' | 'newer') => void;
  onSelectWeek: (weekId: string) => void;
}

function formatWeekRangeWithYear(startDate: string, endDate: string, currentYear: string): string {
  const base = `${formatShortDate(startDate)} – ${formatShortDate(endDate)}`;
  const endYear = endDate.slice(0, 4);
  if (endYear !== currentYear) {
    return `${base}, ${endYear}`;
  }
  return base;
}

export function WeekSelector({
  weeks,
  selectedWeek,
  defaultWeekId,
  units,
  hasOlderWeek,
  hasNewerWeek,
  onStepWeek,
  onSelectWeek,
}: WeekSelectorProps) {
  const [open, setOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const currentYear = String(new Date().getFullYear());
  const isOnDefaultWeek = selectedWeek.id === defaultWeekId;

  useEffect(() => {
    if (!open) return;
    const selectedIdx = Math.max(
      0,
      weeks.findIndex((w) => w.id === selectedWeek.id)
    );
    setHighlightedIdx(selectedIdx);
    const raf = window.requestAnimationFrame(() => {
      optionRefs.current[selectedIdx]?.focus();
    });
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, weeks, selectedWeek.id]);

  const handleListboxKeyDown = (e: React.KeyboardEvent) => {
    if (weeks.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = (highlightedIdx + 1) % weeks.length;
      setHighlightedIdx(next);
      optionRefs.current[next]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (highlightedIdx - 1 + weeks.length) % weeks.length;
      setHighlightedIdx(next);
      optionRefs.current[next]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      setHighlightedIdx(0);
      optionRefs.current[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      const last = weeks.length - 1;
      setHighlightedIdx(last);
      optionRefs.current[last]?.focus();
    }
  };

  return (
    <div ref={containerRef} className="relative flex w-full items-center gap-2 xl:w-auto">
      {/* Unified Segmented Date Control */}
      <div className="inline-flex h-10 min-w-0 flex-1 items-stretch overflow-hidden rounded-2xl border border-black/[0.08] bg-slop-surface shadow-2xs dark:border-white/[0.09] xl:flex-initial">
        <button
          type="button"
          onClick={() => onStepWeek('older')}
          disabled={!hasOlderWeek}
          aria-label="Previous week"
          title="Previous week"
          className="flex w-10 shrink-0 items-center justify-center border-r border-black/[0.06] text-stone-600 transition hover:bg-slop-canvas/70 hover:text-slop-ink active:bg-slop-canvas disabled:opacity-30 disabled:hover:bg-transparent dark:border-white/[0.08] dark:text-stone-400"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>

        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setOpen(true);
            }
          }}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label="Select training week"
          className="flex min-w-0 flex-1 items-center justify-between gap-2.5 px-3.5 text-left transition hover:bg-slop-canvas/50 focus:outline-none xl:min-w-[216px]"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Calendar className="h-3.5 w-3.5 shrink-0 text-stone-400 dark:text-stone-500" />
            <span className="truncate text-[13px] font-bold tracking-tight text-slop-ink">
              {formatWeekRangeWithYear(selectedWeek.startDate, selectedWeek.endDate, currentYear)}
            </span>
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-stone-400 transition-transform duration-150 dark:text-stone-500 ${
              open ? 'rotate-180 text-slop-ink' : ''
            }`}
          />
        </button>

        <button
          type="button"
          onClick={() => onStepWeek('newer')}
          disabled={!hasNewerWeek}
          aria-label="Next week"
          title="Next week"
          className="flex w-10 shrink-0 items-center justify-center border-l border-black/[0.06] text-stone-600 transition hover:bg-slop-canvas/70 hover:text-slop-ink active:bg-slop-canvas disabled:opacity-30 disabled:hover:bg-transparent dark:border-white/[0.08] dark:text-stone-400"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      {/* Current button always present to prevent layout shift; disabled when on current week */}
      <button
        type="button"
        disabled={isOnDefaultWeek || !defaultWeekId}
        onClick={() => {
          if (!defaultWeekId || isOnDefaultWeek) return;
          setOpen(false);
          onSelectWeek(defaultWeekId);
        }}
        className="slop-btn inline-flex h-10 shrink-0 items-center justify-center rounded-2xl border border-black/[0.08] bg-slop-surface px-3.5 text-xs font-bold text-slop-ink shadow-2xs transition hover:border-slop-accent/40 hover:bg-slop-soft-tint hover:text-slop-accent disabled:cursor-default disabled:border-black/[0.06] disabled:bg-slop-surface/70 disabled:text-stone-400 disabled:shadow-none disabled:hover:bg-slop-surface/70 disabled:hover:text-stone-400 dark:border-white/[0.09] dark:disabled:border-white/[0.06] dark:disabled:text-stone-500 dark:disabled:hover:text-stone-500"
      >
        Current
      </button>

      {/* Custom Week Picker Popover */}
      {open && (
        <div
          role="listbox"
          aria-label="Training weeks"
          onKeyDown={handleListboxKeyDown}
          className="slop-msg-in absolute left-0 top-[calc(100%+6px)] z-40 max-h-80 w-full min-w-[280px] overflow-y-auto rounded-2xl border border-black/[0.08] bg-slop-surface p-1.5 shadow-xl dark:border-white/[0.1] sm:w-[320px]"
        >
          {weeks.map((week, idx) => {
            const isSelected = week.id === selectedWeek.id;
            const hasRuns = week.stats.runsCount > 0;
            const metaText = hasRuns
              ? `${week.stats.runsCount} ${week.stats.runsCount === 1 ? 'run' : 'runs'} · ${formatDistance(week.stats.totalDistanceKm, units)}`
              : week.stats.targetMinutes > 0
                ? `${week.stats.targetMinutes}m plan`
                : 'No activity';

            return (
              <button
                key={week.id}
                ref={(el) => {
                  optionRefs.current[idx] = el;
                }}
                type="button"
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => setHighlightedIdx(idx)}
                onClick={() => {
                  onSelectWeek(week.id);
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition focus:outline-none focus:ring-2 focus:ring-slop-accent/35 ${
                  isSelected
                    ? 'bg-slop-soft-tint text-slop-accent'
                    : 'text-slop-ink hover:bg-slop-canvas/80'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={`flex h-4 w-4 shrink-0 items-center justify-center ${
                      isSelected ? 'text-slop-accent' : 'text-transparent'
                    }`}
                  >
                    <Check className="h-3.5 w-3.5 stroke-[2.8]" />
                  </span>
                  <span className="truncate text-xs font-bold">
                    {formatWeekRangeWithYear(week.startDate, week.endDate, currentYear)}
                  </span>
                </span>

                <span
                  className={`font-mono-num shrink-0 text-[11px] font-medium ${
                    isSelected ? 'text-slop-accent/90' : 'text-stone-400 dark:text-stone-500'
                  }`}
                >
                  {metaText}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
