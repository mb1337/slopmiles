import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import type { AppSettings } from '../../shared/types';
import {
  useRotatingLoadingMessage,
  WEEKLY_REVIEW_LOADING_MESSAGES,
} from '../lib/loadingMessages';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { MascotImage } from './MascotImage';

export type LoadingBannerMode =
  | 'weekly_review'
  | 'initial_assessment'
  | 'assessment'
  | 'amendment';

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
  const activeModel = settings?.agyModel ?? null;
  const headingLabel =
    mode === 'assessment'
      ? 'Building your multi-week assessment'
      : mode === 'initial_assessment'
        ? 'Building your initial assessment & first plan'
        : mode === 'amendment'
          ? 'Updating your weekly review'
          : 'Building your weekly review';

  return (
    <div className="slop-surface overflow-hidden rounded-3xl bg-slop-soft-tint px-4 py-3.5 sm:px-5 sm:py-4">
      <div className="flex items-center gap-3.5 sm:gap-4">
        <div
          className="h-11 w-11 shrink-0 overflow-hidden rounded-2xl shadow-xs sm:h-12 sm:w-12"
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
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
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
              <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-slop-surface px-2.5 py-0.5 text-[0.6875rem] font-bold text-stone-700 shadow-2xs dark:text-stone-200">
                <Sparkles aria-hidden="true" className="h-2.5 w-2.5 shrink-0 text-slop-accent" />
                <span className="truncate">{activeModel}</span>
              </span>
            )}

            <span
              aria-label={`Elapsed time: ${elapsedSec} seconds`}
              className="ml-auto rounded-full bg-slop-surface/80 px-2.5 py-0.5 font-mono-num text-[0.6875rem] font-bold text-stone-700 dark:text-stone-300"
            >
              {elapsedSec}s
            </span>
          </div>

          <p
            key={tick}
            className="slop-msg-in mt-1 break-words text-xs font-medium text-stone-700 dark:text-stone-300 sm:text-sm"
          >
            {message}
          </p>
        </div>
      </div>
    </div>
  );
}
