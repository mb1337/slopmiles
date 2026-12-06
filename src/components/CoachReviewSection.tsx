import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { AppSettings, WeeklyReportRecord } from '../../shared/types';
import { getPlanTargetMinutes, type TrainingWeek } from '../../shared/trainingWeeks';
import {
  formatDateTime,
  formatDistance,
  formatElevation,
  formatMinutes,
  formatShortDate,
  getReportSpanDays,
  LOAD_STATUS_META,
} from '../lib/format';
import { getThemePalette } from '../lib/themes';

interface CoachReviewSectionProps {
  selectedWeek: TrainingWeek;
  weeks: TrainingWeek[];
  reports: WeeklyReportRecord[];
  settings: AppSettings;
  isGenerating: boolean;
  onGenerateReview: () => void;
  onDeleteReport: (id: string) => void;
  onSelectWeek: (weekId: string) => void;
}

function ReadinessRing({
  score,
  accentColor,
}: {
  score: number;
  accentColor: string;
}) {
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, score));
  const offset = circumference - (clamped / 100) * circumference;
  const strokeColor =
    clamped >= 80
      ? '#10b981'
      : clamped >= 65
        ? accentColor
        : clamped >= 45
          ? '#f59e0b'
          : '#f43f5e';

  return (
    <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
      <svg className="h-16 w-16 -rotate-90" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r={radius} fill="none" stroke="#F1ECE2" strokeWidth="6" />
        <circle
          cx="32"
          cy="32"
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className="transition-all duration-700"
        />
      </svg>
      <span className="font-mono-num absolute text-lg font-bold text-[#1F1D1A]">{clamped}</span>
    </div>
  );
}

export function CoachReviewSection({
  selectedWeek,
  weeks,
  reports,
  settings,
  isGenerating,
  onGenerateReview,
  onDeleteReport,
  onSelectWeek,
}: CoachReviewSectionProps) {
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const activeReport = selectedWeek.reviewReport;
  const activeRelationship = selectedWeek.reviewRelationship;
  const units = settings.athlete.units;
  const theme = getThemePalette(settings.themeColor);

  useEffect(() => {
    setConfirmingDeleteId(null);
  }, [selectedWeek.id, activeReport?.id]);

  // Build evenly-spaced weekly volume + readiness trend (oldest -> newest, keeping zero-run gap weeks)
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
          readiness: r.analysis.readinessScore,
        };
      });
    }

    return spanWeeks.map((w) => ({
      weekId: w.id,
      label: formatShortDate(w.startDate),
      minutes: Math.round(w.stats.totalMovingSeconds / 60),
      readiness: w.reviewReport?.analysis.readinessScore ?? undefined,
    }));
  }, [weeks, reports]);

  const hasReadinessTrend = useMemo(
    () => trendData.some((d) => typeof d.readiness === 'number'),
    [trendData]
  );

  const showEmptyGenerateCta = !activeReport && reports.length === 0;
  if (!activeReport && !showEmptyGenerateCta && trendData.length <= 1) {
    return null;
  }

  const relationshipBadge =
    activeRelationship === 'baseline_overlap' ? 'Baseline Review' : "Coach's Review";

  const selectedLoadMeta = activeReport
    ? (LOAD_STATUS_META[activeReport.analysis.loadStatus] ?? LOAD_STATUS_META.optimal)
    : LOAD_STATUS_META.optimal;
  const selectedSpanDays = activeReport
    ? getReportSpanDays(activeReport.weekStartDate, activeReport.weekEndDate)
    : 7;
  const selectedTotalMin = activeReport
    ? Math.round(activeReport.totalMovingSeconds / 60)
    : 0;
  const selectedWeeklyAvgMin =
    activeReport && selectedSpanDays > 7
      ? Math.round(selectedTotalMin / (selectedSpanDays / 7))
      : null;
  const selectedTargetMin = activeReport ? getPlanTargetMinutes(activeReport) : 0;
  const selectedCorrectedCount = activeReport
    ? activeReport.runsSnapshot.filter((r) => Boolean(r.correction)).length
    : 0;

  return (
    <div id="coach-review-section" className="scroll-mt-20 space-y-5 sm:space-y-6">
      {showEmptyGenerateCta && (
        <section className="slop-surface rounded-3xl p-5 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <span className="rounded-full bg-slop-soft-tint px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                Coach&apos;s Review
              </span>
              <h2 className="font-display mt-2 text-lg font-bold text-[#1F1D1A]">
                Ready for your first coaching review
              </h2>
              <p className="mt-1 text-xs text-stone-500">
                Run a weekly review to analyze your recent runs and generate your next 7-day plan.
              </p>
            </div>
            <button
              type="button"
              onClick={onGenerateReview}
              disabled={isGenerating}
              className="slop-btn bg-slop-accent inline-flex w-full shrink-0 items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-bold text-white shadow-xs disabled:opacity-60 sm:w-auto"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isGenerating ? 'animate-spin' : ''}`} />
              {isGenerating ? 'Generating...' : 'Run Weekly Review'}
            </button>
          </div>
        </section>
      )}

      {activeReport && (
        <section
          key={`${selectedWeek.id}:${activeReport.id}`}
          className="slop-surface slop-msg-in rounded-3xl p-5 sm:p-7"
        >
          {/* Header + Readiness */}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-slop-soft-tint px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                  {relationshipBadge}
                </span>
                <span className="font-mono-num text-xs font-semibold text-stone-500">
                  Reviewed {formatShortDate(activeReport.weekStartDate)} –{' '}
                  {formatShortDate(activeReport.weekEndDate)}
                </span>
                <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[10px] font-bold text-stone-600">
                  <Sparkles className="h-2.5 w-2.5 shrink-0 text-slop-accent" />
                  <span className="truncate">
                    {activeReport.generatorMode !== 'demo_fallback'
                      ? activeReport.modelUsed
                      : 'Preview'}
                  </span>
                </span>
              </div>

              <h2 className="font-display mt-3 break-words text-xl font-bold leading-snug text-[#1F1D1A] sm:text-2xl">
                {activeReport.analysis.headline}
              </h2>

              <p className="mt-2.5 text-sm leading-relaxed text-stone-700">
                {activeReport.analysis.executiveSummary}
              </p>

              <p className="mt-2 text-[11px] font-medium text-stone-400">
                Generated {formatDateTime(activeReport.createdAt)}
                {activeReport.amendedAt
                  ? ` · Amended ${formatDateTime(activeReport.amendedAt)}`
                  : ''}
              </p>
            </div>

            <div className="flex shrink-0 items-center justify-between gap-3 sm:flex-col sm:items-end">
              <div className="flex items-center gap-3 rounded-2xl bg-slop-canvas/75 px-4 py-3 sm:flex-col sm:gap-0">
                <ReadinessRing
                  score={activeReport.analysis.readinessScore}
                  accentColor={theme.accent}
                />
                <div className="flex flex-col items-start sm:mt-1.5 sm:items-center">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${selectedLoadMeta.bg} ${selectedLoadMeta.color}`}
                  >
                    {selectedLoadMeta.label}
                  </span>
                  <span className="mt-0.5 text-[10px] font-medium text-stone-400">Readiness</span>
                </div>
              </div>

              {confirmingDeleteId === activeReport.id ? (
                <div className="flex flex-col items-end gap-1.5 rounded-2xl bg-rose-50 px-3 py-2 text-right ring-1 ring-rose-200/80">
                  <span className="text-[11px] font-semibold text-rose-900">
                    Also removes the {formatShortDate(activeReport.planStartDate)} –{' '}
                    {formatShortDate(activeReport.planEndDate)} plan.
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setConfirmingDeleteId(null)}
                      className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-bold text-stone-600 shadow-2xs hover:text-[#1F1D1A]"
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
                <button
                  type="button"
                  onClick={() => setConfirmingDeleteId(activeReport.id)}
                  aria-label="Delete review and plan"
                  title="Delete review and associated plan"
                  className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-slop-canvas px-3 py-2 text-[11px] font-bold text-stone-500 hover:bg-rose-50 hover:text-rose-700"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete</span>
                </button>
              )}
            </div>
          </div>

          {/* Reviewed Week Snapshot Metrics */}
          <div className="mt-5 grid grid-cols-2 gap-2.5 rounded-2xl bg-slop-canvas/75 p-3.5 text-xs sm:grid-cols-4">
            <div className="min-w-0">
              <div className="text-[11px] text-stone-400">Reviewed Volume</div>
              <div className="font-mono-num mt-0.5 font-bold text-[#1F1D1A]">
                {selectedTotalMin} min{' '}
                <span className="font-normal text-stone-500">
                  ({formatMinutes(selectedTotalMin)})
                </span>
              </div>
              {selectedWeeklyAvgMin !== null && (
                <div className="text-[10px] text-stone-500">~{selectedWeeklyAvgMin}m/wk avg</div>
              )}
            </div>
            <div className="min-w-0">
              <div className="text-[11px] text-stone-400">Distance &amp; Runs</div>
              <div className="font-mono-num mt-0.5 font-bold text-[#1F1D1A]">
                {formatDistance(activeReport.totalDistanceKm, units)}
              </div>
              <div className="text-[10px] text-stone-500">
                {activeReport.runsCount} {activeReport.runsCount === 1 ? 'run' : 'runs'}
                {selectedCorrectedCount > 0 ? ` · ${selectedCorrectedCount} corrected` : ''}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[11px] text-stone-400">Avg HR &amp; Elevation</div>
              <div className="font-mono-num mt-0.5 font-bold text-[#1F1D1A]">
                {activeReport.avgHeartrate
                  ? `${Math.round(activeReport.avgHeartrate)} bpm`
                  : '—'}
              </div>
              <div className="text-[10px] text-stone-500">
                +{formatElevation(activeReport.totalElevationMeters, units)}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[11px] text-stone-400">Plan Target</div>
              <div className="font-mono-num mt-0.5 font-bold text-slop-accent">
                {selectedTargetMin} min{' '}
                <span className="font-normal text-stone-500">
                  ({formatMinutes(selectedTargetMin)})
                </span>
              </div>
              <div className="text-[10px] text-stone-500">
                {formatShortDate(activeReport.planStartDate)} –{' '}
                {formatShortDate(activeReport.planEndDate)}
              </div>
            </div>
          </div>

          {/* Volume & Intensity Breakdown */}
          <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-2xl bg-slop-canvas p-4">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                Volume Assessment
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-stone-700 sm:text-sm">
                {activeReport.analysis.weeklyVolumeAssessment}
              </p>
            </div>
            <div className="rounded-2xl bg-slop-canvas p-4">
              <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                Intensity Distribution
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-stone-700 sm:text-sm">
                {activeReport.analysis.intensityDistribution}
              </p>
            </div>
          </div>

          {/* Highlights, Watchouts & Recovery */}
          <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-3">
            <div className="rounded-2xl bg-emerald-50/90 p-4 text-xs text-emerald-950 sm:text-sm">
              <div className="font-display text-sm font-bold text-emerald-950">Highlights</div>
              <ul className="mt-2 space-y-2 text-xs leading-relaxed text-stone-700">
                {activeReport.analysis.highlights.map((item, idx) => (
                  <li key={idx} className="flex gap-2">
                    <span className="shrink-0 font-bold text-emerald-600">✓</span>
                    <span className="min-w-0 break-words">{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-2xl bg-amber-50/90 p-4 text-xs text-amber-950 sm:text-sm">
              <div className="font-display text-sm font-bold text-amber-950">Watchouts</div>
              <ul className="mt-2 space-y-2 text-xs leading-relaxed text-stone-700">
                {activeReport.analysis.watchouts.map((item, idx) => (
                  <li key={idx} className="flex gap-2">
                    <span className="shrink-0 font-bold text-amber-600">!</span>
                    <span className="min-w-0 break-words">{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-2xl bg-violet-50/85 p-4 text-xs text-violet-950 sm:text-sm">
              <div className="font-display text-sm font-bold text-violet-950">
                Recovery &amp; Fueling
              </div>
              <ul className="mt-2 space-y-2 text-xs leading-relaxed text-stone-700">
                {activeReport.analysis.recoveryRecommendations.map((item, idx) => (
                  <li key={idx} className="flex gap-2">
                    <span className="shrink-0 font-bold text-violet-600">•</span>
                    <span className="min-w-0 break-words">{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Focus & Signoff Footer */}
          <div className="mt-5 rounded-2xl bg-slop-soft-tint/70 px-4 py-3.5 text-xs sm:text-sm">
            <div className="text-stone-800">
              <strong className="text-[#1F1D1A]">Next Week Focus: </strong>
              {activeReport.analysis.nextWeekFocus}
            </div>
            {activeReport.analysis.coachSignoff && (
              <p className="mt-1 italic text-stone-600">“{activeReport.analysis.coachSignoff}”</p>
            )}
          </div>
        </section>
      )}

      {/* ==================== VOLUME & READINESS TREND ==================== */}
      {trendData.length > 1 && (
        <section className="slop-surface min-w-0 overflow-hidden rounded-3xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-bold text-[#1F1D1A]">
                Volume &amp; Readiness
              </h2>
              <p className="text-[11px] text-stone-400">
                Tap a week on the chart to jump there
              </p>
            </div>
            <span className="text-xs font-medium text-stone-400">
              {trendData.length} weeks
            </span>
          </div>
          <div className="mt-4 h-52 w-full sm:h-56">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={trendData}
                margin={{ top: 8, right: hasReadinessTrend ? 4 : 12, left: -18, bottom: 0 }}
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
                  tick={{ fontSize: 11, fill: '#78716C' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="volume"
                  tick={{ fontSize: 11, fill: '#78716C' }}
                  axisLine={false}
                  tickLine={false}
                />
                {hasReadinessTrend && (
                  <YAxis
                    yAxisId="readiness"
                    orientation="right"
                    domain={[0, 100]}
                    ticks={[0, 50, 100]}
                    width={32}
                    tick={{ fontSize: 10, fill: '#10b981' }}
                    axisLine={false}
                    tickLine={false}
                  />
                )}
                <Tooltip
                  contentStyle={{
                    borderRadius: 16,
                    border: '1px solid rgba(31,29,26,0.08)',
                    boxShadow: '0 8px 24px -8px rgba(31,29,26,0.16)',
                    fontSize: 12,
                  }}
                />
                <Area
                  yAxisId="volume"
                  type="monotone"
                  dataKey="minutes"
                  name="Volume (min)"
                  stroke={theme.accent}
                  fill={theme.accentSoft}
                  fillOpacity={0.65}
                  strokeWidth={2.5}
                />
                {hasReadinessTrend && (
                  <Area
                    yAxisId="readiness"
                    type="monotone"
                    dataKey="readiness"
                    name="Readiness"
                    stroke="#10b981"
                    fill="#D1FAE5"
                    fillOpacity={0.25}
                    strokeWidth={2}
                    connectNulls
                  />
                )}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}
    </div>
  );
}
