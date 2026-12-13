import { useEffect, useState } from 'react';
import type { Shoe } from '../../shared/types';
import { buildShoeImageUrl } from '../../shared/runShoes';

export function RunningShoeSvg({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 28 20"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M3.2 14.5C2.5 14.5 2 13.9 2 13.2V10.6C2 9.9 2.4 9.2 3.1 9L6.4 7.8L8.4 4.4C8.8 3.8 9.6 3.7 10.1 4.1C11.6 5.4 13.5 6.3 15.6 6.4L17.4 6.5C18.5 6.6 19.5 7.2 20.1 8.1L21.5 10.1L24.5 10.9C25.4 11.2 26 12 26 12.9V13.3C26 14 25.4 14.5 24.7 14.5H3.2Z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path
        d="M2.2 16.3H25.8"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <path
        d="M12.3 7.5L13.7 9.6M15.1 7.7L16.3 9.7"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

interface ShoeThumbnailProps {
  shoe: Pick<Shoe, 'id' | 'name' | 'hasImage' | 'imageUpdatedAt'>;
  srcOverride?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
  /** When set, shown under the placeholder icon if there is no photo. */
  fallbackLabel?: string;
}

const SIZE_CLASSES: Record<NonNullable<ShoeThumbnailProps['size']>, { box: string; icon: string }> = {
  xs: { box: 'h-4 w-4 rounded', icon: 'h-3 w-3' },
  sm: { box: 'h-7 w-7 rounded-lg', icon: 'h-4 w-4' },
  md: { box: 'h-20 w-24 rounded-xl', icon: 'h-8 w-8' },
  lg: { box: 'h-24 w-28 rounded-xl', icon: 'h-9 w-9' },
};

export function ShoeThumbnail({
  shoe,
  srcOverride,
  size = 'sm',
  className = '',
  fallbackLabel,
}: ShoeThumbnailProps) {
  const resolvedSrc = srcOverride !== undefined ? srcOverride : buildShoeImageUrl(shoe);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [resolvedSrc]);

  const dims = SIZE_CLASSES[size];

  if (resolvedSrc && !failed) {
    return (
      <span
        className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden bg-slop-panel ring-1 ring-black/[0.08] dark:ring-white/[0.12] ${dims.box} ${className}`}
      >
        <img
          src={resolvedSrc}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      </span>
    );
  }

  if (fallbackLabel) {
    return (
      <span
        className={`inline-flex shrink-0 flex-col items-center justify-center gap-1 bg-slop-panel p-1.5 text-center ring-1 ring-black/[0.08] dark:ring-white/[0.12] ${dims.box} ${className}`}
      >
        <RunningShoeSvg className="h-4 w-4 shrink-0 text-stone-500 dark:text-stone-400" />
        <span className="line-clamp-2 break-words text-[11px] font-bold leading-tight text-slop-ink">
          {fallbackLabel}
        </span>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center bg-slop-panel text-stone-500 ring-1 ring-black/[0.08] dark:text-stone-400 dark:ring-white/[0.12] ${dims.box} ${className}`}
    >
      <RunningShoeSvg className={dims.icon} />
    </span>
  );
}
