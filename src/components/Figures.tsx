import type { ReactNode } from 'react';

export interface Figure {
  label: string;
  value: ReactNode;
  /** Classes for this figure's place in the row, such as a column span. */
  className?: string;
  title?: string;
}

/** A row of numbers, each over its label, set straight on the page. */
export function Figures({ items, className = '' }: { items: Figure[]; className?: string }) {
  return (
    <dl className={className}>
      {items.map(({ label, value, className: itemClass = '', title }) => (
        <div key={label} title={title} className={`flex min-w-0 flex-col-reverse justify-end ${itemClass}`}>
          <dt className="text-xs text-stone-500 dark:text-stone-400">{label}</dt>
          <dd className="font-mono-num break-words text-sm font-bold text-slop-ink sm:text-base">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
