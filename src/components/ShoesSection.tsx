import { useMemo, useState } from 'react';
import { Archive, ArchiveRestore, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import type { ShoeWithStats, UnitPreference } from '../../shared/types';
import { shoeDisplayName } from '../../shared/runShoes';
import { formatDistanceFromMeters, formatShortDate } from '../lib/format';
import { ConfirmDialog } from './ConfirmDialog';
import { RunningShoeSvg, ShoeThumbnail } from './ShoeThumbnail';

interface ShoesSectionProps {
  shoes: ShoeWithStats[];
  units: UnitPreference;
  isOffline?: boolean;
  onAddShoe: () => void;
  onEditShoe: (shoe: ShoeWithStats) => void;
  onToggleRetireShoe: (shoe: ShoeWithStats) => Promise<void>;
  onDeleteShoe: (shoeId: string) => Promise<void>;
}

function getWearStatus(shoe: ShoeWithStats): {
  pct: number;
  fillColor?: string;
  badgeText?: string;
  badgeClass?: string;
} {
  if (!shoe.maxDistanceMeters || shoe.maxDistanceMeters <= 0) {
    return { pct: 0 };
  }
  const rawPct = Math.round((shoe.totalDistanceMeters / shoe.maxDistanceMeters) * 100);
  const pct = Math.max(0, Math.min(100, rawPct));
  if (rawPct >= 100) {
    return {
      pct,
      fillColor: '#E11D48',
      badgeText: `${rawPct}% · Replace`,
      badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300',
    };
  }
  if (rawPct >= 80) {
    return {
      pct,
      fillColor: '#D97706',
      badgeText: `${rawPct}% · Nearing limit`,
      badgeClass: 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-300',
    };
  }
  return { pct };
}

export function ShoesSection({
  shoes,
  units,
  isOffline = false,
  onAddShoe,
  onEditShoe,
  onToggleRetireShoe,
  onDeleteShoe,
}: ShoesSectionProps) {
  const [showRetired, setShowRetired] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ShoeWithStats | null>(null);

  const activeShoes = useMemo(() => shoes.filter((s) => !s.retired), [shoes]);
  const retiredShoes = useMemo(() => shoes.filter((s) => s.retired), [shoes]);
  const visibleShoes = showRetired ? shoes : activeShoes;

  const handleToggleRetire = async (shoe: ShoeWithStats) => {
    setBusyId(shoe.id);
    try {
      await onToggleRetireShoe(shoe);
    } finally {
      setBusyId((curr) => (curr === shoe.id ? null : curr));
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    const id = pendingDelete.id;
    setPendingDelete(null);
    setBusyId(id);
    try {
      await onDeleteShoe(id);
    } finally {
      setBusyId((curr) => (curr === id ? null : curr));
    }
  };

  return (
    <section
      id="shoe-rotation-section"
      className="scroll-mt-20 border-t border-black/[0.08] pt-7 dark:border-white/[0.08]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h2 className="font-display text-lg font-bold text-slop-ink">Shoe Rotation</h2>
          <span className="font-mono-num text-xs font-semibold text-stone-500 dark:text-stone-400">
            {activeShoes.length} active
            {retiredShoes.length > 0 ? ` · ${retiredShoes.length} retired` : ''}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {retiredShoes.length > 0 && (
            <button
              type="button"
              aria-pressed={showRetired}
              onClick={() => setShowRetired((v) => !v)}
              className={`slop-btn inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition pointer-coarse:min-h-10 ${
                showRetired
                  ? 'border-slop-accent/40 bg-slop-soft-tint text-slop-accent'
                  : 'border-black/[0.09] text-stone-600 hover:bg-slop-panel hover:text-slop-ink dark:border-white/[0.1] dark:text-stone-300'
              }`}
            >
              {showRetired ? 'Hide retired' : `Show retired (${retiredShoes.length})`}
            </button>
          )}
          {!isOffline && (
            <button
              type="button"
              onClick={onAddShoe}
              className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold text-white pointer-coarse:min-h-10"
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5 stroke-[2.6]" />
              Add Shoe
            </button>
          )}
        </div>
      </div>

      {visibleShoes.length === 0 ? (
        <div className="mt-4 flex flex-col items-start justify-between gap-3 rounded-xl border border-dashed border-black/[0.12] bg-slop-panel/50 px-4 py-4 dark:border-white/[0.12] sm:flex-row sm:items-center">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slop-ground text-slop-accent ring-1 ring-black/[0.08] dark:ring-white/[0.1]">
              <RunningShoeSvg className="h-5 w-5" />
            </span>
            <div>
              <p className="text-sm font-bold text-slop-ink">
                {shoes.length === 0
                  ? 'Track mileage across your running shoes'
                  : 'All shoes are retired'}
              </p>
              <p className="text-xs text-stone-500 dark:text-stone-400">
                {shoes.length === 0
                  ? 'Add a shoe with a photo so you can tag every run with a single tap.'
                  : 'Add a new active pair or restore a retired shoe to tag new runs.'}
              </p>
            </div>
          </div>
          {!isOffline && (
            <button
              type="button"
              onClick={onAddShoe}
              className="slop-btn bg-slop-accent inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white"
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              Add Your First Shoe
            </button>
          )}
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {visibleShoes.map((shoe) => {
            const wear = getWearStatus(shoe);
            const label = shoeDisplayName(shoe);
            const isBusy = busyId === shoe.id;
            const hasMax = Boolean(shoe.maxDistanceMeters && shoe.maxDistanceMeters > 0);
            const remainingMeters =
              hasMax && shoe.maxDistanceMeters
                ? Math.max(0, shoe.maxDistanceMeters - shoe.totalDistanceMeters)
                : null;

            return (
              <article
                key={shoe.id}
                className={`flex flex-col justify-between rounded-xl border p-3.5 transition ${
                  shoe.retired
                    ? 'border-black/[0.06] bg-slop-panel/40 opacity-75 dark:border-white/[0.07]'
                    : 'border-black/[0.08] bg-slop-ground dark:border-white/[0.1]'
                }`}
              >
                <div className="flex items-start gap-3">
                  <button
                    type="button"
                    disabled={isOffline}
                    onClick={() => onEditShoe(shoe)}
                    aria-label={`Edit ${label} photo and details`}
                    title="Edit shoe & photo"
                    className="group relative shrink-0 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slop-accent disabled:cursor-default"
                  >
                    <ShoeThumbnail shoe={shoe} size="md" />
                    {!isOffline && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-0 flex items-center justify-center rounded-xl bg-black/0 text-white opacity-0 transition group-hover:bg-black/35 group-hover:opacity-100"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </span>
                    )}
                  </button>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {shoe.brand && shoe.name.trim() && (
                        <span className="text-[10px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                          {shoe.brand}
                        </span>
                      )}
                      {shoe.isDefault && !shoe.retired && (
                        <span className="inline-flex items-center gap-0.5 rounded-md bg-slop-soft-tint px-1.5 py-0.5 text-[10px] font-bold text-slop-accent">
                          <Star aria-hidden="true" className="h-2.5 w-2.5 fill-current" />
                          Primary
                        </span>
                      )}
                      {shoe.retired && (
                        <span className="rounded-md bg-stone-200/80 px-1.5 py-0.5 text-[10px] font-bold text-stone-600 dark:bg-white/[0.1] dark:text-stone-300">
                          Retired
                        </span>
                      )}
                    </div>

                    <h3 className="font-display mt-0.5 truncate text-base font-bold text-slop-ink">
                      {label}
                    </h3>

                    <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                      <span className="font-mono-num text-base font-bold text-slop-ink">
                        {formatDistanceFromMeters(shoe.totalDistanceMeters, units)}
                      </span>
                      {hasMax && shoe.maxDistanceMeters && (
                        <span className="font-mono-num text-xs font-medium text-stone-500 dark:text-stone-400">
                          / {formatDistanceFromMeters(shoe.maxDistanceMeters, units)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Progress Bar & Stats */}
                <div className="mt-3 space-y-2">
                  {hasMax && shoe.maxDistanceMeters && (
                    <div>
                      <progress
                        className="slop-progress"
                        style={
                          wear.fillColor
                            ? ({ '--slop-progress-fill': wear.fillColor } as React.CSSProperties)
                            : undefined
                        }
                        value={wear.pct}
                        max={100}
                        aria-label={`${label} wear: ${formatDistanceFromMeters(shoe.totalDistanceMeters, units)} of ${formatDistanceFromMeters(shoe.maxDistanceMeters, units)} (${wear.pct}%)`}
                      />
                      <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
                        {wear.badgeText ? (
                          <span
                            className={`rounded-md px-1.5 py-0.5 font-mono-num text-[10px] font-bold ${wear.badgeClass}`}
                          >
                            {wear.badgeText}
                          </span>
                        ) : (
                          <span className="font-mono-num font-semibold text-stone-500 dark:text-stone-400">
                            {wear.pct}% used
                          </span>
                        )}
                        {remainingMeters !== null && remainingMeters > 0 && (
                          <span className="font-mono-num text-stone-500 dark:text-stone-400">
                            {formatDistanceFromMeters(remainingMeters, units)} left
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-black/[0.06] pt-2 text-[11px] text-stone-500 dark:border-white/[0.08] dark:text-stone-400">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-mono-num font-semibold text-stone-600 dark:text-stone-300">
                        {shoe.runsCount} {shoe.runsCount === 1 ? 'run' : 'runs'}
                      </span>
                      {shoe.initialDistanceMeters > 0 && (
                        <span>
                          · +{formatDistanceFromMeters(shoe.initialDistanceMeters, units)} prior
                        </span>
                      )}
                      {shoe.lastUsedDate && <span>· {formatShortDate(shoe.lastUsedDate)}</span>}
                    </div>

                    {!isOffline && (
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onEditShoe(shoe)}
                          aria-label={`Edit ${label}`}
                          title="Edit shoe"
                          className="flex h-7 w-7 items-center justify-center rounded-lg text-stone-500 transition hover:bg-slop-panel hover:text-slop-ink disabled:opacity-45 dark:text-stone-400"
                        >
                          <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleToggleRetire(shoe)}
                          aria-label={shoe.retired ? `Restore ${label}` : `Retire ${label}`}
                          title={shoe.retired ? 'Restore to active rotation' : 'Retire shoe'}
                          className="flex h-7 w-7 items-center justify-center rounded-lg text-stone-500 transition hover:bg-slop-panel hover:text-slop-ink disabled:opacity-45 dark:text-stone-400"
                        >
                          {shoe.retired ? (
                            <ArchiveRestore aria-hidden="true" className="h-3.5 w-3.5" />
                          ) : (
                            <Archive aria-hidden="true" className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setPendingDelete(shoe)}
                          aria-label={`Delete ${label}`}
                          title="Delete shoe"
                          className="flex h-7 w-7 items-center justify-center rounded-lg text-stone-400 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-45 dark:text-stone-500 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                        >
                          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  {shoe.notes && (
                    <p className="truncate text-[11px] italic text-stone-500 dark:text-stone-400">
                      {shoe.notes}
                    </p>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        title="Delete shoe?"
        actions={
          <>
            <button
              type="button"
              autoFocus
              onClick={() => setPendingDelete(null)}
              className="slop-btn rounded-xl border border-black/[0.09] bg-slop-ground px-4 py-2 text-xs font-bold text-stone-700 hover:bg-slop-panel dark:border-white/[0.12] dark:text-stone-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void confirmDelete()}
              className="slop-btn rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700"
            >
              Delete Shoe
            </button>
          </>
        }
      >
        <p className="break-words text-sm leading-relaxed text-stone-600 dark:text-stone-300">
          {pendingDelete && (
            <>
              Permanently delete{' '}
              <strong className="font-semibold text-slop-ink">{shoeDisplayName(pendingDelete)}</strong> and its
              photo? Runs tagged with it will remain in your history without a shoe assigned. To
              keep mileage history instead, use <strong>Retire</strong>.
            </>
          )}
        </p>
      </ConfirmDialog>
    </section>
  );
}
