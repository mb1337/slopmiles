import { Check, ChevronDown } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { AiModelInfo } from '../../shared/types';
import { supportsAnchorPositionArea } from '../lib/browser';
import {
  type ProviderModelSlot,
  formatReasoningEffortLabel,
  getAvailableEffortLevels,
  getDefaultModelOptionLabel,
} from '../lib/models';

/**
 * A pill that shows the slot's model (and effort) and opens a popover to pick another: the
 * model as a list, the effort as chips under it. Used by the chat box and by Settings.
 */
export function ModelPicker({
  slot,
  models,
  label,
  disabled = false,
  defaultModelLabel,
  defaultEffortLabel,
  onSelectModel,
  onSelectEffort,
}: {
  slot: ProviderModelSlot;
  models: AiModelInfo[];
  /** What the model is for, such as "Chat model". */
  label: string;
  disabled?: boolean;
  /** The blank model's name, when it means something other than the CLI's default. */
  defaultModelLabel?: string;
  /** The blank effort's name, when it means something other than the CLI's default. */
  defaultEffortLabel?: string;
  onSelectModel: (modelId: string) => void | Promise<void>;
  onSelectEffort: (effort: string) => void | Promise<void>;
}) {
  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [open, setOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);

  const activeModel = slot.model;
  const effort = slot.effort;
  const activeEffort = effort?.value ?? '';
  const efforts = getAvailableEffortLevels(slot, models);
  const showEffort = Boolean(effort) && efforts.length > 0;
  const blankModelLabel = defaultModelLabel ?? getDefaultModelOptionLabel(slot, models);
  const effortLabel = (level: string) =>
    !level && defaultEffortLabel ? defaultEffortLabel : formatReasoningEffortLabel(level);

  const options = useMemo(() => {
    const list = models.map((m) => ({ id: m.id, label: m.label }));
    const withCustom =
      activeModel && !list.some((m) => m.id === activeModel)
        ? [{ id: activeModel, label: activeModel }, ...list]
        : list;
    if (!slot.allowsDefaultModel) return withCustom;
    return [{ id: '', label: blankModelLabel }, ...withCustom];
  }, [models, activeModel, slot.allowsDefaultModel, blankModelLabel]);

  const activeModelLabel =
    options.find((m) => m.id === activeModel)?.label ?? (activeModel || slot.displayName);
  const activeLabel = activeEffort
    ? `${activeModelLabel} · ${effortLabel(activeEffort)}`
    : activeModelLabel;

  const positionFallbackPopover = useCallback(() => {
    const pop = popoverRef.current;
    const trigger = triggerRef.current;
    if (!pop || !trigger || supportsAnchorPositionArea()) return;
    const rect = trigger.getBoundingClientRect();
    const popWidth = Math.min(260, window.innerWidth - 32);
    const left = Math.max(16, Math.min(rect.left, window.innerWidth - popWidth - 16));
    pop.style.position = 'fixed';
    pop.style.inset = 'auto';
    // Open upward when there's no room below (as in the chat box at the bottom of the screen).
    const popHeight = pop.offsetHeight || 320;
    const fitsBelow = rect.bottom + 6 + popHeight <= window.innerHeight - 8;
    pop.style.top = `${fitsBelow ? rect.bottom + 6 : Math.max(8, rect.top - 6 - popHeight)}px`;
    pop.style.left = `${left}px`;
    pop.style.minWidth = `${Math.min(230, popWidth)}px`;
  }, []);

  useEffect(() => {
    const pop = popoverRef.current;
    if (!pop) return;
    const handleToggle = (e: Event) => {
      const isNowOpen = (e as ToggleEvent).newState === 'open';
      setOpen(isNowOpen);
      if (isNowOpen) {
        positionFallbackPopover();
        const selectedIdx = Math.max(
          0,
          options.findIndex((m) => m.id === activeModel)
        );
        setHighlightedIdx(selectedIdx);
        window.requestAnimationFrame(() => {
          optionRefs.current[selectedIdx]?.focus();
        });
      }
    };
    pop.addEventListener('toggle', handleToggle);
    return () => pop.removeEventListener('toggle', handleToggle);
  }, [options, activeModel, positionFallbackPopover]);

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

  const close = (restoreFocus = false) => {
    popoverRef.current?.hidePopover?.();
    if (restoreFocus) triggerRef.current?.focus();
  };

  const focusOption = (idx: number) => {
    setHighlightedIdx(idx);
    optionRefs.current[idx]?.focus();
  };

  const handleListboxKeyDown = (e: React.KeyboardEvent) => {
    if (options.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusOption((highlightedIdx + 1) % options.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusOption((highlightedIdx - 1 + options.length) % options.length);
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusOption(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      focusOption(options.length - 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    }
  };

  const selectModel = (modelId: string) => {
    close(true);
    if (modelId !== activeModel) void onSelectModel(modelId);
  };

  const selectEffort = (level: string) => {
    close(true);
    if (level !== activeEffort) void onSelectEffort(level);
  };

  return (
    <div className="relative min-w-0 max-w-[16rem]">
      <button
        ref={triggerRef}
        type="button"
        popoverTarget={popoverId}
        aria-label={`${label}: ${activeLabel}`}
        aria-haspopup={showEffort ? 'dialog' : 'listbox'}
        aria-expanded={open}
        aria-controls={popoverId}
        disabled={disabled}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            popoverRef.current?.showPopover?.();
          }
        }}
        className="inline-flex h-8 max-w-full items-center gap-1 rounded-full border border-black/[0.09] bg-slop-ground px-3 text-xs font-semibold text-stone-700 transition hover:bg-black/[0.04] disabled:opacity-60 pointer-coarse:h-9 dark:border-white/[0.12] dark:text-stone-200 dark:hover:bg-white/[0.06]"
      >
        <span className="truncate">{activeLabel}</span>
        <ChevronDown
          aria-hidden="true"
          className={`h-3 w-3 shrink-0 text-stone-500 transition-transform duration-150 dark:text-stone-400 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      <div
        ref={popoverRef}
        id={popoverId}
        popover="auto"
        role={showEffort ? 'dialog' : undefined}
        aria-label={
          effort && showEffort ? `${label} and ${effort.label.toLowerCase()}` : undefined
        }
        className="slop-popover slop-msg-in max-h-80 min-w-[230px] max-w-[calc(100dvw-2rem)] overflow-y-auto rounded-2xl border border-black/[0.1] bg-slop-surface p-1.5 shadow-lg dark:border-white/[0.12]"
      >
        <div role="listbox" aria-label={`Select ${label.toLowerCase()}`} onKeyDown={handleListboxKeyDown}>
          {options.map((m, idx) => {
            const selected = m.id === activeModel;
            return (
              <button
                key={m.id || '__default__'}
                ref={(el) => {
                  optionRefs.current[idx] = el;
                }}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseEnter={() => setHighlightedIdx(idx)}
                onClick={() => selectModel(m.id)}
                className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs transition ${
                  selected
                    ? 'bg-slop-soft-tint text-slop-accent font-bold'
                    : 'font-medium text-stone-700 hover:bg-slop-panel hover:text-slop-ink dark:text-stone-300'
                }`}
              >
                <span className="truncate">{m.label}</span>
                {selected && <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />}
              </button>
            );
          })}
        </div>

        {effort && showEffort && (
          <div className="mt-1.5 border-t border-black/[0.08] px-2 pb-1 pt-2 dark:border-white/[0.1]">
            <div className="text-[0.625rem] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
              {effort.label}
            </div>
            <div role="radiogroup" aria-label={effort.label} className="mt-1.5 flex flex-wrap gap-1">
              {['', ...efforts].map((level) => {
                const selected = level === activeEffort;
                return (
                  <button
                    key={level || '__default__'}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => selectEffort(level)}
                    className={`rounded-lg px-2 py-1 text-[0.6875rem] font-semibold transition ${
                      selected
                        ? 'bg-slop-accent text-white'
                        : 'bg-slop-panel text-stone-700 hover:bg-black/[0.08] dark:text-stone-300 dark:hover:bg-white/[0.1]'
                    }`}
                  >
                    {effortLabel(level)}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
