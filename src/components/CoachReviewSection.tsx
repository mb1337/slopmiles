import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Check, Copy, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { AppSettings, AssessmentRecord, WeeklyReportRecord } from '../../shared/types';
import type { TrainingWeek } from '../../shared/trainingWeeks';
import { formatDateTime, formatShortDate, getReportSpanDays } from '../lib/format';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { MarkdownContent } from './MarkdownContent';

interface CoachReviewSectionProps {
  selectedWeek: TrainingWeek;
  weeks: TrainingWeek[];
  reports: WeeklyReportRecord[];
  assessments: AssessmentRecord[];
  settings: AppSettings;
  isGenerating: boolean;
  onGenerateReview: () => void;
  onDeleteReport: (id: string) => void;
  onOpenAssessment: (assessmentId: string) => void;
  onSelectWeek: (weekId: string) => void;
}

export function CoachReviewSection({
  selectedWeek,
  weeks,
  reports,
  assessments,
  settings,
  isGenerating,
  onGenerateReview,
  onDeleteReport,
  onOpenAssessment,
  onSelectWeek,
}: CoachReviewSectionProps) {
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [copiedReview, setCopiedReview] = useState(false);
  const activeReport = selectedWeek.reviewReport;
  const linkedAssessment = useMemo(() => {
    if (!activeReport?.assessmentId) return null;
    return assessments.find((a) => a.id === activeReport.assessmentId) ?? null;
  }, [activeReport?.assessmentId, assessments]);
  const resolvedMode = useResolvedThemeMode();
  const isDark = resolvedMode === 'dark';
  const theme = getThemePalette(settings.themeColor, resolvedMode);

  useEffect(() => {
    setConfirmingDeleteId(null);
    setCopiedReview(false);
  }, [selectedWeek.id, activeReport?.id]);

  // Build evenly-spaced weekly volume trend (oldest -> newest, keeping zero-run gap weeks)
  const trendData = useMemo(() => {
    const orderedNonFuture = [...weeks]
      .reverse()
      .filter((w) => !w.isFutureWeek || w.stats.totalMovingSeconds > 0);

    // Trim leading empty weeks before first activity/review, but preserve interior zero-run weeks for honest x-axis spacing
    const firstActiveIdx = orderedNonFuture.findIndex(
      (w) => w.stats.totalMovingSeconds > 0 || w.reviewReport !== null
    );
    const spanWeeks = firstActiveIdx >= 0 ? orderedNonFuture.slice(firstActiveIdx) : [];

    if (spanWeeks.length < 2) {
      if (reports.length < 2) return [];
      return [...reports].reverse().map((r) => {
        const spanDays = getReportSpanDays(r.weekStartDate, r.weekEndDate);
        const totalMinutes = Math.round(r.totalMovingSeconds / 60);
        const weeklyMinutes =
          spanDays > 7 ? Math.round(totalMinutes / (spanDays / 7)) : totalMinutes;
        return {
          weekId: null as string | null,
          label: formatShortDate(r.weekEndDate),
          minutes: weeklyMinutes,
        };
      });
    }

    return spanWeeks.map((w) => ({
      weekId: w.id,
      label: formatShortDate(w.startDate),
      minutes: Math.round(w.stats.totalMovingSeconds / 60),
    }));
  }, [weeks, reports]);

  const showEmptyGenerateCta = !activeReport && reports.length === 0;
  if (!activeReport && !showEmptyGenerateCta && trendData.length <= 1) {
    return null;
  }

  const handleCopyReview = async () => {
    if (!activeReport?.analysis.reviewMarkdown) return;
    await navigator.clipboard.writeText(activeReport.analysis.reviewMarkdown);
    setCopiedReview(true);
    window.setTimeout(() => setCopiedReview(false), 2000);
  };

  return (
    <div id="coach-review-section" className="scroll-mt-20 space-y-5 sm:space-y-6">
      {showEmptyGenerateCta && (
        <section className="slop-surface rounded-3xl p-5 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <span className="rounded-full bg-slop-soft-tint px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                Get Started
              </span>
              <h2 className="font-display mt-2 text-lg font-bold text-slop-ink">
                Ready for your initial assessment &amp; first plan
              </h2>
              <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
                Analyze your recent training history in a multi-week assessment and generate your first plan.
              </p>
            </div>
            <button
              type="button"
              onClick={onGenerateReview}
              disabled={isGenerating}
              className="slop-btn bg-slop-accent inline-flex w-full shrink-0 items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-bold text-white shadow-xs disabled:opacity-60 sm:w-auto"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isGenerating ? 'animate-spin' : ''}`} />
              {isGenerating ? 'Generating...' : 'Run Assessment & First Plan'}
            </button>
          </div>
        </section>
      )}

      {activeReport && (
        <section
          key={`${selectedWeek.id}:${activeReport.id}`}
          className="slop-surface slop-msg-in rounded-3xl p-5 sm:p-7"
        >
          {/* Compact Metadata Header */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-slop-soft-tint px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                  Weekly Review
                </span>
                <span className="font-mono-num text-xs font-semibold text-stone-500 dark:text-stone-400">
                  Reviewed {formatShortDate(activeReport.weekStartDate)} –{' '}
                  {formatShortDate(activeReport.weekEndDate)}
                </span>
                <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[10px] font-bold text-stone-600 dark:bg-white/[0.08] dark:text-stone-300">
                  <Sparkles className="h-2.5 w-2.5 shrink-0 text-slop-accent" />
                  <span className="truncate">
                    {activeReport.generatorMode !== 'demo_fallback'
                      ? activeReport.modelUsed
                      : 'Preview'}
                  </span>
                </span>
                {linkedAssessment && (
                  <button
                    type="button"
                    onClick={() => onOpenAssessment(linkedAssessment.id)}
                    className="inline-flex items-center gap-1 rounded-full bg-slop-soft-tint px-2.5 py-0.5 text-[10px] font-bold text-slop-accent transition hover:bg-slop-accent hover:text-white"
                  >
                    <span>
                      {linkedAssessment.triggerType === 'post_race'
                        ? 'Post-Race Assessment'
                        : linkedAssessment.triggerType === 'end_of_cycle'
                          ? 'Cycle Assessment'
                          : 'Assessment'}
                    </span>
                    <ArrowRight className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
              <p className="mt-1.5 text-[11px] font-medium text-stone-400 dark:text-stone-500">
                Generated {formatDateTime(activeReport.createdAt)}
                {activeReport.amendedAt
                  ? ` · Amended ${formatDateTime(activeReport.amendedAt)}`
                  : ''}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {confirmingDeleteId === activeReport.id ? (
                <div className="flex flex-col items-end gap-1.5 rounded-2xl bg-rose-50 px-3 py-2 text-right ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:ring-rose-500/30">
                  <span className="text-[11px] font-semibold text-rose-900 dark:text-rose-200">
                    Also removes the {formatShortDate(activeReport.planStartDate)} –{' '}
                    {formatShortDate(activeReport.planEndDate)} plan.
                  </span>
                  <div className="flex items-center gap-1.5">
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
                        onDeleteReport(activeReport.id);
                      }}
                      className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-2xs hover:bg-rose-700"
                    >
                      Delete both
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void handleCopyReview()}
                    aria-label="Copy review as Markdown"
                    title="Copy review as Markdown"
                    className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-slop-canvas px-3 py-2 text-[11px] font-bold text-stone-600 hover:text-slop-ink dark:text-stone-300"
                  >
                    {copiedReview ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingDeleteId(activeReport.id)}
                    aria-label="Delete review and plan"
                    title="Delete review and associated plan"
                    className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-slop-canvas px-3 py-2 text-[11px] font-bold text-stone-500 hover:bg-rose-50 hover:text-rose-700 dark:text-stone-400 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Delete</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Single Markdown Weekly Review */}
          <div className="mt-4 border-t border-black/[0.06] pt-5 dark:border-white/[0.08]">
            <MarkdownContent
              content={activeReport.analysis.reviewMarkdown}
              variant="article"
              className="text-sm text-stone-700 dark:text-stone-300"
            />
          </div>
        </section>
      )}

      {/* ==================== WEEKLY VOLUME TREND ==================== */}
      {trendData.length > 1 && (
        <section className="slop-surface min-w-0 overflow-hidden rounded-3xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-bold text-slop-ink">Weekly Volume</h2>
              <p className="text-[11px] text-stone-400 dark:text-stone-500">
                Tap a week on the chart to jump there
              </p>
            </div>
            <span className="text-xs font-medium text-stone-400 dark:text-stone-500">
              {trendData.length} weeks
            </span>
          </div>
          <div className="mt-4 h-52 w-full sm:h-56">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={trendData}
                margin={{ top: 8, right: 12, left: -18, bottom: 0 }}
                onClick={(state) => {
                  const idx =
                    typeof state?.activeTooltipIndex === 'number'
                      ? state.activeTooltipIndex
                      : -1;
                  const point = idx >= 0 ? trendData[idx] : null;
                  if (point?.weekId) {
                    onSelectWeek(point.weekId);
                  }
                }}
              >
                <CartesianGrid strokeDasharray="4 4" stroke={theme.canvasDot} vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: isDark ? '#A8A29E' : '#78716C' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: isDark ? '#A8A29E' : '#78716C' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    borderRadius: 16,
                    backgroundColor: theme.surface,
                    color: isDark ? '#F4F1EA' : '#1F1D1A',
                    border: isDark
                      ? '1px solid rgba(255,255,255,0.1)'
                      : '1px solid rgba(31,29,26,0.08)',
                    boxShadow: isDark
                      ? '0 10px 28px -8px rgba(0,0,0,0.65)'
                      : '0 8px 24px -8px rgba(31,29,26,0.16)',
                    fontSize: 12,
                  }}
                  labelStyle={{
                    color: isDark ? '#D6D3D1' : '#57534E',
                    fontWeight: 700,
                    marginBottom: 4,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="minutes"
                  name="Volume (min)"
                  stroke={theme.accent}
                  fill={theme.accentSoft}
                  fillOpacity={isDark ? 0.55 : 0.65}
                  strokeWidth={2.5}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}
    </div>
  );
}
