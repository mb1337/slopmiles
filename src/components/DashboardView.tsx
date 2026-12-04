import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  Dumbbell,
  Flag,
  Flame,
  Heart,
  MessageCircle,
  Mountain,
  RefreshCw,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  AppSettings,
  LiveRunsSyncState,
  PlannedWorkout,
  RaceEvent,
  StravaRun,
  WeeklyReportRecord,
} from '../../shared/types';
import {
  formatDateTime,
  formatDistance,
  formatDistanceFromMeters,
  formatDuration,
  formatElevation,
  formatMinutes,
  formatPace,
  formatShortDate,
  getReportSpanDays,
  LOAD_STATUS_META,
  WORKOUT_STYLES,
} from '../lib/format';
import { normalizeStrengthAddon } from '../../shared/workoutUtils';
import { getThemePalette } from '../lib/themes';

interface DashboardViewProps {
  report: WeeklyReportRecord | null;
  settings: AppSettings;
  races: RaceEvent[];
  liveSync: LiveRunsSyncState | null;
  isSyncingRuns: boolean;
  syncError: string | null;
  isViewingLatest: boolean;
  isGenerating: boolean;
  onSyncRunsNow: () => void;
  onReturnToLatest: () => void;
  onOpenRaces: () => void;
  onOpenCoach: () => void;
  onGenerateReview: () => void;
  onToggleWorkout: (reportId: string, workoutId: string, completed: boolean) => void;
}

function formatTimeAgo(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 45) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return formatDateTime(iso);
}

function ReadinessRing({
  score,
  accentColor,
  trackColor,
}: {
  score: number;
  accentColor: string;
  trackColor: string;
}) {
  const radius = 38;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, score));
  const offset = circumference - (clamped / 100) * circumference;
  const strokeColor =
    clamped >= 80 ? '#10b981' : clamped >= 65 ? accentColor : clamped >= 45 ? '#f59e0b' : '#ec4899';

  return (
    <div className="slop-card-sm relative flex h-28 w-28 shrink-0 -rotate-2 items-center justify-center rounded-3xl bg-slop-canvas">
      <svg className="h-24 w-24 -rotate-90" viewBox="0 0 92 92">
        <circle
          cx="46"
          cy="46"
          r={radius}
          fill="none"
          stroke={trackColor}
          strokeWidth="9"
        />
        <circle
          cx="46"
          cy="46"
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth="9"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className="transition-all duration-700"
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-mono-num text-2xl font-bold text-[#1E1B18]">{clamped}</span>
        <span className="text-[10px] font-bold uppercase tracking-wider text-stone-500">
          Readiness
        </span>
      </div>
    </div>
  );
}

export function DashboardView({
  report,
  settings,
  races,
  liveSync,
  isSyncingRuns,
  syncError,
  isViewingLatest,
  isGenerating,
  onSyncRunsNow,
  onReturnToLatest,
  onOpenRaces,
  onOpenCoach,
  onGenerateReview,
  onToggleWorkout,
}: DashboardViewProps) {
  const [expandedWorkoutId, setExpandedWorkoutId] = useState<string | null>(null);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);

  const todayIso = new Date().toISOString().slice(0, 10);
  const upcomingRaces = useMemo(
    () => races.filter((r) => r.date >= todayIso),
    [races, todayIso]
  );
  const nextRace = upcomingRaces[0] ?? null;
  const nextRaceDays = nextRace
    ? Math.round(
        (new Date(`${nextRace.date}T12:00:00Z`).getTime() -
          new Date(`${todayIso}T12:00:00Z`).getTime()) /
          86400_000
      )
    : null;

  const units = settings.athlete.units;
  const theme = getThemePalette(settings.themeColor);
  const usingLiveRuns = isViewingLatest && liveSync !== null;
  const displayedRuns: StravaRun[] = usingLiveRuns
    ? liveSync.runs
    : (report?.runsSnapshot ?? []);

  const displayedStats = useMemo(() => {
    if (usingLiveRuns) {
      const totalDistanceKm =
        Math.round(displayedRuns.reduce((acc, r) => acc + r.distanceMeters / 1000, 0) * 100) / 100;
      const totalMovingSeconds = displayedRuns.reduce((acc, r) => acc + r.movingTimeSeconds, 0);
      const totalElevationMeters = Math.round(
        displayedRuns.reduce((acc, r) => acc + r.totalElevationGainMeters, 0)
      );
      const hrRuns = displayedRuns.filter((r) => typeof r.averageHeartrate === 'number');
      const avgHeartrate = hrRuns.length
        ? Math.round(
            (hrRuns.reduce((acc, r) => acc + (r.averageHeartrate ?? 0), 0) / hrRuns.length) * 10
          ) / 10
        : null;
      return {
        runsCount: displayedRuns.length,
        totalDistanceKm,
        totalMovingSeconds,
        totalElevationMeters,
        avgHeartrate,
      };
    }

    return {
      runsCount: report?.runsCount ?? 0,
      totalDistanceKm: report?.totalDistanceKm ?? 0,
      totalMovingSeconds: report?.totalMovingSeconds ?? 0,
      totalElevationMeters: report?.totalElevationMeters ?? 0,
      avgHeartrate: report?.avgHeartrate ?? null,
    };
  }, [usingLiveRuns, displayedRuns, report]);

  const avgSpeedMps = useMemo(() => {
    if (displayedStats.totalMovingSeconds <= 0) return 0;
    return (displayedStats.totalDistanceKm * 1000) / displayedStats.totalMovingSeconds;
  }, [displayedStats]);

  const chartData = useMemo(() => {
    const sorted = [...displayedRuns].sort(
      (a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime()
    );
    return sorted.map((run) => {
      const minutes = Math.round(run.movingTimeSeconds / 60);
      const dist =
        units === 'mi'
          ? Number((run.distanceMeters / 1609.344).toFixed(2))
          : Number((run.distanceMeters / 1000).toFixed(2));
      return {
        label: formatShortDate(run.startDate),
        name: run.name,
        minutes,
        distance: dist,
        hr: run.averageHeartrate ? Math.round(run.averageHeartrate) : null,
      };
    });
  }, [displayedRuns, units]);

  const nextWeekTargetMinutes = useMemo(() => {
    if (!report) return 0;
    if (
      typeof report.analysis.nextWeekTargetMinutes === 'number' &&
      report.analysis.nextWeekTargetMinutes > 0
    ) {
      return report.analysis.nextWeekTargetMinutes;
    }
    return report.analysis.plan
      .filter((w) => !['rest', 'cross', 'strength'].includes(w.workoutType))
      .reduce((acc, w) => acc + (w.targetDurationMinutes || 0), 0);
  }, [report]);

  const completedCount = useMemo(() => {
    if (!report) return 0;
    return report.analysis.plan.filter((w) => w.completed).length;
  }, [report]);

  const copyPlanAsMarkdown = async () => {
    if (!report) return;
    const lines = [
      `# SlopMiles Weekly Plan (${report.planStartDate} to ${report.planEndDate})`,
      `> **Coach Summary:** ${report.analysis.headline}`,
      `> **Next Week Focus:** ${report.analysis.nextWeekFocus} | **Target Volume:** ${nextWeekTargetMinutes} min (${formatMinutes(nextWeekTargetMinutes)})`,
      '',
      ...report.analysis.plan.map((w: PlannedWorkout) => {
        const dur = w.targetDurationMinutes > 0 ? `${w.targetDurationMinutes} min` : 'Rest';
        const dist = w.targetDistanceKm > 0 ? ` · ~${formatDistance(w.targetDistanceKm, units)}` : '';
        const strengthAddon = normalizeStrengthAddon(w.strengthAddon);
        const strengthLine = strengthAddon ? `\n  - Strength & Stability: ${strengthAddon}` : '';
        return `- **${w.dayOfWeek} (${w.date}) — ${w.title}** [${w.workoutType.toUpperCase()} · ${dur}${dist} · ${w.targetPaceDescription}]\n  - Warmup: ${w.warmup}\n  - Main Set: ${w.mainSet}\n  - Cooldown: ${w.cooldown}${strengthLine}`;
      }),
    ];
    await navigator.clipboard.writeText(lines.join('\n'));
    setCopiedMarkdown(true);
    setTimeout(() => setCopiedMarkdown(false), 2000);
  };

  if (!report) {
    return (
      <div className="slop-card rounded-3xl bg-white p-12 text-center">
        <div className="slop-card-sm bg-slop-highlight mx-auto mb-4 h-24 w-24 -rotate-3 overflow-hidden rounded-3xl">
          <img
            src={theme.mascotSrc}
            alt="SlopMiles winged sneaker mascot"
            className="h-full w-full scale-105 object-cover"
          />
        </div>
        <h2 className="text-3xl font-bold text-[#1E1B18]">No weekly plan yet</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-stone-600">
          Pull your recent Strava runs and let Gemini build your next 7-day training plan.
        </p>
        <button
          onClick={onGenerateReview}
          disabled={isGenerating}
          className="slop-btn bg-slop-accent mt-6 inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm font-bold text-white disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${isGenerating ? 'animate-spin' : ''}`} />
          {isGenerating ? 'Generating...' : 'Run Weekly Review'}
        </button>
      </div>
    );
  }

  const loadMeta = LOAD_STATUS_META[report.analysis.loadStatus] ?? LOAD_STATUS_META.optimal;
  const reportSpanDays = getReportSpanDays(report.weekStartDate, report.weekEndDate);
  const isArchivedMultiWeek = !usingLiveRuns && reportSpanDays > 7;
  const loggedMinutes = Math.round(displayedStats.totalMovingSeconds / 60);
  const weeklyEquivalentMinutes = isArchivedMultiWeek
    ? Math.round(loggedMinutes / (reportSpanDays / 7))
    : loggedMinutes;
  const coachTargetMinutes = nextWeekTargetMinutes;
  const targetPct =
    coachTargetMinutes > 0
      ? Math.min(150, Math.round((weeklyEquivalentMinutes / coachTargetMinutes) * 100))
      : 0;

  return (
    <div className="space-y-6">
      {/* Live Strava Sync Bar (or Archive Notice) */}
      {isViewingLatest ? (
        <div className="slop-card-sm flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-stone-700">
            <span
              className={`h-2.5 w-2.5 rounded-full border border-[#1E1B18] ${
                syncError
                  ? 'bg-rose-500'
                  : isSyncingRuns
                    ? 'animate-pulse bg-slop-accent'
                    : 'bg-[#7CF2B8]'
              }`}
            />
            <span className="font-display text-sm font-bold text-[#1E1B18]">
              {settings.dataSource === 'strava_api' ? 'Strava Feed' : 'Demo Feed'}
            </span>
            <span className="text-stone-400">•</span>
            {syncError ? (
              <span className="font-semibold text-rose-700">{syncError}</span>
            ) : isSyncingRuns ? (
              <span className="font-medium text-stone-600">Syncing latest Strava runs...</span>
            ) : liveSync ? (
              <span className="text-stone-600">
                Last {liveSync.lookbackDays}d · Synced <strong>{formatTimeAgo(liveSync.fetchedAt)}</strong>{' '}
                <span className="hidden text-stone-400 sm:inline">(auto-refreshes every 15m)</span>
              </span>
            ) : (
              <span className="text-stone-500">Syncing...</span>
            )}
          </div>

          <button
            type="button"
            onClick={onSyncRunsNow}
            disabled={isSyncingRuns}
            className="slop-btn bg-slop-highlight inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold text-[#1E1B18] disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isSyncingRuns ? 'animate-spin' : ''}`} />
            {isSyncingRuns ? 'Syncing...' : 'Sync Strava'}
          </button>
        </div>
      ) : (
        <div className="slop-card-sm flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#DDD6FE] px-4 py-2.5 text-xs font-semibold text-[#1E1B18]">
          <span>
            Viewing archived week ({formatShortDate(report.weekStartDate)} –{' '}
            {formatShortDate(report.weekEndDate)}).
          </span>
          <button
            type="button"
            onClick={onReturnToLatest}
            className="slop-btn rounded-xl bg-white px-3 py-1 font-bold text-[#1E1B18]"
          >
            Back to Current Week
          </button>
        </div>
      )}

      {/* Banner if using local preview */}
      {report.generatorMode === 'demo_fallback' && (
        <div className="slop-card-sm flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-slop-highlight-soft px-4 py-3 text-sm text-[#1E1B18]">
          <div className="flex items-center gap-2.5">
            <Sparkles className="h-4 w-4 shrink-0 text-slop-accent" />
            <span>
              <strong>Preview Mode:</strong> Click <strong>Run Weekly Review</strong> to generate a
              live plan with <strong>{settings.agyModel}</strong>.
            </span>
          </div>
          <button
            onClick={onGenerateReview}
            disabled={isGenerating}
            className="slop-btn bg-slop-accent rounded-xl px-3 py-1.5 text-xs font-bold text-white disabled:opacity-60"
          >
            {isGenerating ? 'Generating...' : 'Run Live Review'}
          </button>
        </div>
      )}

      {/* Top KPI Strip — Candy Sticker Cards */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div
          className="slop-card rounded-3xl p-5"
          style={{ backgroundColor: 'var(--slop-kpi-1)' }}
        >
          <div className="flex items-center justify-between text-xs font-bold text-[#1E1B18]">
            <span>{isArchivedMultiWeek ? 'Avg Weekly Volume' : 'Weekly Volume'}</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-xl border-[1.5px] border-[#1E1B18] bg-white">
              <Clock className="text-slop-accent h-3.5 w-3.5" />
            </span>
          </div>
          <div className="mt-2.5 flex items-baseline gap-2">
            <span className="font-mono-num text-2xl font-bold text-[#1E1B18]">
              {weeklyEquivalentMinutes} min
            </span>
            {coachTargetMinutes > 0 && (
              <span className="font-mono-num text-xs font-semibold text-stone-600">
                / {coachTargetMinutes} min
              </span>
            )}
          </div>
          <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full border-[1.5px] border-[#1E1B18] bg-white">
            <div
              className="bg-slop-accent h-full rounded-full transition-all duration-500"
              style={{ width: `${Math.min(100, targetPct)}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] font-semibold text-stone-700">
            {isArchivedMultiWeek
              ? `${loggedMinutes} min total over ${reportSpanDays}d · Next wk target: ${formatMinutes(coachTargetMinutes)}`
              : coachTargetMinutes > 0
                ? `${formatMinutes(loggedMinutes)} · Coach target: ${formatMinutes(coachTargetMinutes)} (${targetPct}%)`
                : `${formatMinutes(loggedMinutes)} · Target set on next review`}
          </p>
        </div>

        <div
          className="slop-card rounded-3xl p-5"
          style={{ backgroundColor: 'var(--slop-kpi-2)' }}
        >
          <div className="flex items-center justify-between text-xs font-bold text-[#1E1B18]">
            <span>Weekly Distance</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-xl border-[1.5px] border-[#1E1B18] bg-white">
              <Activity className="h-3.5 w-3.5 text-sky-600" />
            </span>
          </div>
          <div className="mt-2.5 font-mono-num text-2xl font-bold text-[#1E1B18]">
            {formatDistance(displayedStats.totalDistanceKm, units)}
          </div>
          <p className="mt-3 text-xs font-medium text-stone-700">
            Across <strong className="text-[#1E1B18]">{displayedStats.runsCount} runs</strong> (
            {usingLiveRuns
              ? `last ${liveSync.lookbackDays} days`
              : `${formatShortDate(report.weekStartDate)} – ${formatShortDate(report.weekEndDate)}`}
            )
          </p>
        </div>

        <div
          className="slop-card rounded-3xl p-5"
          style={{ backgroundColor: 'var(--slop-kpi-3)' }}
        >
          <div className="flex items-center justify-between text-xs font-bold text-[#1E1B18]">
            <span>Average Pace</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-xl border-[1.5px] border-[#1E1B18] bg-white">
              <TrendingUp className="h-3.5 w-3.5 text-emerald-600" />
            </span>
          </div>
          <div className="mt-2.5 font-mono-num text-2xl font-bold text-[#1E1B18]">
            {formatPace(avgSpeedMps, units)}
          </div>
          <p className="mt-3 text-xs font-medium text-stone-700">
            {nextRace ? (
              <>
                Next: <strong className="text-[#1E1B18]">{nextRace.name}</strong>
                {nextRaceDays !== null ? ` (${nextRaceDays === 0 ? 'today' : `${nextRaceDays}d`})` : ''}
              </>
            ) : settings.athlete.goalEvent?.trim() ? (
              <>
                Goal: <strong className="text-[#1E1B18]">{settings.athlete.goalEvent}</strong>
              </>
            ) : (
              'Base building'
            )}
          </p>
        </div>

        <div
          className="slop-card rounded-3xl p-5"
          style={{ backgroundColor: 'var(--slop-kpi-4)' }}
        >
          <div className="flex items-center justify-between text-xs font-bold text-[#1E1B18]">
            <span>Avg HR &amp; Elevation</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-xl border-[1.5px] border-[#1E1B18] bg-white">
              <Heart className="h-3.5 w-3.5 text-rose-500" />
            </span>
          </div>
          <div className="mt-2.5 font-mono-num text-2xl font-bold text-[#1E1B18]">
            {displayedStats.avgHeartrate ? `${Math.round(displayedStats.avgHeartrate)} bpm` : '—'}
          </div>
          <p className="mt-3 flex items-center gap-1 text-xs font-medium text-stone-700">
            <Mountain className="h-3.5 w-3.5 text-[#1E1B18]" />+
            {formatElevation(displayedStats.totalElevationMeters, units)} elevation gain
          </p>
        </div>
      </div>

      {/* Upcoming Races Ticker (shown when races are on the calendar) */}
      {upcomingRaces.length > 0 && (
        <div className="slop-card-sm flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-slop-highlight-soft px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 font-display text-sm font-bold text-[#1E1B18]">
              <Flag className="h-3.5 w-3.5 text-slop-accent" />
              Upcoming Races:
            </span>
            {upcomingRaces.slice(0, 3).map((r) => {
              const d = Math.round(
                (new Date(`${r.date}T12:00:00Z`).getTime() -
                  new Date(`${todayIso}T12:00:00Z`).getTime()) /
                  86400_000
              );
              return (
                <span
                  key={r.id}
                  className="inline-flex items-center gap-1.5 rounded-full border-[1.5px] border-[#1E1B18] bg-white px-2.5 py-0.5 font-bold text-[#1E1B18]"
                >
                  <span>{r.name}</span>
                  <span className="text-slop-accent">({r.distance})</span>
                  <span className="font-mono-num text-[10px] text-stone-500">
                    {formatShortDate(r.date)} · {d === 0 ? 'TODAY' : `${d}d`}
                  </span>
                </span>
              );
            })}
          </div>
          <button
            type="button"
            onClick={onOpenRaces}
            className="slop-btn rounded-xl bg-white px-3 py-1 text-xs font-bold text-[#1E1B18] hover:bg-slop-canvas"
          >
            Race Calendar →
          </button>
        </div>
      )}

      {/* Gemini Weekly Review Card */}
      <section className="slop-card overflow-hidden rounded-3xl bg-white">
        <div className="border-b-2 border-[#1E1B18] bg-[#1E1B18] px-6 py-5 text-slop-canvas">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-stone-300">
                <span className="inline-flex items-center gap-1 rounded-full border border-slop-highlight bg-slop-highlight/15 px-2.5 py-0.5 text-slop-highlight">
                  <Sparkles className="h-3 w-3" />
                  {report.generatorMode === 'antigravity_cli'
                    ? `${report.modelUsed} · agy`
                    : report.generatorMode === 'gemini'
                      ? `Gemini (${report.modelUsed})`
                      : 'Local Preview'}
                </span>
                <span>•</span>
                <span>Reviewed {formatDateTime(report.createdAt)}</span>
                {reportSpanDays > 7 && (
                  <>
                    <span>•</span>
                    <span className="rounded-full border border-[#7CF2B8]/60 bg-[#7CF2B8]/15 px-2 py-0.5 text-[11px] font-bold text-[#7CF2B8]">
                      {reportSpanDays}d baseline
                    </span>
                  </>
                )}
                <span>•</span>
                <span className="uppercase tracking-wide text-stone-400">
                  {report.dataSource.replace('_', ' ')}
                </span>
              </div>
              <h2 className="mt-2 text-xl font-bold tracking-tight sm:text-2xl">
                {report.analysis.headline}
              </h2>
            </div>

            <div className="flex items-center gap-2">
              <span
                className={`slop-pill rounded-full px-3.5 py-1 text-xs font-bold ${loadMeta.bg} ${loadMeta.color}`}
              >
                {loadMeta.label}
              </span>
            </div>
          </div>
        </div>

        <div className="p-6">
          <div className="flex flex-col gap-6 md:flex-row md:items-center">
            <ReadinessRing
              score={report.analysis.readinessScore}
              accentColor={theme.accent}
              trackColor={theme.canvasDot}
            />
            <div className="flex-1 space-y-3">
              <p className="text-[15px] leading-relaxed text-[#1E1B18]">
                {report.analysis.executiveSummary}
              </p>
              <div className="grid gap-3 pt-1 sm:grid-cols-2">
                <div className="rounded-2xl border-[1.5px] border-[#1E1B18] bg-slop-canvas p-3.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                    Volume Assessment
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-stone-700">
                    {report.analysis.weeklyVolumeAssessment}
                  </p>
                </div>
                <div className="rounded-2xl border-[1.5px] border-[#1E1B18] bg-slop-canvas p-3.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                    Intensity Balance
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-stone-700">
                    {report.analysis.intensityDistribution}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-6 grid gap-4 md:grid-cols-3">
            <div className="rounded-2xl border-2 border-[#1E1B18] bg-[#D5FCE6]/60 p-4">
              <h3 className="flex items-center gap-1.5 font-display text-sm font-bold text-[#1E1B18]">
                <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                Highlights
              </h3>
              <ul className="mt-3 space-y-2 text-xs leading-relaxed text-stone-800">
                {report.analysis.highlights.map((item, idx) => (
                  <li key={idx} className="flex gap-2">
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full border border-[#1E1B18] bg-emerald-400" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-2xl border-2 border-[#1E1B18] bg-[#FFF1A8]/65 p-4">
              <h3 className="flex items-center gap-1.5 font-display text-sm font-bold text-[#1E1B18]">
                <AlertTriangle className="h-4 w-4 text-amber-700" />
                Watchouts
              </h3>
              <ul className="mt-3 space-y-2 text-xs leading-relaxed text-stone-800">
                {report.analysis.watchouts.map((item, idx) => (
                  <li key={idx} className="flex gap-2">
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full border border-[#1E1B18] bg-amber-400" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-2xl border-2 border-[#1E1B18] bg-[#E9E2FF]/70 p-4">
              <h3 className="flex items-center gap-1.5 font-display text-sm font-bold text-[#1E1B18]">
                <Flame className="h-4 w-4 text-violet-700" />
                Recovery &amp; Fueling
              </h3>
              <ul className="mt-3 space-y-2 text-xs leading-relaxed text-stone-800">
                {report.analysis.recoveryRecommendations.map((item, idx) => (
                  <li key={idx} className="flex gap-2">
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full border border-[#1E1B18] bg-violet-400" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border-[1.5px] border-dashed border-[#1E1B18] bg-slop-canvas px-4 py-3 text-xs text-stone-700">
            <div>
              <span className="font-bold text-[#1E1B18]">Next Week&apos;s Focus: </span>
              {report.analysis.nextWeekFocus}
            </div>
            <div className="font-medium italic text-stone-600">“{report.analysis.coachSignoff}”</div>
          </div>
        </div>
      </section>

      {/* Next Week's Training Plan */}
      <section className="slop-card rounded-3xl bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b-2 border-[#1E1B18] pb-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slop-accent">
              <Calendar className="h-3.5 w-3.5" />
              Next Week&apos;s Plan
            </div>
            <h2 className="mt-1 text-2xl font-bold text-[#1E1B18]">
              {formatShortDate(report.planStartDate)} – {formatShortDate(report.planEndDate)}
              <span className="ml-3 rounded-full border-[1.5px] border-[#1E1B18] bg-slop-highlight px-2.5 py-0.5 font-mono-num text-xs font-bold text-[#1E1B18]">
                Target: {nextWeekTargetMinutes} min ({formatMinutes(nextWeekTargetMinutes)})
                {report.analysis.nextWeekTargetDistanceKm > 0
                  ? ` · ~${formatDistance(report.analysis.nextWeekTargetDistanceKm, units)}`
                  : ''}
              </span>
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-xl border-[1.5px] border-[#1E1B18] bg-slop-canvas px-2.5 py-1.5 font-mono-num text-xs font-bold text-[#1E1B18]">
              {completedCount}/{report.analysis.plan.length} done
            </span>
            {isViewingLatest && (
              <button
                type="button"
                onClick={onOpenCoach}
                className="slop-btn bg-slop-highlight inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold text-[#1E1B18]"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                Chat with Coach
              </button>
            )}
            <button
              onClick={copyPlanAsMarkdown}
              className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-xs font-bold text-[#1E1B18] hover:bg-slop-canvas"
            >
              {copiedMarkdown ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy Markdown
                </>
              )}
            </button>
            <a
              href={`/api/reports/${report.id}/export.ics`}
              className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-[#1E1B18] px-3 py-1.5 text-xs font-bold text-[#FFFDF4] hover:bg-stone-800"
            >
              <Download className="h-3.5 w-3.5" />
              Export .ics
            </a>
          </div>
        </div>

        <div className="mt-4 divide-y-2 divide-dashed divide-stone-200">
          {report.analysis.plan.map((workout) => {
            const style = WORKOUT_STYLES[workout.workoutType] ?? WORKOUT_STYLES.easy;
            const isOpen = expandedWorkoutId === workout.id;
            const strengthAddon = normalizeStrengthAddon(workout.strengthAddon);

            return (
              <div
                key={workout.id}
                className={`py-4 transition ${workout.completed ? 'opacity-60' : ''}`}
              >
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    onClick={() => onToggleWorkout(report.id, workout.id, !workout.completed)}
                    aria-label={`Mark ${workout.title} complete`}
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border-2 border-[#1E1B18] transition ${
                      workout.completed
                        ? 'bg-[#7CF2B8] text-[#1E1B18]'
                        : 'bg-white text-transparent hover:bg-slop-highlight-soft'
                    }`}
                  >
                    <Check className="h-4 w-4 stroke-[3]" />
                  </button>

                  <div className="w-24 shrink-0">
                    <div className="font-display text-sm font-bold text-[#1E1B18]">
                      {workout.dayOfWeek}
                    </div>
                    <div className="font-mono-num text-[11px] font-semibold text-stone-500">
                      {formatShortDate(workout.date)}
                    </div>
                  </div>

                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border-[1.5px] px-3 py-0.5 text-[11px] font-bold ${style.bg} ${style.text} ${style.border}`}
                  >
                    <span className={`h-2 w-2 rounded-full border border-[#1E1B18] ${style.dot}`} />
                    {style.label}
                  </span>

                  <div className="min-w-[180px] flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-sm font-bold text-[#1E1B18] ${
                          workout.completed ? 'line-through' : ''
                        }`}
                      >
                        {workout.title}
                      </span>
                      {strengthAddon && (
                        <span className="inline-flex items-center gap-1 rounded-full border-[1.5px] border-[#1E1B18] bg-[#DDD6FE] px-2 py-0.5 text-[10px] font-bold text-[#1E1B18]">
                          <Dumbbell className="h-2.5 w-2.5" />+ Strength
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-medium text-stone-500">{workout.targetHrZone}</div>
                  </div>

                  <div className="flex items-center gap-4 text-right">
                    <div>
                      <div className="font-mono-num text-sm font-bold text-[#1E1B18]">
                        {workout.targetDurationMinutes > 0
                          ? `${workout.targetDurationMinutes} min`
                          : 'Rest'}
                      </div>
                      <div className="font-mono-num text-[11px] text-stone-500">
                        {workout.targetDistanceKm > 0
                          ? `~${formatDistance(workout.targetDistanceKm, units)} · `
                          : ''}
                        {workout.targetPaceDescription}
                      </div>
                    </div>

                    <button
                      onClick={() => setExpandedWorkoutId(isOpen ? null : workout.id)}
                      className="rounded-xl border-[1.5px] border-[#1E1B18] bg-slop-canvas p-1.5 text-[#1E1B18] transition hover:bg-slop-highlight"
                      aria-label="Toggle workout details"
                    >
                      {isOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {isOpen && (
                  <div className="mt-3 ml-10 grid gap-3 rounded-2xl border-2 border-[#1E1B18] bg-slop-canvas p-4 text-xs sm:grid-cols-3">
                    <div>
                      <div className="font-bold uppercase tracking-wider text-stone-500">
                        Warm-up
                      </div>
                      <p className="mt-1 leading-relaxed text-stone-800">{workout.warmup}</p>
                    </div>
                    <div>
                      <div className="font-bold uppercase tracking-wider text-slop-accent">
                        Main Set
                      </div>
                      <p className="mt-1 leading-relaxed font-medium text-[#1E1B18]">
                        {workout.mainSet}
                      </p>
                    </div>
                    <div>
                      <div className="font-bold uppercase tracking-wider text-stone-500">
                        Cool-down
                      </div>
                      <p className="mt-1 leading-relaxed text-stone-800">{workout.cooldown}</p>
                    </div>
                    {strengthAddon && (
                      <div className="rounded-xl border-[1.5px] border-[#1E1B18] bg-[#E9E2FF] p-3 sm:col-span-3">
                        <div className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[#1E1B18]">
                          <Dumbbell className="h-3.5 w-3.5 text-violet-700" />
                          Strength &amp; Stability
                        </div>
                        <p className="mt-1 leading-relaxed text-[#1E1B18]">
                          {strengthAddon}
                        </p>
                      </div>
                    )}
                    <div className="border-t border-dashed border-stone-300 pt-2.5 sm:col-span-3">
                      <span className="font-bold text-slop-accent">Coach Note: </span>
                      <span className="text-stone-700">{workout.rationale}</span>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Strava Runs + Mileage Chart */}
      <div className="grid gap-6 lg:grid-cols-5">
        <section className="slop-card rounded-3xl bg-white p-6 lg:col-span-2">
          <h3 className="text-lg font-bold text-[#1E1B18]">Weekly Time on Feet</h3>
          <p className="mt-0.5 text-xs font-medium text-stone-500">
            Minutes per Strava run
          </p>
          <div className="mt-4 h-60 w-full">
            {chartData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="4 4" stroke={theme.canvasDot} vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#57534E' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: '#57534E' }} axisLine={false} tickLine={false} />
                  <Tooltip
                    cursor={{ fill: theme.highlightSoft }}
                    contentStyle={{
                      borderRadius: 14,
                      border: '2px solid #1E1B18',
                      boxShadow: '3px 3px 0px #1E1B18',
                      fontSize: 12,
                    }}
                    formatter={(value: number, _name: string, props: { payload?: { distance?: number } }) => [
                      `${value} min${props?.payload?.distance ? ` (${props.payload.distance} ${units})` : ''}`,
                      'Duration',
                    ]}
                  />
                  <Bar
                    dataKey="minutes"
                    fill={theme.accent}
                    stroke="#1E1B18"
                    strokeWidth={2}
                    radius={[10, 10, 0, 0]}
                    maxBarSize={42}
                  />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-xs font-medium text-stone-400">
                No runs logged in this window yet.
              </div>
            )}
          </div>
        </section>

        <section className="slop-card rounded-3xl bg-white p-6 lg:col-span-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-lg font-bold text-[#1E1B18]">
                {usingLiveRuns ? 'Latest Strava Runs' : 'Strava Runs Reviewed'}
              </h3>
              <p className="mt-0.5 text-xs font-medium text-stone-500">
                Click a run to inspect splits and notes
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded-full border-[1.5px] border-[#1E1B18] bg-slop-highlight-soft px-2.5 py-0.5 text-xs font-bold text-[#1E1B18]">
                {displayedRuns.length} activities
              </span>
              {isViewingLatest && (
                <button
                  type="button"
                  onClick={onSyncRunsNow}
                  disabled={isSyncingRuns}
                  className="slop-btn inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1 text-xs font-bold text-[#1E1B18] hover:bg-slop-highlight-soft disabled:opacity-60"
                >
                  <RefreshCw className={`h-3 w-3 ${isSyncingRuns ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              )}
            </div>
          </div>

          <div className="mt-4 divide-y-2 divide-dashed divide-stone-200">
            {displayedRuns.length === 0 ? (
              <p className="py-8 text-center text-xs font-medium text-stone-400">
                No runs logged in this {liveSync?.lookbackDays ?? 7}-day window yet.
              </p>
            ) : (
              displayedRuns.map((run: StravaRun) => {
                const isOpen = expandedRunId === run.id;
                return (
                  <div key={run.id} className="py-3">
                    <button
                      onClick={() => setExpandedRunId(isOpen ? null : run.id)}
                      className="flex w-full items-center justify-between gap-3 text-left"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-bold text-[#1E1B18]">
                            {run.name}
                          </span>
                          <span className="rounded-full border border-[#1E1B18] bg-[#DDF4FF] px-2 py-0.5 text-[10px] font-bold text-[#1E1B18]">
                            {run.sportType}
                          </span>
                        </div>
                        <div className="mt-0.5 text-xs font-medium text-stone-500">
                          {formatShortDate(run.startDate)} • {formatDuration(run.movingTimeSeconds)} • +
                          {formatElevation(run.totalElevationGainMeters, units)}
                        </div>
                      </div>

                      <div className="flex items-center gap-4 text-right">
                        <div>
                          <div className="font-mono-num text-sm font-bold text-[#1E1B18]">
                            {formatDistanceFromMeters(run.distanceMeters, units)}
                          </div>
                          <div className="font-mono-num text-[11px] text-stone-500">
                            {formatPace(run.averageSpeedMps, units)}
                            {run.averageHeartrate ? ` · ${Math.round(run.averageHeartrate)} bpm` : ''}
                          </div>
                        </div>
                        {isOpen ? (
                          <ChevronUp className="h-4 w-4 text-[#1E1B18]" />
                        ) : (
                          <ChevronDown className="h-4 w-4 text-[#1E1B18]" />
                        )}
                      </div>
                    </button>

                    {isOpen && (
                      <div className="mt-3 rounded-2xl border-[1.5px] border-[#1E1B18] bg-slop-canvas p-3.5 text-xs">
                        {run.description && (
                          <p className="mb-2.5 text-stone-800">
                            <span className="font-bold text-[#1E1B18]">Run Note: </span>
                            {run.description}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-3 font-medium text-stone-700">
                          {run.maxHeartrate && (
                            <span>Max HR: {Math.round(run.maxHeartrate)} bpm</span>
                          )}
                          {run.averageCadence && (
                            <span>Cadence: {Math.round(run.averageCadence * 2)} spm</span>
                          )}
                          {run.sufferScore && <span>Relative Effort: {run.sufferScore}</span>}
                          {run.perceivedExertion && <span>RPE: {run.perceivedExertion}/10</span>}
                        </div>
                        {run.splits && run.splits.length > 0 && (
                          <div className="mt-3 overflow-x-auto">
                            <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-stone-500">
                              Splits
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {run.splits.map((s) => (
                                <div
                                  key={s.splitNumber}
                                  className="rounded-xl border-[1.5px] border-[#1E1B18] bg-white px-2.5 py-1 font-mono-num text-[11px]"
                                >
                                  <span className="text-stone-400">#{s.splitNumber}</span>{' '}
                                  <span className="font-bold text-[#1E1B18]">
                                    {formatPace(s.averageSpeedMps, units)}
                                  </span>
                                  {s.averageHeartrate && (
                                    <span className="ml-1 font-semibold text-rose-600">
                                      {Math.round(s.averageHeartrate)}♥
                                    </span>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
