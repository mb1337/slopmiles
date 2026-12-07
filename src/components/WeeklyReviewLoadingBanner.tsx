import { useEffect, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import type { AppSettings } from '../../shared/types';
import {
  useRotatingLoadingMessage,
  WEEKLY_REVIEW_LOADING_MESSAGES,
} from '../lib/loadingMessages';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';

interface WeeklyReviewLoadingBannerProps {
  settings: AppSettings | null;
  mode?: 'weekly_review' | 'initial_assessment' | 'assessment';
}

export function WeeklyReviewLoadingBanner({
  settings,
  mode = 'weekly_review',
}: WeeklyReviewLoadingBannerProps) {
  const { message, tick } = useRotatingLoadingMessage(
    WEEKLY_REVIEW_LOADING_MESSAGES,
    true,
    3200
  );
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const resolvedMode = useResolvedThemeMode();
  const palette = getThemePalette(settings?.themeColor, resolvedMode);
  const activeModel = settings?.agyModel ?? null;
  const headingLabel =
    mode === 'assessment'
      ? 'Building your multi-week assessment'
      : mode === 'initial_assessment'
        ? 'Building your initial assessment & first plan'
        : 'Building your weekly review';

  return (
    <div
      role="status"
      aria-live="polite"
      className="slop-surface overflow-hidden rounded-3xl bg-slop-soft-tint px-4 py-3.5 sm:px-5 sm:py-4"
    >
      <div className="flex items-center gap-3.5 sm:gap-4">
        <div
          className="h-11 w-11 shrink-0 overflow-hidden rounded-2xl shadow-xs sm:h-12 sm:w-12"
          style={{ backgroundColor: palette.highlight }}
        >
          <img
            src={palette.mascotSrc}
            alt="SlopMiles mascot jogging"
            className="h-full w-full scale-105 object-cover"
          />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1.5 font-display text-sm font-bold text-slop-ink sm:text-base">
              <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-slop-accent" />
              {headingLabel}
            </span>

            {activeModel && (
              <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-slop-surface px-2.5 py-0.5 text-[10px] font-bold text-stone-700 shadow-2xs dark:text-stone-200">
                <Sparkles className="h-2.5 w-2.5 shrink-0 text-slop-accent" />
                <span className="truncate">{activeModel}</span>
              </span>
            )}

            <span className="ml-auto rounded-full bg-slop-surface/80 px-2.5 py-0.5 font-mono-num text-[10px] font-bold text-stone-600 dark:text-stone-300">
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
