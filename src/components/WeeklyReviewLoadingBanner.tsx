import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import type { AppSettings } from '../../shared/types';
import {
  useRotatingLoadingMessage,
  WEEKLY_REVIEW_LOADING_MESSAGES,
} from '../lib/loadingMessages';
import { getActiveReviewModelLabel } from '../lib/models';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { MascotImage } from './MascotImage';

export type LoadingBannerMode = 'weekly_review' | 'initial_assessment' | 'assessment' | 'amendment';

interface WeeklyReviewLoadingBannerProps {
  settings: AppSettings | null;
  mode?: LoadingBannerMode;
  startedAt?: string | null;
}

function computeElapsedSeconds(startedAtMs: number): number {
  return Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
}

export function WeeklyReviewLoadingBanner({
  settings,
  mode = 'weekly_review',
  startedAt,
}: WeeklyReviewLoadingBannerProps) {
  const { message, tick } = useRotatingLoadingMessage(
    WEEKLY_REVIEW_LOADING_MESSAGES,
    true,
    3200
  );
  const startedAtMs = useMemo(() => {
    if (startedAt) {
      const parsed = Date.parse(startedAt);
      if (Number.isFinite(parsed)) return parsed;
    }
    return Date.now();
  }, [startedAt]);

  const [elapsedSec, setElapsedSec] = useState(() => computeElapsedSeconds(startedAtMs));

  useEffect(() => {
    setElapsedSec(computeElapsedSeconds(startedAtMs));
    const timer = window.setInterval(() => {
      setElapsedSec(computeElapsedSeconds(startedAtMs));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [startedAtMs]);

  const resolvedMode = useResolvedThemeMode();
  const palette = getThemePalette(settings?.themeColor, resolvedMode);
  const activeModel = getActiveReviewModelLabel(settings);
  const headingLabel =
    mode === 'initial_assessment'
      ? 'Building your initial assessment, roadmap & first plan'
      : mode === 'assessment'
        ? 'Running end-of-cycle assessment & building next roadmap'
        : mode === 'amendment'
          ? 'Updating your weekly review'
          : 'Building your weekly review';

  return (
    <div className="overflow-hidden rounded-xl border border-slop-accent/20 border-l-3 border-l-slop-accent bg-slop-soft-tint/70 px-4 py-3 sm:px-5">
      <div className="flex items-center gap-3.5">
        <div
          className="h-10 w-10 shrink-0 overflow-hidden rounded-xl sm:h-11 sm:w-11"
          style={{ backgroundColor: palette.highlight }}
        >
          <MascotImage
            src={palette.mascotSrc}
            avifSrc={palette.mascotAvifSrc}
            alt=""
            ariaHidden={true}
          />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            {/* Only announce the stable heading in a live region — keep the 1s timer and
                rotating copy outside so screen readers aren't spammed every second. */}
            <span
              role="status"
              aria-live="polite"
              className="inline-flex items-center gap-1.5 font-display text-sm font-bold text-slop-ink sm:text-base"
            >
              <RefreshCw
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 animate-spin text-slop-accent"
              />
              {headingLabel}
            </span>

            {activeModel && (
              <span className="inline-flex max-w-full items-center gap-1 text-[0.6875rem] font-semibold text-stone-600 dark:text-stone-300">
                <Sparkles aria-hidden="true" className="h-2.5 w-2.5 shrink-0 text-slop-accent" />
                <span className="truncate">{activeModel}</span>
              </span>
            )}

            <span
              aria-label={`Elapsed time: ${elapsedSec} seconds`}
              className="ml-auto font-mono-num text-xs font-bold text-stone-700 dark:text-stone-300"
            >
              {elapsedSec}s
            </span>
          </div>

          <p
            key={tick}
            className="slop-msg-in mt-0.5 break-words text-xs font-medium text-stone-700 dark:text-stone-300 sm:text-sm"
          >
            {message}
          </p>
        </div>
      </div>
    </div>
  );
}
