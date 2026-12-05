import { ArrowUpRight, Sparkles, Trash2 } from 'lucide-react';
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
  formatMinutes,
  formatShortDate,
  getReportSpanDays,
  LOAD_STATUS_META,
} from '../lib/format';
import { getThemePalette } from '../lib/themes';

interface HistoryViewProps {
  reports: WeeklyReportRecord[];
  activeReportId: string | null;
  settings: AppSettings;
  onSelectReport: (id: string) => void;
  onDeleteReport: (id: string) => void;
}

export function HistoryView({
  reports,
  activeReportId,
  settings,
  onSelectReport,
  onDeleteReport,
}: HistoryViewProps) {
  const units = settings.athlete.units;
  const theme = getThemePalette(settings.themeColor);
  const trendData = [...reports].reverse().map((r) => {
    const spanDays = getReportSpanDays(r.weekStartDate, r.weekEndDate);
    const totalMinutes = Math.round(r.totalMovingSeconds / 60);
    const weeklyMinutes =
      spanDays > 7 ? Math.round(totalMinutes / (spanDays / 7)) : totalMinutes;
    return {
      label: formatShortDate(r.weekEndDate),
      minutes: weeklyMinutes,
      readiness: r.analysis.readinessScore,
    };
  });

  return (
    <div className="space-y-5 sm:space-y-6">
      <h1 className="font-display text-2xl font-bold text-[#1F1D1A] sm:text-3xl">History</h1>

      {trendData.length > 1 && (
        <section className="slop-surface min-w-0 overflow-hidden rounded-3xl p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-[#1F1D1A]">
              Volume &amp; Readiness
            </h2>
            <span className="text-xs font-medium text-stone-400">
              {reports.length} reviews
            </span>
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

      <section className="space-y-3">
        <h2 className="font-display text-lg font-bold text-[#1F1D1A]">
          Past Reviews ({reports.length})
        </h2>

        {reports.length === 0 ? (
          <div className="slop-surface rounded-3xl p-8 text-center text-sm text-stone-500">
            No weekly reviews saved yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {reports.map((rep) => {
              const loadMeta =
                LOAD_STATUS_META[rep.analysis.loadStatus] ?? LOAD_STATUS_META.optimal;
              const isSelected = rep.id === activeReportId;
              const spanDays = getReportSpanDays(rep.weekStartDate, rep.weekEndDate);
              const totalMin = Math.round(rep.totalMovingSeconds / 60);
              const weeklyAvgMin =
                spanDays > 7 ? Math.round(totalMin / (spanDays / 7)) : null;

              return (
                <div
                  key={rep.id}
                  className={`slop-surface flex min-w-0 flex-wrap items-center justify-between gap-4 rounded-3xl p-5 transition ${
                    isSelected ? 'ring-2 ring-slop-accent' : ''
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-stone-500">
                      <span className="font-bold text-[#1F1D1A]">
                        {formatShortDate(rep.weekStartDate)} – {formatShortDate(rep.weekEndDate)}
                      </span>
                      {spanDays > 7 && (
                        <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-bold text-violet-900">
                          {spanDays}d baseline
                        </span>
                      )}
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${loadMeta.bg} ${loadMeta.color}`}
                      >
                        {loadMeta.label} · {rep.analysis.readinessScore}
                      </span>
                      <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-slop-canvas px-2 py-0.5 text-[10px] font-semibold text-stone-600">
                        <Sparkles className="h-2.5 w-2.5 shrink-0 text-slop-accent" />
                        <span className="truncate">
                          {rep.generatorMode === 'antigravity_cli' ||
                          rep.generatorMode === 'gemini'
                            ? rep.modelUsed
                            : 'Preview'}
                        </span>
                      </span>
                    </div>

                    <h3 className="font-display mt-2 break-words text-lg font-bold text-[#1F1D1A]">
                      {rep.analysis.headline}
                    </h3>

                    <p className="mt-1 break-words text-xs text-stone-500">
                      {rep.runsCount} runs · {totalMin}m
                      {weeklyAvgMin !== null ? ` (~${weeklyAvgMin}m/wk)` : ''} ·{' '}
                      {formatDistance(rep.totalDistanceKm, units)} → Target{' '}
                      <strong className="text-[#1F1D1A]">
                        {rep.analysis.nextWeekTargetMinutes
                          ? `${rep.analysis.nextWeekTargetMinutes}m (${formatMinutes(rep.analysis.nextWeekTargetMinutes)})`
                          : `${rep.analysis.plan
                              .filter((w) => !['rest', 'cross', 'strength'].includes(w.workoutType))
                              .reduce((s, w) => s + (w.targetDurationMinutes || 0), 0)}m`}
                      </strong>
                    </p>
                    <div className="mt-1 text-[11px] text-stone-400">
                      {formatDateTime(rep.createdAt)}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectReport(rep.id)}
                      className="slop-btn inline-flex items-center gap-1 rounded-2xl bg-[#1F1D1A] px-3.5 py-2 text-xs font-bold text-white hover:bg-stone-800"
                    >
                      Open
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteReport(rep.id)}
                      aria-label="Delete report"
                      className="slop-btn rounded-2xl bg-slop-canvas p-2 text-stone-500 hover:bg-rose-50 hover:text-rose-700"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
