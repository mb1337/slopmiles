import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { AppSettings } from '../../shared/types';
import type { TrainingWeek } from '../../shared/trainingWeeks';
import { formatDateWithYear, formatShortDate } from '../lib/format';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';

const MAX_WEEKS = 12;

interface WeeklyVolumeChartProps {
  /** Newest first, as `buildTrainingWeeks` returns them. */
  weeks: TrainingWeek[];
  settings: AppSettings;
  onSelectWeek: (weekId: string) => void;
}

/**
 * Minutes logged in each of the last weeks. Only for training without a coach: with one, Roadmap
 * charts the same minutes against the plan's targets.
 */
export function WeeklyVolumeChart({ weeks, settings, onSelectWeek }: WeeklyVolumeChartProps) {
  const resolvedMode = useResolvedThemeMode();
  const isDark = resolvedMode === 'dark';
  const theme = getThemePalette(settings.themeColor, resolvedMode);

  const points = useMemo(
    () =>
      weeks
        .filter((w) => !w.isFutureWeek)
        .slice(0, MAX_WEEKS)
        .toReversed()
        .map((w) => ({
          weekId: w.id,
          label: w.isCurrentWeek ? 'Now' : formatShortDate(w.startDate),
          fullLabel: w.isCurrentWeek
            ? 'This week so far'
            : `Week of ${formatDateWithYear(w.startDate)}`,
          minutes: Math.round(w.stats.totalMovingSeconds / 60),
          isCurrentWeek: w.isCurrentWeek,
        })),
    [weeks]
  );

  if (points.length < 2 || points.every((p) => p.minutes === 0)) return null;

  const tick = { fontSize: 11, fill: isDark ? '#A8A29E' : '#57534E' };

  return (
    <section className="min-w-0 overflow-hidden border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
      <h2 className="font-display text-lg font-bold text-slop-ink">Weekly Volume</h2>
      <p className="text-[0.6875rem] text-stone-500 dark:text-stone-400">
        Minutes logged each week. Select a week to open it.
      </p>
      <div className="mt-4 h-52 w-full sm:h-56" aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={points}
            margin={{ top: 8, right: 12, left: -8, bottom: 0 }}
            className="cursor-pointer"
            onClick={(state) => {
              const point = points[state?.activeTooltipIndex ?? -1];
              if (point) onSelectWeek(point.weekId);
            }}
          >
            <CartesianGrid strokeDasharray="4 4" stroke={theme.canvasDot} vertical={false} />
            <XAxis dataKey="label" tick={tick} axisLine={false} tickLine={false} />
            <YAxis
              tick={tick}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v: number) => `${v}m`}
            />
            <Tooltip
              cursor={{ fill: theme.canvasDot, fillOpacity: 0.35 }}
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
              itemStyle={{ color: isDark ? '#F4F1EA' : '#1F1D1A' }}
            />
            <Bar
              dataKey="minutes"
              name="Minutes"
              radius={[6, 6, 0, 0]}
              maxBarSize={32}
              isAnimationActive={false}
            >
              {points.map((p) => (
                // The week in progress is outlined, so it doesn't read as a drop in training.
                <Cell
                  key={p.weekId}
                  fill={p.isCurrentWeek ? theme.accentSoft : theme.accent}
                  stroke={theme.accent}
                  strokeDasharray={p.isCurrentWeek ? '4 3' : undefined}
                />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      {/* The chart's numbers for screen readers; the week picker above opens a week. */}
      <div className="sr-only">
        <table>
          <caption>Minutes logged each week</caption>
          <thead>
            <tr>
              <th scope="col">Week</th>
              <th scope="col">Minutes</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.weekId}>
                <th scope="row">{p.fullLabel}</th>
                <td>{p.minutes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
