import type { KeyboardEvent, ReactNode } from 'react';

const ROW_HEIGHT = '4.75rem';
/** More rows than this wouldn't all fit on screen, so they scroll away with the page. */
const MAX_STICKY_ROWS = 7;

/** Classes for the button that fills a row. */
export function splitRowClass(isSplit: boolean, isSelected: boolean): string {
  const layout = isSplit
    ? `h-full rounded-lg px-3 ${isSelected ? 'bg-slop-soft-tint' : 'hover:bg-slop-panel'}`
    : 'py-3';
  return `flex w-full items-center gap-3.5 text-left transition-colors ${layout}`;
}

/**
 * A list with one item open. With room (`isSplit`, from `useSplitLayout`), the open item sits beside
 * the list, and the up and down arrows move through it. Otherwise the item opens below its row. Both
 * keep the same elements in the same order, so a half-typed note survives a change of width.
 */
export function SplitList<T>({
  items,
  getKey,
  selectedKey,
  isSplit,
  detailId,
  onSelect,
  renderRow,
  renderDetail,
  itemRef,
}: {
  items: readonly T[];
  getKey: (item: T) => string;
  /** The open item, or null when every row is closed. */
  selectedKey: string | null;
  isSplit: boolean;
  detailId: string;
  onSelect: (item: T) => void;
  /** Renders one button, styled with `splitRowClass`. */
  renderRow: (item: T, isSelected: boolean) => ReactNode;
  renderDetail: (item: T) => ReactNode;
  itemRef?: (key: string, node: HTMLDivElement | null) => void;
}) {
  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (!isSplit || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-split-row]');
    if (!row) return;
    e.preventDefault();
    const nextIndex = Number(row.dataset.splitRow) + (e.key === 'ArrowDown' ? 1 : -1);
    const next = items[nextIndex];
    if (!next) return;
    onSelect(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-split-row="${nextIndex}"] button`)?.focus();
  };

  return (
    <div
      onKeyDown={handleKeyDown}
      style={isSplit ? { gridTemplateRows: `repeat(${items.length}, ${ROW_HEIGHT}) 1fr` } : undefined}
      className={
        isSplit
          ? 'grid grid-cols-[minmax(17.5rem,2fr)_minmax(0,3fr)] [--list-top:calc(54px+env(safe-area-inset-top)+0.75rem)] lg:[--list-top:1rem]'
          : 'divide-y divide-black/[0.07] [overflow-anchor:none] dark:divide-white/[0.08]'
      }
    >
      {items.map((item, index) => {
        const key = getKey(item);
        const isSelected = key === selectedKey;
        return (
          <div
            key={key}
            ref={itemRef && ((node) => itemRef(key, node))}
            className={isSplit ? 'contents' : 'scroll-mt-[calc(66px+env(safe-area-inset-top))]'}
          >
            {/* Each row's grid area runs to the end of the list, which gives it room to stay in view
                while a long item scrolls. The margin holds a place for the rows below, so they all
                stop at the end together instead of piling up there. */}
            <div
              data-split-row={index}
              style={
                isSplit
                  ? {
                      gridRow: `${index + 1} / -1`,
                      height: ROW_HEIGHT,
                      marginBottom: `calc(${items.length - 1 - index} * ${ROW_HEIGHT})`,
                      top: `calc(var(--list-top) + ${index} * ${ROW_HEIGHT})`,
                    }
                  : undefined
              }
              className={
                isSplit
                  ? `-ml-3 mr-5 self-start py-0.5 [grid-column:1] ${
                      items.length <= MAX_STICKY_ROWS ? 'sticky [@media(max-height:38rem)]:static' : ''
                    }`
                  : undefined
              }
            >
              {renderRow(item, isSelected)}
            </div>

            {isSelected && (
              <div
                id={detailId}
                className={
                  isSplit
                    ? 'min-w-0 border-l border-black/[0.07] pl-8 [grid-column:2] [grid-row:1/-1] dark:border-white/[0.08]'
                    : 'pb-6 pt-1'
                }
              >
                <div className="slop-msg-in">{renderDetail(item)}</div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
