import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Dumbbell,
  Pencil,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import type {
  AppSettings,
  LiveRunsSyncState,
  MatchedSyncedRun,
  PlannedWorkout,
  RaceEvent,
  StravaRun,
  UnitPreference,
  WeeklyReportRecord,
} from '../../shared/types';
import {
  formatDistance,
  formatDistanceFromMeters,
  formatDuration,
  formatElevation,
  formatMinutes,
  formatPace,
  formatShortDate,
  getReportSpanDays,
  getTodayIsoInTimezone,
  WORKOUT_STYLES,
} from '../lib/format';
import {
  hasSeparateStrengthAddon,
  isRunWorkoutType,
  isStrengthTrainingCompleted,
  isWorkoutFullyComplete,
  normalizeStrengthAddon,
} from '../../shared/workoutUtils';
import { getThemePalette } from '../lib/themes';
import { MarkdownContent } from './MarkdownContent';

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
  onToggleStrength: (reportId: string, workoutId: string, strengthCompleted: boolean) => void;
  onRevertRunCorrection?: (runId: string) => Promise<void>;
}

function getPrimaryActionLabel(workout: PlannedWorkout, compact = false): string {
  if (workout.workoutType === 'strength') {
    if (isStrengthTrainingCompleted(workout)) {
      return compact ? '✓ Strength' : 'Strength Completed';
    }
    return compact ? 'Mark Strength' : 'Mark Strength Complete';
  }
  if (isRunWorkoutType(workout.workoutType)) {
    if (workout.completed) {
      if (workout.matchedRun) {
        return compact ? '✓ Synced' : 'Run Synced';
      }
      return compact ? '✓ Done' : 'Run Completed';
    }
    return compact ? 'Check Off' : 'Complete Run';
  }
  if (workout.completed) {
    return compact ? '✓ Done' : 'Completed';
  }
  return compact ? 'Check Off' : 'Mark Complete';
}

function MatchedRunBanner({
  matchedRun,
  units,
  compact = false,
}: {
  matchedRun: MatchedSyncedRun;
  units: UnitPreference;
  compact?: boolean;
}) {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-2xl bg-emerald-50/90 text-emerald-950 ring-1 ring-emerald-200/80 ${
        compact ? 'px-3 py-2 text-[11px]' : 'px-4 py-2.5 text-xs'
      }`}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white">
          <Check className="h-2.5 w-2.5 stroke-[3]" />
        </span>
        <span className="shrink-0 font-bold text-emerald-800">Matched Synced Run:</span>
        <span className="truncate font-semibold text-emerald-950">{matchedRun.name}</span>
      </div>
      <div className="font-mono-num flex shrink-0 flex-wrap items-center gap-2 font-semibold text-emerald-900">
        <span>{formatDistanceFromMeters(matchedRun.distanceMeters, units)}</span>
        <span className="text-emerald-400">·</span>
        <span>{formatDuration(matchedRun.movingTimeSeconds)}</span>
        {matchedRun.averageSpeedMps > 0 && (
          <>
            <span className="text-emerald-400">·</span>
            <span>{formatPace(matchedRun.averageSpeedMps, units)}</span>
          </>
        )}
        {typeof matchedRun.averageHeartrate === 'number' && matchedRun.averageHeartrate > 0 && (
          <>
            <span className="text-emerald-400">·</span>
            <span>{Math.round(matchedRun.averageHeartrate)} bpm</span>
          </>
        )}
      </div>
    </div>
  );
}

function StrengthAddonCard({
  content,
  completed,
  onToggle,
  showToggle = true,
  size = 'md',
}: {
  content: string;
  completed: boolean;
  onToggle?: () => void;
  showToggle?: boolean;
  size?: 'sm' | 'md' | 'lg';
}) {
  const containerPad =
    size === 'lg'
      ? 'mt-3.5 rounded-2xl p-4 text-sm'
      : size === 'md'
        ? 'mt-3 rounded-2xl px-4 py-3 text-xs'
        : 'rounded-xl px-3 py-2.5 text-xs';

  return (
    <div
      className={`${containerPad} leading-relaxed transition ${
        showToggle && completed
          ? 'bg-emerald-50/75 text-emerald-950 ring-1 ring-emerald-200/70'
          : 'bg-violet-50 text-violet-950'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className={`inline-flex items-center gap-1.5 font-bold uppercase tracking-wider ${
            size === 'lg' ? 'text-xs' : 'text-[11px]'
          } ${showToggle && completed ? 'text-emerald-800' : 'text-violet-800'}`}
        >
          <Dumbbell className="h-3.5 w-3.5" />
          <span>Strength &amp; Stability</span>
        </div>
        {showToggle && onToggle && (
          <button
            type="button"
            onClick={onToggle}
            className={`slop-btn inline-flex items-center gap-1.5 rounded-xl font-bold transition ${
              size === 'lg' ? 'px-3 py-1.5 text-xs' : 'px-2.5 py-1 text-[11px]'
            } ${
              completed
                ? 'bg-emerald-600 text-white'
                : 'bg-violet-600 text-white hover:bg-violet-700'
            }`}
          >
            <Check className="h-3 w-3 stroke-[3]" />
            {completed ? 'Strength Completed' : 'Mark Complete'}
          </button>
        )}
      </div>
      <MarkdownContent
        content={content}
        className={`mt-1.5 leading-relaxed ${size === 'lg' ? 'text-sm' : ''} ${
          showToggle && completed ? 'opacity-70' : ''
        }`}
      />
    </div>
  );
}

function getRunSparkBars(run: StravaRun): number[] {
  if (run.splits && run.splits.length >= 2) {
    const speeds = run.splits.slice(0, 8).map((s) => s.averageSpeedMps || 0);
    const min = Math.min(...speeds);
    const max = Math.max(...speeds);
    const span = Math.max(0.15, max - min);
    return speeds.map((sp) => Math.round(32 + ((sp - min) / span) * 64));
  }
  // Fallback subtle bar rhythm proportional to moving time
  const base = Math.min(92, Math.max(38, Math.round((run.movingTimeSeconds / 5400) * 85)));
  return [Math.max(28, base - 14), Math.max(32, base - 4), base, Math.max(34, base - 8)];
}

export function DashboardView({
  report,
  settings,
  races,
  liveSync,
  isViewingLatest,
  isGenerating,
  onReturnToLatest,
  onOpenRaces,
  onGenerateReview,
  onToggleWorkout,
  onToggleStrength,
  onRevertRunCorrection,
}: DashboardViewProps) {
  const [selectedDayIndex, setSelectedDayIndex] = useState(0);
  const [mobilePlanMode, setMobilePlanMode] = useState<'day' | 'all'>('day');
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [revertingRunId, setRevertingRunId] = useState<string | null>(null);
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);

  const todayIso = useMemo(
    () => getTodayIsoInTimezone(settings.schedule.timezone),
    [settings.schedule.timezone]
  );

  const nextRace = useMemo(() => {
    const upcoming = races.filter((r) => r.date >= todayIso);
    return upcoming[0] ?? null;
  }, [races, todayIso]);

  const nextRaceDays = useMemo(() => {
    if (!nextRace) return null;
    return Math.round(
      (new Date(`${nextRace.date}T12:00:00Z`).getTime() -
        new Date(`${todayIso}T12:00:00Z`).getTime()) /
        86400_000
    );
  }, [nextRace, todayIso]);

  const units = settings.athlete.units;
  const theme = getThemePalette(settings.themeColor);
  const usingLiveRuns = isViewingLatest && liveSync !== null;
  const displayedRuns: StravaRun[] = usingLiveRuns
    ? liveSync.runs
    : (report?.runsSnapshot ?? []);

  const plan = report?.analysis.plan ?? [];

  // Auto-select today's workout (or first incomplete workout) whenever the active report changes
  useEffect(() => {
    if (plan.length === 0) {
      setSelectedDayIndex(0);
      return;
    }
    const todayIdx = plan.findIndex((w) => w.date === todayIso);
    if (todayIdx >= 0) {
      setSelectedDayIndex(todayIdx);
      return;
    }
    const nextOpenIdx = plan.findIndex((w) => !isWorkoutFullyComplete(w));
    setSelectedDayIndex(nextOpenIdx >= 0 ? nextOpenIdx : 0);
  }, [report?.id, plan.length, todayIso]);

  const spotlightIndex = useMemo(() => {
    if (plan.length === 0) return -1;
    const todayIdx = plan.findIndex((w) => w.date === todayIso);
    if (todayIdx >= 0) return todayIdx;
    const nextOpenIdx = plan.findIndex((w) => !isWorkoutFullyComplete(w));
    return nextOpenIdx >= 0 ? nextOpenIdx : 0;
  }, [plan, todayIso]);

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

  const completedCount = useMemo(() => plan.filter((w) => w.completed).length, [plan]);

  const strengthProgress = useMemo(() => {
    let total = 0;
    let completed = 0;
    for (const w of plan) {
      if (w.workoutType === 'strength') {
        total++;
        if (isStrengthTrainingCompleted(w)) completed++;
      } else if (hasSeparateStrengthAddon(w)) {
        total++;
        if (w.strengthCompleted) completed++;
      }
    }
    return { total, completed };
  }, [plan]);

  const matchedWorkoutByRunId = useMemo(() => {
    const map = new Map<string, PlannedWorkout>();
    for (const w of plan) {
      if (w.matchedRun?.runId) {
        map.set(w.matchedRun.runId, w);
      }
    }
    return map;
  }, [plan]);

  const maxPlanDuration = useMemo(() => {
    return Math.max(45, ...plan.map((w) => w.targetDurationMinutes || 0));
  }, [plan]);

  const copyPlanAsMarkdown = async () => {
    if (!report) return;
    const lines = [
      `# SlopMiles Weekly Plan (${report.planStartDate} to ${report.planEndDate})`,
      `> **Coach Summary:** ${report.analysis.headline}`,
      `> **Next Week Focus:** ${report.analysis.nextWeekFocus} | **Target Volume:** ${nextWeekTargetMinutes} min (${formatMinutes(nextWeekTargetMinutes)})`,
      '',
      ...report.analysis.plan.map((w: PlannedWorkout) => {
        const dur = w.targetDurationMinutes > 0 ? `${w.targetDurationMinutes} min` : 'Rest';
        const dist =
          w.targetDistanceKm > 0 ? ` · ~${formatDistance(w.targetDistanceKm, units)}` : '';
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
      <div className="slop-surface mx-auto max-w-xl rounded-3xl p-8 text-center sm:p-12">
        <div
          className="mx-auto mb-5 h-20 w-20 overflow-hidden rounded-3xl shadow-sm sm:h-24 sm:w-24"
          style={{ backgroundColor: theme.highlight }}
        >
          <img
            src={theme.mascotSrc}
            alt="SlopMiles mascot"
            className="h-full w-full scale-105 object-cover"
          />
        </div>
        <h1 className="font-display text-2xl font-bold text-[#1F1D1A] sm:text-3xl">
          No weekly plan yet
        </h1>
        <p className="mx-auto mt-2 max-w-sm text-sm text-stone-500">
          Pull your recent runs to build your next 7-day plan.
        </p>
        <button
          type="button"
          onClick={onGenerateReview}
          disabled={isGenerating}
          className="slop-btn bg-slop-accent mt-6 inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm font-bold text-white shadow-sm disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${isGenerating ? 'animate-spin' : ''}`} />
          {isGenerating ? 'Generating...' : 'Run Weekly Review'}
        </button>
      </div>
    );
  }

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
  const activeReviewModel = settings.agyModel;

  const spotlightWorkout = spotlightIndex >= 0 ? plan[spotlightIndex] : null;
  const spotlightStyle = spotlightWorkout
    ? (WORKOUT_STYLES[spotlightWorkout.workoutType] ?? WORKOUT_STYLES.easy)
    : WORKOUT_STYLES.easy;
  const spotlightStrength = spotlightWorkout
    ? normalizeStrengthAddon(spotlightWorkout.strengthAddon)
    : null;
  const spotlightHasSeparateStrength = spotlightWorkout
    ? hasSeparateStrengthAddon(spotlightWorkout)
    : false;
  const spotlightIsToday = spotlightWorkout?.date === todayIso;

  const clampedSelectedIdx = Math.min(Math.max(0, selectedDayIndex), Math.max(0, plan.length - 1));
  const hasAnyRunHr = displayedRuns.some((r) => Boolean(r.averageHeartrate));
  const selectedWorkout = plan[clampedSelectedIdx] ?? null;
  const selectedStyle = selectedWorkout
    ? (WORKOUT_STYLES[selectedWorkout.workoutType] ?? WORKOUT_STYLES.easy)
    : WORKOUT_STYLES.easy;
  const selectedStrength = selectedWorkout
    ? normalizeStrengthAddon(selectedWorkout.strengthAddon)
    : null;
  const selectedHasSeparateStrength = selectedWorkout
    ? hasSeparateStrengthAddon(selectedWorkout)
    : false;

  const stepSelectedDay = (delta: number) => {
    if (plan.length === 0) return;
    setSelectedDayIndex((prev) => (prev + delta + plan.length) % plan.length);
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* ==================== HEADER ROW: WEEK DATE + INLINE WEEKLY VOLUME BANNER ==================== */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:gap-5">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 lg:flex-col lg:items-start lg:justify-center lg:gap-1">
          <div className="min-w-0">
            <h1 className="font-display whitespace-nowrap text-2xl font-bold text-[#1F1D1A] sm:text-3xl">
              {formatShortDate(report.planStartDate)} – {formatShortDate(report.planEndDate)}
            </h1>
            {!isViewingLatest && (
              <div className="mt-0.5 text-xs font-medium text-stone-500">Archived week</div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {nextRace && (
              <button
                type="button"
                onClick={onOpenRaces}
                className="slop-btn inline-flex items-center gap-1.5 rounded-2xl bg-slop-soft-tint px-3 py-1.5 text-xs font-bold text-slop-accent lg:hidden"
              >
                <span className="max-w-[130px] truncate">{nextRace.name}</span>
                <span className="font-mono-num rounded-full bg-white px-1.5 py-0.5 text-[10px] text-[#1F1D1A]">
                  {nextRaceDays === 0 ? 'Today' : `${nextRaceDays}d`}
                </span>
              </button>
            )}
            {!isViewingLatest && (
              <button
                type="button"
                onClick={onReturnToLatest}
                className="slop-btn rounded-xl bg-white px-3 py-1 text-xs font-bold text-[#1F1D1A] shadow-2xs"
              >
                Current Week
              </button>
            )}
          </div>
        </div>

        {/* Inline Weekly Volume & Stats Banner */}
        <section className="slop-surface min-w-0 flex-1 rounded-3xl px-4 py-3.5 sm:px-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-5">
            {/* Volume Progress */}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2.5 gap-y-0.5">
                <div className="flex flex-wrap items-baseline gap-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                    {isArchivedMultiWeek ? 'Avg Vol' : 'Weekly Vol'}
                  </span>
                  <span className="font-mono-num text-xl font-bold text-[#1F1D1A] sm:text-2xl">
                    {weeklyEquivalentMinutes}{' '}
                    <span className="text-xs font-semibold text-stone-400">min</span>
                  </span>
                  <span className="text-[11px] font-medium text-stone-500">
                    ({formatMinutes(loggedMinutes)}
                    {isArchivedMultiWeek ? ` / ${reportSpanDays}d` : ''})
                  </span>
                </div>

                {coachTargetMinutes > 0 && (
                  <span className="font-mono-num text-[11px] font-bold text-slop-accent">
                    {targetPct}% of {coachTargetMinutes}m
                  </span>
                )}
              </div>

              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#EFECE3]">
                <div
                  className="bg-slop-accent h-full rounded-full transition-all duration-500"
                  style={{ width: `${Math.min(100, targetPct)}%` }}
                />
              </div>
            </div>

            {/* Horizontal Stat Strip */}
            <div className="grid shrink-0 grid-cols-3 gap-3 border-t border-black/[0.06] pt-2.5 text-xs sm:gap-5 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
              <div className="min-w-0">
                <div className="text-[10px] font-medium text-stone-400">Distance</div>
                <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-[#1F1D1A] sm:text-sm">
                  {formatDistance(displayedStats.totalDistanceKm, units)}
                </div>
                <div className="text-[10px] text-stone-500">
                  {displayedStats.runsCount} {displayedStats.runsCount === 1 ? 'run' : 'runs'}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] font-medium text-stone-400">Avg Pace</div>
                <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-[#1F1D1A] sm:text-sm">
                  {formatPace(avgSpeedMps, units)}
                </div>
                <div className="text-[10px] text-stone-500">
                  {usingLiveRuns ? `last ${liveSync.lookbackDays}d` : 'reviewed'}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] font-medium text-stone-400">Avg HR</div>
                <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-[#1F1D1A] sm:text-sm">
                  {displayedStats.avgHeartrate
                    ? `${Math.round(displayedStats.avgHeartrate)} bpm`
                    : '—'}
                </div>
                <div className="truncate text-[10px] text-stone-500">
                  +{formatElevation(displayedStats.totalElevationMeters, units)}
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Preview Mode Banner */}
      {report.generatorMode === 'demo_fallback' && (
        <div className="slop-surface flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-slop-highlight-soft px-4 py-3 text-xs text-[#1F1D1A] sm:text-sm">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-slop-accent" />
            <span className="min-w-0 break-words">
              <strong>Preview Mode:</strong> Run a live review with{' '}
              <strong>{activeReviewModel}</strong>.
            </span>
          </div>
          <button
            type="button"
            onClick={onGenerateReview}
            disabled={isGenerating}
            className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold text-white disabled:opacity-60"
          >
            {isGenerating && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
            {isGenerating ? 'Generating...' : 'Run Live Review'}
          </button>
        </div>
      )}

      {/* ==================== TODAY'S / NEXT WORKOUT HERO CARD (FULL DETAIL) ==================== */}
      {spotlightWorkout && (
        <section className="slop-surface rounded-3xl p-5 sm:p-7">
          {/* Header Row */}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="whitespace-nowrap rounded-full bg-slop-soft-tint px-3 py-1 text-xs font-bold text-slop-accent">
                  {spotlightIsToday
                    ? `Today · ${spotlightWorkout.dayOfWeek}, ${formatShortDate(spotlightWorkout.date)}`
                    : `Up Next · ${spotlightWorkout.dayOfWeek}, ${formatShortDate(spotlightWorkout.date)}`}
                </span>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-bold ${spotlightStyle.bg} ${spotlightStyle.text}`}
                >
                  {spotlightStyle.label}
                </span>
                {spotlightWorkout.matchedRun && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-900">
                    <Check className="h-3.5 w-3.5 stroke-[2.8]" />
                    Synced Run
                  </span>
                )}
                {spotlightHasSeparateStrength && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-bold ${
                      spotlightWorkout.strengthCompleted
                        ? 'bg-emerald-100 text-emerald-900'
                        : 'bg-violet-100 text-violet-900'
                    }`}
                  >
                    <Dumbbell className="h-3.5 w-3.5" />
                    {spotlightWorkout.strengthCompleted ? 'Strength Done' : 'Strength Add-on'}
                  </span>
                )}
              </div>

              <h2
                className={`font-display mt-3 break-words text-2xl font-bold text-[#1F1D1A] sm:text-3xl ${
                  isWorkoutFullyComplete(spotlightWorkout) ? 'line-through opacity-55' : ''
                }`}
              >
                {spotlightWorkout.title}
              </h2>

              {/* Complete Key Metrics Row (always visible on all viewports) */}
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                <span className="font-mono-num rounded-xl bg-slop-canvas px-3 py-1.5 font-bold text-[#1F1D1A]">
                  {spotlightWorkout.targetDurationMinutes > 0
                    ? `${spotlightWorkout.targetDurationMinutes} min`
                    : 'Rest Day'}
                </span>
                {spotlightWorkout.targetDistanceKm > 0 && (
                  <span className="font-mono-num rounded-xl bg-slop-canvas px-3 py-1.5 font-semibold text-stone-700">
                    ~{formatDistance(spotlightWorkout.targetDistanceKm, units)}
                  </span>
                )}
                {spotlightWorkout.targetPaceDescription && (
                  <span className="font-mono-num rounded-xl bg-slop-canvas px-3 py-1.5 font-semibold text-stone-700">
                    {spotlightWorkout.targetPaceDescription}
                  </span>
                )}
                {spotlightWorkout.targetHrZone && (
                  <span className="rounded-xl bg-slop-canvas px-3 py-1.5 font-semibold text-stone-600">
                    {spotlightWorkout.targetHrZone}
                  </span>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-3">
              <div
                className="hidden h-16 w-16 shrink-0 overflow-hidden rounded-3xl shadow-xs sm:block"
                style={{ backgroundColor: theme.highlight }}
              >
                <img
                  src={theme.mascotSrc}
                  alt="SlopMiles mascot"
                  className="h-full w-full scale-105 object-cover"
                />
              </div>

              <button
                type="button"
                onClick={() =>
                  spotlightWorkout.workoutType === 'strength'
                    ? onToggleStrength(
                        report.id,
                        spotlightWorkout.id,
                        !isStrengthTrainingCompleted(spotlightWorkout)
                      )
                    : onToggleWorkout(report.id, spotlightWorkout.id, !spotlightWorkout.completed)
                }
                title={
                  spotlightWorkout.matchedRun
                    ? `Matched to "${spotlightWorkout.matchedRun.name}" — click to mark incomplete`
                    : undefined
                }
                className={`slop-btn inline-flex w-full items-center justify-center gap-2 rounded-2xl px-5 py-3 text-xs font-bold text-white shadow-xs sm:w-auto sm:text-sm ${
                  spotlightWorkout.completed
                    ? 'bg-emerald-500'
                    : spotlightWorkout.workoutType === 'strength'
                      ? 'bg-violet-600 hover:bg-violet-700'
                      : 'bg-slop-accent'
                }`}
              >
                {spotlightWorkout.workoutType === 'strength' && !spotlightWorkout.completed ? (
                  <Dumbbell className="h-4 w-4" />
                ) : (
                  <Check className="h-4 w-4 stroke-[2.8]" />
                )}
                {getPrimaryActionLabel(spotlightWorkout)}
              </button>
            </div>
          </div>

          {spotlightWorkout.matchedRun && (
            <div className="mt-4">
              <MatchedRunBanner matchedRun={spotlightWorkout.matchedRun} units={units} />
            </div>
          )}

          {/* Full Workout Breakdown (Warm-up, Main Set, Cool-down — Markdown rendered) */}
          <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="rounded-2xl bg-slop-canvas p-4">
              <div className="text-[11px] font-bold uppercase tracking-wider text-stone-400">
                Warm-up
              </div>
              <MarkdownContent
                content={spotlightWorkout.warmup}
                className="mt-1.5 text-sm leading-relaxed text-stone-700"
              />
            </div>

            <div className="rounded-2xl bg-slop-soft-tint/70 p-4 ring-1 ring-slop-accent/15">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                Main Set
              </div>
              <MarkdownContent
                content={spotlightWorkout.mainSet}
                className="mt-1.5 text-sm font-medium leading-relaxed text-[#1F1D1A]"
              />
            </div>

            <div className="rounded-2xl bg-slop-canvas p-4">
              <div className="text-[11px] font-bold uppercase tracking-wider text-stone-400">
                Cool-down
              </div>
              <MarkdownContent
                content={spotlightWorkout.cooldown}
                className="mt-1.5 text-sm leading-relaxed text-stone-700"
              />
            </div>
          </div>

          {/* Full Strength & Stability Add-on */}
          {spotlightStrength && (
            <StrengthAddonCard
              content={spotlightStrength}
              completed={Boolean(spotlightWorkout.strengthCompleted)}
              showToggle={spotlightHasSeparateStrength}
              onToggle={() =>
                onToggleStrength(
                  report.id,
                  spotlightWorkout.id,
                  !spotlightWorkout.strengthCompleted
                )
              }
              size="lg"
            />
          )}

          {/* Athlete Notes (if present) */}
          {spotlightWorkout.athleteNotes && (
            <div className="mt-3.5 rounded-2xl bg-slop-canvas/80 px-4 py-3 text-xs leading-relaxed text-stone-700 sm:text-sm">
              <strong className="text-[#1F1D1A]">Your Notes: </strong>
              {spotlightWorkout.athleteNotes}
            </div>
          )}

          {/* Coach Rationale */}
          {spotlightWorkout.rationale && (
            <div className="mt-4 border-t border-black/[0.06] pt-3.5 text-xs leading-relaxed text-stone-600 sm:text-sm">
              <span className="font-bold text-[#1F1D1A]">Coach&apos;s Note: </span>
              <span className="italic">{spotlightWorkout.rationale}</span>
            </div>
          )}
        </section>
      )}

      {/* ==================== THIS WEEK'S PLAN (MOBILE-FIRST + DESKTOP EFFORT WAVE) ==================== */}
      <section className="slop-surface rounded-3xl p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-lg font-bold text-[#1F1D1A] sm:text-xl">
                This Week&apos;s Plan
              </h2>
              <span
                title="Plan days completed (runs, rest, cross-train, and dedicated strength days)"
                className="font-mono-num rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[11px] font-bold text-stone-600"
              >
                {completedCount}/{plan.length} days
              </span>
              {strengthProgress.total > 0 && (
                <span
                  title="Strength training sessions completed"
                  className={`font-mono-num inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                    strengthProgress.completed === strengthProgress.total
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-violet-100 text-violet-800'
                  }`}
                >
                  <Dumbbell className="h-3 w-3" />
                  {strengthProgress.completed}/{strengthProgress.total}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-stone-500">
              {formatShortDate(report.planStartDate)} – {formatShortDate(report.planEndDate)} ·
              Target {nextWeekTargetMinutes}m ({formatMinutes(nextWeekTargetMinutes)})
            </p>
          </div>

          <div className="flex items-center gap-2">
            {/* Mobile Day | All 7 Toggle */}
            <div className="flex rounded-xl bg-black/[0.05] p-0.5 text-[11px] font-bold lg:hidden">
              <button
                type="button"
                onClick={() => setMobilePlanMode('day')}
                className={`rounded-lg px-2.5 py-1 transition ${
                  mobilePlanMode === 'day'
                    ? 'bg-white text-[#1F1D1A] shadow-2xs'
                    : 'text-stone-500'
                }`}
              >
                Day
              </button>
              <button
                type="button"
                onClick={() => setMobilePlanMode('all')}
                className={`rounded-lg px-2.5 py-1 transition ${
                  mobilePlanMode === 'all'
                    ? 'bg-white text-[#1F1D1A] shadow-2xs'
                    : 'text-stone-500'
                }`}
              >
                All {plan.length}
              </button>
            </div>

            <button
              type="button"
              onClick={copyPlanAsMarkdown}
              className="slop-btn hidden items-center gap-1.5 rounded-xl bg-black/[0.05] px-3 py-1.5 text-xs font-bold text-stone-700 hover:bg-black/[0.09] sm:inline-flex"
            >
              {copiedMarkdown ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy MD
                </>
              )}
            </button>
            <a
              href={`/api/reports/${report.id}/export.ics`}
              className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-[#1F1D1A] px-3 py-1.5 text-xs font-bold text-white hover:bg-stone-800"
            >
              <Download className="h-3.5 w-3.5" />
              <span>.ics</span>
            </a>
          </div>
        </div>

        {/* MOBILE VIEW (< lg) */}
        <div className="mt-4 lg:hidden">
          {mobilePlanMode === 'day' ? (
            <>
              {/* Single-row 7-day thumb-friendly strip */}
              <div
                className="grid gap-1"
                style={{ gridTemplateColumns: `repeat(${Math.max(1, plan.length)}, minmax(0, 1fr))` }}
              >
                {plan.map((w, idx) => {
                  const active = idx === clampedSelectedIdx;
                  const style = WORKOUT_STYLES[w.workoutType] ?? WORKOUT_STYLES.easy;
                  const dayNum = w.date.slice(8, 10).replace(/^0/, '');
                  const isToday = w.date === todayIso;
                  return (
                    <button
                      key={w.id}
                      type="button"
                      onClick={() => setSelectedDayIndex(idx)}
                      className={`flex flex-col items-center rounded-2xl py-2 transition ${
                        active
                          ? 'bg-slop-accent text-white shadow-sm'
                          : 'bg-slop-canvas text-[#1F1D1A]'
                      }`}
                    >
                      <span
                        className={`text-[10px] font-bold ${
                          active
                            ? 'text-white/85'
                            : isToday
                              ? 'text-slop-accent'
                              : 'text-stone-500'
                        }`}
                      >
                        {w.dayOfWeek.slice(0, 1)}
                      </span>
                      <span className="font-mono-num mt-0.5 text-xs font-bold">{dayNum}</span>
                      <span className="mt-1 flex h-2.5 items-center justify-center gap-0.5">
                        {w.completed ? (
                          <Check
                            className={`h-3 w-3 stroke-[3] ${
                              active ? 'text-white' : 'text-emerald-600'
                            }`}
                          />
                        ) : (
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: active ? '#FFFFFF' : style.hex }}
                          />
                        )}
                        {hasSeparateStrengthAddon(w) && (
                          <span
                            title={
                              w.strengthCompleted
                                ? 'Strength add-on completed'
                                : 'Strength add-on pending'
                            }
                            className={`h-1.5 w-1.5 rounded-full ${
                              active
                                ? w.strengthCompleted
                                  ? 'bg-emerald-200'
                                  : 'bg-white/75'
                                : w.strengthCompleted
                                  ? 'bg-emerald-500'
                                  : 'bg-violet-500'
                            }`}
                          />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Focused Day Detail Card directly beneath */}
              {selectedWorkout && (
                <div
                  key={selectedWorkout.id}
                  className="slop-msg-in mt-3 rounded-2xl bg-slop-canvas p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="font-display text-sm font-bold text-[#1F1D1A]">
                        {selectedWorkout.dayOfWeek.slice(0, 3)},{' '}
                        {formatShortDate(selectedWorkout.date)}
                      </span>
                      {selectedWorkout.date === todayIso && (
                        <span className="bg-slop-accent rounded-full px-2 py-0.5 text-[10px] font-bold text-white">
                          Today
                        </span>
                      )}
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${selectedStyle.bg} ${selectedStyle.text}`}
                      >
                        {selectedStyle.label}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => stepSelectedDay(-1)}
                        aria-label="Previous day"
                        className="flex h-7 w-7 items-center justify-center rounded-xl bg-white text-stone-600 shadow-2xs"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => stepSelectedDay(1)}
                        aria-label="Next day"
                        className="flex h-7 w-7 items-center justify-center rounded-xl bg-white text-stone-600 shadow-2xs"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <h3
                    className={`font-display mt-2 text-base font-bold text-[#1F1D1A] ${
                      isWorkoutFullyComplete(selectedWorkout) ? 'line-through opacity-55' : ''
                    }`}
                  >
                    {selectedWorkout.title}
                  </h3>
                  <div className="font-mono-num mt-1 text-xs font-semibold text-stone-600">
                    {selectedWorkout.targetDurationMinutes > 0
                      ? `${selectedWorkout.targetDurationMinutes} min`
                      : 'Rest'}
                    {selectedWorkout.targetDistanceKm > 0
                      ? ` · ~${formatDistance(selectedWorkout.targetDistanceKm, units)}`
                      : ''}
                    {selectedWorkout.targetPaceDescription
                      ? ` · ${selectedWorkout.targetPaceDescription}`
                      : ''}
                  </div>
                  {selectedWorkout.targetHrZone && (
                    <div className="mt-0.5 text-[11px] text-stone-500">
                      {selectedWorkout.targetHrZone}
                    </div>
                  )}

                  {selectedWorkout.matchedRun && (
                    <div className="mt-2.5">
                      <MatchedRunBanner
                        matchedRun={selectedWorkout.matchedRun}
                        units={units}
                        compact
                      />
                    </div>
                  )}

                  <div className="mt-3 space-y-2.5 rounded-2xl bg-white p-3.5 text-xs">
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                        Warm-up
                      </div>
                      <MarkdownContent
                        content={selectedWorkout.warmup}
                        className="mt-0.5 leading-relaxed text-stone-700"
                      />
                    </div>
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wider text-slop-accent">
                        Main Set
                      </div>
                      <MarkdownContent
                        content={selectedWorkout.mainSet}
                        className="mt-0.5 font-medium leading-relaxed text-[#1F1D1A]"
                      />
                    </div>
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                        Cool-down
                      </div>
                      <MarkdownContent
                        content={selectedWorkout.cooldown}
                        className="mt-0.5 leading-relaxed text-stone-700"
                      />
                    </div>
                    {selectedStrength && (
                      <StrengthAddonCard
                        content={selectedStrength}
                        completed={Boolean(selectedWorkout.strengthCompleted)}
                        showToggle={selectedHasSeparateStrength}
                        onToggle={() =>
                          onToggleStrength(
                            report.id,
                            selectedWorkout.id,
                            !selectedWorkout.strengthCompleted
                          )
                        }
                        size="sm"
                      />
                    )}
                  </div>

                  <div className="mt-3 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                    <p className="min-w-0 flex-1 text-[11px] italic text-stone-500">
                      {selectedWorkout.rationale}
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        selectedWorkout.workoutType === 'strength'
                          ? onToggleStrength(
                              report.id,
                              selectedWorkout.id,
                              !isStrengthTrainingCompleted(selectedWorkout)
                            )
                          : onToggleWorkout(
                              report.id,
                              selectedWorkout.id,
                              !selectedWorkout.completed
                            )
                      }
                      className={`slop-btn w-full shrink-0 rounded-xl px-3.5 py-2 text-center text-xs font-bold sm:w-auto ${
                        selectedWorkout.completed
                          ? 'bg-emerald-100 text-emerald-900'
                          : selectedWorkout.workoutType === 'strength'
                            ? 'bg-violet-600 text-white'
                            : 'bg-slop-accent text-white'
                      }`}
                    >
                      {getPrimaryActionLabel(selectedWorkout, true)}
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            /* Mobile Compact All-7 Vertical List */
            <div className="slop-msg-in divide-y divide-black/[0.06]">
              {plan.map((w, idx) => {
                const style = WORKOUT_STYLES[w.workoutType] ?? WORKOUT_STYLES.easy;
                const isToday = w.date === todayIso;
                const hasAddon = hasSeparateStrengthAddon(w);
                return (
                  <div key={w.id} className="flex items-center justify-between gap-2.5 py-3">
                    <button
                      type="button"
                      onClick={() =>
                        w.workoutType === 'strength'
                          ? onToggleStrength(report.id, w.id, !isStrengthTrainingCompleted(w))
                          : onToggleWorkout(report.id, w.id, !w.completed)
                      }
                      aria-label={
                        w.workoutType === 'strength'
                          ? `Mark ${w.title} strength complete`
                          : `Mark ${w.title} complete`
                      }
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border transition ${
                        w.completed
                          ? 'border-emerald-500 bg-emerald-500 text-white'
                          : w.workoutType === 'strength'
                            ? 'border-violet-300 bg-violet-50 text-violet-500'
                            : 'border-stone-300 bg-white text-transparent'
                      }`}
                    >
                      {w.workoutType === 'strength' && !w.completed ? (
                        <Dumbbell className="h-3.5 w-3.5" />
                      ) : (
                        <Check className="h-3.5 w-3.5 stroke-[3]" />
                      )}
                    </button>

                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDayIndex(idx);
                          setMobilePlanMode('day');
                        }}
                        className="w-full text-left"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono-num text-[11px] font-bold text-stone-400">
                            {w.dayOfWeek.slice(0, 3)} {formatShortDate(w.date)}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${style.bg} ${style.text}`}
                          >
                            {style.label}
                          </span>
                          {w.matchedRun && (
                            <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                              Synced
                            </span>
                          )}
                          {isToday && (
                            <span className="text-[10px] font-bold text-slop-accent">• Today</span>
                          )}
                        </div>
                        <div
                          className={`mt-0.5 truncate text-xs font-bold text-[#1F1D1A] ${
                            isWorkoutFullyComplete(w) ? 'line-through opacity-55' : ''
                          }`}
                        >
                          {w.title}
                        </div>
                      </button>

                      {hasAddon && (
                        <button
                          type="button"
                          onClick={() =>
                            onToggleStrength(report.id, w.id, !w.strengthCompleted)
                          }
                          className={`mt-1.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold transition ${
                            w.strengthCompleted
                              ? 'bg-emerald-100 text-emerald-900'
                              : 'bg-violet-100 text-violet-900'
                          }`}
                        >
                          {w.strengthCompleted ? (
                            <Check className="h-2.5 w-2.5 stroke-[3]" />
                          ) : (
                            <Dumbbell className="h-2.5 w-2.5" />
                          )}
                          {w.strengthCompleted ? 'Strength Done' : 'Mark Strength Complete'}
                        </button>
                      )}
                    </div>

                    <span className="font-mono-num shrink-0 text-xs font-bold text-stone-600">
                      {w.targetDurationMinutes > 0 ? `${w.targetDurationMinutes}m` : 'Rest'}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* DESKTOP VIEW (lg+): Visual Effort Wave + Focused Detail Panel */}
        <div className="mt-5 hidden lg:block">
          <div
            className="grid gap-2.5"
            style={{ gridTemplateColumns: `repeat(${Math.max(1, plan.length)}, minmax(0, 1fr))` }}
          >
            {plan.map((w, idx) => {
              const active = idx === clampedSelectedIdx;
              const style = WORKOUT_STYLES[w.workoutType] ?? WORKOUT_STYLES.easy;
              const isToday = w.date === todayIso;
              const dayNum = w.date.slice(8, 10).replace(/^0/, '');
              const barHeight =
                w.targetDurationMinutes <= 0
                  ? 10
                  : Math.max(
                      24,
                      Math.round((w.targetDurationMinutes / maxPlanDuration) * 86)
                    );

              return (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => setSelectedDayIndex(idx)}
                  className={`flex flex-col justify-between rounded-3xl p-3.5 text-left transition ${
                    active
                      ? 'bg-white shadow-md ring-2 ring-slop-accent'
                      : 'bg-slop-canvas/75 hover:bg-white hover:shadow-xs'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`font-display text-xs font-bold ${
                        isToday ? 'text-slop-accent' : 'text-[#1F1D1A]'
                      }`}
                    >
                      {w.dayOfWeek.slice(0, 3)}
                      {isToday ? ' ★' : ''}
                    </span>
                    <div className="flex items-center gap-1">
                      {hasSeparateStrengthAddon(w) && (
                        <span
                          title={
                            w.strengthCompleted
                              ? 'Strength add-on completed'
                              : 'Strength add-on pending'
                          }
                          className={`flex h-4 w-4 items-center justify-center rounded-full ${
                            w.strengthCompleted
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-violet-100 text-violet-700'
                          }`}
                        >
                          <Dumbbell className="h-2.5 w-2.5" />
                        </span>
                      )}
                      {w.completed ? (
                        <span
                          title={
                            w.matchedRun
                              ? `Synced run: ${w.matchedRun.name}`
                              : 'Workout completed'
                          }
                          className="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-white"
                        >
                          <Check className="h-2.5 w-2.5 stroke-[3]" />
                        </span>
                      ) : (
                        <span className="font-mono-num text-[11px] text-stone-400">{dayNum}</span>
                      )}
                    </div>
                  </div>

                  <div className="my-3 flex h-24 items-end">
                    <div
                      className="w-full rounded-2xl transition-all duration-300"
                      style={{
                        height: `${barHeight}px`,
                        backgroundColor:
                          w.targetDurationMinutes <= 0 ? '#E8E3D9' : style.tintHex,
                        borderBottom: `4px solid ${style.hex}`,
                      }}
                    />
                  </div>

                  <div>
                    <div
                      className={`truncate text-xs font-bold text-[#1F1D1A] ${
                        isWorkoutFullyComplete(w) ? 'line-through opacity-55' : ''
                      }`}
                    >
                      {style.label}
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono-num text-[11px] font-semibold text-stone-500">
                        {w.targetDurationMinutes > 0 ? `${w.targetDurationMinutes} min` : 'Rest'}
                      </span>
                      {w.matchedRun && (
                        <span className="text-[10px] font-bold text-emerald-700">Synced</span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {selectedWorkout && (
            <div
              key={selectedWorkout.id}
              className="slop-msg-in mt-5 rounded-3xl bg-slop-canvas p-5"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-display text-base font-bold text-[#1F1D1A]">
                      {selectedWorkout.dayOfWeek}, {formatShortDate(selectedWorkout.date)}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${selectedStyle.bg} ${selectedStyle.text}`}
                    >
                      {selectedStyle.label}
                    </span>
                    <span className="font-mono-num text-xs text-stone-500">
                      {selectedWorkout.targetDurationMinutes > 0
                        ? `${selectedWorkout.targetDurationMinutes} min`
                        : 'Rest'}
                      {selectedWorkout.targetDistanceKm > 0
                        ? ` · ~${formatDistance(selectedWorkout.targetDistanceKm, units)}`
                        : ''}
                      {selectedWorkout.targetPaceDescription
                        ? ` · ${selectedWorkout.targetPaceDescription}`
                        : ''}
                    </span>
                  </div>
                  <h3 className="font-display text-lg font-bold text-[#1F1D1A]">
                    {selectedWorkout.title}
                  </h3>
                  {selectedWorkout.targetHrZone && (
                    <div className="text-xs text-stone-500">{selectedWorkout.targetHrZone}</div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    selectedWorkout.workoutType === 'strength'
                      ? onToggleStrength(
                          report.id,
                          selectedWorkout.id,
                          !isStrengthTrainingCompleted(selectedWorkout)
                        )
                      : onToggleWorkout(
                          report.id,
                          selectedWorkout.id,
                          !selectedWorkout.completed
                        )
                  }
                  title={
                    selectedWorkout.matchedRun
                      ? `Matched to "${selectedWorkout.matchedRun.name}" — click to mark incomplete`
                      : undefined
                  }
                  className={`slop-btn inline-flex shrink-0 items-center gap-1.5 rounded-2xl px-4 py-2 text-xs font-bold ${
                    selectedWorkout.completed
                      ? 'bg-emerald-100 text-emerald-900'
                      : selectedWorkout.workoutType === 'strength'
                        ? 'bg-violet-600 text-white hover:bg-violet-700'
                        : 'bg-[#1F1D1A] text-white'
                  }`}
                >
                  {selectedWorkout.workoutType === 'strength' && !selectedWorkout.completed ? (
                    <Dumbbell className="h-3.5 w-3.5" />
                  ) : (
                    <Check className="h-3.5 w-3.5 stroke-[2.8]" />
                  )}
                  {getPrimaryActionLabel(selectedWorkout)}
                </button>
              </div>

              {selectedWorkout.matchedRun && (
                <div className="mt-3">
                  <MatchedRunBanner
                    matchedRun={selectedWorkout.matchedRun}
                    units={units}
                    compact
                  />
                </div>
              )}

              <div className="mt-4 grid grid-cols-3 gap-3 text-xs">
                <div className="rounded-2xl bg-white p-3.5">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                    Warm-up
                  </div>
                  <MarkdownContent
                    content={selectedWorkout.warmup}
                    className="mt-1 leading-relaxed text-stone-700"
                  />
                </div>
                <div className="rounded-2xl bg-white p-3.5">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slop-accent">
                    Main Set
                  </div>
                  <MarkdownContent
                    content={selectedWorkout.mainSet}
                    className="mt-1 font-medium leading-relaxed text-[#1F1D1A]"
                  />
                </div>
                <div className="rounded-2xl bg-white p-3.5">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                    Cool-down
                  </div>
                  <MarkdownContent
                    content={selectedWorkout.cooldown}
                    className="mt-1 leading-relaxed text-stone-700"
                  />
                </div>
              </div>

              {selectedStrength && (
                <StrengthAddonCard
                  content={selectedStrength}
                  completed={Boolean(selectedWorkout.strengthCompleted)}
                  showToggle={selectedHasSeparateStrength}
                  onToggle={() =>
                    onToggleStrength(
                      report.id,
                      selectedWorkout.id,
                      !selectedWorkout.strengthCompleted
                    )
                  }
                  size="md"
                />
              )}

              <p className="mt-3 text-xs italic text-stone-500">{selectedWorkout.rationale}</p>
            </div>
          )}
        </div>
      </section>

      {/* ==================== LATEST STRAVA RUNS (FULL WIDTH) ==================== */}
      <section className="slop-surface rounded-3xl p-5 sm:p-6">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-display text-lg font-bold text-[#1F1D1A] sm:text-xl">
            {usingLiveRuns ? 'Latest Strava Runs' : 'Runs Reviewed'}
          </h3>
          <span className="font-mono-num text-xs font-bold text-stone-400">
            {displayedRuns.length} {displayedRuns.length === 1 ? 'run' : 'runs'}
          </span>
        </div>

        {displayedRuns.length === 0 ? (
          <div className="mt-6 rounded-2xl border border-dashed border-black/10 bg-slop-canvas/60 py-10 text-center text-xs text-stone-500">
            No runs logged in this {liveSync?.lookbackDays ?? 7}-day window.
          </div>
        ) : (
          <div className="mt-4 flex flex-col gap-2">
            {displayedRuns.map((run) => {
              const isOpen = expandedRunId === run.id;
              const bars = getRunSparkBars(run);
              const matchedPlanWorkout = matchedWorkoutByRunId.get(run.id);

              return (
                <div
                  key={run.id}
                  className="rounded-2xl bg-slop-canvas/85 px-3.5 py-3 transition hover:bg-slop-canvas"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedRunId(isOpen ? null : run.id)}
                    className="flex w-full items-center justify-between gap-3 text-left"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1 md:flex-row md:items-center md:gap-4">
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <span className="shrink-0 whitespace-nowrap font-mono-num text-xs font-medium text-stone-500 md:w-14">
                          {formatShortDate(run.startDate)}
                        </span>
                        <span className="truncate text-sm font-bold text-[#1F1D1A]">
                          {run.name}
                        </span>
                        {matchedPlanWorkout && (
                          <span
                            title={`Matched to planned workout: ${matchedPlanWorkout.title}`}
                            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-900"
                          >
                            <Check className="h-2.5 w-2.5 stroke-[3]" />
                            Plan
                          </span>
                        )}
                        {run.correction && (
                          <span
                            title={`Corrected: ${run.correction.reason}`}
                            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900"
                          >
                            <Pencil className="h-2.5 w-2.5" />
                            Corrected
                          </span>
                        )}
                        {run.sportType && run.sportType !== 'Run' && (
                          <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-stone-600">
                            {run.sportType}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-stone-500 md:flex-nowrap md:gap-x-4">
                        <span className="whitespace-nowrap font-mono-num font-semibold text-stone-700 md:w-16 md:text-right">
                          {formatDistanceFromMeters(run.distanceMeters, units)}
                        </span>
                        <span className="whitespace-nowrap font-mono-num md:w-16 md:text-right">
                          {formatDuration(run.movingTimeSeconds)}
                        </span>
                        <span className="whitespace-nowrap font-mono-num md:w-[4.75rem] md:text-right">
                          {formatPace(run.averageSpeedMps, units)}
                        </span>
                        {hasAnyRunHr && (
                          <span
                            className={`whitespace-nowrap font-mono-num md:w-16 md:text-right ${
                              run.averageHeartrate ? '' : 'hidden md:inline'
                            }`}
                          >
                            {run.averageHeartrate ? `${Math.round(run.averageHeartrate)} bpm` : ''}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Mini Effort Sparkbars */}
                    <div
                      className="flex h-7 w-[76px] shrink-0 items-end justify-end gap-1"
                      aria-hidden="true"
                    >
                      {bars.map((h, i) => (
                        <span
                          key={i}
                          className="w-1.5 rounded-full"
                          style={{
                            height: `${h}%`,
                            backgroundColor: theme.accent,
                            opacity: 0.35 + h / 160,
                          }}
                        />
                      ))}
                    </div>
                  </button>

                  {isOpen && (
                    <div className="slop-msg-in mt-3 space-y-2.5 border-t border-black/[0.06] pt-3 text-xs">
                      {run.correction && (
                        <div className="rounded-xl bg-amber-50/90 px-3 py-2.5 text-amber-950 ring-1 ring-amber-200/80">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold">
                              <Pencil className="h-3 w-3 text-amber-700" />
                              Corrected Workout
                            </span>
                            {usingLiveRuns && onRevertRunCorrection && (
                              <button
                                type="button"
                                disabled={revertingRunId === run.id}
                                onClick={async () => {
                                  setRevertingRunId(run.id);
                                  try {
                                    await onRevertRunCorrection(run.id);
                                  } finally {
                                    setRevertingRunId(null);
                                  }
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-[11px] font-bold text-stone-700 shadow-2xs transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                              >
                                <RotateCcw className="h-3 w-3" />
                                {revertingRunId === run.id ? 'Reverting...' : 'Revert to original'}
                              </button>
                            )}
                          </div>
                          <p className="mt-1 text-[11px] leading-snug text-amber-950/90">
                            {run.correction.reason}
                          </p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-stone-600">
                            <span className="font-bold text-stone-500">Original synced:</span>
                            <span className="font-mono-num">
                              {formatDistanceFromMeters(run.correction.original.distanceMeters, units)}
                            </span>
                            <span>·</span>
                            <span className="font-mono-num">
                              {formatDuration(run.correction.original.movingTimeSeconds)}
                            </span>
                            <span>·</span>
                            <span className="font-mono-num">
                              {formatPace(run.correction.original.averageSpeedMps, units)}
                            </span>
                            {run.correction.original.averageHeartrate && (
                              <>
                                <span>·</span>
                                <span className="font-mono-num">
                                  {Math.round(run.correction.original.averageHeartrate)} bpm
                                </span>
                              </>
                            )}
                            {run.correction.original.totalElevationGainMeters > 0 && (
                              <>
                                <span>·</span>
                                <span className="font-mono-num">
                                  +{formatElevation(run.correction.original.totalElevationGainMeters, units)}
                                </span>
                              </>
                            )}
                            {run.correction.original.name !== run.name && (
                              <>
                                <span>·</span>
                                <span className="italic">“{run.correction.original.name}”</span>
                              </>
                            )}
                          </div>
                        </div>
                      )}

                      {run.description && (
                        <p className="break-words italic text-stone-600">“{run.description}”</p>
                      )}

                      <div className="flex flex-wrap gap-3 font-mono-num text-[11px] font-semibold text-stone-600">
                        <span>+{formatElevation(run.totalElevationGainMeters, units)}</span>
                        {run.maxHeartrate && <span>Max {Math.round(run.maxHeartrate)} bpm</span>}
                        {run.averageCadence && (
                          <span>{Math.round(run.averageCadence * 2)} spm</span>
                        )}
                        {run.sufferScore && <span>Effort {run.sufferScore}</span>}
                        {run.perceivedExertion && <span>RPE {run.perceivedExertion}/10</span>}
                      </div>

                      {run.splits && run.splits.length > 0 && (
                        <div className="space-y-1">
                          {run.correction &&
                            (run.correction.overrides.distanceMeters !== undefined ||
                              run.correction.overrides.movingTimeSeconds !== undefined) && (
                              <div className="text-[10px] font-semibold text-stone-400">
                                Original watch splits
                              </div>
                            )}
                          <div className="flex flex-wrap gap-1.5">
                            {run.splits.map((s) => (
                              <span
                                key={s.splitNumber}
                                className="font-mono-num rounded-xl bg-white px-2.5 py-1 text-[11px] font-semibold text-[#1F1D1A] shadow-2xs"
                              >
                                <span className="text-stone-400">#{s.splitNumber}</span>{' '}
                                {formatPace(s.averageSpeedMps, units)}
                                {s.averageHeartrate && (
                                  <span className="ml-1 text-rose-600">
                                    {Math.round(s.averageHeartrate)}♥
                                  </span>
                                )}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
