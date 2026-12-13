import { Check, Plus } from 'lucide-react';
import type { ShoeWithStats, StravaRun, UnitPreference } from '../../shared/types';
import { formatDistanceFromMeters } from '../lib/format';
import { RunningShoeSvg, ShoeThumbnail } from './ShoeThumbnail';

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

  if (isOffline) {
    if (!assignedShoe) return null;
    return (
      <div className="mt-3 flex items-center gap-2">
        <span className="text-[0.6875rem] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
          Shoe
        </span>
        <span className="inline-flex items-center gap-2 rounded-xl border border-slop-accent/35 bg-slop-soft-tint/70 py-1 pl-1.5 pr-2.5 text-xs font-bold text-slop-ink">
          <ShoeThumbnail shoe={assignedShoe} size="sm" />
          <span className="truncate">{assignedShoe.name}</span>
          <span className="font-mono-num text-[11px] font-semibold text-stone-500 dark:text-stone-400">
            {formatDistanceFromMeters(assignedShoe.totalDistanceMeters, units)}
          </span>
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
        role="group"
        aria-label={`Select shoe worn for ${run.name}`}
        className="flex flex-wrap items-center gap-1.5"
      >
        {selectableShoes.map((shoe) => {
          const isSelected = run.shoeId === shoe.id;
          return (
            <button
              key={shoe.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => {
                if (!onSelectShoe) return;
                void onSelectShoe(run.id, isSelected ? null : shoe.id);
              }}
              className={`slop-btn group inline-flex min-h-10 max-w-full items-center gap-2 rounded-xl border py-1 pl-1.5 pr-2.5 text-left transition pointer-coarse:min-h-11 ${
                isSelected
                  ? 'border-slop-accent bg-slop-soft-tint text-slop-ink ring-1 ring-slop-accent/35'
                  : 'border-black/[0.09] bg-slop-ground text-stone-700 hover:border-black/[0.2] hover:bg-slop-panel dark:border-white/[0.11] dark:text-stone-200 dark:hover:border-white/[0.22]'
              }`}
            >
              <span className="relative shrink-0">
                <ShoeThumbnail shoe={shoe} size="sm" />
                {isSelected && (
                  <span
                    aria-hidden="true"
                    className="bg-slop-accent absolute -bottom-1 -right-1 flex h-3.5 w-3.5 items-center justify-center rounded-full text-white ring-2 ring-slop-surface"
                  >
                    <Check className="h-2.5 w-2.5 stroke-[3.5]" />
                  </span>
                )}
              </span>

              <span className="min-w-0 leading-tight">
                <span className="block max-w-[10.5rem] truncate text-xs font-bold text-slop-ink">
                  {shoe.name}
                </span>
                <span className="font-mono-num block text-[10px] font-semibold text-stone-500 dark:text-stone-400">
                  {formatDistanceFromMeters(shoe.totalDistanceMeters, units)}
                  {shoe.retired ? ' · Retired' : ''}
                </span>
              </span>
            </button>
          );
        })}

        {onAddShoe && (
          <button
            type="button"
            onClick={onAddShoe}
            aria-label="Add shoe"
            title="Add shoe"
            className="slop-btn flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-dashed border-black/[0.15] text-stone-500 transition hover:border-slop-accent/60 hover:bg-slop-soft-tint/50 hover:text-slop-accent dark:border-white/[0.16] dark:text-stone-400 pointer-coarse:h-11 pointer-coarse:w-11"
          >
            <Plus aria-hidden="true" className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
