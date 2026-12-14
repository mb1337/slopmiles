import { useLayoutEffect, useRef } from 'react';
import { Check, Plus } from 'lucide-react';
import type { ShoeWithStats, StravaRun, UnitPreference } from '../../shared/types';
import { shoeDisplayName } from '../../shared/runShoes';
import { formatDistanceFromMeters } from '../lib/format';
import { RunningShoeSvg, ShoeThumbnail } from './ShoeThumbnail';

function shoeChipLabel(shoe: ShoeWithStats, units: UnitPreference): string {
  const parts = [shoeDisplayName(shoe), formatDistanceFromMeters(shoe.totalDistanceMeters, units)];
  if (shoe.retired) parts.push('Retired');
  return parts.join(' · ');
}

interface RunShoeQuickPickerProps {
  run: StravaRun;
  shoes: ShoeWithStats[];
  units: UnitPreference;
  isOffline?: boolean;
  onSelectShoe?: (runId: string, shoeId: string | null) => Promise<void>;
  onAddShoe?: () => void;
  compactLabel?: boolean;
}

export function RunShoeQuickPicker({
  run,
  shoes,
  units,
  isOffline = false,
  onSelectShoe,
  onAddShoe,
  compactLabel = false,
}: RunShoeQuickPickerProps) {
  const assignedShoe = run.shoeId ? shoes.find((s) => s.id === run.shoeId) ?? null : null;
  const selectableShoes = shoes.filter((s) => !s.retired || s.id === run.shoeId);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  // With more shoes than fit, the row scrolls sideways: keep the run's shoe in view when it opens.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !run.shoeId || scroller.scrollWidth <= scroller.clientWidth) return;
    const chip = scroller.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!chip) return;
    const left = chip.offsetLeft; // the scroller is positioned, so this is within its content
    const right = left + chip.offsetWidth;
    if (left < scroller.scrollLeft || right > scroller.scrollLeft + scroller.clientWidth) {
      scroller.scrollLeft = Math.max(0, left - (scroller.clientWidth - chip.offsetWidth) / 2);
    }
    // Only when the picker opens for a run, not on every tap.
  }, [run.id]);

  if (isOffline) {
    if (!assignedShoe) return null;
    return (
      <div className="mt-3 flex items-center gap-2">
        <span className="text-[0.6875rem] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
          Shoe
        </span>
        <span
          role="img"
          aria-label={shoeChipLabel(assignedShoe, units)}
          title={shoeChipLabel(assignedShoe, units)}
          className="inline-flex rounded-xl ring-2 ring-slop-accent/35"
        >
          <ShoeThumbnail shoe={assignedShoe} size="md" fallbackLabel={shoeDisplayName(assignedShoe)} />
        </span>
      </div>
    );
  }

  if (selectableShoes.length === 0) {
    if (!onAddShoe) return null;
    return (
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="text-[0.6875rem] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
          Shoe
        </span>
        <button
          type="button"
          onClick={onAddShoe}
          className="slop-btn inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-dashed border-black/[0.16] bg-slop-panel/60 px-3 py-1 text-xs font-bold text-stone-700 hover:border-slop-accent/50 hover:bg-slop-soft-tint/60 hover:text-slop-accent dark:border-white/[0.16] dark:text-stone-300 pointer-coarse:min-h-11"
        >
          <RunningShoeSvg className="h-4 w-4 text-slop-accent" />
          <span>Add a shoe to track mileage</span>
        </button>
      </div>
    );
  }

  return (
    <div className={compactLabel ? '' : 'mt-3'}>
      {!compactLabel && (
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="text-[0.6875rem] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
            Shoe
            {assignedShoe ? (
              <span className="ml-1.5 font-normal normal-case tracking-normal text-stone-500 dark:text-stone-400">
                · Tap to switch or clear
              </span>
            ) : (
              <span className="ml-1.5 font-semibold normal-case tracking-normal text-slop-accent">
                · Tap shoe worn
              </span>
            )}
          </span>
        </div>
      )}

      <div
        ref={scrollerRef}
        role="group"
        aria-label={`Select shoe worn for ${run.name}`}
        className="relative -m-2 flex snap-x snap-proximity scroll-px-2 items-center gap-2.5 overflow-x-auto overscroll-x-contain p-2 [scrollbar-width:thin]"
      >
        {selectableShoes.map((shoe) => {
          const isSelected = run.shoeId === shoe.id;
          const label = shoeChipLabel(shoe, units);
          return (
            <button
              key={shoe.id}
              type="button"
              aria-pressed={isSelected}
              aria-label={label}
              title={label}
              onClick={() => {
                if (!onSelectShoe) return;
                void onSelectShoe(run.id, isSelected ? null : shoe.id);
              }}
              className={`slop-btn relative shrink-0 snap-start rounded-xl transition ${
                isSelected
                  ? 'ring-2 ring-slop-accent ring-offset-2 ring-offset-slop-surface'
                  : 'opacity-80 hover:opacity-100'
              }`}
            >
              <ShoeThumbnail shoe={shoe} size="md" fallbackLabel={shoeDisplayName(shoe)} />
              {isSelected && (
                <span
                  aria-hidden="true"
                  className="bg-slop-accent absolute -bottom-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full text-white ring-2 ring-slop-surface"
                >
                  <Check className="h-3 w-3 stroke-[3.5]" />
                </span>
              )}
            </button>
          );
        })}

        {onAddShoe && (
          <button
            type="button"
            onClick={onAddShoe}
            aria-label="Add shoe"
            title="Add shoe"
            className="slop-btn flex h-20 w-16 shrink-0 items-center justify-center rounded-xl border border-dashed border-black/[0.15] text-stone-500 transition hover:border-slop-accent/60 hover:bg-slop-soft-tint/50 hover:text-slop-accent dark:border-white/[0.16] dark:text-stone-400"
          >
            <Plus aria-hidden="true" className="h-5 w-5" />
          </button>
        )}
      </div>
    </div>
  );
}
