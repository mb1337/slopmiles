import { Trash2, ArrowUpRight, Sparkles } from 'lucide-react';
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
    <div className="space-y-4 sm:space-y-6">
      {trendData.length > 1 && (
        <section className="slop-card min-w-0 overflow-hidden rounded-2xl bg-white p-4 sm:rounded-3xl sm:p-6">
          <h2 className="text-xl font-bold text-[#1E1B18]">Volume &amp; Readiness Trend</h2>
          <p className="mt-0.5 text-xs font-medium text-stone-500">
            Weekly minutes and readiness across saved reviews
          </p>
          <div className="mt-4 h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trendData} margin={{ top: 8, right: 16, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="4 4" stroke={theme.canvasDot} vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#57534E' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: '#57534E' }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    borderRadius: 14,
                    border: '2px solid #1E1B18',
                    boxShadow: '3px 3px 0px #1E1B18',
                    fontSize: 12,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="minutes"
                  name="Volume (min)"
                  stroke={theme.accent}
                  fill={theme.highlight}
                  fillOpacity={0.35}
                  strokeWidth={2.5}
                />
                <Area
                  type="monotone"
                  dataKey="readiness"
                  name="Readiness"
                  stroke="#7c3aed"
                  fill="#C8A2FF"
                  fillOpacity={0.25}
                  strokeWidth={2.5}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold text-[#1E1B18]">
            Past Weekly Reviews ({reports.length})
          </h2>
        </div>

        {reports.length === 0 ? (
          <div className="slop-card rounded-2xl bg-white p-8 text-center text-sm font-medium text-stone-500 sm:rounded-3xl sm:p-10">
            No weekly reviews saved yet. Open the Schedule tab and click &ldquo;Run Now&rdquo; to
            generate one.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {reports.map((rep) => {
              const loadMeta = LOAD_STATUS_META[rep.analysis.loadStatus] ?? LOAD_STATUS_META.optimal;
              const isSelected = rep.id === activeReportId;
              const spanDays = getReportSpanDays(rep.weekStartDate, rep.weekEndDate);
              const totalMin = Math.round(rep.totalMovingSeconds / 60);
              const weeklyAvgMin =
                spanDays > 7 ? Math.round(totalMin / (spanDays / 7)) : null;

              return (
                <div
                  key={rep.id}
                  className={`slop-card-sm flex min-w-0 flex-wrap items-center justify-between gap-4 rounded-2xl p-4 transition sm:rounded-3xl sm:p-5 ${
                    isSelected ? 'bg-slop-highlight-soft' : 'bg-white'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-stone-600">
                      <span className="font-bold text-[#1E1B18]">
                        {formatShortDate(rep.weekStartDate)} – {formatShortDate(rep.weekEndDate)}
                      </span>
                      {spanDays > 7 && (
                        <span className="rounded-full border border-[#1E1B18] bg-[#E9E2FF] px-2 py-0.5 text-[10px] font-bold text-[#1E1B18]">
                          {spanDays}d {spanDays >= 14 ? 'baseline' : 'window'}
                        </span>
                      )}
                      <span>•</span>
                      <span>Generated {formatDateTime(rep.createdAt)}</span>
                      <span
                        className={`rounded-full border-[1.5px] px-2.5 py-0.5 text-[10px] font-bold ${loadMeta.bg} ${loadMeta.color} ${loadMeta.border}`}
                      >
                        {loadMeta.label} ({rep.analysis.readinessScore})
                      </span>
                      <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-[#1E1B18] bg-slop-canvas px-2 py-0.5 text-[10px] font-bold text-[#1E1B18]">
                        <Sparkles className="h-2.5 w-2.5 shrink-0 text-slop-accent" />
                        <span className="truncate">
                          {rep.generatorMode === 'antigravity_cli'
                            ? `${rep.modelUsed} · agy`
                            : rep.generatorMode === 'gemini'
                              ? rep.modelUsed
                              : 'Preview'}
                        </span>
                      </span>
                    </div>
                    <h3 className="mt-1.5 break-words text-lg font-bold text-[#1E1B18]">
                      {rep.analysis.headline}
                    </h3>
                    <p className="mt-1 break-words text-xs font-medium text-stone-700">
                      {rep.runsCount} runs • {totalMin} min
                      {weeklyAvgMin !== null ? ` (~${weeklyAvgMin} min/wk)` : ''} (
                      {formatDistance(rep.totalDistanceKm, units)}) reviewed → Next week target{' '}
                      <strong>
                        {rep.analysis.nextWeekTargetMinutes
                          ? `${rep.analysis.nextWeekTargetMinutes} min (${formatMinutes(rep.analysis.nextWeekTargetMinutes)})`
                          : `${rep.analysis.plan
                              .filter((w) => !['rest', 'cross', 'strength'].includes(w.workoutType))
                              .reduce((s, w) => s + (w.targetDurationMinutes || 0), 0)} min`}
                      </strong>
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      onClick={() => onSelectReport(rep.id)}
                      className="slop-btn inline-flex items-center gap-1 rounded-xl bg-[#1E1B18] px-3.5 py-2 text-xs font-bold text-[#FFFDF4] hover:bg-stone-800"
                    >
                      Open
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => onDeleteReport(rep.id)}
                      aria-label="Delete report"
                      className="slop-btn rounded-xl bg-white p-2 text-stone-600 hover:bg-[#FFC2E2] hover:text-[#1E1B18]"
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
