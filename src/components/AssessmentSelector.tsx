import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Calendar, Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import type { AssessmentRecord, UnitPreference } from '../../shared/types';
import { supportsAnchorPositionArea } from '../lib/browser';
import { formatDateTime, formatDistance, formatShortDate } from '../lib/format';

interface AssessmentSelectorProps {
  assessments: AssessmentRecord[];
  selectedAssessment: AssessmentRecord;
  latestAssessmentId: string | null;
  units: UnitPreference;
  hasOlderAssessment: boolean;
  hasNewerAssessment: boolean;
  onStepAssessment: (direction: 'older' | 'newer') => void;
  onSelectAssessment: (assessmentId: string) => void;
}

function formatAssessmentRangeWithYear(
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

export function AssessmentSelector({
  assessments,
  selectedAssessment,
  latestAssessmentId,
  units,
  hasOlderAssessment,
  hasNewerAssessment,
  onStepAssessment,
  onSelectAssessment,
}: AssessmentSelectorProps) {
  const popoverId = useId();
  const [open, setOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const currentYear = String(new Date().getFullYear());
  const isOnLatest = selectedAssessment.id === latestAssessmentId;

  const duplicateRangeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of assessments) {
      const key = `${item.windowStartDate}:${item.windowEndDate}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [assessments]);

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
          assessments.findIndex((a) => a.id === selectedAssessment.id)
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
  }, [assessments, selectedAssessment.id, positionFallbackPopover]);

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
    if (assessments.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = (highlightedIdx + 1) % assessments.length;
      setHighlightedIdx(next);
      optionRefs.current[next]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (highlightedIdx - 1 + assessments.length) % assessments.length;
      setHighlightedIdx(next);
      optionRefs.current[next]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      setHighlightedIdx(0);
      optionRefs.current[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      const last = assessments.length - 1;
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
      <div className="inline-flex min-h-10 min-w-0 flex-1 items-stretch overflow-hidden rounded-2xl border border-black/[0.1] bg-slop-surface shadow-2xs dark:border-white/[0.12] xl:flex-initial">
        <button
          type="button"
          onClick={() => onStepAssessment('older')}
          disabled={!hasOlderAssessment}
          aria-label="Older assessment"
          title="Older assessment"
          className="flex min-w-10 shrink-0 items-center justify-center border-r border-black/[0.08] text-stone-700 transition hover:bg-slop-canvas/70 hover:text-slop-ink active:bg-slop-canvas disabled:opacity-35 disabled:hover:bg-transparent dark:border-white/[0.1] dark:text-stone-300"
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
          aria-label="Select assessment"
          className="flex min-w-0 flex-1 items-center justify-between gap-2.5 px-3.5 py-2 text-left transition hover:bg-slop-canvas/50 xl:min-w-[216px]"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Calendar
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 text-stone-600 dark:text-stone-400"
            />
            <span className="truncate text-[0.8125rem] font-bold tracking-tight text-slop-ink">
              {formatAssessmentRangeWithYear(
                selectedAssessment.windowStartDate,
                selectedAssessment.windowEndDate,
                currentYear
              )}
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className={`h-3.5 w-3.5 shrink-0 text-stone-600 transition-transform duration-150 dark:text-stone-400 ${
              open ? 'rotate-180 text-slop-ink' : ''
            }`}
          />
        </button>

        <button
          type="button"
          onClick={() => onStepAssessment('newer')}
          disabled={!hasNewerAssessment}
          aria-label="Newer assessment"
          title="Newer assessment"
          className="flex min-w-10 shrink-0 items-center justify-center border-l border-black/[0.08] text-stone-700 transition hover:bg-slop-canvas/70 hover:text-slop-ink active:bg-slop-canvas disabled:opacity-35 disabled:hover:bg-transparent dark:border-white/[0.1] dark:text-stone-300"
        >
          <ChevronRight aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>

      {/* Latest button always present to prevent layout shift; disabled when on latest assessment */}
      <button
        type="button"
        disabled={isOnLatest || !latestAssessmentId}
        onClick={() => {
          if (!latestAssessmentId || isOnLatest) return;
          closePopover(false);
          onSelectAssessment(latestAssessmentId);
        }}
        className="slop-btn inline-flex min-h-10 shrink-0 items-center justify-center rounded-2xl border border-black/[0.1] bg-slop-surface px-3.5 py-2 text-xs font-bold text-slop-ink shadow-2xs transition hover:border-slop-accent/40 hover:bg-slop-soft-tint hover:text-slop-accent disabled:cursor-default disabled:border-black/[0.08] disabled:bg-slop-surface/70 disabled:text-stone-600 disabled:opacity-65 disabled:shadow-none disabled:hover:bg-slop-surface/70 disabled:hover:text-stone-600 dark:border-white/[0.12] dark:disabled:border-white/[0.08] dark:disabled:text-stone-400 dark:disabled:hover:text-stone-400"
      >
        Latest
      </button>

      {/* Native Popover Assessment Picker (Top Layer + Anchor Positioning) */}
      <div
        ref={popoverRef}
        id={popoverId}
        popover="auto"
        role="listbox"
        aria-label="Assessments"
        onKeyDown={handleListboxKeyDown}
        className="slop-popover slop-msg-in max-h-80 w-[min(320px,calc(100dvw-2rem))] overflow-y-auto rounded-2xl border border-black/[0.1] bg-slop-surface p-1.5 shadow-xl dark:border-white/[0.12]"
      >
        {assessments.map((item, idx) => {
          const isSelected = item.id === selectedAssessment.id;
          const rangeKey = `${item.windowStartDate}:${item.windowEndDate}`;
          const hasDup = (duplicateRangeCounts.get(rangeKey) ?? 0) > 1;
          const metaText = hasDup
            ? formatDateTime(item.createdAt)
            : item.runsCount > 0
              ? `${item.runsCount} ${item.runsCount === 1 ? 'run' : 'runs'} · ${formatDistance(item.totalDistanceKm, units)}`
              : `${Math.max(1, Math.round(item.lookbackDays / 7))}w window`;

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
                onSelectAssessment(item.id);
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
                  {formatAssessmentRangeWithYear(
                    item.windowStartDate,
                    item.windowEndDate,
                    currentYear
                  )}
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
