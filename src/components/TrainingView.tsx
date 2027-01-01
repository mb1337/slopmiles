import { allWorkouts, dayWorkouts } from '../../shared/doubles';
import { workoutPlaceLabel } from '../../shared/courses';
import { receivesRuns, sharesHistory } from '../../shared/dataSources';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CalendarCheck, CalendarPlus, Check, Copy, RefreshCw } from 'lucide-react';
import { isHandBuilt, type PlanDayChange } from '../../shared/planEditing';
import type {
  AppSettings,
  AssessmentRecord,
  LiveRunsSyncState,
  PlannedWorkout,
  RaceEvent,
  ShoeWithStats,
  SyncedRun,
  WeeklyReportRecord,
  AdHocStrength,
  WorkoutPart,
} from '../../shared/types';
import {
  addDaysIso,
  buildTrainingWeeks,
  getDefaultDayDateForWeek,
  getDefaultTrainingWeekId,
  isWeekReadyForEarlyReview,
  mergeRunsById,
  type TrainingDay,
} from '../../shared/trainingWeeks';
import {
  formatScheduledTime12h,
  hasSeparateStrengthAddon,
  isCompletableWorkout,
  isStrengthTrainingCompleted,
  isWorkoutCompleted,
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
  formatElevation,
  formatMinutes,
  formatPace,
} from '../lib/format';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { useSplitLayout } from '../lib/useSplitLayout';
import { CoachReviewSection } from './CoachReviewSection';
import { UnreadDot } from './UnreadDot';
import { DayDetailContent, DayDetailHeader } from './DayDetailPanel';
import { Figures } from './Figures';
import { MascotImage } from './MascotImage';
import { RunShoeQuickPicker } from './RunShoeQuickPicker';
import { ShoeFormDialog, type ShoeFormSubmitPayload } from './ShoeFormDialog';
import { RunningShoeSvg } from './ShoeThumbnail';
import { SplitList } from './SplitList';
import { getDayMinutes, WeekDayRow } from './WeekDayRow';
import { WeekSelector } from './WeekSelector';
import { DayPlanActions } from './workouts/DayPlanActions';
import { WeekPlanActions } from './workouts/WeekPlanActions';
import { useUpcomingDays } from './workouts/PlanDialogs';

interface TrainingViewProps {
  todayIso: string;
  reports: WeeklyReportRecord[];
  assessments: AssessmentRecord[];
  persistedRuns: SyncedRun[];
  adHocStrength: AdHocStrength[];
  shoes: ShoeWithStats[];
  settings: AppSettings;
  races: RaceEvent[];
  liveSync: LiveRunsSyncState | null;
  isGenerating: boolean;
  isOffline?: boolean;
  focusReviewSignal?: number;
  focusDateSignal?: { date: string; seq: number } | null;
  onOpenAssessment: (assessmentId: string) => void;
  unreadReportIds: string[];
  onReviewRead: (reportId: string) => void;
  onGenerateReview: () => void;
  onAnswerFollowUps?: (
    reportId: string,
    answers: Array<{ questionId: string; answer: string }>
  ) => Promise<boolean>;
  onToggleWorkout: (reportId: string, workoutId: string, completed: boolean) => void;
  onToggleStrength: (reportId: string, workoutId: string, strengthCompleted: boolean) => void;
  onSkipWorkout?: (reportId: string, workoutId: string, part: WorkoutPart, skipped: boolean) => void;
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
  /** Changes days of the plan by hand. Rejects when it wasn't changed. */
  onChangePlan: (days: PlanDayChange[]) => Promise<void>;
  onOpenWorkouts: () => void;
  /** Opens the Shoe Rotation section in Settings. */
  onOpenShoes?: () => void;
  onOpenSettings?: (tab: 'coach') => void;
}

const ACTION_CLASS =
  'inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-bold text-stone-600 transition-colors hover:bg-slop-panel hover:text-slop-ink dark:text-stone-300 pointer-coarse:min-h-11';

export function TrainingView({
  todayIso,
  reports,
  assessments,
  persistedRuns,
  adHocStrength,
  shoes,
  settings,
  races,
  liveSync,
  isGenerating,
  isOffline = false,
  focusReviewSignal = 0,
  focusDateSignal = null,
  onOpenAssessment,
  unreadReportIds,
  onReviewRead,
  onGenerateReview,
  onAnswerFollowUps,
  onToggleWorkout,
  onToggleStrength,
  onSkipWorkout,
  onUpdateWorkoutTime,
  onSaveRunCorrection,
  onRevertRunCorrection,
  onSaveWorkoutNotes,
  onSaveRunNote,
  onDeleteRunNote,
  onSelectRunShoe,
  onSaveShoe,
  onChangePlan,
  onOpenWorkouts,
  onOpenShoes,
  onOpenSettings,
}: TrainingViewProps) {
  const hasCoach = settings.coachEnabled !== false;
  const [selectedWeekId, setSelectedWeekId] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [expandedAccordionDate, setExpandedAccordionDate] = useState<string | null>(null);
  const [shoeDialogOpen, setShoeDialogOpen] = useState(false);
  const [copiedMarkdown, setCopiedMarkdown] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHandledFocusSignalRef = useRef(0);
  const lastHandledFocusDateSeqRef = useRef(0);
  const previousTodayRef = useRef(todayIso);
  const mobileDayRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const pendingMobileScrollRef = useRef<{ date: string; prevTop: number } | null>(null);
  const revealRafRef = useRef<number | null>(null);
  const [splitRef, isSplit] = useSplitLayout();
  const dayDetailId = useId();

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (revealRafRef.current !== null) window.cancelAnimationFrame(revealRafRef.current);
    };
  }, []);

  const units = settings.athlete.units;
  const upcomingDays = useUpcomingDays(reports, settings, todayIso);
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
        adHocStrength,
        todayIso,
        reviewDayOfWeek: settings.schedule.dayOfWeek,
        timezone: settings.schedule.timezone,
        dataSource: settings.dataSource,
        runsAreAuthoritative: true,
        showsNextWeek: !isOffline,
      }),
    [
      sourceReports,
      combinedRuns,
      races,
      adHocStrength,
      todayIso,
      settings.schedule.dayOfWeek,
      settings.schedule.timezone,
      settings.dataSource,
      isOffline,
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

  // An app left open overnight moves on to the new day if today was the open one, unless that
  // would lose a note, distance or answer to the coach that's being typed.
  useEffect(() => {
    const previousToday = previousTodayRef.current;
    if (previousToday === todayIso) return;
    previousTodayRef.current = todayIso;
    if (selectedDate !== previousToday) return;
    const draft = '#week-schedule-section form, main textarea:not(:placeholder-shown)';
    if (document.querySelector(draft)) return;
    const nextWeek = weeks.find((w) => w.id === defaultWeekId);
    if (!nextWeek) return;
    const nextDate = getDefaultDayDateForWeek(nextWeek, todayIso);
    setSelectedWeekId(nextWeek.id);
    setSelectedDate(nextDate);
    setExpandedAccordionDate((prev) => (prev === previousToday ? nextDate : prev));
  }, [todayIso, selectedDate, weeks, defaultWeekId]);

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
  const completableWorkouts = useMemo(
    () => plannedDays.flatMap((d) => dayWorkouts(d.workout)).filter(isCompletableWorkout),
    [plannedDays]
  );
  const completedCount = useMemo(
    () => completableWorkouts.filter(isWorkoutCompleted).length,
    [completableWorkouts]
  );
  const unplannedRunDaysCount = useMemo(
    () => weekDays.filter((d) => d.workout === null && d.runs.length > 0).length,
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

  const barScaleMinutes = useMemo(
    () => Math.max(45, ...weekDays.flatMap((d) => Object.values(getDayMinutes(d)))),
    [weekDays]
  );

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
      ...allWorkouts(planReport.analysis.plan).map((w: PlannedWorkout) => {
        const dur = w.targetDurationMinutes > 0 ? `${w.targetDurationMinutes} min` : 'Rest';
        const dist =
          w.targetDistanceKm > 0 ? ` · ~${formatDistance(w.targetDistanceKm, units)}` : '';
        const strengthAddon = normalizeStrengthAddon(w.strengthAddon);
        const scheduledTime = formatScheduledTime12h(
          resolveWorkoutScheduledTime(w, settings.defaultWorkoutTimes)
        );
        const sections = [
          `## ${w.dayOfWeek} (${w.date}${scheduledTime ? ` · ${scheduledTime}` : ''}) — ${w.title}`,
          `*${w.workoutType.toUpperCase()}${workoutPlaceLabel(w) ? ` · ${workoutPlaceLabel(w)}` : ''} · ${dur}${dist}${w.targetPaceDescription ? ` · ${w.targetPaceDescription}` : ''}*`,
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
  if (!selectedWeek || (hasCoach && sourceReports.length === 0 && combinedRuns.length === 0)) {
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
          <button type="button" onClick={onOpenWorkouts} disabled={isOffline} className={ACTION_CLASS}>
            Build a Workout Yourself
          </button>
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

  const selectDay = (day: TrainingDay) => {
    if (revealRafRef.current !== null) {
      window.cancelAnimationFrame(revealRafRef.current);
      revealRafRef.current = null;
    }
    const isClosing = !isSplit && expandedAccordionDate === day.date;
    const itemEl = mobileDayRefs.current.get(day.date);
    pendingMobileScrollRef.current =
      !isSplit && !isClosing && itemEl
        ? { date: day.date, prevTop: itemEl.getBoundingClientRect().top }
        : null;
    setExpandedAccordionDate(isClosing ? null : day.date);
    if (!isClosing) setSelectedDate(day.date);
  };

  const weekActions = (
    <div className="-mx-2.5 flex flex-wrap items-center">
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
          className={ACTION_CLASS}
        >
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          Prior review
          {unreadReportIds.includes(originReviewWeek.reviewReport?.id ?? '') && (
            <UnreadDot label="New" />
          )}
        </button>
      )}
      {!isOffline && (
        <WeekPlanActions
          week={selectedWeek}
          previousWeek={weeks[selectedWeekIndex + 1] ?? null}
          units={units}
          className={ACTION_CLASS}
          onChangePlan={onChangePlan}
          onOpenWorkouts={hasCoach ? onOpenWorkouts : undefined}
        />
      )}
      {!isOffline && onOpenShoes && (
        <button type="button" onClick={onOpenShoes} className={ACTION_CLASS}>
          <RunningShoeSvg className="h-4 w-4" />
          Shoes
        </button>
      )}
      {planReport && (
        <>
          <button type="button" onClick={() => void copyPlanAsMarkdown()} className={ACTION_CLASS}>
            {copiedMarkdown === 'copied' ? (
              <Check aria-hidden="true" className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Copy aria-hidden="true" className="h-3.5 w-3.5" />
            )}
            {copiedMarkdown === 'copied' ? 'Copied' : copiedMarkdown === 'failed' ? 'Copy failed' : 'Copy plan'}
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
            className={ACTION_CLASS}
          >
            <CalendarPlus aria-hidden="true" className="h-3.5 w-3.5" />
            Add to calendar
          </a>
        </>
      )}
    </div>
  );

  const { stats } = selectedWeek;

  return (
    <div ref={splitRef} className="space-y-8">
      <h1 className="sr-only">Training</h1>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
          <WeekSelector
            weeks={weeks}
            unreadReportIds={unreadReportIds}
            selectedWeek={selectedWeek}
            defaultWeekId={defaultWeekId}
            units={units}
            hasOlderWeek={hasOlderWeek}
            hasNewerWeek={hasNewerWeek}
            onStepWeek={stepWeek}
            onSelectWeek={(id) => selectWeek(id)}
          />
          {isSplit && weekActions}
        </div>

        <Figures
          className={`mt-3 ${
            isSplit ? 'flex flex-wrap gap-x-6 gap-y-3 xl:gap-x-9' : 'grid grid-cols-4 gap-x-3 gap-y-3'
          }`}
          items={[
            {
              label: targetMinutes > 0 ? `${targetPct}% of plan` : 'No plan target',
              value: (
                <>
                  {loggedMinutes}
                  <span className="font-semibold text-stone-500 dark:text-stone-400">
                    {targetMinutes > 0 ? ` / ${targetMinutes} min` : ' min'}
                  </span>
                </>
              ),
              className: 'col-span-2',
              title: [
                isPartialPlanWeek && `${planWindowMinutes} min logged on planned days`,
                planReport?.planVdot &&
                  `Plan built at VDOT ${planReport.planVdot.value.toFixed(1)} (${planReport.planVdot.detail})`,
              ]
                .filter(Boolean)
                .join('. '),
            },
            ...(completableWorkouts.length > 0
              ? [{ label: 'Workouts', value: `${completedCount}/${completableWorkouts.length}` }]
              : []),
            ...(strengthProgress.total > 0
              ? [{ label: 'Strength', value: `${strengthProgress.completed}/${strengthProgress.total}` }]
              : []),
            {
              label: stats.runsCount === 1 ? '1 run' : `${stats.runsCount} runs`,
              value: formatDistance(stats.totalDistanceKm, units),
            },
            { label: 'Avg Pace', value: formatPace(stats.avgSpeedMps, units) },
            { label: 'Elevation', value: `+${formatElevation(stats.totalElevationMeters, units)}` },
            { label: 'Avg HR', value: stats.avgHeartrate ? `${Math.round(stats.avgHeartrate)} bpm` : '—' },
          ]}
        />

        {/* The week's progress doubles as the rule under its totals */}
        <progress
          className="slop-progress mt-4 !h-1"
          value={progressValue}
          max={100}
          aria-label={
            targetMinutes > 0
              ? `Weekly volume progress: ${planWindowMinutes} of ${targetMinutes} planned minutes (${targetPct}%)`
              : `Weekly volume logged: ${loggedMinutes} minutes`
          }
        />

        {((hasCoach && isWeekReadyForEarlyReview(selectedWeek)) || (planReport && unplannedRunDaysCount > 0)) && (
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-stone-500 dark:text-stone-400">
            {hasCoach && isWeekReadyForEarlyReview(selectedWeek) && (
              <button
                type="button"
                onClick={onGenerateReview}
                disabled={isGenerating || isOffline}
                className="slop-btn bg-slop-accent inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3.5 font-bold text-white disabled:opacity-60 pointer-coarse:min-h-11"
              >
                {isGenerating ? (
                  <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CalendarCheck aria-hidden="true" className="h-3.5 w-3.5" />
                )}
                {isGenerating ? 'Generating...' : 'Run Review & Next Plan'}
              </button>
            )}
            {planReport && unplannedRunDaysCount > 0 && (
              <span>
                {unplannedRunDaysCount} {unplannedRunDaysCount === 1 ? 'run day' : 'run days'} outside this plan
              </span>
            )}
          </div>
        )}
      </div>

      {/* First-run call to action: the most important next step, so it leads the page */}
      {hasCoach && sourceReports.every(isHandBuilt) && (
        <section className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-xl font-semibold text-slop-ink">
              Ready for your initial assessment &amp; first plan
            </h2>
            <p className="mt-1 max-w-prose text-sm text-stone-600 dark:text-stone-400">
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
        </section>
      )}

      {planReport?.generatorMode === 'demo_fallback' && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-stone-700 dark:text-stone-300">
          <p className="min-w-0 max-w-prose break-words">
            <strong className="text-slop-ink">Preview plan.</strong>{' '}
            {getProviderDisplayName(settings.aiProvider)} wasn&rsquo;t available, so this is sample
            coaching.{' '}
            <a
              href="/settings/coach"
              onClick={(e) => {
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                onOpenSettings?.('coach');
              }}
              className="font-bold text-slop-accent underline-offset-2 hover:underline"
            >
              Check AI setup
            </a>
            , then run a live review with <strong>{getActiveReviewModelLabel(settings)}</strong>.
          </p>
          <button
            type="button"
            onClick={onGenerateReview}
            disabled={isGenerating || isOffline}
            className="slop-btn bg-slop-accent inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold text-white disabled:opacity-60 pointer-coarse:min-h-11"
          >
            {isGenerating && <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />}
            {isGenerating ? 'Generating...' : 'Run Live Review'}
          </button>
        </div>
      )}

      <section id="week-schedule-section" aria-label="Days" className="scroll-mt-20">
        {quickTagEntry && (
          <div className="mb-6">
            <p className="mb-2.5 text-sm text-stone-600 dark:text-stone-400">
              Which shoe for{' '}
              <strong className="text-slop-ink">
                {quickTagEntry.day.dayOfWeek.slice(0, 3)}, {quickTagEntry.run.name}
              </strong>{' '}
              ({formatDistanceFromMeters(quickTagEntry.run.distanceMeters, units)})?
            </p>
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

        <SplitList
          items={weekDays}
          getKey={(day) => day.date}
          selectedKey={isSplit ? (selectedDay?.date ?? null) : expandedAccordionDate}
          isSplit={isSplit}
          detailId={dayDetailId}
          onSelect={selectDay}
          itemRef={(date, node) => {
            if (node) {
              mobileDayRefs.current.set(date, node);
            } else {
              mobileDayRefs.current.delete(date);
            }
          }}
          renderRow={(day, isSelected) => (
            <WeekDayRow
              day={day}
              units={units}
              timezone={settings.schedule.timezone}
              defaultWorkoutTimes={settings.defaultWorkoutTimes}
              shoesById={shoesById}
              scaleMinutes={barScaleMinutes}
              isSelected={isSelected}
              isSplit={isSplit}
              detailId={dayDetailId}
              onSelect={() => selectDay(day)}
            />
          )}
          renderDetail={(day) => (
            <>
              {isSplit && (
                <DayDetailHeader
                  day={day}
                  defaultWorkoutTimes={settings.defaultWorkoutTimes}
                  canStepPrev={canStepPrevDay}
                  canStepNext={canStepNextDay}
                  onStepDay={stepSelectedDay}
                />
              )}
              <DayDetailContent
                day={day}
                units={units}
                isSplit={isSplit}
                timezone={settings.schedule.timezone}
                defaultWorkoutTimes={settings.defaultWorkoutTimes}
                receivesRuns={receivesRuns(settings)}
                hasCoach={hasCoach}
                planActions={
                  !isOffline && (
                    <DayPlanActions
                      key={day.date}
                      day={day}
                      days={upcomingDays}
                      units={units}
                      onChangePlan={onChangePlan}
                    />
                  )
                }
                onToggleWorkout={onToggleWorkout}
                onToggleStrength={onToggleStrength}
                onSkipWorkout={isOffline ? undefined : onSkipWorkout}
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
            </>
          )}
        />

        {!isSplit && <div className="mt-4">{weekActions}</div>}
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
        onAnswerFollowUps={hasCoach ? onAnswerFollowUps : undefined}
        onOpenAssessment={onOpenAssessment}
        unreadReportIds={unreadReportIds}
        onReviewRead={onReviewRead}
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
