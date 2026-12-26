import type { ReactElement, ReactNode } from 'react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { DataSourceMode, FitnessResponse, ThemeColorId } from '../../shared/types';
import { watchLabelForSource } from '../../shared/dataSources';
import { diffDaysIso } from '../../shared/trainingWeeks';
import { formatMinutes, formatShortDate } from '../lib/format';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';

/** Chart colors, checked for contrast and color blindness on the app's light and dark grounds. */
const COLORS = {
  light: {
    fitness: '#257de0',
    fatigue: '#f47230',
    easy: '#84b9f3',
    moderate: '#2370cd',
    hard: '#0e3d7e',
    muted: '#78716C',
    tick: '#57534E',
  },
  dark: {
    fitness: '#338ced',
    fatigue: '#e76624',
    easy: '#1757ac',
    moderate: '#519ced',
    hard: '#b6d5f8',
    muted: '#A8A29E',
    tick: '#A8A29E',
  },
};

const DECOUPLING_LIMIT_PCT = 5;

const toTime = (dateIso: string) => Date.parse(`${dateIso}T12:00:00Z`);
const toIso = (time: number) => new Date(time).toISOString().slice(0, 10);
const formatSigned = (value: number) => `${value > 0 ? '+' : ''}${Math.round(value)}`;

/** The first of each month between two dates. */
function monthTicks(fromIso: string, toIsoDate: string): number[] {
  const ticks: number[] = [];
  const cursor = new Date(`${fromIso.slice(0, 7)}-01T12:00:00Z`);
  while (toIso(cursor.getTime()) <= toIsoDate) {
    if (toIso(cursor.getTime()) >= fromIso) ticks.push(cursor.getTime());
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return ticks;
}

/** Whole-hour gridlines, in minutes, up to the busiest week. */
function hourTicks(maxMinutes: number): number[] {
  const step = Math.max(1, Math.ceil(maxMinutes / 60 / 4)) * 60;
  return Array.from({ length: Math.ceil(maxMinutes / step) + 1 }, (_, i) => i * step);
}

/** Evenly spaced whole-number gridlines around the values. */
function evenTicks(values: Array<number | undefined>): number[] {
  const known = values.filter((value) => value !== undefined);
  if (known.length === 0) return [];
  const min = Math.min(...known);
  const step = Math.max(1, Math.ceil((Math.max(...known) - min) / 4));
  const start = Math.floor(min / step) * step;
  const count = Math.ceil((Math.max(...known) - start) / step) + 1;
  return Array.from({ length: Math.max(2, count) }, (_, i) => start + i * step);
}

const formatMonth = (time: number) =>
  new Date(time).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' });

interface LegendItem {
  label: string;
  color: string;
  shape: 'line' | 'dot' | 'square';
}

function ChartSection({
  title,
  description,
  legend,
  summary,
  table,
  children,
}: {
  title: string;
  description: string;
  legend?: LegendItem[];
  summary?: ReactNode;
  table: { headers: string[]; rows: string[][] };
  children: ReactElement;
}) {
  return (
    <section className="min-w-0">
      <h3 className="font-display text-base font-bold text-slop-ink">{title}</h3>
      <p className="mt-0.5 max-w-prose text-xs text-stone-500 dark:text-stone-400">{description}</p>
      {summary}
      {legend && (
        <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-stone-400">
          {legend.map((item) => (
            <li key={item.label} className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                style={{ backgroundColor: item.color }}
                className={
                  item.shape === 'line'
                    ? 'h-0.5 w-3.5 rounded-full'
                    : item.shape === 'dot'
                      ? 'h-2 w-2 rounded-full'
                      : 'h-2.5 w-2.5 rounded-[3px]'
                }
              />
              {item.label}
            </li>
          ))}
        </ul>
      )}
      <figure className="mt-3">
        <div className="h-48 w-full sm:h-52" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%">
            {children}
          </ResponsiveContainer>
        </div>
        <figcaption className="mt-2">
          <details className="text-xs">
            <summary className="cursor-pointer font-semibold text-stone-600 hover:text-slop-ink dark:text-stone-400 dark:hover:text-stone-200">
              View as table
            </summary>
            <div
              tabIndex={0}
              role="region"
              aria-label={`${title} data`}
              className="mt-2 max-h-64 overflow-auto"
            >
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-black/[0.08] dark:border-white/[0.1]">
                    {table.headers.map((header) => (
                      <th key={header} scope="col" className="py-1.5 pr-4 font-bold text-slop-ink">
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((row, i) => (
                    <tr
                      key={i}
                      className="border-b border-black/[0.05] last:border-b-0 dark:border-white/[0.06]"
                    >
                      {row.map((cell, j) => (
                        <td
                          key={j}
                          className="font-mono-num py-1.5 pr-4 text-stone-700 dark:text-stone-300"
                        >
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </figcaption>
      </figure>
    </section>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</dt>
      <dd className="font-mono-num mt-0.5 text-lg font-bold text-slop-ink">{value}</dd>
      <dd className="text-xs text-stone-500 dark:text-stone-400">{note}</dd>
    </div>
  );
}

/** Training load, intensity, endurance and VO2max trends. Charts without enough data stay hidden. */
export function FitnessCharts({
  fitness,
  themeColor,
  dataSource,
}: {
  fitness: FitnessResponse;
  themeColor: ThemeColorId;
  dataSource?: DataSourceMode;
}) {
  const watchLabel = watchLabelForSource(dataSource);
  const mode = useResolvedThemeMode();
  const theme = getThemePalette(themeColor, mode);
  const isDark = mode === 'dark';
  const colors = COLORS[mode];
  const { health, todayIso, vdotTrend } = fitness;

  const tick = { fontSize: 11, fill: colors.tick };
  const grid = <CartesianGrid stroke={theme.canvasDot} vertical={false} />;
  const margin = { top: 8, right: 12, left: -16, bottom: 0 };
  const tooltip = {
    contentStyle: {
      borderRadius: 12,
      backgroundColor: theme.surface,
      color: isDark ? '#F4F1EA' : '#1F1D1A',
      border: isDark ? '1px solid rgba(255,255,255,0.1)' : '1px solid rgba(31,29,26,0.1)',
      fontSize: 12,
    },
    // Text stays in ink; the swatches carry the series colors.
    itemStyle: { color: isDark ? '#F4F1EA' : '#1F1D1A', padding: 0 },
    isAnimationActive: false,
  };
  const timeAxis = (fromIso: string) => {
    const start = toTime(fromIso);
    const end = Math.max(start, toTime(todayIso));
    return (
      <XAxis
        dataKey="time"
        type="number"
        scale="time"
        domain={[start, end]}
        ticks={monthTicks(fromIso, toIso(end))}
        tickFormatter={formatMonth}
        tick={tick}
        axisLine={false}
        tickLine={false}
      />
    );
  };
  const dayLabel = (time: number) => formatShortDate(toIso(time));

  // Fitness, fatigue and form
  const load = (health?.load ?? []).map((day) => ({ ...day, time: toTime(day.date) }));
  const today = load.at(-1);
  const monthAgo = load.at(-29);

  // Easy, moderate and hard minutes per week
  const weeks = (health?.zoneWeeks ?? []).map(({ weekStartDate, zoneSeconds: z }) => {
    const [easy, moderate, hard] = [z[0] + z[1], z[2], z[3] + z[4]].map((s) => Math.round(s / 60));
    const total = easy + moderate + hard;
    return {
      weekStartDate,
      label: formatShortDate(weekStartDate),
      easy,
      moderate,
      hard,
      easyPct: total > 0 ? Math.round((easy / total) * 100) : null,
    };
  });
  const allMinutes = weeks.reduce((sum, w) => sum + w.easy + w.moderate + w.hard, 0);
  const easyShare = allMinutes
    ? Math.round((weeks.reduce((sum, w) => sum + w.easy, 0) / allMinutes) * 100)
    : null;
  const zoneTop = (zone: number) => health?.zones.find((z) => z.zone === zone)?.maxBpm;

  const decoupling = (health?.decoupling ?? []).map((run) => ({ ...run, time: toTime(run.date) }));

  // VDOT holds until the next value; the watch's estimates are dots around it.
  const vdotSteps = fitness.currentVdot
    ? [...vdotTrend, { date: todayIso, value: fitness.currentVdot.value }]
    : vdotTrend;
  const vo2ByTime = new Map<number, { time: number; vdot?: number; watch?: number }>();
  for (const { date, value } of vdotSteps) vo2ByTime.set(toTime(date), { time: toTime(date), vdot: value });
  for (const { date, value } of health?.vo2Max ?? []) {
    vo2ByTime.set(toTime(date), { ...vo2ByTime.get(toTime(date)), time: toTime(date), watch: value });
  }
  // Dots mark real efforts, not the ends of the line.
  const effortTimes = new Set(
    fitness.vdotHistory.flatMap((entry) => (entry.effortDate ? [toTime(entry.effortDate)] : []))
  );
  const vo2 = [...vo2ByTime.values()].toSorted((a, b) => a.time - b.time);
  const vo2Ticks = evenTicks(vo2.flatMap((point) => [point.vdot, point.watch]));
  const hasWatch = (health?.vo2Max.length ?? 0) >= 2;

  const showLoad = load.length >= 14 && today;
  const showWeeks = weeks.filter((w) => w.easyPct !== null).length >= 2;
  const showDecoupling = decoupling.length >= 3;
  const showVo2 = hasWatch || vdotTrend.length >= 2;

  if (!showLoad && !showWeeks && !showDecoupling && !showVo2) {
    return (
      <p className="mt-3 max-w-2xl text-sm text-stone-600 dark:text-stone-400">
        {health
          ? 'Charts appear here after a couple of weeks of runs with heart rate.'
          : 'Charts appear here once your runs come from Apple Health or Garmin.'}
      </p>
    );
  }

  return (
    <div className="mt-5 grid grid-cols-1 gap-x-10 gap-y-9 lg:grid-cols-2">
      {showLoad && (
        <ChartSection
          title="Fitness & Fatigue"
          description="Training load from heart rate. Fitness builds over about six weeks of training; fatigue follows the last seven days. Form is the gap between them going into the day."
          summary={
            <dl className="mt-3 grid max-w-md grid-cols-3 gap-4">
              <Stat
                label="Fitness"
                value={String(Math.round(today.fitness))}
                note={
                  monthAgo ? `${formatSigned(today.fitness - monthAgo.fitness)} in 4 weeks` : 'today'
                }
              />
              <Stat label="Fatigue" value={String(Math.round(today.fatigue))} note="today" />
              <Stat
                label="Form"
                value={formatSigned(today.form)}
                note={today.form >= 0 ? 'rested going into today' : 'tired going into today'}
              />
            </dl>
          }
          legend={[
            { label: 'Fitness', color: colors.fitness, shape: 'line' },
            { label: 'Fatigue', color: colors.fatigue, shape: 'line' },
          ]}
          table={{
            headers: ['Date', 'Fitness', 'Fatigue', 'Form'],
            rows: load
              .filter((day) => diffDaysIso(todayIso, day.date) % 7 === 0)
              .toReversed()
              .map((day) => [
                formatShortDate(day.date),
                String(Math.round(day.fitness)),
                String(Math.round(day.fatigue)),
                formatSigned(day.form),
              ]),
          }}
        >
          <ComposedChart data={load} margin={margin}>
            {grid}
            {timeAxis(load[0].date)}
            <YAxis tick={tick} axisLine={false} tickLine={false} />
            <Tooltip
              {...tooltip}
              labelFormatter={(time: number, payload) => {
                const form = (payload?.[0]?.payload as (typeof load)[number] | undefined)?.form;
                return `${dayLabel(time)}${form === undefined ? '' : ` · Form ${formatSigned(form)}`}`;
              }}
              formatter={(value: number) => Math.round(value)}
            />
            <Line
              dataKey="fatigue"
              name="Fatigue"
              stroke={colors.fatigue}
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
            <Line
              dataKey="fitness"
              name="Fitness"
              stroke={colors.fitness}
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ChartSection>
      )}

      {showWeeks && (
        <ChartSection
          title="Easy vs. Hard"
          description={`Weekly run time by heart rate. ${easyShare}% was easy over the last ${weeks.length} weeks; about 80% is a common target.`}
          legend={[
            { label: `Easy (to ${zoneTop(2)} bpm)`, color: colors.easy, shape: 'square' },
            { label: `Moderate (to ${zoneTop(3)})`, color: colors.moderate, shape: 'square' },
            { label: 'Hard', color: colors.hard, shape: 'square' },
          ]}
          table={{
            headers: ['Week of', 'Easy', 'Moderate', 'Hard', 'Easy share'],
            rows: weeks
              .toReversed()
              .map((w) => [
                w.label,
                formatMinutes(w.easy),
                formatMinutes(w.moderate),
                formatMinutes(w.hard),
                w.easyPct === null ? '—' : `${w.easyPct}%`,
              ]),
          }}
        >
          <ComposedChart data={weeks} margin={margin}>
            {grid}
            <XAxis
              dataKey="label"
              tick={tick}
              axisLine={false}
              tickLine={false}
              interval="preserveStartEnd"
              minTickGap={16}
            />
            <YAxis
              tick={tick}
              axisLine={false}
              tickLine={false}
              tickFormatter={(minutes: number) => `${Math.round((minutes / 60) * 10) / 10}h`}
              ticks={hourTicks(Math.max(...weeks.map((w) => w.easy + w.moderate + w.hard)))}
            />
            <Tooltip
              {...tooltip}
              cursor={{ fill: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(31,29,26,0.04)' }}
              labelFormatter={(label: string, payload) => {
                const pct = (payload?.[0]?.payload as (typeof weeks)[number] | undefined)?.easyPct;
                return `Week of ${label}${pct == null ? '' : ` · ${pct}% easy`}`;
              }}
              formatter={(value: number) => formatMinutes(value)}
            />
            {(['easy', 'moderate', 'hard'] as const).map((key) => (
              <Bar
                key={key}
                dataKey={key}
                name={{ easy: 'Easy', moderate: 'Moderate', hard: 'Hard' }[key]}
                stackId="week"
                fill={colors[key]}
                // The gap between segments is the page showing through.
                stroke="var(--slop-ground)"
                strokeWidth={1.5}
                maxBarSize={24}
                isAnimationActive={false}
              />
            ))}
          </ComposedChart>
        </ChartSection>
      )}

      {showDecoupling && (
        <ChartSection
          title="Endurance"
          description="How much pace slips against heart rate from the first half to the second, on easy outdoor runs of 45 minutes or more. Under 5% means your endurance held up."
          table={{
            headers: ['Run', 'Drift'],
            rows: decoupling
              .toReversed()
              .map((run) => [formatShortDate(run.date), `${run.pct.toFixed(1)}%`]),
          }}
        >
          <ComposedChart data={decoupling} margin={margin}>
            {grid}
            {timeAxis(decoupling[0].date)}
            <YAxis
              tick={tick}
              axisLine={false}
              tickLine={false}
              tickFormatter={(pct: number) => `${pct}%`}
            />
            <Tooltip
              {...tooltip}
              labelFormatter={(time: number) => dayLabel(time)}
              formatter={(value: number) => `${value.toFixed(1)}%`}
            />
            <ReferenceLine
              y={DECOUPLING_LIMIT_PCT}
              stroke={colors.tick}
              strokeWidth={1.5}
              strokeDasharray="6 4"
              ifOverflow="extendDomain"
              label={{ value: '5% limit', position: 'insideTopRight', fontSize: 11, fill: colors.tick }}
            />
            <Line
              dataKey="pct"
              name="Drift"
              stroke="none"
              dot={{ r: 4, fill: colors.fitness, stroke: 'var(--slop-ground)', strokeWidth: 2 }}
              activeDot={{ r: 6, fill: colors.fitness, stroke: 'var(--slop-ground)', strokeWidth: 2 }}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ChartSection>
      )}

      {showVo2 && (
        <ChartSection
          title={hasWatch ? 'VDOT & VO2max' : 'VDOT'}
          description={
            hasWatch
              ? `VDOT comes from your races and hard efforts. The dots are ${watchLabel} estimates from everyday runs.`
              : 'Your VDOT by the date of the effort behind it.'
          }
          legend={
            hasWatch
              ? [
                  ...(vdotSteps.length
                    ? [{ label: 'VDOT', color: colors.fitness, shape: 'line' as const }]
                    : []),
                  { label: `${watchLabel} VO2max`, color: colors.muted, shape: 'dot' as const },
                ]
              : undefined
          }
          table={{
            headers: ['Date', 'VDOT', ...(hasWatch ? [watchLabel] : [])],
            rows: vo2
              .toReversed()
              .map((point) => [
                dayLabel(point.time),
                point.vdot?.toFixed(1) ?? '—',
                ...(hasWatch ? [point.watch?.toFixed(1) ?? '—'] : []),
              ]),
          }}
        >
          <ComposedChart data={vo2} margin={margin}>
            {grid}
            {timeAxis(toIso(vo2[0].time))}
            <YAxis
              tick={tick}
              axisLine={false}
              tickLine={false}
              domain={[vo2Ticks[0], vo2Ticks.at(-1) ?? 0]}
              ticks={vo2Ticks}
            />
            <Tooltip
              {...tooltip}
              labelFormatter={(time: number) => dayLabel(time)}
              formatter={(value: number) => value.toFixed(1)}
            />
            <Line
              dataKey="watch"
              name={watchLabel}
              stroke="none"
              dot={{ r: 2.5, fill: colors.muted, stroke: 'none' }}
              activeDot={{ r: 4, fill: colors.muted, stroke: 'none' }}
              isAnimationActive={false}
            />
            <Line
              dataKey="vdot"
              name="VDOT"
              type="stepAfter"
              connectNulls
              stroke={colors.fitness}
              strokeWidth={2}
              dot={({ key, cx, cy, payload }) =>
                effortTimes.has((payload as (typeof vo2)[number]).time) ? (
                  <circle
                    key={key}
                    cx={cx}
                    cy={cy}
                    r={4}
                    fill={colors.fitness}
                    stroke="var(--slop-ground)"
                    strokeWidth={2}
                  />
                ) : (
                  <g key={key} />
                )
              }
              isAnimationActive={false}
            />
          </ComposedChart>
        </ChartSection>
      )}
    </div>
  );
}
