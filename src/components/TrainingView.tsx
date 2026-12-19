import { sharesHistory } from '../../shared/dataSources';
import { shoeDisplayName } from '../../shared/runShoes';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  MatchedHealthStrength,
  PlannedWorkout,
  RaceEvent,
  ShoeWithStats,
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
  describeSyncedStrength,
  formatScheduledTime12h,
  getSyncedStrength,
  hasSeparateStrengthAddon,
  isCompletableWorkout,
  isStrengthTrainingCompleted,
  isWorkoutCompleted,
  isWorkoutScheduleSettled,
  isWorkoutTitleCrossedOff,
  normalizeStrengthAddon,
  resolveWorkoutScheduledTime,
} from '../../shared/workoutUtils';
import {
  computeAccordionRevealScroll,
  copyTextToClipboard,
  getScrollBehavior,
} from '../lib/browser';
import { getActiveReviewModelLabel, getProviderDisplayName } from '../lib/models';
import {
  formatDistance,
  formatDistanceFromMeters,
  formatDuration,
  formatElevation,
  formatMinutes,
  formatPace,
  WORKOUT_STYLES,
} from '../lib/format';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { CoachReviewSection } from './CoachReviewSection';
import { DayDetailContent, DayDetailPanel } from './DayDetailPanel';
import { MascotImage } from './MascotImage';
import { PeriodStatStrip } from './PeriodStatStrip';
import { RunShoeQuickPicker } from './RunShoeQuickPicker';
import { ShoeFormDialog, type ShoeFormSubmitPayload } from './ShoeFormDialog';
import { RunningShoeSvg, ShoeThumbnail } from './ShoeThumbnail';
import { WeekSelector } from './WeekSelector';

interface TrainingViewProps {
  todayIso: string;
  reports: WeeklyReportRecord[];
  assessments: AssessmentRecord[];
  persistedRuns: StravaRun[];
  shoes: ShoeWithStats[];
  settings: AppSettings;
  races: RaceEvent[];
  liveSync: LiveRunsSyncState | null;
  isBackfillingRuns: boolean;
  isGenerating: boolean;
  isOffline?: boolean;
  focusReviewSignal?: number;
  focusDateSignal?: { date: string; seq: number } | null;
  onBackfillRuns: (days?: number) => Promise<void>;
  onOpenAssessment: (assessmentId: string) => void;
  onGenerateReview: () => void;
  onDeleteReport: (id: string) => void;
  onAnswerFollowUps?: (
    reportId: string,
    answers: Array<{ questionId: string; answer: string }>
  ) => Promise<boolean>;
  onToggleWorkout: (reportId: string, workoutId: string, completed: boolean) => void;
  onToggleStrength: (reportId: string, workoutId: string, strengthCompleted: boolean) => void;
  onUpdateWorkoutTime?: (
    reportId: string,
    workoutId: string,
    scheduledTime: string | null
  ) => Promise<void>;
  onSaveRunCorrection?: (runId: string, distanceMeters: number) => Promise<void>;
  onRevertRunCorrection?: (runId: string) => Promise<void>;
  /** Both reject when the note wasn't saved. */
  onSaveWorkoutNotes?: (reportId: string, workoutId: string, notes: string) => Promise<void>;
  onSaveRunNote?: (runId: string, noteId: string | null, content: string) => Promise<void>;
  onDeleteRunNote?: (noteId: string) => Promise<void>;
  onSelectRunShoe?: (runId: string, shoeId: string | null) => Promise<void>;
  onSaveShoe?: (payload: ShoeFormSubmitPayload, editingShoeId: string | null) => Promise<void>;
  /** Opens the Shoe Rotation section in Settings. */
  onOpenShoes?: () => void;
  onOpenSettings?: (tab: 'connections') => void;
}

/** Start time then stats of the Health workout that completed a strength day. */
function syncedStrengthSummary(strength: MatchedHealthStrength, timezone?: string): string[] {
  const { startTime, stats } = describeSyncedStrength(strength, timezone);
  return startTime ? [startTime, ...stats] : stats;
}

function getDayPrimaryTitle(day: TrainingDay): string {
  if (day.workout) return day.workout.title;
  if (day.runs.length === 1) return day.runs[0].name;
  if (day.runs.length > 1) return `${day.runs[0].name} +${day.runs.length - 1}`;
  if (day.races.length > 0) return day.races[0].name;
  // No workout means the day sits outside any plan (planned rest days carry a 'rest' workout).
  return day.isPast ? 'No run' : 'Not planned';
}

export function TrainingView({
  todayIso,
  reports,
  assessments,
  persistedRuns,
  shoes,
  settings,
  races,
  liveSync,
  isBackfillingRuns,
  isGenerating,
  isOffline = false,
  focusReviewSignal = 0,
  focusDateSignal = null,
  onBackfillRuns,
  onOpenAssessment,
  onGenerateReview,
  onDeleteReport,
  onAnswerFollowUps,
  onToggleWorkout,
  onToggleStrength,
  onUpdateWorkoutTime,
  onSaveRunCorrection,
  onRevertRunCorrection,
  onSaveWorkoutNotes,
  onSaveRunNote,
  onDeleteRunNote,
  onSelectRunShoe,
  onSaveShoe,
  onOpenShoes,
  onOpenSettings,
}: TrainingViewProps) {
  const [selectedWeekId, setSelectedWeekId] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [expandedAccordionDate, setExpandedAccordionDate] = useState<string | null>(null);
  const [shoeDialogOpen, setShoeDialogOpen] = useState(false);
  const [copiedMarkdown, setCopiedMarkdown] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHandledFocusSignalRef = useRef(0);
  const lastHandledFocusDateSeqRef = useRef(0);
  const mobileDayRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const pendingMobileScrollRef = useRef<{ date: string; prevTop: number } | null>(null);
  const revealRafRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (revealRafRef.current !== null) window.cancelAnimationFrame(revealRafRef.current);
    };
  }, []);

  const units = settings.athlete.units;
  const resolvedMode = useResolvedThemeMode();
  const theme = getThemePalette(settings.themeColor, resolvedMode);

  const shoesById = useMemo(() => new Map(shoes.map((s) => [s.id, s])), [shoes]);
  const activeShoes = useMemo(() => shoes.filter((s) => !s.retired), [shoes]);

  const openAddShoe = useCallback(() => setShoeDialogOpen(true), []);

  const combinedRuns = useMemo(() => {
    const liveRuns = liveSync && liveSync.source === settings.dataSource ? liveSync.runs : [];
    return mergeRunsById(liveRuns, persistedRuns);
  }, [liveSync, persistedRuns, settings.dataSource]);

  const sourceReports = useMemo(
    () => reports.filter((r) => sharesHistory(r.dataSource, settings.dataSource)),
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
      const mobileDayEl = mobileDayRefs.current.get(targetDate);
      if (mobileDayEl && mobileDayEl.getClientRects().length > 0) {
        mobileDayEl.scrollIntoView({ behavior: getScrollBehavior(), block: 'start' });
        return;
      }
      document
        .getElementById('week-schedule-section')
        ?.scrollIntoView({ behavior: getScrollBehavior(), block: 'start' });
    }, 100);
    return () => window.clearTimeout(timer);
  }, [focusDateSignal, weeks]);

  // Keep a newly opened mobile accordion day anchored and comfortably in view
  // (prevents collapsing an earlier day from shooting the tapped day off-screen).
  useLayoutEffect(() => {
    const pending = pendingMobileScrollRef.current;
    if (!pending || expandedAccordionDate !== pending.date) return;
    pendingMobileScrollRef.current = null;

    const itemEl = mobileDayRefs.current.get(pending.date);
    if (!itemEl || itemEl.getClientRects().length === 0) return;

    if (revealRafRef.current !== null) {
      window.cancelAnimationFrame(revealRafRef.current);
      revealRafRef.current = null;
    }

    const headerRect = document.querySelector<HTMLElement>('header')?.getBoundingClientRect();
    const headerBottom = headerRect && headerRect.height > 0 ? Math.max(0, headerRect.bottom) : 0;
    const mobileNavRect = document
      .querySelector<HTMLElement>('nav[aria-label="Mobile"]')
      ?.getBoundingClientRect();
    const viewportBottom =
      mobileNavRect && mobileNavRect.height > 0
        ? Math.min(window.innerHeight, mobileNavRect.top)
        : window.innerHeight;

    const safeTop = headerBottom + 12;
    const safeBottom = viewportBottom - 12;

    const rect = itemEl.getBoundingClientRect();
    const { anchorScrollTop } = computeAccordionRevealScroll({
      scrollY: window.scrollY,
      prevTop: pending.prevTop,
      nextTop: rect.top,
      nextBottom: rect.bottom,
      safeTop,
      safeBottom,
    });

    if (anchorScrollTop !== null) {
      window.scrollTo({ top: anchorScrollTop, behavior: 'instant' });
    }

    const postRect = anchorScrollTop !== null ? itemEl.getBoundingClientRect() : rect;
    const { revealScrollTop } = computeAccordionRevealScroll({
      scrollY: window.scrollY,
      prevTop: postRect.top,
      nextTop: postRect.top,
      nextBottom: postRect.bottom,
      safeTop,
      safeBottom,
    });

    if (revealScrollTop !== null) {
      const behavior = getScrollBehavior();
      if (behavior === 'auto') {
        window.scrollTo({ top: revealScrollTop, behavior: 'instant' });
      } else {
        revealRafRef.current = window.requestAnimationFrame(() => {
          revealRafRef.current = null;
          window.scrollTo({ top: revealScrollTop, behavior });
        });
      }
    }
  }, [expandedAccordionDate]);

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

  const planReport = selectedWeek?.planReport ?? null;
  const originReviewWeek = useMemo(() => {
    if (!planReport || selectedWeek?.reviewReport) return null;
    return (
      weeks.find(
        (w) => w.id !== selectedWeek?.id && w.reviewReport?.id === planReport.id
      ) ?? null
    );
  }, [planReport, selectedWeek, weeks]);
  const weekDays = selectedWeek?.days ?? [];
  const plannedDays = useMemo(
    () => weekDays.filter((d) => d.workout !== null),
    [weekDays]
  );
  const completableDays = useMemo(
    () => plannedDays.filter((d) => d.workout !== null && isCompletableWorkout(d.workout)),
    [plannedDays]
  );
  const completedCount = useMemo(
    () => completableDays.filter((d) => d.workout !== null && isWorkoutCompleted(d.workout)).length,
    [completableDays]
  );
  const unplannedRunDaysCount = useMemo(
    () => weekDays.filter((d) => d.workout === null && d.runs.length > 0).length,
    [weekDays]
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

  // Most recent untagged run in the selected week, for 1-tap tagging above the days. Shown even
  // while its own day is open: today is open by default, so a run that just synced would
  // otherwise be easy to miss.
  const quickTagEntry = useMemo(() => {
    if (isOffline || activeShoes.length === 0 || !selectedWeek) return null;
    for (let i = selectedWeek.days.length - 1; i >= 0; i--) {
      const day = selectedWeek.days[i];
      const untaggedRun = day.runs.find((r) => !r.shoeId);
      if (untaggedRun) {
        return { day, run: untaggedRun };
      }
    }
    return null;
  }, [isOffline, activeShoes.length, selectedWeek]);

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
        const scheduledTime = formatScheduledTime12h(
          resolveWorkoutScheduledTime(w, settings.defaultWorkoutTimes)
        );
        const sections = [
          `## ${w.dayOfWeek} (${w.date}${scheduledTime ? ` · ${scheduledTime}` : ''}) — ${w.title}`,
          `*${w.workoutType.toUpperCase()}${w.treadmill ? ' · Treadmill' : ''} · ${dur}${dist}${w.targetPaceDescription ? ` · ${w.targetPaceDescription}` : ''}*`,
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
      <div className="mx-auto max-w-xl py-14 text-center sm:py-20">
        <div
          className="mx-auto mb-5 h-20 w-20 overflow-hidden rounded-2xl sm:h-24 sm:w-24"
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
            disabled={isGenerating || isOffline}
            className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold text-white disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${isGenerating ? 'animate-spin' : ''}`} />
            {isGenerating ? 'Generating...' : 'Run Initial Assessment & First Plan'}
          </button>
          {settings.dataSource === 'strava_api' && settings.stravaConnected && (
            <button
              type="button"
              onClick={() => void onBackfillRuns(90)}
              disabled={isBackfillingRuns || isOffline}
              className="slop-btn inline-flex items-center gap-2 rounded-xl border border-black/[0.1] bg-slop-ground px-4 py-2.5 text-sm font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12]"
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
  // Compare against minutes logged within the plan's own span, so a plan that starts
  // mid-week isn't measured against runs from before it existed.
  const planWindowMinutes = Math.round(selectedWeek.stats.planWindowMovingSeconds / 60);
  const isPartialPlanWeek = targetMinutes > 0 && planWindowMinutes !== loggedMinutes;
  const targetPct =
    targetMinutes > 0 ? Math.min(150, Math.round((planWindowMinutes / targetMinutes) * 100)) : 0;

  // With no target there is nothing to fill toward: leave the track empty rather than
  // showing a full bar that reads as "goal met".
  const progressValue = targetMinutes > 0 ? Math.min(100, targetPct) : 0;

  return (
    <div className="space-y-7 sm:space-y-8">
      <h1 className="sr-only">Training</h1>
      {/* ==================== TOP HEADER BAND: WEEK SELECTOR + WEEKLY VOLUME & STATS ==================== */}
      <div className="flex flex-col gap-4 border-b border-black/[0.08] pb-5 dark:border-white/[0.08] xl:flex-row xl:items-center xl:gap-8">
        <div className="shrink-0">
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
        </div>

        {/* Open Weekly Volume & Stats Strip (No Card Shell) */}
        <section className="min-w-0 flex-1">
          <div className="flex flex-col gap-3.5 sm:flex-row sm:items-center sm:gap-6">
            {/* Volume Progress */}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2.5 gap-y-0.5">
                <div className="flex flex-wrap items-baseline gap-1.5">
                  <span className="text-[0.6875rem] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                    {selectedWeek.isCurrentWeek ? 'This week' : 'Volume'}
                  </span>
                  <span className="font-mono-num text-xl font-bold text-slop-ink sm:text-2xl">
                    {loggedMinutes}{' '}
                    <span className="text-xs font-semibold text-stone-500 dark:text-stone-400">min</span>
                  </span>
                  <span className="text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">
                    ({formatMinutes(loggedMinutes)})
                  </span>
                </div>

                <span className="flex flex-wrap items-baseline gap-x-2">
                  {planReport?.planVdot && (
                    <span
                      className="font-mono-num text-[0.6875rem] font-bold text-stone-500 dark:text-stone-400"
                      title={`Plan built at VDOT ${planReport.planVdot.value.toFixed(1)} (${planReport.planVdot.detail})`}
                    >
                      VDOT {planReport.planVdot.value.toFixed(1)}
                    </span>
                  )}
                  {targetMinutes > 0 ? (
                    <span
                      className="font-mono-num text-[0.6875rem] font-bold text-slop-accent"
                      title={
                        isPartialPlanWeek
                          ? `${planWindowMinutes} min logged on planned days`
                          : undefined
                      }
                    >
                      {targetPct}% of {targetMinutes}m{isPartialPlanWeek ? ' planned' : ''}
                    </span>
                  ) : (
                    <span className="text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">No plan target</span>
                  )}
                </span>
              </div>

              <progress
                className="slop-progress mt-2"
                value={progressValue}
                max={100}
                aria-label={
                  targetMinutes > 0
                    ? `Weekly volume progress: ${planWindowMinutes} of ${targetMinutes} planned minutes (${targetPct}%)`
                    : `Weekly volume logged: ${loggedMinutes} minutes`
                }
              />
            </div>

            <PeriodStatStrip
              runsCount={selectedWeek.stats.runsCount}
              totalDistanceKm={selectedWeek.stats.totalDistanceKm}
              avgSpeedMps={selectedWeek.stats.avgSpeedMps}
              totalElevationMeters={selectedWeek.stats.totalElevationMeters}
              avgHeartrate={selectedWeek.stats.avgHeartrate}
              units={units}
            />
          </div>
        </section>
      </div>

      {/* First-run call to action: the most important next step, so it leads the page */}
      {sourceReports.length === 0 && (
        <section className="rounded-2xl border border-slop-accent/25 bg-slop-soft-tint/60 p-4 sm:p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                Get Started
              </span>
              <h2 className="font-display mt-1 text-lg font-bold text-slop-ink">
                Ready for your initial assessment &amp; first plan
              </h2>
              <p className="mt-1 text-xs text-stone-600 dark:text-stone-400">
                Analyze your recent training history in a multi-week assessment and generate your
                macrocycle roadmap and first weekly plan.
              </p>
            </div>
            <button
              type="button"
              onClick={onGenerateReview}
              disabled={isGenerating || isOffline}
              className="slop-btn bg-slop-accent inline-flex min-h-11 w-full shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-white disabled:opacity-60 sm:w-auto"
            >
              <RefreshCw aria-hidden="true" className={`h-4 w-4 ${isGenerating ? 'animate-spin' : ''}`} />
              {isGenerating ? 'Generating...' : 'Run Assessment & First Plan'}
            </button>
          </div>
        </section>
      )}

      {/* Preview Mode Banner */}
      {planReport?.generatorMode === 'demo_fallback' && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/60 border-l-3 border-l-slop-accent bg-slop-highlight-soft/75 px-4 py-2.5 text-xs text-slop-ink dark:border-amber-500/25 sm:text-sm">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-slop-accent" />
            <span className="min-w-0 break-words">
              <strong>Preview plan:</strong>{' '}
              {getProviderDisplayName(settings.aiProvider)} wasn&rsquo;t
              available, so this is sample coaching.{' '}
              <a
                href="/settings/connections"
                onClick={(e) => {
                  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  e.preventDefault();
                  onOpenSettings?.('connections');
                }}
                className="font-bold text-slop-accent underline-offset-2 hover:underline"
              >
                Check AI setup
              </a>
              , then run a live review with <strong>{getActiveReviewModelLabel(settings)}</strong>.
            </span>
          </div>
          <button
            type="button"
            onClick={onGenerateReview}
            disabled={isGenerating || isOffline}
            className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold text-white disabled:opacity-60 pointer-coarse:min-h-11 pointer-coarse:px-4"
          >
            {isGenerating && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
            {isGenerating ? 'Generating...' : 'Run Live Review'}
          </button>
        </div>
      )}

      {/* ==================== 7-DAY WEEK VIEW (UNIFIED PLANNER SHEET + OPEN DAY DETAIL) ==================== */}
      <section id="week-schedule-section" className="scroll-mt-20">
        {/* Compact Toolbar Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            {planReport ? (
              <>
                {completableDays.length > 0 ? (
                  <span className="font-mono-num font-bold text-slop-ink">
                    {completedCount}/{completableDays.length}{' '}
                    <span className="font-semibold text-stone-500 dark:text-stone-400">
                      {completableDays.length === 1 ? 'workout done' : 'workouts done'}
                    </span>
                  </span>
                ) : (
                  <span className="font-semibold text-stone-500 dark:text-stone-400">
                    Rest week
                  </span>
                )}
                {strengthProgress.total > 0 && (
                  <span
                    title="Strength sessions completed this week"
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      strengthProgress.completed === strengthProgress.total
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300'
                        : 'bg-violet-100 text-violet-800 dark:bg-violet-500/20 dark:text-violet-300'
                    }`}
                  >
                    <Dumbbell aria-hidden="true" className="h-3 w-3" />
                    <span className="font-mono-num">
                      {strengthProgress.completed}/{strengthProgress.total}
                    </span>
                    strength
                  </span>
                )}
                {unplannedRunDaysCount > 0 && (
                  <span
                    title="Days with synced runs that fall outside this plan"
                    className="font-semibold text-stone-500 dark:text-stone-400"
                  >
                    + {unplannedRunDaysCount} unplanned{' '}
                    {unplannedRunDaysCount === 1 ? 'run day' : 'run days'}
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
                    className="inline-flex items-center gap-1 text-xs font-bold text-slop-accent hover:underline"
                  >
                    <ArrowLeft className="h-3 w-3" />
                    Prior review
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
            {!isOffline && onOpenShoes && (
              <button
                type="button"
                onClick={onOpenShoes}
                className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.09] px-3 py-1.5 text-xs font-bold text-stone-700 hover:bg-slop-panel hover:text-slop-ink dark:border-white/[0.1] dark:text-stone-300 pointer-coarse:min-h-11"
              >
                <RunningShoeSvg className="h-3.5 w-3.5 text-slop-accent" />
                <span>Shoes</span>
                {activeShoes.length > 0 && (
                  <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                    ({activeShoes.length})
                  </span>
                )}
              </button>
            )}
            {planReport && (
              <>
                <button
                  type="button"
                  onClick={() => void copyPlanAsMarkdown()}
                  className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.09] px-3 py-1.5 text-xs font-bold text-stone-700 hover:bg-slop-panel hover:text-slop-ink dark:border-white/[0.1] dark:text-stone-300 pointer-coarse:min-h-11"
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
                  title="Download this week's workouts as a calendar file (.ics)"
                  className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.09] px-3 py-1.5 text-xs font-bold text-stone-700 hover:bg-slop-panel hover:text-slop-ink dark:border-white/[0.1] dark:text-stone-300 pointer-coarse:min-h-11"
                >
                  <CalendarPlus aria-hidden="true" className="h-3.5 w-3.5" />
                  Add to calendar
                </a>
              </>
            )}
          </div>
        </div>

        {/* Single-tap quick shoe tag bar when a run this week is untagged */}
        {quickTagEntry && (
          <div className="mt-3.5 rounded-xl border border-slop-accent/25 bg-slop-soft-tint/45 px-3.5 py-2.5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="font-bold uppercase tracking-wider text-slop-accent text-[10px]">
                  Pick shoe
                </span>
                <span aria-hidden="true" className="text-stone-300 dark:text-stone-600">·</span>
                <span className="font-bold text-slop-ink">
                  {quickTagEntry.day.dayOfWeek.slice(0, 3)}
                </span>
                <span className="truncate font-semibold text-stone-700 dark:text-stone-300">
                  {quickTagEntry.run.name}
                </span>
                <span className="font-mono-num text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                  ({formatDistanceFromMeters(quickTagEntry.run.distanceMeters, units)})
                </span>
              </div>
            </div>
            <RunShoeQuickPicker
              run={quickTagEntry.run}
              shoes={shoes}
              units={units}
              isOffline={isOffline}
              onSelectShoe={onSelectRunShoe}
              onAddShoe={onSaveShoe ? openAddShoe : undefined}
            />
          </div>
        )}

        {/* ==================== SMALL VIEWPORTS (< lg): UNIFIED DAY LIST ==================== */}
        <div className="mt-3.5 divide-y divide-black/[0.07] overflow-hidden rounded-xl border border-black/[0.08] [overflow-anchor:none] dark:divide-white/[0.08] dark:border-white/[0.1] lg:hidden">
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
                ref={(node) => {
                  if (node) {
                    mobileDayRefs.current.set(day.date, node);
                  } else {
                    mobileDayRefs.current.delete(day.date);
                  }
                }}
                className={`scroll-mt-[calc(66px+env(safe-area-inset-top))] transition ${
                  isOpen
                    ? 'bg-slop-panel/60'
                    : isMissed
                      ? 'bg-rose-50/35 dark:bg-rose-950/20'
                      : 'bg-slop-ground'
                }`}
              >
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => {
                    const next = isOpen ? null : day.date;
                    if (revealRafRef.current !== null) {
                      window.cancelAnimationFrame(revealRafRef.current);
                      revealRafRef.current = null;
                    }
                    if (next) {
                      const itemEl = mobileDayRefs.current.get(day.date);
                      pendingMobileScrollRef.current = itemEl
                        ? { date: next, prevTop: itemEl.getBoundingClientRect().top }
                        : null;
                    } else {
                      pendingMobileScrollRef.current = null;
                    }
                    setExpandedAccordionDate(next);
                    if (next) setSelectedDate(next);
                  }}
                  className="flex w-full items-center gap-3 px-3 py-3 text-left transition hover:bg-slop-panel/60"
                >
                  {/* Minimal Date column with accent bar */}
                  <div
                    className={`relative flex w-10 shrink-0 flex-col items-center justify-center rounded-lg py-1 ${
                      day.isToday
                        ? 'bg-slop-accent text-white'
                        : isOpen
                          ? 'bg-slop-soft-tint text-slop-accent'
                          : 'text-slop-ink'
                    }`}
                  >
                    <span
                      className={`text-[0.625rem] font-bold uppercase tracking-wider ${
                        day.isToday
                          ? 'text-white/90'
                          : isOpen
                            ? 'text-slop-accent'
                            : 'text-stone-500 dark:text-stone-400'
                      }`}
                    >
                      {day.dayOfWeek.slice(0, 3)}
                    </span>
                    <span className="font-mono-num text-sm font-bold leading-tight">{dayNum}</span>
                    <span
                      className="mt-1 h-0.5 w-4 rounded-full"
                      style={{
                        backgroundColor: accentColor,
                        boxShadow: day.isToday ? '0 0 0 1px rgba(255,255,255,0.65)' : undefined,
                      }}
                    />
                  </div>

                  {/* Summary text */}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {style && (
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${style.bg} ${style.text}`}
                        >
                          {style.label}
                        </span>
                      )}
                      {isMissed && (
                        <span className="rounded-md bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800 dark:bg-rose-500/20 dark:text-rose-300">
                          Missed
                        </span>
                      )}
                      {day.isToday && (
                        <span className="text-[10px] font-bold text-slop-accent">Today</span>
                      )}
                      {w && hasSeparateStrengthAddon(w) && (
                        <span
                          className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                            w.strengthCompleted
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300'
                              : 'bg-violet-100 text-violet-800 dark:bg-violet-500/20 dark:text-violet-300'
                          }`}
                        >
                          <Dumbbell className="h-2.5 w-2.5" />
                        </span>
                      )}
                      {day.races.length > 0 && (
                        <span className="inline-flex items-center gap-0.5 rounded-md bg-fuchsia-100 px-1.5 py-0.5 text-[10px] font-bold text-fuchsia-800 dark:bg-fuchsia-500/20 dark:text-fuchsia-300">
                          <Flag className="h-2.5 w-2.5" />
                          Race
                        </span>
                      )}
                      {day.runs.some((r) => (r.notes?.length ?? 0) > 0) && (
                        <span className="inline-flex items-center gap-0.5 rounded-md bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold text-sky-900 dark:bg-sky-500/20 dark:text-sky-300">
                          <StickyNote className="h-2.5 w-2.5" />
                          Note
                        </span>
                      )}
                      {(() => {
                        const taggedRun = day.runs.find((r) => r.shoeId && shoesById.has(r.shoeId));
                        const dayShoe = taggedRun?.shoeId ? shoesById.get(taggedRun.shoeId) : null;
                        if (!dayShoe) return null;
                        return (
                          <span className="inline-flex max-w-[9rem] items-center gap-1 rounded-md bg-slop-panel px-1.5 py-0.5 text-[10px] font-bold text-stone-700 ring-1 ring-black/[0.07] dark:text-stone-300 dark:ring-white/[0.1]">
                            <ShoeThumbnail shoe={dayShoe} size="xs" />
                            <span className="truncate">{shoeDisplayName(dayShoe)}</span>
                          </span>
                        );
                      })()}
                    </div>

                    <div
                      className={`mt-0.5 truncate text-sm font-bold ${
                        isEmptyRest
                          ? 'font-medium text-stone-400 dark:text-stone-500'
                          : isMissed
                            ? 'text-stone-500 dark:text-stone-400'
                            : w && isWorkoutTitleCrossedOff(w)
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
                    ) : w && w.workoutType === 'strength' && getSyncedStrength(w) ? (
                      <div className="font-mono-num mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                        {syncedStrengthSummary(getSyncedStrength(w)!, settings.schedule.timezone).map(
                          (part, index) => (
                            <span key={part} className="inline-flex items-center gap-2">
                              {index > 0 && (
                                <span className="text-stone-300 dark:text-stone-600">·</span>
                              )}
                              {part}
                            </span>
                          )
                        )}
                      </div>
                    ) : w && (w.targetDurationMinutes > 0 || w.targetDistanceKm > 0) ? (
                      <div className="font-mono-num mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-medium text-stone-500 dark:text-stone-400">
                        {!isWorkoutScheduleSettled(w) && (() => {
                          const scheduledLabel = formatScheduledTime12h(
                            resolveWorkoutScheduledTime(w, settings.defaultWorkoutTimes)
                          );
                          return scheduledLabel ? (
                            <>
                              <span className="font-semibold text-stone-600 dark:text-stone-300">
                                {scheduledLabel}
                              </span>
                              <span className="text-stone-300 dark:text-stone-600">·</span>
                            </>
                          ) : null;
                        })()}
                        {w.targetDurationMinutes > 0 && <span>{w.targetDurationMinutes} min</span>}
                        {w.targetDistanceKm > 0 && (
                          <>
                            <span className="text-stone-300 dark:text-stone-600">·</span>
                            <span>~{formatDistance(w.targetDistanceKm, units)}</span>
                          </>
                        )}
                        {w.treadmill && (
                          <>
                            <span className="text-stone-300 dark:text-stone-600">·</span>
                            <span>Treadmill</span>
                          </>
                        )}
                      </div>
                    ) : null}
                  </div>

                  {/* Right status check + accordion chevron */}
                  <div className="flex shrink-0 items-center gap-2">
                    {((w && isWorkoutCompleted(w)) || (!w && hasRuns)) && (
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
                  <div className="slop-msg-in border-t border-black/[0.06] bg-slop-ground px-3.5 py-3.5 dark:border-white/[0.08]">
                    <DayDetailContent
                      day={day}
                      units={units}
                      timezone={settings.schedule.timezone}
                      defaultWorkoutTimes={settings.defaultWorkoutTimes}
                      compact
                      onToggleWorkout={onToggleWorkout}
                      onToggleStrength={onToggleStrength}
                      onUpdateWorkoutTime={isOffline ? undefined : onUpdateWorkoutTime}
                      onSaveRunCorrection={isOffline ? undefined : onSaveRunCorrection}
                      onRevertRunCorrection={isOffline ? undefined : onRevertRunCorrection}
                      onSaveWorkoutNotes={isOffline ? undefined : onSaveWorkoutNotes}
                      onSaveRunNote={isOffline ? undefined : onSaveRunNote}
                      onDeleteRunNote={isOffline ? undefined : onDeleteRunNote}
                      shoes={shoes}
                      isOffline={isOffline}
                      onSelectRunShoe={isOffline ? undefined : onSelectRunShoe}
                      onAddShoe={!isOffline && onSaveShoe ? openAddShoe : undefined}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* ==================== LARGE VIEWPORTS (lg+): CONNECTED 7-COLUMN PLANNER STRIP ==================== */}
        <div className="mt-3.5 hidden lg:block">
          <div className="grid grid-cols-7 divide-x divide-black/[0.07] overflow-hidden rounded-xl border border-black/[0.09] dark:divide-white/[0.08] dark:border-white/[0.1]">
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
                  className={`group relative flex min-h-[144px] flex-col justify-between p-3 text-left transition ${
                    active
                      ? 'bg-slop-soft-tint/60'
                      : isMissed
                        ? 'bg-rose-50/40 hover:bg-rose-50/75 dark:bg-rose-950/20 dark:hover:bg-rose-950/35'
                        : 'bg-slop-ground hover:bg-slop-panel/80'
                  }`}
                >
                  {/* Active selection indicator along bottom edge */}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="bg-slop-accent absolute inset-x-0 bottom-0 h-[3px]"
                    />
                  )}

                  <div>
                    {/* Top color accent bar */}
                    <div
                      className="mb-2.5 h-[3px] w-full rounded-full transition-opacity"
                      style={{
                        backgroundColor: accentHex,
                        opacity: isEmptyRest || w?.workoutType === 'rest' ? 0.4 : 0.9,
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
                              ? 'rounded bg-slop-accent px-1.5 py-0.25 text-[11px] font-bold text-white'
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
                        {(() => {
                          const taggedRun = day.runs.find((r) => r.shoeId && shoesById.has(r.shoeId));
                          const dayShoe = taggedRun?.shoeId ? shoesById.get(taggedRun.shoeId) : null;
                          if (!dayShoe) return null;
                          return (
                            <span title={`Shoe: ${shoeDisplayName(dayShoe)}`} className="inline-flex">
                              <ShoeThumbnail shoe={dayShoe} size="xs" />
                            </span>
                          );
                        })()}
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
                        {((w && isWorkoutCompleted(w)) || (!w && hasRuns)) && (
                          <span
                            title={
                              hasRuns
                                ? `${day.runs.length} synced ${day.runs.length === 1 ? 'run' : 'runs'}`
                                : w?.workoutType === 'rest'
                                  ? 'Rest day completed'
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
                      className={`mt-2 line-clamp-3 text-[12px] font-bold leading-snug xl:line-clamp-2 ${
                        isEmptyRest
                          ? 'font-medium text-stone-400 dark:text-stone-500'
                          : isMissed
                            ? 'text-stone-500 dark:text-stone-400'
                            : w && isWorkoutTitleCrossedOff(w)
                              ? 'text-slop-ink line-through opacity-55'
                              : 'text-slop-ink'
                      }`}
                    >
                      {title}
                    </div>
                    {!hasRuns && w && w.workoutType === 'strength' && getSyncedStrength(w) && (
                      <div className="font-mono-num mt-1 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                        {syncedStrengthSummary(getSyncedStrength(w)!, settings.schedule.timezone)
                          .slice(0, 2)
                          .join(' · ')}
                      </div>
                    )}
                    {!hasRuns && w && !isWorkoutScheduleSettled(w) && (() => {
                      const scheduledLabel = formatScheduledTime12h(
                        resolveWorkoutScheduledTime(w, settings.defaultWorkoutTimes)
                      );
                      return scheduledLabel ? (
                        <div className="font-mono-num mt-1 text-[10px] font-semibold text-stone-500 dark:text-stone-400">
                          {scheduledLabel}
                          {w.treadmill && <span className="block">Treadmill</span>}
                        </div>
                      ) : null;
                    })()}
                  </div>

                  {/* Bottom load bar + crisp metrics */}
                  <div className="mt-3 space-y-1.5">
                    <div className="h-1 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.08]">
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
              timezone={settings.schedule.timezone}
              defaultWorkoutTimes={settings.defaultWorkoutTimes}
              canStepPrev={canStepPrevDay}
              canStepNext={canStepNextDay}
              onStepDay={stepSelectedDay}
              onToggleWorkout={onToggleWorkout}
              onToggleStrength={onToggleStrength}
              onUpdateWorkoutTime={isOffline ? undefined : onUpdateWorkoutTime}
              onSaveRunCorrection={isOffline ? undefined : onSaveRunCorrection}
              onRevertRunCorrection={isOffline ? undefined : onRevertRunCorrection}
              onSaveWorkoutNotes={isOffline ? undefined : onSaveWorkoutNotes}
              onSaveRunNote={isOffline ? undefined : onSaveRunNote}
              onDeleteRunNote={isOffline ? undefined : onDeleteRunNote}
              shoes={shoes}
              isOffline={isOffline}
              onSelectRunShoe={isOffline ? undefined : onSelectRunShoe}
              onAddShoe={!isOffline && onSaveShoe ? openAddShoe : undefined}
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
        isOffline={isOffline}
        isCoachBusy={isGenerating}
        onDeleteReport={onDeleteReport}
        onAnswerFollowUps={onAnswerFollowUps}
        onOpenAssessment={onOpenAssessment}
        onSelectWeek={(weekId) => {
          selectWeek(weekId);
          window.scrollTo({ top: 0, behavior: getScrollBehavior() });
        }}
      />

      {onSaveShoe && (
        <ShoeFormDialog
          open={shoeDialogOpen}
          shoe={null}
          units={units}
          onClose={() => setShoeDialogOpen(false)}
          onSubmit={onSaveShoe}
        />
      )}
    </div>
  );
}
