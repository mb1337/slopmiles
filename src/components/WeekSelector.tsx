import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Calendar, Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import type { UnitPreference } from '../../shared/types';
import type { TrainingWeek } from '../../shared/trainingWeeks';
import { supportsAnchorPositionArea } from '../lib/browser';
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
  const popoverId = useId();
  const [open, setOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const currentYear = String(new Date().getFullYear());
  const isOnDefaultWeek = selectedWeek.id === defaultWeekId;

  const positionFallbackPopover = useCallback(() => {
    const pop = popoverRef.current;
    const trigger = triggerRef.current;
    if (!pop || !trigger || supportsAnchorPositionArea()) return;
    const rect = trigger.getBoundingClientRect();
    const popWidth = Math.min(Math.max(rect.width, 280), window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - popWidth - 8));
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const top =
      spaceBelow >= 220 || rect.top < 240
        ? rect.bottom + 6
        : Math.max(8, rect.top - Math.min(320, pop.offsetHeight || 280) - 6);
    pop.style.position = 'fixed';
    pop.style.inset = 'auto';
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
    pop.style.width = `${Math.min(320, popWidth)}px`;
  }, []);

  useEffect(() => {
    const pop = popoverRef.current;
    if (!pop) return;

    const handleToggle = (e: Event) => {
      const toggleEvent = e as ToggleEvent;
      const isNowOpen = toggleEvent.newState === 'open';
      setOpen(isNowOpen);
      if (isNowOpen) {
        positionFallbackPopover();
        const selectedIdx = Math.max(
          0,
          weeks.findIndex((w) => w.id === selectedWeek.id)
        );
        setHighlightedIdx(selectedIdx);
        window.requestAnimationFrame(() => {
          optionRefs.current[selectedIdx]?.focus();
        });
      }
    };

    pop.addEventListener('toggle', handleToggle);
    return () => {
      pop.removeEventListener('toggle', handleToggle);
    };
  }, [weeks, selectedWeek.id, positionFallbackPopover]);

  useEffect(() => {
    if (!open || supportsAnchorPositionArea()) return;
    const update = () => positionFallbackPopover();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, positionFallbackPopover]);

  const closePopover = (restoreFocus = false) => {
    popoverRef.current?.hidePopover?.();
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  };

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
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closePopover(true);
    }
  };

  return (
    <div className="relative flex w-full items-center gap-2 xl:w-auto">
      {/* Unified Segmented Date Control */}
      <div className="inline-flex min-h-10 min-w-0 flex-1 items-stretch pointer-coarse:min-h-[46px] overflow-hidden rounded-xl border border-black/[0.1] bg-slop-ground dark:border-white/[0.12] xl:flex-initial">
        <button
          type="button"
          onClick={() => onStepWeek('older')}
          disabled={!hasOlderWeek}
          aria-label="Previous week"
          title="Previous week"
          className="flex min-w-9 shrink-0 items-center justify-center pointer-coarse:min-w-11 border-r border-black/[0.08] text-stone-700 transition hover:bg-slop-panel hover:text-slop-ink active:bg-slop-canvas disabled:opacity-35 disabled:hover:bg-transparent dark:border-white/[0.1] dark:text-stone-300"
        >
          <ChevronLeft aria-hidden="true" className="h-4 w-4" />
        </button>

        <button
          ref={triggerRef}
          type="button"
          popoverTarget={popoverId}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              popoverRef.current?.showPopover?.();
            }
          }}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={popoverId}
          aria-label="Select training week"
          className="flex min-w-0 flex-1 items-center justify-between gap-2.5 px-3 py-2 text-left transition hover:bg-slop-panel xl:min-w-[210px]"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Calendar
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 text-stone-500 dark:text-stone-400"
            />
            <span className="truncate text-[0.8125rem] font-bold tracking-tight text-slop-ink">
              {formatWeekRangeWithYear(selectedWeek.startDate, selectedWeek.endDate, currentYear)}
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className={`h-3.5 w-3.5 shrink-0 text-stone-500 transition-transform duration-150 dark:text-stone-400 ${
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
          className="flex min-w-9 shrink-0 items-center justify-center pointer-coarse:min-w-11 border-l border-black/[0.08] text-stone-700 transition hover:bg-slop-panel hover:text-slop-ink active:bg-slop-canvas disabled:opacity-35 disabled:hover:bg-transparent dark:border-white/[0.1] dark:text-stone-300"
        >
          <ChevronRight aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>

      {/* Current button always present to prevent layout shift; disabled when on current week */}
      <button
        type="button"
        disabled={isOnDefaultWeek || !defaultWeekId}
        onClick={() => {
          if (!defaultWeekId || isOnDefaultWeek) return;
          closePopover(false);
          onSelectWeek(defaultWeekId);
        }}
        className="slop-btn inline-flex min-h-10 shrink-0 items-center pointer-coarse:min-h-11 justify-center rounded-xl border border-black/[0.1] bg-slop-ground px-3.5 py-2 text-xs font-bold text-slop-ink transition hover:border-slop-accent/40 hover:bg-slop-soft-tint hover:text-slop-accent disabled:cursor-default disabled:border-black/[0.07] disabled:bg-transparent disabled:text-stone-500 disabled:opacity-55 disabled:hover:bg-transparent disabled:hover:text-stone-500 dark:border-white/[0.12] dark:disabled:border-white/[0.08] dark:disabled:text-stone-500 dark:disabled:hover:text-stone-500"
      >
        Current
      </button>

      {/* Native Popover Week Picker (Top Layer + Anchor Positioning) */}
      <div
        ref={popoverRef}
        id={popoverId}
        popover="auto"
        role="listbox"
        aria-label="Training weeks"
        onKeyDown={handleListboxKeyDown}
        className="slop-popover slop-msg-in max-h-80 w-[min(320px,calc(100dvw-2rem))] overflow-y-auto rounded-2xl border border-black/[0.1] bg-slop-surface p-1.5 shadow-xl dark:border-white/[0.12]"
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
                closePopover(true);
              }}
              className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                isSelected
                  ? 'bg-slop-soft-tint text-slop-accent'
                  : 'text-slop-ink hover:bg-slop-canvas/80'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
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
                className={`font-mono-num shrink-0 text-[0.6875rem] font-medium ${
                  isSelected ? 'text-slop-accent' : 'text-stone-600 dark:text-stone-400'
                }`}
              >
                {metaText}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
