import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Flag,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AppSettings,
  AssessmentRecord,
  LiveRunsSyncState,
  ScheduledAssessment,
  StravaRun,
} from '../../shared/types';
import { computeCurrentAssessmentPeriod } from '../../shared/assessmentPeriod';
import { mergeRunsById } from '../../shared/trainingWeeks';
import { copyTextToClipboard } from '../lib/browser';
import {
  formatDateTime,
  formatDistance,
  formatElevation,
  formatMinutes,
  formatPace,
  formatShortDate,
} from '../lib/format';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { AssessmentSelector } from './AssessmentSelector';
import { MarkdownContent } from './MarkdownContent';
import { MascotImage } from './MascotImage';

interface AssessmentsViewProps {
  assessments: AssessmentRecord[];
  scheduledAssessment: ScheduledAssessment | null;
  persistedRuns: StravaRun[];
  liveSync: LiveRunsSyncState | null;
  todayIso: string;
  hasReports: boolean;
  settings: AppSettings;
  selectedAssessmentId: string | null;
  isGeneratingReview: boolean;
  onSelectAssessmentId: (id: string | null) => void;
  onRunInitialAssessmentAndPlan: () => void;
  onOpenCoach: () => void;
  onDeleteAssessment: (id: string) => void;
}

export function AssessmentsView({
  assessments,
  scheduledAssessment,
  persistedRuns,
  liveSync,
  todayIso,
  hasReports,
  settings,
  selectedAssessmentId,
  isGeneratingReview,
  onSelectAssessmentId,
  onRunInitialAssessmentAndPlan,
  onOpenCoach,
  onDeleteAssessment,
}: AssessmentsViewProps) {
  const [copiedMarkdown, setCopiedMarkdown] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const units = settings.athlete.units;
  const resolvedMode = useResolvedThemeMode();
  const theme = getThemePalette(settings.themeColor, resolvedMode);
  const isBusy = isGeneratingReview;

  const sourceAssessments = useMemo(
    () => assessments.filter((a) => a.dataSource === settings.dataSource),
    [assessments, settings.dataSource]
  );

  const combinedRuns = useMemo(() => {
    const liveRuns = liveSync && liveSync.source === settings.dataSource ? liveSync.runs : [];
    return mergeRunsById(liveRuns, persistedRuns);
  }, [liveSync, persistedRuns, settings.dataSource]);

  const latestAssessment = sourceAssessments[0] ?? null;

  const currentPeriod = useMemo(() => {
    if (!scheduledAssessment) return null;
    return computeCurrentAssessmentPeriod({
      scheduledAssessment,
      latestAssessment,
      runs: combinedRuns,
      todayIso,
      timezone: settings.schedule.timezone,
      dataSource: settings.dataSource,
    });
  }, [
    scheduledAssessment,
    latestAssessment,
    combinedRuns,
    todayIso,
    settings.schedule.timezone,
    settings.dataSource,
  ]);

  useEffect(() => {
    if (sourceAssessments.length === 0) {
      if (selectedAssessmentId !== null) onSelectAssessmentId(null);
      return;
    }
    if (!selectedAssessmentId || !sourceAssessments.some((a) => a.id === selectedAssessmentId)) {
      onSelectAssessmentId(sourceAssessments[0].id);
    }
  }, [sourceAssessments, selectedAssessmentId, onSelectAssessmentId]);

  const currentIndex = useMemo(() => {
    if (sourceAssessments.length === 0) return -1;
    const idx = selectedAssessmentId
      ? sourceAssessments.findIndex((a) => a.id === selectedAssessmentId)
      : 0;
    return idx >= 0 ? idx : 0;
  }, [sourceAssessments, selectedAssessmentId]);

  const selectedAssessment = currentIndex >= 0 ? sourceAssessments[currentIndex] : null;
  const hasOlder = currentIndex >= 0 && currentIndex < sourceAssessments.length - 1;
  const hasNewer = currentIndex > 0;

  useEffect(() => {
    setCopiedMarkdown('idle');
    setConfirmingDeleteId(null);
  }, [selectedAssessment?.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const stepAssessment = (direction: 'older' | 'newer') => {
    if (direction === 'older' && hasOlder) {
      onSelectAssessmentId(sourceAssessments[currentIndex + 1].id);
    } else if (direction === 'newer' && hasNewer) {
      onSelectAssessmentId(sourceAssessments[currentIndex - 1].id);
    }
  };

  const handleCopyMarkdown = async () => {
    if (!selectedAssessment?.markdown) return;
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    const ok = await copyTextToClipboard(selectedAssessment.markdown);
    setCopiedMarkdown(ok ? 'copied' : 'failed');
    copyTimerRef.current = setTimeout(() => setCopiedMarkdown('idle'), 2000);
  };

  const selectedWeeks = selectedAssessment
    ? Math.max(1, Math.round(selectedAssessment.lookbackDays / 7))
    : 12;
  const latestAssessmentId = sourceAssessments[0]?.id ?? null;

  return (
    <div className="space-y-5 sm:space-y-6">
      <h1 className="sr-only">Assessments</h1>

      {/* ==================== TOP BAR: ASSESSMENT SELECTOR + NEXT ASSESSMENT PROGRESS & STATS ==================== */}
      {(selectedAssessment || (scheduledAssessment && currentPeriod)) && (
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:gap-5">
          {selectedAssessment && (
            <div className="flex shrink-0 flex-col gap-2">
              <AssessmentSelector
                assessments={sourceAssessments}
                selectedAssessment={selectedAssessment}
                latestAssessmentId={latestAssessmentId}
                units={units}
                hasOlderAssessment={hasOlder}
                hasNewerAssessment={hasNewer}
                onStepAssessment={stepAssessment}
                onSelectAssessment={(id) => onSelectAssessmentId(id)}
              />
            </div>
          )}

          {scheduledAssessment && currentPeriod && (
            <section
              aria-label="Next assessment progress and current period stats"
              className="slop-surface min-w-0 flex-1 rounded-3xl px-4 py-3.5 sm:px-5"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-5">
                {/* Days Until Next Assessment Progress */}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2.5 gap-y-0.5">
                    <div className="flex flex-wrap items-baseline gap-1.5">
                      <span className="text-[0.6875rem] font-bold uppercase tracking-wider text-stone-600 dark:text-stone-400">
                        Next assessment
                      </span>
                      <span className="font-mono-num text-xl font-bold text-slop-ink sm:text-2xl">
                        {currentPeriod.daysUntil <= 0 ? (
                          'Due'
                        ) : (
                          <>
                            {currentPeriod.daysUntil}{' '}
                            <span className="text-xs font-semibold text-stone-600 dark:text-stone-400">
                              {currentPeriod.daysUntil === 1 ? 'day' : 'days'}
                            </span>
                          </>
                        )}
                      </span>
                      <time
                        dateTime={scheduledAssessment.scheduledDate}
                        className="text-[0.6875rem] font-medium text-stone-600 dark:text-stone-400"
                      >
                        ({formatShortDate(scheduledAssessment.scheduledDate)})
                      </time>
                    </div>

                    <span className="font-mono-num text-[0.6875rem] font-bold text-slop-accent">
                      {currentPeriod.daysUntil <= 0
                        ? `Next review · ${currentPeriod.totalDays}d`
                        : `${currentPeriod.progressPct}% · ${currentPeriod.elapsedDays}/${currentPeriod.totalDays}d`}
                    </span>
                  </div>

                  <progress
                    className="slop-progress mt-2"
                    value={currentPeriod.progressPct}
                    max={100}
                    aria-label={
                      currentPeriod.daysUntil <= 0
                        ? `Next assessment due on next review (${formatShortDate(scheduledAssessment.scheduledDate)})`
                        : `Next assessment in ${currentPeriod.daysUntil} ${currentPeriod.daysUntil === 1 ? 'day' : 'days'} on ${formatShortDate(scheduledAssessment.scheduledDate)}: ${currentPeriod.elapsedDays} of ${currentPeriod.totalDays} days elapsed (${currentPeriod.progressPct}%)`
                    }
                  />

                  {(scheduledAssessment.raceName || scheduledAssessment.reason) && (
                    <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5 text-[0.6875rem] text-stone-600 dark:text-stone-400">
                      {scheduledAssessment.raceName && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-fuchsia-100 px-2 py-0.5 text-[10px] font-bold text-fuchsia-900 dark:bg-fuchsia-500/20 dark:text-fuchsia-300">
                          <Flag aria-hidden="true" className="h-2.5 w-2.5" />
                          {scheduledAssessment.raceName}
                        </span>
                      )}
                      {scheduledAssessment.reason && (
                        <span className="min-w-0 break-words">{scheduledAssessment.reason}</span>
                      )}
                    </div>
                  )}
                </div>

                {/* 3-Column Current Period Stat Strip */}
                <div className="grid shrink-0 grid-cols-3 gap-3 border-t border-black/[0.06] pt-2.5 text-xs dark:border-white/[0.08] sm:gap-5 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
                  <div className="min-w-0">
                    <div className="text-[0.6875rem] font-medium text-stone-600 dark:text-stone-400">
                      Distance
                    </div>
                    <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-slop-ink sm:text-sm">
                      {formatDistance(currentPeriod.stats.totalDistanceKm, units)}
                    </div>
                    <div className="text-[0.6875rem] text-stone-600 dark:text-stone-400">
                      {currentPeriod.stats.runsCount}{' '}
                      {currentPeriod.stats.runsCount === 1 ? 'run' : 'runs'}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-[0.6875rem] font-medium text-stone-600 dark:text-stone-400">
                      Avg Pace
                    </div>
                    <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-slop-ink sm:text-sm">
                      {formatPace(currentPeriod.stats.avgSpeedMps, units)}
                    </div>
                    <div className="text-[0.6875rem] text-stone-600 dark:text-stone-400">
                      {currentPeriod.stats.totalMovingSeconds > 0
                        ? formatMinutes(Math.round(currentPeriod.stats.totalMovingSeconds / 60))
                        : 'logged'}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-[0.6875rem] font-medium text-stone-600 dark:text-stone-400">
                      Avg HR
                    </div>
                    <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-slop-ink sm:text-sm">
                      {currentPeriod.stats.avgHeartrate
                        ? `${Math.round(currentPeriod.stats.avgHeartrate)} bpm`
                        : '—'}
                    </div>
                    <div className="truncate text-[0.6875rem] text-stone-600 dark:text-stone-400">
                      +{formatElevation(currentPeriod.stats.totalElevationMeters, units)}
                    </div>
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>
      )}

      {/* Selected Assessment Markdown Document */}
      {!selectedAssessment ? (
        <div className="slop-surface mx-auto max-w-xl rounded-3xl p-8 text-center sm:p-12">
          <div
            className="mx-auto mb-5 h-20 w-20 overflow-hidden rounded-3xl shadow-sm sm:h-24 sm:w-24"
            style={{ backgroundColor: theme.highlight }}
          >
            <MascotImage
              src={theme.mascotSrc}
              avifSrc={theme.mascotAvifSrc}
              alt=""
              ariaHidden={true}
            />
          </div>
          <h2 className="font-display text-xl font-bold text-slop-ink sm:text-2xl">
            No assessments yet
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-stone-500 dark:text-stone-400">
            Assessments are multi-week training deep dives. Coach builds your first assessment
            during initial setup and schedules the next one automatically — you can ask Coach in
            Chat anytime to adjust the schedule.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            {!hasReports ? (
              <button
                type="button"
                onClick={onRunInitialAssessmentAndPlan}
                disabled={isBusy}
                className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm font-bold text-white shadow-sm disabled:opacity-60"
              >
                <RefreshCw className={`h-4 w-4 ${isGeneratingReview ? 'animate-spin' : ''}`} />
                {isGeneratingReview ? 'Generating...' : 'Run Initial Assessment & First Plan'}
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenCoach}
                className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm font-bold text-white shadow-sm"
              >
                <span>Talk to Coach</span>
                <ArrowRight aria-hidden="true" className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      ) : (
        <section
          key={selectedAssessment.id}
          className="slop-surface slop-msg-in rounded-3xl p-5 sm:p-7"
        >
          {/* Compact Metadata Header */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono-num text-xs font-bold text-slop-ink">
                  {formatShortDate(selectedAssessment.windowStartDate)} –{' '}
                  {formatShortDate(selectedAssessment.windowEndDate)} ({selectedWeeks}w)
                </span>
                {selectedAssessment.raceName && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-fuchsia-100 px-2.5 py-0.5 text-[10px] font-bold text-fuchsia-900 dark:bg-fuchsia-500/20 dark:text-fuchsia-300">
                    <Flag className="h-2.5 w-2.5" />
                    {selectedAssessment.raceName}
                  </span>
                )}
                <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[10px] font-bold text-stone-600 dark:bg-white/[0.08] dark:text-stone-300">
                  <Sparkles className="h-2.5 w-2.5 shrink-0 text-slop-accent" />
                  <span className="truncate">
                    {selectedAssessment.generatorMode !== 'demo_fallback'
                      ? selectedAssessment.modelUsed
                      : 'Preview'}
                  </span>
                </span>
              </div>

              <p className="font-mono-num mt-1.5 text-[0.6875rem] font-medium text-stone-600 dark:text-stone-400">
                {selectedAssessment.runsCount}{' '}
                {selectedAssessment.runsCount === 1 ? 'run' : 'runs'} ·{' '}
                {formatMinutes(Math.round(selectedAssessment.totalMovingSeconds / 60))} ·{' '}
                {formatDistance(selectedAssessment.totalDistanceKm, units)}
                {selectedAssessment.avgHeartrate
                  ? ` · ${Math.round(selectedAssessment.avgHeartrate)} bpm avg`
                  : ''}{' '}
                · Generated {formatDateTime(selectedAssessment.createdAt)}
              </p>

              {selectedAssessment.triggerReason && (
                <p className="mt-1 text-xs italic text-stone-500 dark:text-stone-400">
                  {selectedAssessment.triggerReason}
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {confirmingDeleteId === selectedAssessment.id ? (
                <div className="flex items-center gap-1.5 rounded-2xl bg-rose-50 px-3 py-1.5 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:ring-rose-500/30">
                  <span className="text-[11px] font-semibold text-rose-900 dark:text-rose-200">
                    Delete?
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmingDeleteId(null)}
                    className="rounded-lg bg-slop-surface px-2.5 py-1 text-[11px] font-bold text-stone-600 shadow-2xs hover:text-slop-ink dark:text-stone-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmingDeleteId(null);
                      onDeleteAssessment(selectedAssessment.id);
                    }}
                    className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-2xs hover:bg-rose-700"
                  >
                    Delete
                  </button>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void handleCopyMarkdown()}
                    aria-label="Copy assessment as Markdown"
                    title="Copy assessment as Markdown"
                    className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-slop-canvas px-3 py-2 text-[0.6875rem] font-bold text-stone-700 hover:text-slop-ink dark:text-stone-300"
                  >
                    {copiedMarkdown === 'copied' ? (
                      <>
                        <Check aria-hidden="true" className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>Copied</span>
                      </>
                    ) : copiedMarkdown === 'failed' ? (
                      <span>Copy failed</span>
                    ) : (
                      <>
                        <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                  <span role="status" aria-live="polite" className="sr-only">
                    {copiedMarkdown === 'copied'
                      ? 'Assessment copied to clipboard'
                      : copiedMarkdown === 'failed'
                        ? 'Copy failed'
                        : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmingDeleteId(selectedAssessment.id)}
                    aria-label="Delete assessment"
                    title="Delete assessment"
                    className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-slop-canvas px-3 py-2 text-[0.6875rem] font-bold text-stone-600 hover:bg-rose-50 hover:text-rose-700 dark:text-stone-300 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>Delete</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Pure Markdown Assessment Body */}
          <div className="mt-4 border-t border-black/[0.06] pt-5 dark:border-white/[0.08]">
            <MarkdownContent
              content={selectedAssessment.markdown}
              variant="article"
              className="text-sm text-stone-700 dark:text-stone-300"
            />
          </div>
        </section>
      )}
    </div>
  );
}
