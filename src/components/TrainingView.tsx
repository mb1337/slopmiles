import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CalendarPlus,
  Check,
  ChevronDown,
  Copy,
  Dumbbell,
  Flag,
  History,
  RefreshCw,
  Sparkles,
  StickyNote,
} from 'lucide-react';
import type {
  AppSettings,
  AssessmentRecord,
  LiveRunsSyncState,
  PlannedWorkout,
  RaceEvent,
  StravaRun,
  WeeklyReportRecord,
} from '../../shared/types';
import {
  addDaysIso,
  buildTrainingWeeks,
  getDefaultDayDateForWeek,
  getDefaultTrainingWeekId,
  mergeRunsById,
  type TrainingDay,
} from '../../shared/trainingWeeks';
import {
  hasSeparateStrengthAddon,
  isStrengthTrainingCompleted,
  isWorkoutFullyComplete,
  normalizeStrengthAddon,
} from '../../shared/workoutUtils';
import { copyTextToClipboard, getScrollBehavior } from '../lib/browser';
import {
  formatDistance,
  formatDistanceFromMeters,
  formatDuration,
  formatElevation,
  formatMinutes,
  formatPace,
  formatShortDate,
  getTodayIsoInTimezone,
  WORKOUT_STYLES,
} from '../lib/format';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { CoachReviewSection } from './CoachReviewSection';
import { DayDetailContent, DayDetailPanel } from './DayDetailPanel';
import { MascotImage } from './MascotImage';
import { WeekSelector } from './WeekSelector';

interface TrainingViewProps {
  reports: WeeklyReportRecord[];
  assessments: AssessmentRecord[];
  persistedRuns: StravaRun[];
  settings: AppSettings;
  races: RaceEvent[];
  liveSync: LiveRunsSyncState | null;
  isBackfillingRuns: boolean;
  isGenerating: boolean;
  focusReviewSignal?: number;
  focusDateSignal?: { date: string; seq: number } | null;
  onBackfillRuns: (days?: number) => Promise<void>;
  onOpenRaces: () => void;
  onOpenAssessment: (assessmentId: string) => void;
  onGenerateReview: () => void;
  onDeleteReport: (id: string) => void;
  onToggleWorkout: (reportId: string, workoutId: string, completed: boolean) => void;
  onToggleStrength: (reportId: string, workoutId: string, strengthCompleted: boolean) => void;
  onRevertRunCorrection?: (runId: string) => Promise<void>;
  onDeleteRunNote?: (noteId: string) => Promise<void>;
}

function getDayPrimaryTitle(day: TrainingDay): string {
  if (day.workout) return day.workout.title;
  if (day.runs.length === 1) return day.runs[0].name;
  if (day.runs.length > 1) return `${day.runs[0].name} +${day.runs.length - 1}`;
  if (day.races.length > 0) return day.races[0].name;
  return 'Rest';
}

export function TrainingView({
  reports,
  assessments,
  persistedRuns,
  settings,
  races,
  liveSync,
  isBackfillingRuns,
  isGenerating,
  focusReviewSignal = 0,
  focusDateSignal = null,
  onBackfillRuns,
  onOpenRaces,
  onOpenAssessment,
  onGenerateReview,
  onDeleteReport,
  onToggleWorkout,
  onToggleStrength,
  onRevertRunCorrection,
  onDeleteRunNote,
}: TrainingViewProps) {
  const [selectedWeekId, setSelectedWeekId] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [expandedAccordionDate, setExpandedAccordionDate] = useState<string | null>(null);
  const [copiedMarkdown, setCopiedMarkdown] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHandledFocusSignalRef = useRef(0);
  const lastHandledFocusDateSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const todayIso = useMemo(
    () => getTodayIsoInTimezone(settings.schedule.timezone),
    [settings.schedule.timezone]
  );

  const units = settings.athlete.units;
  const resolvedMode = useResolvedThemeMode();
  const theme = getThemePalette(settings.themeColor, resolvedMode);

  const combinedRuns = useMemo(() => {
    const liveRuns = liveSync && liveSync.source === settings.dataSource ? liveSync.runs : [];
    return mergeRunsById(liveRuns, persistedRuns);
  }, [liveSync, persistedRuns, settings.dataSource]);

  const sourceReports = useMemo(
    () => reports.filter((r) => r.dataSource === settings.dataSource),
    [reports, settings.dataSource]
  );

  const weeks = useMemo(
    () =>
      buildTrainingWeeks({
        reports: sourceReports,
        runs: combinedRuns,
        races,
        todayIso,
        reviewDayOfWeek: settings.schedule.dayOfWeek,
        timezone: settings.schedule.timezone,
        dataSource: settings.dataSource,
        runsAreAuthoritative: true,
      }),
    [
      sourceReports,
      combinedRuns,
      races,
      todayIso,
      settings.schedule.dayOfWeek,
      settings.schedule.timezone,
      settings.dataSource,
    ]
  );

  const defaultWeekId = useMemo(
    () => getDefaultTrainingWeekId(weeks, todayIso),
    [weeks, todayIso]
  );

  // Keep selectedWeekId valid whenever weeks/dataSource change
  useEffect(() => {
    if (weeks.length === 0) {
      setSelectedWeekId(null);
      return;
    }
    setSelectedWeekId((prev) => {
      if (prev && weeks.some((w) => w.id === prev)) return prev;
      return defaultWeekId ?? weeks[0].id;
    });
  }, [weeks, defaultWeekId]);

  const selectedWeekIndex = useMemo(() => {
    if (weeks.length === 0) return -1;
    const idx = selectedWeekId ? weeks.findIndex((w) => w.id === selectedWeekId) : 0;
    return idx >= 0 ? idx : 0;
  }, [weeks, selectedWeekId]);

  const selectedWeek = selectedWeekIndex >= 0 ? weeks[selectedWeekIndex] : null;
  const hasOlderWeek = selectedWeekIndex >= 0 && selectedWeekIndex < weeks.length - 1;
  const hasNewerWeek = selectedWeekIndex > 0;

  // Keep selectedDate & mobile accordion synced when week changes
  useEffect(() => {
    if (!selectedWeek) {
      setSelectedDate(null);
      setExpandedAccordionDate(null);
      return;
    }
    const defaultDay = getDefaultDayDateForWeek(selectedWeek, todayIso);
    setSelectedDate((prev) =>
      prev && selectedWeek.days.some((d) => d.date === prev) ? prev : defaultDay
    );
    setExpandedAccordionDate((prev) =>
      prev && selectedWeek.days.some((d) => d.date === prev) ? prev : defaultDay
    );
  }, [selectedWeek, todayIso]);

  // When triggered externally (e.g. from Chat or /reviews), jump ONCE per signal to the latest reviewed week
  useEffect(() => {
    if (focusReviewSignal <= 0 || focusReviewSignal === lastHandledFocusSignalRef.current) return;
    if (weeks.length === 0) return;
    lastHandledFocusSignalRef.current = focusReviewSignal;
    const latestReviewedWeek = weeks.find((w) => w.reviewReport !== null);
    if (latestReviewedWeek) {
      setSelectedWeekId(latestReviewedWeek.id);
    }
    const timer = window.setTimeout(() => {
      document
        .getElementById('coach-review-section')
        ?.scrollIntoView({ behavior: getScrollBehavior(), block: 'start' });
    }, 100);
    return () => window.clearTimeout(timer);
  }, [focusReviewSignal, weeks]);

  // When triggered externally (e.g. from Chat run note link), jump ONCE per signal to that date
  useEffect(() => {
    if (!focusDateSignal || focusDateSignal.seq === lastHandledFocusDateSeqRef.current) return;
    if (weeks.length === 0) return;
    lastHandledFocusDateSeqRef.current = focusDateSignal.seq;
    const targetDate = focusDateSignal.date.slice(0, 10);
    const targetWeek = weeks.find((w) => targetDate >= w.startDate && targetDate <= w.endDate);
    if (targetWeek) {
      setSelectedWeekId(targetWeek.id);
      setSelectedDate(targetDate);
      setExpandedAccordionDate(targetDate);
    }
    const timer = window.setTimeout(() => {
      document
        .getElementById('week-schedule-section')
        ?.scrollIntoView({ behavior: getScrollBehavior(), block: 'start' });
    }, 100);
    return () => window.clearTimeout(timer);
  }, [focusDateSignal, weeks]);

  const selectWeek = useCallback(
    (weekId: string, preferredDate?: string) => {
      const target = weeks.find((w) => w.id === weekId);
      if (!target) return;
      setSelectedWeekId(target.id);
      const nextDate =
        preferredDate && target.days.some((d) => d.date === preferredDate)
          ? preferredDate
          : getDefaultDayDateForWeek(target, todayIso);
      setSelectedDate(nextDate);
      setExpandedAccordionDate(nextDate);
    },
    [weeks, todayIso]
  );

  const stepWeek = useCallback(
    (direction: 'older' | 'newer') => {
      if (selectedWeekIndex < 0) return;
      const nextIdx = direction === 'older' ? selectedWeekIndex + 1 : selectedWeekIndex - 1;
      if (nextIdx < 0 || nextIdx >= weeks.length) return;
      selectWeek(weeks[nextIdx].id);
    },
    [selectedWeekIndex, weeks, selectWeek]
  );

  const selectedDay = useMemo(() => {
    if (!selectedWeek) return null;
    return (
      selectedWeek.days.find((d) => d.date === selectedDate) ??
      selectedWeek.days[0] ??
      null
    );
  }, [selectedWeek, selectedDate]);

  const earliestTrackedDate = weeks.length > 0 ? weeks[weeks.length - 1].startDate : null;
  const latestTrackedDate = weeks.length > 0 ? weeks[0].endDate : null;

  const canStepPrevDay = Boolean(
    selectedDay && earliestTrackedDate && selectedDay.date > earliestTrackedDate
  );
  const canStepNextDay = Boolean(
    selectedDay && latestTrackedDate && selectedDay.date < latestTrackedDate
  );

  const stepSelectedDay = useCallback(
    (delta: -1 | 1) => {
      if (!selectedDay) return;
      const targetDate = addDaysIso(selectedDay.date, delta);
      const targetWeek = weeks.find((w) => targetDate >= w.startDate && targetDate <= w.endDate);
      if (!targetWeek) return;
      setSelectedWeekId(targetWeek.id);
      setSelectedDate(targetDate);
      setExpandedAccordionDate(targetDate);
    },
    [selectedDay, weeks]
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

  const planReport = selectedWeek?.planReport ?? null;
  const originReviewWeek = useMemo(() => {
    if (!planReport || selectedWeek?.reviewReport) return null;
    return (
      weeks.find(
        (w) => w.id !== selectedWeek?.id && w.reviewReport?.id === planReport.id
      ) ?? null
    );
  }, [planReport, selectedWeek, weeks]);
  const originAssessment = useMemo(() => {
    if (!planReport?.assessmentId || originReviewWeek) return null;
    return assessments.find((a) => a.id === planReport.assessmentId) ?? null;
  }, [planReport, originReviewWeek, assessments]);
  const weekDays = selectedWeek?.days ?? [];
  const plannedDays = useMemo(
    () => weekDays.filter((d) => d.workout !== null),
    [weekDays]
  );
  const completedCount = useMemo(
    () => plannedDays.filter((d) => Boolean(d.workout?.completed)).length,
    [plannedDays]
  );
  const activeDaysCount = useMemo(
    () => weekDays.filter((d) => d.runs.length > 0).length,
    [weekDays]
  );

  const strengthProgress = useMemo(() => {
    let total = 0;
    let completed = 0;
    for (const d of plannedDays) {
      const w = d.workout;
      if (!w) continue;
      if (w.workoutType === 'strength') {
        total++;
        if (isStrengthTrainingCompleted(w)) completed++;
      } else if (hasSeparateStrengthAddon(w)) {
        total++;
        if (w.strengthCompleted) completed++;
      }
    }
    return { total, completed };
  }, [plannedDays]);

  const maxBarMinutes = useMemo(() => {
    return Math.max(
      45,
      ...weekDays.map((d) =>
        Math.max(
          d.workout?.targetDurationMinutes ?? 0,
          Math.round(d.loggedMovingSeconds / 60)
        )
      )
    );
  }, [weekDays]);

  const copyPlanAsMarkdown = async () => {
    if (!planReport) return;
    const targetMin = selectedWeek?.stats.targetMinutes ?? 0;
    const lines = [
      `# SlopMiles Weekly Plan (${planReport.planStartDate} to ${planReport.planEndDate})`,
      `> **Target Volume:** ${targetMin} min (${formatMinutes(targetMin)})`,
      '',
      ...planReport.analysis.plan.map((w: PlannedWorkout) => {
        const dur = w.targetDurationMinutes > 0 ? `${w.targetDurationMinutes} min` : 'Rest';
        const dist =
          w.targetDistanceKm > 0 ? ` · ~${formatDistance(w.targetDistanceKm, units)}` : '';
        const strengthAddon = normalizeStrengthAddon(w.strengthAddon);
        const sections = [
          `## ${w.dayOfWeek} (${w.date}) — ${w.title}`,
          `*${w.workoutType.toUpperCase()} · ${dur}${dist}${w.targetPaceDescription ? ` · ${w.targetPaceDescription}` : ''}*`,
          w.details ? `\n${w.details}` : '',
          strengthAddon ? `\n**Strength & Stability**\n${strengthAddon}` : '',
        ].filter(Boolean);
        return `${sections.join('\n')}\n`;
      }),
    ];
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    const ok = await copyTextToClipboard(lines.join('\n'));
    setCopiedMarkdown(ok ? 'copied' : 'failed');
    copyTimerRef.current = setTimeout(() => setCopiedMarkdown('idle'), 2000);
  };

  // True empty state: no plans and no synced runs yet
  if (!selectedWeek || (sourceReports.length === 0 && combinedRuns.length === 0)) {
    return (
      <div className="slop-surface mx-auto max-w-xl rounded-3xl p-8 text-center sm:p-12">
        <div
          className="mx-auto mb-5 h-20 w-20 overflow-hidden rounded-3xl shadow-sm sm:h-24 sm:w-24"
          style={{ backgroundColor: theme.highlight }}
        >
          <MascotImage
            src={theme.mascotSrc}
            avifSrc={theme.mascotAvifSrc}
            alt=""
            ariaHidden={true}
          />
        </div>
        <h1 className="font-display text-2xl font-bold text-slop-ink sm:text-3xl">
          No training history yet
        </h1>
        <p className="mx-auto mt-2 max-w-sm text-sm text-stone-500 dark:text-stone-400">
          Pull your recent runs for an Initial Assessment and build your first training plan.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={onGenerateReview}
            disabled={isGenerating}
            className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm font-bold text-white shadow-sm disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${isGenerating ? 'animate-spin' : ''}`} />
            {isGenerating ? 'Generating...' : 'Run Initial Assessment & First Plan'}
          </button>
          {settings.dataSource === 'strava_api' && settings.stravaConnected && (
            <button
              type="button"
              onClick={() => void onBackfillRuns(90)}
              disabled={isBackfillingRuns}
              className="slop-btn inline-flex items-center gap-2 rounded-2xl bg-slop-surface px-4 py-3 text-sm font-bold text-slop-ink shadow-2xs ring-1 ring-black/[0.06] disabled:opacity-60 dark:ring-white/[0.1]"
            >
              <History className={`h-4 w-4 ${isBackfillingRuns ? 'animate-spin' : ''}`} />
              {isBackfillingRuns ? 'Importing...' : 'Import 90d History'}
            </button>
          )}
        </div>
      </div>
    );
  }

  const loggedMinutes = Math.round(selectedWeek.stats.totalMovingSeconds / 60);
  const targetMinutes = selectedWeek.stats.targetMinutes;
  const targetPct =
    targetMinutes > 0 ? Math.min(150, Math.round((loggedMinutes / targetMinutes) * 100)) : 0;

  const progressValue =
    targetMinutes > 0
      ? Math.min(100, targetPct)
      : loggedMinutes > 0
        ? 100
        : 0;

  return (
    <div className="space-y-5 sm:space-y-6">
      <h1 className="sr-only">Training</h1>
      {/* ==================== TOP BAR: PROFESSIONAL WEEK SELECTOR + WEEKLY VOLUME BANNER ==================== */}
      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:gap-5">
        <div className="flex shrink-0 flex-col gap-2">
          <WeekSelector
            weeks={weeks}
            selectedWeek={selectedWeek}
            defaultWeekId={defaultWeekId}
            units={units}
            hasOlderWeek={hasOlderWeek}
            hasNewerWeek={hasNewerWeek}
            onStepWeek={stepWeek}
            onSelectWeek={(id) => selectWeek(id)}
          />

          {nextRace && (
            <div className="flex items-center lg:hidden">
              <button
                type="button"
                onClick={onOpenRaces}
                className="slop-btn inline-flex items-center gap-1.5 rounded-2xl bg-slop-soft-tint px-3 py-1 text-xs font-bold text-slop-accent"
              >
                <span className="max-w-[160px] truncate">{nextRace.name}</span>
                <span className="font-mono-num rounded-full bg-slop-surface px-1.5 py-0.5 text-[10px] text-slop-ink">
                  {nextRaceDays === 0 ? 'Today' : `${nextRaceDays}d`}
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Inline Weekly Volume & Stats Banner */}
        <section className="slop-surface min-w-0 flex-1 rounded-3xl px-4 py-3.5 sm:px-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-5">
            {/* Volume Progress */}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2.5 gap-y-0.5">
                <div className="flex flex-wrap items-baseline gap-1.5">
                  <span className="text-[0.6875rem] font-bold uppercase tracking-wider text-stone-600 dark:text-stone-400">
                    {selectedWeek.isCurrentWeek ? 'This week' : 'Volume'}
                  </span>
                  <span className="font-mono-num text-xl font-bold text-slop-ink sm:text-2xl">
                    {loggedMinutes}{' '}
                    <span className="text-xs font-semibold text-stone-600 dark:text-stone-400">min</span>
                  </span>
                  <span className="text-[0.6875rem] font-medium text-stone-600 dark:text-stone-400">
                    ({formatMinutes(loggedMinutes)})
                  </span>
                </div>

                {targetMinutes > 0 ? (
                  <span className="font-mono-num text-[0.6875rem] font-bold text-slop-accent">
                    {targetPct}% of {targetMinutes}m
                  </span>
                ) : (
                  <span className="text-[0.6875rem] font-medium text-stone-600 dark:text-stone-400">No plan target</span>
                )}
              </div>

              <progress
                className="slop-progress mt-2"
                value={progressValue}
                max={100}
                aria-label={
                  targetMinutes > 0
                    ? `Weekly volume progress: ${loggedMinutes} of ${targetMinutes} minutes (${targetPct}%)`
                    : `Weekly volume logged: ${loggedMinutes} minutes`
                }
              />
            </div>

            {/* 3-Column Stat Strip */}
            <div className="grid shrink-0 grid-cols-3 gap-3 border-t border-black/[0.06] pt-2.5 text-xs dark:border-white/[0.08] sm:gap-5 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
              <div className="min-w-0">
                <div className="text-[0.6875rem] font-medium text-stone-600 dark:text-stone-400">Distance</div>
                <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-slop-ink sm:text-sm">
                  {formatDistance(selectedWeek.stats.totalDistanceKm, units)}
                </div>
                <div className="text-[0.6875rem] text-stone-600 dark:text-stone-400">
                  {selectedWeek.stats.runsCount}{' '}
                  {selectedWeek.stats.runsCount === 1 ? 'run' : 'runs'}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[0.6875rem] font-medium text-stone-600 dark:text-stone-400">Avg Pace</div>
                <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-slop-ink sm:text-sm">
                  {formatPace(selectedWeek.stats.avgSpeedMps, units)}
                </div>
                <div className="text-[0.6875rem] text-stone-600 dark:text-stone-400">
                  {selectedWeek.isFutureWeek && selectedWeek.stats.runsCount === 0
                    ? 'upcoming'
                    : 'logged'}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[0.6875rem] font-medium text-stone-600 dark:text-stone-400">Avg HR</div>
                <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-slop-ink sm:text-sm">
                  {selectedWeek.stats.avgHeartrate
                    ? `${Math.round(selectedWeek.stats.avgHeartrate)} bpm`
                    : '—'}
                </div>
                <div className="truncate text-[0.6875rem] text-stone-600 dark:text-stone-400">
                  +{formatElevation(selectedWeek.stats.totalElevationMeters, units)}
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Preview Mode Banner */}
      {planReport?.generatorMode === 'demo_fallback' && (
        <div className="slop-surface flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-slop-highlight-soft px-4 py-3 text-xs text-slop-ink sm:text-sm">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-slop-accent" />
            <span className="min-w-0 break-words">
              <strong>Preview Mode:</strong> Run a live review with{' '}
              <strong>{settings.agyModel}</strong>.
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

      {/* ==================== 7-DAY WEEK VIEW (MOBILE ACCORDIONS + DESKTOP PLANNER GRID) ==================== */}
      <section
        id="week-schedule-section"
        className="slop-surface scroll-mt-20 rounded-3xl p-4 sm:p-6"
      >
        {/* Compact Header Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {planReport ? (
              <>
                <span className="font-mono-num rounded-full bg-black/[0.05] px-2.5 py-1 text-[11px] font-bold text-stone-700 dark:bg-white/[0.08] dark:text-stone-300">
                  {completedCount}/{plannedDays.length} days
                </span>
                {strengthProgress.total > 0 && (
                  <span
                    title="Strength training sessions completed"
                    className={`font-mono-num inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ${
                      strengthProgress.completed === strengthProgress.total
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300'
                        : 'bg-violet-100 text-violet-800 dark:bg-violet-500/20 dark:text-violet-300'
                    }`}
                  >
                    <Dumbbell className="h-3 w-3" />
                    {strengthProgress.completed}/{strengthProgress.total}
                  </span>
                )}
                {originReviewWeek && (
                  <button
                    type="button"
                    onClick={() => {
                      selectWeek(originReviewWeek.id);
                      window.setTimeout(() => {
                        document
                          .getElementById('coach-review-section')
                          ?.scrollIntoView({ behavior: getScrollBehavior(), block: 'start' });
                      }, 100);
                    }}
                    className="inline-flex items-center gap-1 rounded-full bg-slop-soft-tint px-2.5 py-1 text-[11px] font-bold text-slop-accent transition hover:bg-slop-accent hover:text-white"
                  >
                    <ArrowLeft className="h-3 w-3" />
                    Prior review
                  </button>
                )}
                {originAssessment && (
                  <button
                    type="button"
                    onClick={() => onOpenAssessment(originAssessment.id)}
                    className="inline-flex items-center gap-1 rounded-full bg-slop-soft-tint px-2.5 py-1 text-[11px] font-bold text-slop-accent transition hover:bg-slop-accent hover:text-white"
                  >
                    <Sparkles className="h-3 w-3" />
                    View Assessment
                  </button>
                )}
              </>
            ) : (
              <span className="text-xs font-semibold text-stone-500 dark:text-stone-400">
                {activeDaysCount} active {activeDaysCount === 1 ? 'day' : 'days'} logged
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {planReport && (
              <>
                <button
                  type="button"
                  onClick={() => void copyPlanAsMarkdown()}
                  className="slop-btn hidden items-center gap-1.5 rounded-xl bg-black/[0.05] px-3 py-1.5 text-xs font-bold text-stone-700 hover:bg-black/[0.09] dark:bg-white/[0.08] dark:text-stone-200 dark:hover:bg-white/[0.12] sm:inline-flex"
                >
                  {copiedMarkdown === 'copied' ? (
                    <>
                      <Check aria-hidden="true" className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      Copied
                    </>
                  ) : copiedMarkdown === 'failed' ? (
                    'Copy failed'
                  ) : (
                    <>
                      <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                      Copy plan
                    </>
                  )}
                </button>
                <span role="status" aria-live="polite" className="sr-only">
                  {copiedMarkdown === 'copied'
                    ? 'Weekly plan copied to clipboard'
                    : copiedMarkdown === 'failed'
                      ? 'Copy failed'
                      : ''}
                </span>
                <a
                  href={`/api/reports/${planReport.id}/export.ics`}
                  className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-[#1F1D1A] px-3 py-1.5 text-xs font-bold text-white hover:bg-stone-800 dark:bg-stone-100 dark:text-[#171614] dark:hover:bg-white"
                >
                  <CalendarPlus className="h-3.5 w-3.5" />
                  <span>Add to calendar</span>
                </a>
              </>
            )}
          </div>
        </div>

        {/* ==================== SMALL VIEWPORTS (< lg): DAY ACCORDIONS ==================== */}
        <div className="mt-4 space-y-2 lg:hidden">
          {weekDays.map((day) => {
            const isOpen = expandedAccordionDate === day.date;
            const w = day.workout;
            const style = w ? (WORKOUT_STYLES[w.workoutType] ?? WORKOUT_STYLES.easy) : null;
            const dayNum = day.date.slice(8, 10).replace(/^0/, '');
            const hasRuns = day.runs.length > 0;
            const title = getDayPrimaryTitle(day);
            const isEmptyRest = !w && !hasRuns && day.races.length === 0;
            const isMissed =
              day.isPast &&
              Boolean(w) &&
              w?.workoutType !== 'rest' &&
              !w?.completed &&
              !hasRuns;
            const accentColor = isMissed
              ? '#F43F5E'
              : style
                ? style.hex
                : hasRuns
                  ? '#10B981'
                  : resolvedMode === 'dark'
                    ? '#44403C'
                    : '#D6D3CD';

            return (
              <div
                key={day.date}
                className={`overflow-hidden rounded-2xl border transition ${
                  isOpen
                    ? 'border-slop-accent/40 bg-slop-surface shadow-sm'
                    : isMissed
                      ? 'border-rose-200/70 bg-rose-50/35 dark:border-rose-500/30 dark:bg-rose-950/25'
                      : 'border-black/[0.06] bg-slop-canvas/65 dark:border-white/[0.07]'
                }`}
              >
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => {
                    const next = isOpen ? null : day.date;
                    setExpandedAccordionDate(next);
                    if (next) setSelectedDate(next);
                  }}
                  className="flex w-full items-center gap-3 px-3 py-3 text-left transition hover:bg-slop-surface/60"
                >
                  {/* Date block with bottom workout-type accent indicator */}
                  <div
                    className={`relative flex w-11 shrink-0 flex-col items-center justify-center rounded-xl py-1.5 ${
                      day.isToday
                        ? 'bg-slop-accent text-white'
                        : isOpen
                          ? 'bg-slop-soft-tint text-slop-accent'
                          : 'bg-slop-surface text-slop-ink ring-1 ring-black/[0.05] dark:ring-white/[0.08]'
                    }`}
                  >
                    <span
                      className={`text-[0.625rem] font-bold uppercase tracking-wider ${
                        day.isToday
                          ? 'text-white/90'
                          : isOpen
                            ? 'text-slop-accent'
                            : 'text-stone-600 dark:text-stone-400'
                      }`}
                    >
                      {day.dayOfWeek.slice(0, 3)}
                    </span>
                    <span className="font-mono-num text-sm font-bold leading-tight">{dayNum}</span>
                    <span
                      className="mt-1 h-1 w-4 rounded-full"
                      style={{
                        backgroundColor: day.isToday ? accentColor : accentColor,
                        boxShadow: day.isToday ? '0 0 0 1px rgba(255,255,255,0.65)' : undefined,
                      }}
                    />
                  </div>

                  {/* Summary text */}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {style && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${style.bg} ${style.text}`}
                        >
                          {style.label}
                        </span>
                      )}
                      {isMissed && (
                        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-800 dark:bg-rose-500/20 dark:text-rose-300">
                          Missed
                        </span>
                      )}
                      {day.isToday && (
                        <span className="text-[10px] font-bold text-slop-accent">Today</span>
                      )}
                      {w && hasSeparateStrengthAddon(w) && (
                        <span
                          className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                            w.strengthCompleted
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300'
                              : 'bg-violet-100 text-violet-800 dark:bg-violet-500/20 dark:text-violet-300'
                          }`}
                        >
                          <Dumbbell className="h-2.5 w-2.5" />
                        </span>
                      )}
                      {day.races.length > 0 && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-fuchsia-100 px-1.5 py-0.5 text-[10px] font-bold text-fuchsia-800 dark:bg-fuchsia-500/20 dark:text-fuchsia-300">
                          <Flag className="h-2.5 w-2.5" />
                          Race
                        </span>
                      )}
                      {day.runs.some((r) => (r.notes?.length ?? 0) > 0) && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold text-sky-900 dark:bg-sky-500/20 dark:text-sky-300">
                          <StickyNote className="h-2.5 w-2.5" />
                          Note
                        </span>
                      )}
                    </div>

                    <div
                      className={`mt-0.5 truncate text-sm font-bold ${
                        isEmptyRest
                          ? 'font-medium text-stone-400 dark:text-stone-500'
                          : isMissed
                            ? 'text-stone-500 dark:text-stone-400'
                            : w && isWorkoutFullyComplete(w)
                              ? 'text-slop-ink line-through opacity-55'
                              : 'text-slop-ink'
                      }`}
                    >
                      {title}
                    </div>

                    {/* Secondary metrics line */}
                    {hasRuns ? (
                      <div className="font-mono-num mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                        <span>{formatDistanceFromMeters(day.loggedDistanceMeters, units)}</span>
                        <span className="text-stone-300 dark:text-stone-600">·</span>
                        <span>{formatDuration(day.loggedMovingSeconds)}</span>
                        {day.runs.length === 1 && day.runs[0].averageSpeedMps > 0 && (
                          <>
                            <span className="text-stone-300 dark:text-stone-600">·</span>
                            <span>{formatPace(day.runs[0].averageSpeedMps, units)}</span>
                          </>
                        )}
                      </div>
                    ) : w && (w.targetDurationMinutes > 0 || w.targetDistanceKm > 0) ? (
                      <div className="font-mono-num mt-0.5 flex items-center gap-2 text-[11px] font-medium text-stone-500 dark:text-stone-400">
                        {w.targetDurationMinutes > 0 && <span>{w.targetDurationMinutes} min</span>}
                        {w.targetDistanceKm > 0 && (
                          <>
                            <span className="text-stone-300 dark:text-stone-600">·</span>
                            <span>~{formatDistance(w.targetDistanceKm, units)}</span>
                          </>
                        )}
                      </div>
                    ) : null}
                  </div>

                  {/* Right status check + accordion chevron */}
                  <div className="flex shrink-0 items-center gap-2">
                    {(w?.completed || (!w && hasRuns)) && (
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-white">
                        <Check className="h-3 w-3 stroke-[3]" />
                      </span>
                    )}
                    <ChevronDown
                      className={`h-4 w-4 text-stone-400 transition-transform duration-200 dark:text-stone-500 ${
                        isOpen ? 'rotate-180 text-slop-accent' : ''
                      }`}
                    />
                  </div>
                </button>

                {/* Accordion Body */}
                {isOpen && (
                  <div className="slop-msg-in border-t border-black/[0.06] bg-slop-canvas/75 px-3.5 py-3.5 dark:border-white/[0.08]">
                    <DayDetailContent
                      day={day}
                      units={units}
                      compact
                      onToggleWorkout={onToggleWorkout}
                      onToggleStrength={onToggleStrength}
                      onRevertRunCorrection={onRevertRunCorrection}
                      onDeleteRunNote={onDeleteRunNote}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* ==================== LARGE VIEWPORTS (lg+): REFINED 7-DAY PLANNER GRID ==================== */}
        <div className="mt-4 hidden lg:block">
          <div className="grid grid-cols-7 gap-2">
            {weekDays.map((day) => {
              const active = selectedDay?.date === day.date;
              const w = day.workout;
              const style = w ? (WORKOUT_STYLES[w.workoutType] ?? WORKOUT_STYLES.easy) : null;
              const dayNum = day.date.slice(8, 10).replace(/^0/, '');
              const hasRuns = day.runs.length > 0;
              const loggedMin = Math.round(day.loggedMovingSeconds / 60);
              const isMissed =
                day.isPast &&
                Boolean(w) &&
                w?.workoutType !== 'rest' &&
                !w?.completed &&
                !hasRuns;
              const barMinutes = hasRuns ? loggedMin : (w?.targetDurationMinutes ?? 0);
              const barPct =
                barMinutes <= 0
                  ? 0
                  : Math.max(14, Math.min(100, Math.round((barMinutes / maxBarMinutes) * 100)));
              const accentHex = isMissed
                ? '#F43F5E'
                : style
                  ? style.hex
                  : hasRuns
                    ? '#10B981'
                    : resolvedMode === 'dark'
                      ? '#44403C'
                      : '#E5E0D5';
              const title = getDayPrimaryTitle(day);
              const isEmptyRest = !w && !hasRuns && day.races.length === 0;

              return (
                <button
                  key={day.date}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setSelectedDate(day.date);
                    setExpandedAccordionDate(day.date);
                  }}
                  className={`group flex min-h-[152px] flex-col justify-between rounded-2xl border p-3 text-left transition ${
                    active
                      ? 'border-slop-accent bg-slop-surface shadow-md ring-1 ring-slop-accent/35'
                      : isMissed
                        ? 'border-rose-200/75 bg-rose-50/35 hover:border-rose-300 hover:bg-slop-surface hover:shadow-xs dark:border-rose-500/30 dark:bg-rose-950/25 dark:hover:border-rose-400/50 dark:hover:bg-slop-surface'
                        : 'border-black/[0.05] bg-slop-canvas/60 hover:border-black/[0.12] hover:bg-slop-surface hover:shadow-xs dark:border-white/[0.06] dark:hover:border-white/[0.14]'
                  }`}
                >
                  <div>
                    {/* Top color accent bar */}
                    <div
                      className="mb-2.5 h-1 w-full rounded-full transition-opacity"
                      style={{
                        backgroundColor: accentHex,
                        opacity: isEmptyRest || w?.workoutType === 'rest' ? 0.45 : 0.9,
                      }}
                    />

                    {/* Day / Date / Status icons */}
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-baseline gap-1.5">
                        <span
                          className={`text-xs font-bold ${
                            day.isToday ? 'text-slop-accent' : 'text-slop-ink'
                          }`}
                        >
                          {day.dayOfWeek.slice(0, 3)}
                        </span>
                        <span
                          className={`font-mono-num text-xs font-semibold ${
                            day.isToday
                              ? 'rounded-md bg-slop-soft-tint px-1.5 py-0.5 text-[11px] font-bold text-slop-accent'
                              : 'text-stone-400 dark:text-stone-500'
                          }`}
                        >
                          {dayNum}
                        </span>
                      </div>

                      <div className="flex items-center gap-1">
                        {day.races.length > 0 && (
                          <span
                            title={day.races[0].name}
                            className="flex h-4 w-4 items-center justify-center rounded-full bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-500/20 dark:text-fuchsia-300"
                          >
                            <Flag className="h-2.5 w-2.5" />
                          </span>
                        )}
                        {day.runs.some((r) => (r.notes?.length ?? 0) > 0) && (
                          <span
                            title="Run has attached note"
                            className="flex h-4 w-4 items-center justify-center rounded-full bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300"
                          >
                            <StickyNote className="h-2.5 w-2.5" />
                          </span>
                        )}
                        {w && hasSeparateStrengthAddon(w) && (
                          <span
                            title={
                              w.strengthCompleted
                                ? 'Strength add-on completed'
                                : 'Strength add-on pending'
                            }
                            className={`flex h-4 w-4 items-center justify-center rounded-full ${
                              w.strengthCompleted
                                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                                : 'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300'
                            }`}
                          >
                            <Dumbbell className="h-2.5 w-2.5" />
                          </span>
                        )}
                        {(w?.completed || (!w && hasRuns)) && (
                          <span
                            title={
                              hasRuns
                                ? `${day.runs.length} synced ${day.runs.length === 1 ? 'run' : 'runs'}`
                                : 'Workout completed'
                            }
                            className="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-white"
                          >
                            <Check className="h-2.5 w-2.5 stroke-[3]" />
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Readable 2-line workout / run title */}
                    <div
                      className={`mt-2 line-clamp-2 text-[12px] font-bold leading-snug ${
                        isEmptyRest
                          ? 'font-medium text-stone-400 dark:text-stone-500'
                          : isMissed
                            ? 'text-stone-500 dark:text-stone-400'
                            : w && isWorkoutFullyComplete(w)
                              ? 'text-slop-ink line-through opacity-55'
                              : 'text-slop-ink'
                      }`}
                    >
                      {title}
                    </div>
                  </div>

                  {/* Bottom load bar + crisp metrics */}
                  <div className="mt-3 space-y-1.5">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.08]">
                      {barPct > 0 && (
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${barPct}%`,
                            backgroundColor: hasRuns ? '#10B981' : accentHex,
                            opacity: isMissed ? 0.45 : 1,
                          }}
                        />
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-1 text-[11px]">
                      {hasRuns ? (
                        <>
                          <span className="font-mono-num font-bold text-emerald-700 dark:text-emerald-400">
                            {formatDistanceFromMeters(day.loggedDistanceMeters, units)}
                          </span>
                          <span className="font-mono-num font-medium text-stone-500 dark:text-stone-400">
                            {loggedMin}m
                          </span>
                        </>
                      ) : isMissed ? (
                        <>
                          <span className="truncate font-semibold text-rose-600 dark:text-rose-400">Missed</span>
                          {w && w.targetDurationMinutes > 0 && (
                            <span className="font-mono-num shrink-0 font-semibold text-stone-400 dark:text-stone-500">
                              {w.targetDurationMinutes}m
                            </span>
                          )}
                        </>
                      ) : style ? (
                        <>
                          <span className={`truncate font-semibold ${style.text}`}>
                            {style.label}
                          </span>
                          {w && w.targetDurationMinutes > 0 && (
                            <span className="font-mono-num shrink-0 font-semibold text-stone-500 dark:text-stone-400">
                              {w.targetDurationMinutes}m
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-stone-400 dark:text-stone-500">—</span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {selectedDay && (
            <DayDetailPanel
              day={selectedDay}
              units={units}
              canStepPrev={canStepPrevDay}
              canStepNext={canStepNextDay}
              onStepDay={stepSelectedDay}
              onToggleWorkout={onToggleWorkout}
              onToggleStrength={onToggleStrength}
              onRevertRunCorrection={onRevertRunCorrection}
              onDeleteRunNote={onDeleteRunNote}
            />
          )}
        </div>
      </section>

      {/* ==================== COACH'S REVIEW (ONLY FOR REVIEWED WEEKS) & TREND ==================== */}
      <CoachReviewSection
        selectedWeek={selectedWeek}
        weeks={weeks}
        reports={sourceReports}
        assessments={assessments}
        settings={settings}
        isGenerating={isGenerating}
        onGenerateReview={onGenerateReview}
        onDeleteReport={onDeleteReport}
        onOpenAssessment={onOpenAssessment}
        onSelectWeek={(weekId) => {
          selectWeek(weekId);
          window.scrollTo({ top: 0, behavior: getScrollBehavior() });
        }}
      />
    </div>
  );
}
