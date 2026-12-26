import { useId, useMemo, useState } from 'react';
import { Archive, ArchiveRestore, ChevronDown, ChevronRight, ChevronUp, Pencil, Plus, Trash2 } from 'lucide-react';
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
  /** Saves a new rotation order (every shoe's ID, first to last). */
  onReorderShoes?: (orderedIds: string[]) => Promise<void>;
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
  onReorderShoes,
}: ShoesSectionProps) {
  const [showRetired, setShowRetired] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ShoeWithStats | null>(null);

  const activeShoes = useMemo(() => shoes.filter((s) => !s.retired), [shoes]);
  // Retired shoes leave the rotation: their own list, most recently retired first.
  const retiredShoes = useMemo(
    () =>
      shoes
        .filter((s) => s.retired)
        .sort((a, b) => (b.retiredAt ?? b.updatedAt).localeCompare(a.retiredAt ?? a.updatedAt)),
    [shoes]
  );
  const retiredListId = useId();
  const canReorder = Boolean(onReorderShoes) && !isOffline && activeShoes.length > 1;
  const [moveAnnouncement, setMoveAnnouncement] = useState('');

  const moveShoe = (shoe: ShoeWithStats, delta: -1 | 1) => {
    if (!onReorderShoes) return;
    const from = activeShoes.findIndex((s) => s.id === shoe.id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= activeShoes.length) return;
    const next = [...activeShoes];
    [next[from], next[to]] = [next[to], next[from]];
    setMoveAnnouncement(
      `Moved ${shoeDisplayName(shoe)} to position ${to + 1} of ${activeShoes.length}.`
    );
    void onReorderShoes(next.map((s) => s.id));
    // The arrow just used is disabled once the shoe reaches either end: keep focus on the row.
    if (to === 0 || to === activeShoes.length - 1) {
      const other = to === 0 ? 'down' : 'up';
      window.requestAnimationFrame(() => {
        document
          .querySelector<HTMLButtonElement>(`[data-move-shoe="${CSS.escape(shoe.id)}"][data-move-dir="${other}"]`)
          ?.focus();
      });
    }
  };

  const renderWear = (shoe: ShoeWithStats, label: string) => {
    if (!shoe.maxDistanceMeters || shoe.maxDistanceMeters <= 0) return null;
    const wear = getWearStatus(shoe);
    const remainingMeters = Math.max(0, shoe.maxDistanceMeters - shoe.totalDistanceMeters);
    return (
      <>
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
          {remainingMeters > 0 && (
            <span className="font-mono-num text-stone-500 dark:text-stone-400">
              {formatDistanceFromMeters(remainingMeters, units)} left
            </span>
          )}
        </div>
      </>
    );
  };

  const renderShoe = (shoe: ShoeWithStats) => {
    const label = shoeDisplayName(shoe);
    const isBusy = busyId === shoe.id;
    const hasMax = Boolean(shoe.maxDistanceMeters && shoe.maxDistanceMeters > 0);
    const activeIndex = shoe.retired ? -1 : activeShoes.findIndex((s) => s.id === shoe.id);
    const showMove = canReorder && activeIndex >= 0;

    return (
      <li
        key={shoe.id}
        className={`flex items-center gap-2 rounded-xl border p-3 transition ${
          shoe.retired
            ? 'border-black/[0.06] bg-slop-panel/40 opacity-75 dark:border-white/[0.07]'
            : 'border-black/[0.08] bg-slop-ground dark:border-white/[0.1]'
        }`}
      >
        {showMove && (
          <div className="-my-1 -ml-1.5 flex shrink-0 flex-col justify-center gap-0.5">
            <button
              type="button"
              disabled={activeIndex === 0}
              onClick={() => moveShoe(shoe, -1)}
              data-move-shoe={shoe.id}
              data-move-dir="up"
              aria-label={`Move ${label} up`}
              title="Move up"
              className="flex h-8 w-7 items-center justify-center rounded-lg text-stone-500 transition hover:bg-slop-panel hover:text-slop-ink disabled:opacity-30 disabled:hover:bg-transparent dark:text-stone-400 pointer-coarse:h-10 pointer-coarse:w-9"
            >
              <ChevronUp aria-hidden="true" className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={activeIndex === activeShoes.length - 1}
              onClick={() => moveShoe(shoe, 1)}
              data-move-shoe={shoe.id}
              data-move-dir="down"
              aria-label={`Move ${label} down`}
              title="Move down"
              className="flex h-8 w-7 items-center justify-center rounded-lg text-stone-500 transition hover:bg-slop-panel hover:text-slop-ink disabled:opacity-30 disabled:hover:bg-transparent dark:text-stone-400 pointer-coarse:h-10 pointer-coarse:w-9"
            >
              <ChevronDown aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        )}
        <article className="min-w-0 flex-1">
          <div className="flex items-center gap-3">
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
                {shoe.retired && (
                  <span className="rounded-md bg-stone-200/80 px-1.5 py-0.5 text-[10px] font-bold text-stone-600 dark:bg-white/[0.1] dark:text-stone-300">
                    Retired{shoe.retiredAt ? ` ${formatShortDate(shoe.retiredAt)}` : ''}
                  </span>
                )}
              </div>

              <h3 className="font-display mt-0.5 truncate text-base font-bold text-slop-ink">
                {label}
              </h3>

              <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                <span className="font-mono-num text-sm font-bold text-slop-ink">
                  {formatDistanceFromMeters(shoe.totalDistanceMeters, units)}
                </span>
                {hasMax && shoe.maxDistanceMeters && (
                  <span className="font-mono-num text-xs font-medium text-stone-500 dark:text-stone-400">
                    / {formatDistanceFromMeters(shoe.maxDistanceMeters, units)}
                  </span>
                )}
              </div>

              <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-stone-500 dark:text-stone-400">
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
            </div>

            {hasMax && (
              <div className="hidden w-48 shrink-0 md:block">{renderWear(shoe, label)}</div>
            )}

            {!isOffline && (
              <div className="flex shrink-0 flex-col items-center gap-0.5 sm:flex-row">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onEditShoe(shoe)}
                  aria-label={`Edit ${label}`}
                  title="Edit shoe"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-stone-500 transition hover:bg-slop-panel hover:text-slop-ink disabled:opacity-45 dark:text-stone-400"
                >
                  <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleToggleRetire(shoe)}
                  aria-label={shoe.retired ? `Restore ${label}` : `Retire ${label}`}
                  title={shoe.retired ? 'Restore to active rotation' : 'Retire shoe'}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-stone-500 transition hover:bg-slop-panel hover:text-slop-ink disabled:opacity-45 dark:text-stone-400"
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
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-stone-400 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-45 dark:text-stone-500 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                >
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {hasMax && <div className="mt-3 md:hidden">{renderWear(shoe, label)}</div>}

          {shoe.curationPending && !isOffline && (
            <p role="status" className="mt-2 text-[11px] text-stone-500 dark:text-stone-400">
              Filling in details from the photo…
            </p>
          )}

          {shoe.notes && (
            <p className="mt-2 truncate text-[11px] italic text-stone-500 dark:text-stone-400">
              {shoe.notes}
            </p>
          )}
        </article>
      </li>
    );
  };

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
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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

      {canReorder && (
        <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-stone-600 dark:text-stone-400 sm:text-sm">
          Shoes appear in this order when you tag a run. Use the arrows to reorder your rotation.
        </p>
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {moveAnnouncement}
      </p>

      {activeShoes.length === 0 ? (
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
        <ol className="mt-4 space-y-3">{activeShoes.map(renderShoe)}</ol>
      )}

      {retiredShoes.length > 0 && (
        <div className="mt-6">
          <button
            type="button"
            aria-expanded={showRetired}
            aria-controls={retiredListId}
            onClick={() => setShowRetired((v) => !v)}
            className="slop-btn -ml-1 inline-flex items-center gap-1.5 rounded-lg px-1 py-1 text-sm font-bold text-stone-700 hover:text-slop-ink dark:text-stone-300 pointer-coarse:min-h-10"
          >
            <ChevronRight
              aria-hidden="true"
              className={`h-4 w-4 transition-transform ${showRetired ? 'rotate-90' : ''}`}
            />
            Retired
            <span className="font-mono-num text-xs font-semibold text-stone-500 dark:text-stone-400">
              {retiredShoes.length}
            </span>
          </button>
          {showRetired && (
            <ol id={retiredListId} className="mt-3 space-y-3">
              {retiredShoes.map(renderShoe)}
            </ol>
          )}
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
