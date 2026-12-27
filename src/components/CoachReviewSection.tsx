import { useMemo } from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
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
import {
  formatDateTime,
  formatDateWithYear,
  formatShortDate,
  getReportSpanDays,
} from '../lib/format';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { MarkdownContent } from './MarkdownContent';
import { MarkReadWhenSeen } from './MarkReadWhenSeen';
import { CoachFollowUpQuestions } from './CoachFollowUpQuestions';

interface CoachReviewSectionProps {
  selectedWeek: TrainingWeek;
  weeks: TrainingWeek[];
  reports: WeeklyReportRecord[];
  assessments: AssessmentRecord[];
  settings: AppSettings;
  isOffline?: boolean;
  isCoachBusy?: boolean;
  onAnswerFollowUps?: (
    reportId: string,
    answers: Array<{ questionId: string; answer: string }>
  ) => Promise<boolean>;
  onOpenAssessment: (assessmentId: string) => void;
  unreadReportIds: string[];
  onReviewRead: (reportId: string) => void;
  onSelectWeek: (weekId: string) => void;
}

export function CoachReviewSection({
  selectedWeek,
  weeks,
  reports,
  assessments,
  settings,
  isOffline = false,
  isCoachBusy = false,
  onAnswerFollowUps,
  onOpenAssessment,
  unreadReportIds,
  onReviewRead,
  onSelectWeek,
}: CoachReviewSectionProps) {
  const activeReport = selectedWeek.reviewReport;
  const linkedAssessment = useMemo(() => {
    if (!activeReport?.assessmentId) return null;
    return assessments.find((a) => a.id === activeReport.assessmentId) ?? null;
  }, [activeReport?.assessmentId, assessments]);
  const resolvedMode = useResolvedThemeMode();
  const isDark = resolvedMode === 'dark';
  const theme = getThemePalette(settings.themeColor, resolvedMode);

  // Build evenly-spaced weekly volume trend (oldest -> newest, keeping zero-run gap weeks)
  const trendData = useMemo(() => {
    const orderedNonFuture = weeks
      .toReversed()
      .filter((w) => !w.isFutureWeek || w.stats.totalMovingSeconds > 0);

    // Trim leading empty weeks before first activity/review, but preserve interior zero-run weeks for honest x-axis spacing
    const firstActiveIdx = orderedNonFuture.findIndex(
      (w) => w.stats.totalMovingSeconds > 0 || w.reviewReport !== null
    );
    const spanWeeks = firstActiveIdx >= 0 ? orderedNonFuture.slice(firstActiveIdx) : [];

    if (spanWeeks.length < 2) {
      if (reports.length < 2) return [];
      return reports.toReversed().map((r) => {
        const spanDays = getReportSpanDays(r.weekStartDate, r.weekEndDate);
        const totalMinutes = Math.round(r.totalMovingSeconds / 60);
        const weeklyMinutes =
          spanDays > 7 ? Math.round(totalMinutes / (spanDays / 7)) : totalMinutes;
        return {
          weekId: null as string | null,
          label: formatShortDate(r.weekEndDate),
          fullLabel: formatDateWithYear(r.weekEndDate),
          minutes: weeklyMinutes,
        };
      });
    }

    return spanWeeks.map((w) => ({
      weekId: w.id,
      label: formatShortDate(w.startDate),
      fullLabel: formatDateWithYear(w.startDate),
      minutes: Math.round(w.stats.totalMovingSeconds / 60),
    }));
  }, [weeks, reports]);

  if (!activeReport && trendData.length <= 1) {
    return null;
  }

  return (
    <div id="coach-review-section" className="scroll-mt-20 space-y-8">
      {activeReport && (
        <MarkReadWhenSeen
          key={`${selectedWeek.id}:${activeReport.id}`}
          isUnread={unreadReportIds.includes(activeReport.id)}
          onRead={() => onReviewRead(activeReport.id)}
          className="slop-msg-in border-t border-black/[0.08] pt-7 dark:border-white/[0.08]"
        >
          {/* Compact Metadata Header */}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                Weekly Review
              </span>
              <span className="font-mono-num text-xs font-semibold text-stone-600 dark:text-stone-400">
                {formatShortDate(activeReport.weekStartDate)} –{' '}
                {formatShortDate(activeReport.weekEndDate)}
              </span>
              <span className="inline-flex max-w-full items-center gap-1 text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                <Sparkles className="h-3 w-3 shrink-0 text-slop-accent" />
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
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-slop-accent hover:underline"
                >
                  <span>Assessment</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
              )}
            </div>
            <p className="mt-1 text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">
              Generated {formatDateTime(activeReport.createdAt)}
              {activeReport.amendedAt
                ? ` · Amended ${formatDateTime(activeReport.amendedAt)}`
                : ''}
            </p>
          </div>

          {/* The review directly on open canvas, beside its questions when wide, as on iPad */}
          <div className="@container mt-5">
            <div className="@4xl:flex @4xl:items-start @4xl:gap-10">
              <MarkdownContent
                content={activeReport.analysis.reviewMarkdown}
                variant="article"
                className="min-w-0 flex-1 text-sm text-stone-700 dark:text-stone-300"
              />
              <CoachFollowUpQuestions
                reportId={activeReport.id}
                questions={activeReport.analysis.followUpQuestions ?? []}
                isOffline={isOffline}
                isCoachBusy={isCoachBusy}
                onSubmit={onAnswerFollowUps}
                className="mt-6 @4xl:mt-0 @4xl:w-[22rem] @4xl:shrink-0"
              />
            </div>
          </div>
        </MarkReadWhenSeen>
      )}

      {/* ==================== WEEKLY VOLUME TREND ==================== */}
      {trendData.length > 1 && (
        <section className="min-w-0 overflow-hidden border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-bold text-slop-ink">Weekly Volume</h2>
              <p className="text-[0.6875rem] text-stone-500 dark:text-stone-400">
                Select a week on the chart or table below to jump there
              </p>
            </div>
            <span className="font-mono-num text-xs font-medium text-stone-500 dark:text-stone-400">
              {trendData.length} weeks
            </span>
          </div>
          <figure className="mt-4">
            <div className="h-52 w-full sm:h-56" aria-hidden="true">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={trendData}
                  margin={{ top: 8, right: 12, left: -8, bottom: 0 }}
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
                    tick={{ fontSize: 11, fill: isDark ? '#A8A29E' : '#57534E' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: isDark ? '#A8A29E' : '#57534E' }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v: number) => `${v}m`}
                  />
                  <Tooltip
                    labelFormatter={(label, payload) => payload[0]?.payload.fullLabel ?? label}
                    contentStyle={{
                      borderRadius: 12,
                      backgroundColor: theme.surface,
                      color: isDark ? '#F4F1EA' : '#1F1D1A',
                      border: isDark
                        ? '1px solid rgba(255,255,255,0.1)'
                        : '1px solid rgba(31,29,26,0.1)',
                      boxShadow: isDark
                        ? '0 10px 28px -8px rgba(0,0,0,0.65)'
                        : '0 8px 24px -8px rgba(31,29,26,0.14)',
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
                    fillOpacity={isDark ? 0.5 : 0.55}
                    strokeWidth={2.25}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <figcaption className="mt-3">
              <details className="border-t border-black/[0.06] pt-2.5 text-xs dark:border-white/[0.08]">
                <summary className="cursor-pointer font-semibold text-stone-600 hover:text-slop-ink dark:text-stone-400 dark:hover:text-stone-200">
                  View weekly volume data table ({trendData.length} weeks)
                </summary>
                <div
                  tabIndex={0}
                  role="region"
                  aria-label="Weekly volume data"
                  className="mt-2.5 overflow-x-auto"
                >
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-black/[0.08] dark:border-white/[0.1]">
                        <th scope="col" className="py-1.5 pr-4 font-bold text-slop-ink">
                          Week
                        </th>
                        <th scope="col" className="py-1.5 pr-4 font-bold text-slop-ink">
                          Volume (min)
                        </th>
                        <th scope="col" className="py-1.5 font-bold text-slop-ink">
                          Action
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {trendData.map((point, idx) => (
                        <tr
                          key={point.weekId ?? `${point.fullLabel}-${idx}`}
                          className="border-b border-black/[0.05] last:border-b-0 dark:border-white/[0.06]"
                        >
                          <td className="py-1.5 pr-4 font-medium text-slop-ink">{point.fullLabel}</td>
                          <td className="font-mono-num py-1.5 pr-4 text-stone-700 dark:text-stone-300">
                            {point.minutes} min
                          </td>
                          <td className="py-1.5">
                            {point.weekId ? (
                              <button
                                type="button"
                                onClick={() => onSelectWeek(point.weekId!)}
                                className="font-bold text-slop-accent hover:underline pointer-coarse:py-3"
                              >
                                Jump to {point.fullLabel}
                              </button>
                            ) : (
                              <span className="text-stone-500 dark:text-stone-400">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </figcaption>
          </figure>
        </section>
      )}
    </div>
  );
}
