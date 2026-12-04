import { useEffect, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import type { AppSettings } from '../../shared/types';
import {
  useRotatingLoadingMessage,
  WEEKLY_REVIEW_LOADING_MESSAGES,
} from '../lib/loadingMessages';
import { getThemePalette } from '../lib/themes';

interface WeeklyReviewLoadingBannerProps {
  settings: AppSettings | null;
}

export function WeeklyReviewLoadingBanner({ settings }: WeeklyReviewLoadingBannerProps) {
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

  const palette = getThemePalette(settings?.themeColor);
  const activeModel = settings
    ? settings.aiProvider === 'antigravity_cli'
      ? settings.agyModel
      : settings.geminiModel
    : null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="slop-card mb-5 overflow-hidden rounded-2xl bg-slop-highlight-soft px-4 py-3.5 sm:rounded-3xl sm:px-5 sm:py-4"
    >
      <div className="flex items-center gap-3.5 sm:gap-4">
        <div className="slop-card-sm slop-jog bg-slop-highlight h-11 w-11 shrink-0 overflow-hidden rounded-2xl sm:h-12 sm:w-12">
          <img
            src={palette.mascotSrc}
            alt="SlopMiles winged sneaker mascot jogging"
            className="h-full w-full scale-105 object-cover"
          />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1.5 font-display text-sm font-bold text-[#1E1B18] sm:text-base">
              <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-slop-accent" />
              Building your weekly review
            </span>

            {activeModel && (
              <span className="inline-flex max-w-full items-center gap-1 rounded-full border-[1.5px] border-[#1E1B18] bg-white px-2 py-0.5 text-[10px] font-bold text-[#1E1B18]">
                <Sparkles className="h-2.5 w-2.5 shrink-0 text-slop-accent" />
                <span className="truncate">{activeModel}</span>
              </span>
            )}

            <span className="ml-auto rounded-full border-[1.5px] border-[#1E1B18] bg-slop-canvas px-2 py-0.5 font-mono-num text-[10px] font-bold text-stone-700">
              {elapsedSec}s
            </span>
          </div>

          <p
            key={tick}
            className="slop-msg-in mt-1 break-words text-xs font-semibold text-stone-800 sm:text-sm"
          >
            {message}
          </p>
        </div>
      </div>
    </div>
  );
}
