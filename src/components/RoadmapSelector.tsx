import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Calendar, Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import type { MacrocyclePeriod } from '../../shared/macrocycles';
import type { UnitPreference } from '../../shared/types';
import { supportsAnchorPositionArea } from '../lib/browser';
import { formatDistance, formatShortDate } from '../lib/format';

interface RoadmapSelectorProps {
  macrocycles: MacrocyclePeriod[];
  selectedMacrocycle: MacrocyclePeriod;
  defaultMacrocycleId: string | null;
  units: UnitPreference;
  hasOlderMacrocycle: boolean;
  hasNewerMacrocycle: boolean;
  onStepMacrocycle: (direction: 'older' | 'newer') => void;
  onSelectMacrocycle: (macrocycleId: string) => void;
}

function formatRangeWithYear(
  startDate: string,
  endDate: string,
  currentYear: string
): string {
  const base = `${formatShortDate(startDate)} – ${formatShortDate(endDate)}`;
  const endYear = endDate.slice(0, 4);
  if (endYear !== currentYear) {
    return `${base}, ${endYear}`;
  }
  return base;
}

export function RoadmapSelector({
  macrocycles,
  selectedMacrocycle,
  defaultMacrocycleId,
  units,
  hasOlderMacrocycle,
  hasNewerMacrocycle,
  onStepMacrocycle,
  onSelectMacrocycle,
}: RoadmapSelectorProps) {
  const popoverId = useId();
  const [open, setOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const currentYear = String(new Date().getFullYear());
  const isOnDefault = selectedMacrocycle.id === defaultMacrocycleId;

  const positionFallbackPopover = useCallback(() => {
    const pop = popoverRef.current;
    const trigger = triggerRef.current;
    if (!pop || !trigger || supportsAnchorPositionArea()) return;
    const rect = trigger.getBoundingClientRect();
    const popWidth = Math.min(Math.max(rect.width, 300), window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - popWidth - 8));
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const top =
      spaceBelow >= 220 || rect.top < 240
        ? rect.bottom + 6
        : Math.max(8, rect.top - Math.min(340, pop.offsetHeight || 280) - 6);
    pop.style.position = 'fixed';
    pop.style.inset = 'auto';
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
    pop.style.width = `${Math.min(340, popWidth)}px`;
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
          macrocycles.findIndex((m) => m.id === selectedMacrocycle.id)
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
  }, [macrocycles, selectedMacrocycle.id, positionFallbackPopover]);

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
    if (macrocycles.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = (highlightedIdx + 1) % macrocycles.length;
      setHighlightedIdx(next);
      optionRefs.current[next]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (highlightedIdx - 1 + macrocycles.length) % macrocycles.length;
      setHighlightedIdx(next);
      optionRefs.current[next]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      setHighlightedIdx(0);
      optionRefs.current[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      const last = macrocycles.length - 1;
      setHighlightedIdx(last);
      optionRefs.current[last]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closePopover(true);
    }
  };

  const optionMeta = useMemo(() => {
    return macrocycles.map((item) => {
      if (item.roadmap) {
        const phasesCount = item.roadmap.phases.length;
        const status = item.assessment
          ? 'Assessed'
          : item.isCurrent
            ? 'Active'
            : `${item.totalWeeks}w`;
        return {
          subtitle: item.roadmap.title,
          badge: status,
          detail: `${phasesCount} ${phasesCount === 1 ? 'phase' : 'phases'} · ${item.totalWeeks}w`,
        };
      }
      const runsPart =
        item.stats.runsCount > 0
          ? `${item.stats.runsCount} ${item.stats.runsCount === 1 ? 'run' : 'runs'} · ${formatDistance(item.stats.totalDistanceKm, units)}`
          : `${item.totalWeeks}w window`;
      return {
        subtitle: item.isInitialBaseline ? 'Initial Assessment' : 'Assessment',
        badge: item.isInitialBaseline ? 'Baseline' : 'Assessed',
        detail: runsPart,
      };
    });
  }, [macrocycles, units]);

  return (
    <div className="relative flex w-full items-center gap-2 xl:w-auto">
      {/* Unified Segmented Date Control */}
      <div className="inline-flex min-h-10 min-w-0 flex-1 items-stretch pointer-coarse:min-h-[46px] overflow-hidden rounded-xl border border-black/[0.1] bg-slop-ground dark:border-white/[0.12] xl:flex-initial">
        <button
          type="button"
          onClick={() => onStepMacrocycle('older')}
          disabled={!hasOlderMacrocycle}
          aria-label="Older macrocycle"
          title="Older macrocycle"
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
          aria-label="Select macrocycle"
          className="flex min-w-0 flex-1 items-center justify-between gap-2.5 px-3 py-2 text-left transition hover:bg-slop-panel xl:min-w-[215px]"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Calendar
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 text-stone-500 dark:text-stone-400"
            />
            <span className="truncate text-[0.8125rem] font-bold tracking-tight text-slop-ink">
              {formatRangeWithYear(
                selectedMacrocycle.startDate,
                selectedMacrocycle.endDate,
                currentYear
              )}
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
          onClick={() => onStepMacrocycle('newer')}
          disabled={!hasNewerMacrocycle}
          aria-label="Newer macrocycle"
          title="Newer macrocycle"
          className="flex min-w-9 shrink-0 items-center justify-center pointer-coarse:min-w-11 border-l border-black/[0.08] text-stone-700 transition hover:bg-slop-panel hover:text-slop-ink active:bg-slop-canvas disabled:opacity-35 disabled:hover:bg-transparent dark:border-white/[0.1] dark:text-stone-300"
        >
          <ChevronRight aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>

      {/* Current button always present to prevent layout shift */}
      <button
        type="button"
        disabled={isOnDefault || !defaultMacrocycleId}
        onClick={() => {
          if (!defaultMacrocycleId || isOnDefault) return;
          closePopover(false);
          onSelectMacrocycle(defaultMacrocycleId);
        }}
        className="slop-btn inline-flex min-h-10 shrink-0 items-center pointer-coarse:min-h-11 justify-center rounded-xl border border-black/[0.1] bg-slop-ground px-3.5 py-2 text-xs font-bold text-slop-ink transition hover:border-slop-accent/40 hover:bg-slop-soft-tint hover:text-slop-accent disabled:cursor-default disabled:border-black/[0.07] disabled:bg-transparent disabled:text-stone-500 disabled:opacity-55 disabled:hover:bg-transparent disabled:hover:text-stone-500 dark:border-white/[0.12] dark:disabled:border-white/[0.08] dark:disabled:text-stone-500 dark:disabled:hover:text-stone-500"
      >
        Current
      </button>

      {/* Native Popover Macrocycle Picker */}
      <div
        ref={popoverRef}
        id={popoverId}
        popover="auto"
        role="listbox"
        aria-label="Macrocycles and assessments"
        onKeyDown={handleListboxKeyDown}
        className="slop-popover slop-msg-in max-h-80 w-[min(340px,calc(100dvw-2rem))] overflow-y-auto rounded-2xl border border-black/[0.1] bg-slop-surface p-1.5 shadow-xl dark:border-white/[0.12]"
      >
        {macrocycles.map((item, idx) => {
          const isSelected = item.id === selectedMacrocycle.id;
          const meta = optionMeta[idx];

          return (
            <button
              key={item.id}
              ref={(el) => {
                optionRefs.current[idx] = el;
              }}
              type="button"
              role="option"
              aria-selected={isSelected}
              onMouseEnter={() => setHighlightedIdx(idx)}
              onClick={() => {
                onSelectMacrocycle(item.id);
                closePopover(true);
              }}
              className={`flex w-full items-start justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                isSelected
                  ? 'bg-slop-soft-tint text-slop-accent'
                  : 'text-slop-ink hover:bg-slop-canvas/80'
              }`}
            >
              <span className="flex min-w-0 items-start gap-2">
                <span
                  aria-hidden="true"
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center ${
                    isSelected ? 'text-slop-accent' : 'text-transparent'
                  }`}
                >
                  <Check className="h-3.5 w-3.5 stroke-[2.8]" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-xs font-bold">
                    {formatRangeWithYear(item.startDate, item.endDate, currentYear)}
                  </span>
                  <span
                    className={`mt-0.5 block truncate text-[11px] font-medium ${
                      isSelected ? 'text-slop-accent/85' : 'text-stone-500 dark:text-stone-400'
                    }`}
                  >
                    {meta.subtitle}
                  </span>
                </span>
              </span>

              <span className="shrink-0 text-right">
                <span
                  className={`inline-block rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                    item.isCurrent
                      ? 'bg-slop-accent/15 text-slop-accent'
                      : item.assessment
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300'
                        : 'bg-stone-100 text-stone-600 dark:bg-white/[0.08] dark:text-stone-400'
                  }`}
                >
                  {meta.badge}
                </span>
                <span
                  className={`font-mono-num mt-0.5 block text-[10px] font-medium ${
                    isSelected ? 'text-slop-accent' : 'text-stone-500 dark:text-stone-400'
                  }`}
                >
                  {meta.detail}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
