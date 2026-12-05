import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Sparkles, Trash2 } from 'lucide-react';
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

interface HistoryViewProps {
  reports: WeeklyReportRecord[];
  settings: AppSettings;
  onDeleteReport: (id: string) => void;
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

function getPlanTargetMinutes(report: WeeklyReportRecord): number {
  if (
    typeof report.analysis.nextWeekTargetMinutes === 'number' &&
    report.analysis.nextWeekTargetMinutes > 0
  ) {
    return report.analysis.nextWeekTargetMinutes;
  }
  return report.analysis.plan
    .filter((w) => !['rest', 'cross', 'strength'].includes(w.workoutType))
    .reduce((acc, w) => acc + (w.targetDurationMinutes || 0), 0);
}

export function HistoryView({ reports, settings, onDeleteReport }: HistoryViewProps) {
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(reports[0]?.id ?? null);

  useEffect(() => {
    if (reports.length === 0) {
      setSelectedReviewId(null);
      return;
    }
    setSelectedReviewId((prev) => {
      if (prev && reports.some((r) => r.id === prev)) return prev;
      return reports[0].id;
    });
  }, [reports]);

  const currentIndex = useMemo(() => {
    if (reports.length === 0) return -1;
    const idx = selectedReviewId ? reports.findIndex((r) => r.id === selectedReviewId) : 0;
    return idx >= 0 ? idx : 0;
  }, [reports, selectedReviewId]);

  const selectedReport = currentIndex >= 0 ? reports[currentIndex] : null;
  const hasOlder = currentIndex >= 0 && currentIndex < reports.length - 1;
  const hasNewer = currentIndex > 0;

  const duplicateRangeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of reports) {
      const key = `${r.weekStartDate}:${r.weekEndDate}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [reports]);

  const units = settings.athlete.units;
  const theme = getThemePalette(settings.themeColor);

  const trendData = useMemo(
    () =>
      [...reports].reverse().map((r) => {
        const spanDays = getReportSpanDays(r.weekStartDate, r.weekEndDate);
        const totalMinutes = Math.round(r.totalMovingSeconds / 60);
        const weeklyMinutes =
          spanDays > 7 ? Math.round(totalMinutes / (spanDays / 7)) : totalMinutes;
        return {
          label: formatShortDate(r.weekEndDate),
          minutes: weeklyMinutes,
          readiness: r.analysis.readinessScore,
        };
      }),
    [reports]
  );

  const stepOlder = () => {
    if (!hasOlder) return;
    setSelectedReviewId(reports[currentIndex + 1].id);
  };

  const stepNewer = () => {
    if (!hasNewer) return;
    setSelectedReviewId(reports[currentIndex - 1].id);
  };

  const selectedLoadMeta = selectedReport
    ? (LOAD_STATUS_META[selectedReport.analysis.loadStatus] ?? LOAD_STATUS_META.optimal)
    : LOAD_STATUS_META.optimal;
  const selectedSpanDays = selectedReport
    ? getReportSpanDays(selectedReport.weekStartDate, selectedReport.weekEndDate)
    : 7;
  const selectedTotalMin = selectedReport
    ? Math.round(selectedReport.totalMovingSeconds / 60)
    : 0;
  const selectedWeeklyAvgMin =
    selectedReport && selectedSpanDays > 7
      ? Math.round(selectedTotalMin / (selectedSpanDays / 7))
      : null;
  const selectedTargetMin = selectedReport ? getPlanTargetMinutes(selectedReport) : 0;
  const selectedCorrectedCount = selectedReport
    ? selectedReport.runsSnapshot.filter((r) => Boolean(r.correction)).length
    : 0;

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Page Header + Date / Arrow Navigator */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#1F1D1A] sm:text-3xl">Reviews</h1>
          {selectedReport && (
            <p className="mt-0.5 text-xs font-medium text-stone-500">
              {currentIndex === 0 ? 'Latest review' : `Review ${reports.length - currentIndex} of ${reports.length}`}{' '}
              · {formatDateTime(selectedReport.createdAt)}
              {selectedReport.amendedAt
                ? ` · Amended ${formatDateTime(selectedReport.amendedAt)}`
                : ''}
            </p>
          )}
        </div>

        {selectedReport && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="slop-surface inline-flex items-center gap-1 rounded-2xl p-1">
              <button
                type="button"
                onClick={stepOlder}
                disabled={!hasOlder}
                aria-label="Older review"
                title="Older review"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-stone-600 transition hover:bg-slop-canvas hover:text-[#1F1D1A] disabled:opacity-35"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>

              <select
                aria-label="Select review by date"
                value={selectedReport.id}
                onChange={(e) => setSelectedReviewId(e.target.value)}
                className="!min-h-0 h-8 max-w-[220px] truncate rounded-xl bg-slop-canvas/75 py-0 pl-3 pr-8 text-xs font-bold text-[#1F1D1A] transition hover:bg-slop-canvas focus:outline-none sm:max-w-[280px]"
              >
                {reports.map((rep, idx) => {
                  const rangeKey = `${rep.weekStartDate}:${rep.weekEndDate}`;
                  const rangeLabel = `${formatShortDate(rep.weekStartDate)} – ${formatShortDate(rep.weekEndDate)}`;
                  const hasDup = (duplicateRangeCounts.get(rangeKey) ?? 0) > 1;
                  const suffix = hasDup
                    ? ` (${formatDateTime(rep.createdAt)})`
                    : idx === 0
                      ? ' · Latest'
                      : '';
                  return (
                    <option key={rep.id} value={rep.id}>
                      {rangeLabel}
                      {suffix}
                    </option>
                  );
                })}
              </select>

              <button
                type="button"
                onClick={stepNewer}
                disabled={!hasNewer}
                aria-label="Newer review"
                title="Newer review"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-stone-600 transition hover:bg-slop-canvas hover:text-[#1F1D1A] disabled:opacity-35"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => onDeleteReport(selectedReport.id)}
              aria-label="Delete review"
              title="Delete review"
              className="slop-btn flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white text-stone-500 shadow-2xs hover:bg-rose-50 hover:text-rose-700"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {/* ==================== COACH'S REVIEW (SELECTED REPORT) ==================== */}
      {!selectedReport ? (
        <div className="slop-surface rounded-3xl p-8 text-center text-sm text-stone-500">
          No weekly reviews saved yet.
        </div>
      ) : (
        <section
          key={selectedReport.id}
          className="slop-surface slop-msg-in rounded-3xl p-5 sm:p-7"
        >
          {/* Header + Readiness */}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-slop-soft-tint px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                  Coach&apos;s Review
                </span>
                <span className="font-mono-num text-xs font-semibold text-stone-500">
                  {formatShortDate(selectedReport.weekStartDate)} –{' '}
                  {formatShortDate(selectedReport.weekEndDate)}
                </span>
                <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[10px] font-bold text-stone-600">
                  <Sparkles className="h-2.5 w-2.5 shrink-0 text-slop-accent" />
                  <span className="truncate">
                    {selectedReport.generatorMode !== 'demo_fallback'
                      ? selectedReport.modelUsed
                      : 'Preview'}
                  </span>
                </span>
              </div>

              <h2 className="font-display mt-3 break-words text-xl font-bold leading-snug text-[#1F1D1A] sm:text-2xl">
                {selectedReport.analysis.headline}
              </h2>

              <p className="mt-2.5 text-sm leading-relaxed text-stone-700">
                {selectedReport.analysis.executiveSummary}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-3 rounded-2xl bg-slop-canvas/75 px-4 py-3 sm:flex-col sm:gap-0">
              <ReadinessRing
                score={selectedReport.analysis.readinessScore}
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
                {formatDistance(selectedReport.totalDistanceKm, units)}
              </div>
              <div className="text-[10px] text-stone-500">
                {selectedReport.runsCount} {selectedReport.runsCount === 1 ? 'run' : 'runs'}
                {selectedCorrectedCount > 0 ? ` · ${selectedCorrectedCount} corrected` : ''}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[11px] text-stone-400">Avg HR &amp; Elevation</div>
              <div className="font-mono-num mt-0.5 font-bold text-[#1F1D1A]">
                {selectedReport.avgHeartrate
                  ? `${Math.round(selectedReport.avgHeartrate)} bpm`
                  : '—'}
              </div>
              <div className="text-[10px] text-stone-500">
                +{formatElevation(selectedReport.totalElevationMeters, units)}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[11px] text-stone-400">Next Week Target</div>
              <div className="font-mono-num mt-0.5 font-bold text-slop-accent">
                {selectedTargetMin} min{' '}
                <span className="font-normal text-stone-500">
                  ({formatMinutes(selectedTargetMin)})
                </span>
              </div>
              <div className="text-[10px] text-stone-500">
                {formatShortDate(selectedReport.planStartDate)} –{' '}
                {formatShortDate(selectedReport.planEndDate)}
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
                {selectedReport.analysis.weeklyVolumeAssessment}
              </p>
            </div>
            <div className="rounded-2xl bg-slop-canvas p-4">
              <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                Intensity Distribution
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-stone-700 sm:text-sm">
                {selectedReport.analysis.intensityDistribution}
              </p>
            </div>
          </div>

          {/* Highlights, Watchouts & Recovery — all visible together */}
          <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-3">
            <div className="rounded-2xl bg-emerald-50/90 p-4 text-xs text-emerald-950 sm:text-sm">
              <div className="font-display text-sm font-bold text-emerald-950">Highlights</div>
              <ul className="mt-2 space-y-2 text-xs leading-relaxed text-stone-700">
                {selectedReport.analysis.highlights.map((item, idx) => (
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
                {selectedReport.analysis.watchouts.map((item, idx) => (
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
                {selectedReport.analysis.recoveryRecommendations.map((item, idx) => (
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
              {selectedReport.analysis.nextWeekFocus}
            </div>
            {selectedReport.analysis.coachSignoff && (
              <p className="mt-1 italic text-stone-600">“{selectedReport.analysis.coachSignoff}”</p>
            )}
          </div>
        </section>
      )}

      {/* ==================== VOLUME & READINESS TREND ==================== */}
      {trendData.length > 1 && (
        <section className="slop-surface min-w-0 overflow-hidden rounded-3xl p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-[#1F1D1A]">
              Volume &amp; Readiness
            </h2>
            <span className="text-xs font-medium text-stone-400">{reports.length} reviews</span>
          </div>
          <div className="mt-4 h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trendData} margin={{ top: 8, right: 16, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="4 4" stroke={theme.canvasDot} vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: '#78716C' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#78716C' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    borderRadius: 16,
                    border: '1px solid rgba(31,29,26,0.08)',
                    boxShadow: '0 8px 24px -8px rgba(31,29,26,0.16)',
                    fontSize: 12,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="minutes"
                  name="Volume (min)"
                  stroke={theme.accent}
                  fill={theme.accentSoft}
                  fillOpacity={0.65}
                  strokeWidth={2.5}
                />
                <Area
                  type="monotone"
                  dataKey="readiness"
                  name="Readiness"
                  stroke="#10b981"
                  fill="#D1FAE5"
                  fillOpacity={0.35}
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}
    </div>
  );
}
