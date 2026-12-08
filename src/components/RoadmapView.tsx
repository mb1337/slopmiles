import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Copy,
  Flag,
  Milestone,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  AppSettings,
  AssessmentRecord,
  LiveRunsSyncState,
  MacrocycleRoadmap,
  RaceEvent,
  RoadmapPhase,
  ScheduledAssessment,
  StravaRun,
} from '../../shared/types';
import { computeCurrentAssessmentPeriod } from '../../shared/assessmentPeriod';
import {
  buildMacrocycles,
  formatRoadmapAsMarkdown,
  getDefaultMacrocycleId,
  type MacrocyclePeriod,
} from '../../shared/macrocycles';
import { mergeRunsById } from '../../shared/trainingWeeks';
import { copyTextToClipboard } from '../lib/browser';
import {
  formatDateTime,
  formatDistance,
  formatElevation,
  formatMinutes,
  formatPace,
  formatShortDate,
  MILESTONE_STYLES,
  PHASE_STYLES,
} from '../lib/format';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { MarkdownContent } from './MarkdownContent';
import { MascotImage } from './MascotImage';
import { RoadmapSelector } from './RoadmapSelector';

interface RoadmapViewProps {
  roadmaps: MacrocycleRoadmap[];
  assessments: AssessmentRecord[];
  scheduledAssessment: ScheduledAssessment | null;
  persistedRuns: StravaRun[];
  races: RaceEvent[];
  liveSync: LiveRunsSyncState | null;
  todayIso: string;
  hasReports: boolean;
  settings: AppSettings;
  selectedMacrocycleId: string | null;
  isGeneratingReview: boolean;
  onSelectMacrocycleId: (id: string | null) => void;
  onRunInitialAssessmentAndPlan: () => void;
  onOpenCoach: () => void;
  onDeleteAssessment: (id: string) => void;
  onDeleteRoadmap: (id: string) => void;
}

function formatVolumeRange(minMin: number, maxMin: number): string {
  if (minMin <= 0 && maxMin <= 0) return 'Flexible';
  if (minMin === maxMin || maxMin <= 0) return `${minMin}m/wk`;
  return `${minMin}–${maxMin}m/wk`;
}

function formatDistanceRange(
  minKm: number | undefined,
  maxKm: number | undefined,
  units: 'mi' | 'km'
): string | null {
  if (!minKm && !maxKm) return null;
  const factor = units === 'mi' ? 1 / 1.609344 : 1;
  const a = minKm ? Math.round(minKm * factor) : null;
  const b = maxKm ? Math.round(maxKm * factor) : null;
  if (a && b && a !== b) return `${a}–${b} ${units}/wk`;
  if (a || b) return `~${a ?? b} ${units}/wk`;
  return null;
}

export function RoadmapView({
  roadmaps,
  assessments,
  scheduledAssessment,
  persistedRuns,
  races,
  liveSync,
  todayIso,
  hasReports,
  settings,
  selectedMacrocycleId,
  isGeneratingReview,
  onSelectMacrocycleId,
  onRunInitialAssessmentAndPlan,
  onOpenCoach,
  onDeleteAssessment,
  onDeleteRoadmap,
}: RoadmapViewProps) {
  const [selectedPhaseId, setSelectedPhaseId] = useState<string | null>(null);
  const [expandedMobilePhaseId, setExpandedMobilePhaseId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<'idle' | 'roadmap' | 'assessment' | 'failed'>('idle');
  const [confirmingDeleteRoadmapId, setConfirmingDeleteRoadmapId] = useState<string | null>(null);
  const [confirmingDeleteAssessmentId, setConfirmingDeleteAssessmentId] = useState<string | null>(
    null
  );
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const units = settings.athlete.units;
  const resolvedMode = useResolvedThemeMode();
  const isDark = resolvedMode === 'dark';
  const theme = getThemePalette(settings.themeColor, resolvedMode);
  const isBusy = isGeneratingReview;

  const combinedRuns = useMemo(() => {
    const liveRuns = liveSync && liveSync.source === settings.dataSource ? liveSync.runs : [];
    return mergeRunsById(liveRuns, persistedRuns);
  }, [liveSync, persistedRuns, settings.dataSource]);

  const macrocycles = useMemo(
    () =>
      buildMacrocycles({
        roadmaps,
        assessments,
        scheduledAssessment,
        runs: combinedRuns,
        races,
        todayIso,
        reviewDayOfWeek: settings.schedule.dayOfWeek,
        timezone: settings.schedule.timezone,
        dataSource: settings.dataSource,
      }),
    [
      roadmaps,
      assessments,
      scheduledAssessment,
      combinedRuns,
      races,
      todayIso,
      settings.schedule.dayOfWeek,
      settings.schedule.timezone,
      settings.dataSource,
    ]
  );

  const defaultMacrocycleId = useMemo(
    () => getDefaultMacrocycleId(macrocycles, todayIso),
    [macrocycles, todayIso]
  );

  useEffect(() => {
    if (macrocycles.length === 0) {
      if (selectedMacrocycleId !== null) onSelectMacrocycleId(null);
      return;
    }
    if (!selectedMacrocycleId || !macrocycles.some((m) => m.id === selectedMacrocycleId)) {
      onSelectMacrocycleId(defaultMacrocycleId ?? macrocycles[0].id);
    }
  }, [macrocycles, selectedMacrocycleId, defaultMacrocycleId, onSelectMacrocycleId]);

  const currentIndex = useMemo(() => {
    if (macrocycles.length === 0) return -1;
    const idx = selectedMacrocycleId
      ? macrocycles.findIndex((m) => m.id === selectedMacrocycleId)
      : 0;
    return idx >= 0 ? idx : 0;
  }, [macrocycles, selectedMacrocycleId]);

  const selectedMacrocycle: MacrocyclePeriod | null =
    currentIndex >= 0 ? macrocycles[currentIndex] : null;
  const hasOlder = currentIndex >= 0 && currentIndex < macrocycles.length - 1;
  const hasNewer = currentIndex > 0;

  const hasAnyRoadmap = useMemo(
    () => macrocycles.some((m) => m.roadmap !== null),
    [macrocycles]
  );

  const latestAssessment = useMemo(() => {
    const sourceAssessments = assessments.filter((a) => a.dataSource === settings.dataSource);
    return sourceAssessments[0] ?? null;
  }, [assessments, settings.dataSource]);

  // Fallback countdown/stats when user has a scheduled assessment but no roadmap yet (upgraded DB)
  const fallbackCurrentPeriod = useMemo(() => {
    if (!scheduledAssessment) return null;
    return computeCurrentAssessmentPeriod({
      scheduledAssessment,
      latestAssessment,
      runs: combinedRuns,
      todayIso,
      timezone: settings.schedule.timezone,
      dataSource: settings.dataSource,
    });
  }, [
    scheduledAssessment,
    latestAssessment,
    combinedRuns,
    todayIso,
    settings.schedule.timezone,
    settings.dataSource,
  ]);

  // Reset selected phase & confirmations when switching macrocycles
  useEffect(() => {
    setCopiedKey('idle');
    setConfirmingDeleteRoadmapId(null);
    setConfirmingDeleteAssessmentId(null);
    const phases = selectedMacrocycle?.roadmap?.phases ?? [];
    if (phases.length === 0) {
      setSelectedPhaseId(null);
      setExpandedMobilePhaseId(null);
      return;
    }
    const preferred =
      selectedMacrocycle?.currentPhaseId &&
      phases.some((p) => p.id === selectedMacrocycle.currentPhaseId)
        ? selectedMacrocycle.currentPhaseId
        : phases[0].id;
    setSelectedPhaseId(preferred);
    setExpandedMobilePhaseId(preferred);
  }, [selectedMacrocycle?.id, selectedMacrocycle?.currentPhaseId, selectedMacrocycle?.roadmap?.phases]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const stepMacrocycle = (direction: 'older' | 'newer') => {
    if (direction === 'older' && hasOlder) {
      onSelectMacrocycleId(macrocycles[currentIndex + 1].id);
    } else if (direction === 'newer' && hasNewer) {
      onSelectMacrocycleId(macrocycles[currentIndex - 1].id);
    }
  };

  const handleCopyText = async (text: string, key: 'roadmap' | 'assessment') => {
    if (!text) return;
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    const ok = await copyTextToClipboard(text);
    setCopiedKey(ok ? key : 'failed');
    copyTimerRef.current = setTimeout(() => setCopiedKey('idle'), 2000);
  };

  const selectedRoadmap = selectedMacrocycle?.roadmap ?? null;
  const selectedAssessment = selectedMacrocycle?.assessment ?? null;
  const phases = selectedRoadmap?.phases ?? [];

  const selectedPhaseIndex = useMemo(() => {
    if (phases.length === 0) return -1;
    const idx = selectedPhaseId ? phases.findIndex((p) => p.id === selectedPhaseId) : 0;
    return idx >= 0 ? idx : 0;
  }, [phases, selectedPhaseId]);

  const selectedPhase: RoadmapPhase | null =
    selectedPhaseIndex >= 0 ? phases[selectedPhaseIndex] : null;

  const sourceAssessmentPeriod = useMemo(() => {
    if (!selectedMacrocycle?.sourceAssessmentId || selectedMacrocycle.assessment) return null;
    return (
      macrocycles.find((m) => m.assessment?.id === selectedMacrocycle.sourceAssessmentId) ?? null
    );
  }, [selectedMacrocycle, macrocycles]);

  // Compute week span labels ("W1–W4") for each phase
  const phaseWeekSpans = useMemo(() => {
    const map = new Map<string, string>();
    let weekCursor = 1;
    for (const p of phases) {
      const startW = weekCursor;
      const endW = weekCursor + Math.max(1, p.weeksCount) - 1;
      map.set(p.id, startW === endW ? `W${startW}` : `W${startW}–W${endW}`);
      weekCursor = endW + 1;
    }
    return map;
  }, [phases]);

  const chartData = useMemo(() => {
    if (!selectedMacrocycle || selectedMacrocycle.weeks.length < 2) return [];
    return selectedMacrocycle.weeks.map((w) => ({
      weekLabel: `W${w.weekNumber}`,
      dateLabel: formatShortDate(w.weekStartDate),
      weekStartDate: w.weekStartDate,
      phaseName: w.phaseName ?? '—',
      targetMin: w.targetMinutesMin,
      targetMax: w.targetMinutesMax,
      targetMid: w.targetMinutesMid,
      actualMinutes: w.isFutureWeek && w.actualMinutes === 0 ? null : w.actualMinutes,
      loggedMinutesDisplay: w.actualMinutes,
      isCurrentWeek: w.isCurrentWeek,
    }));
  }, [selectedMacrocycle]);

  const headerStats = selectedMacrocycle
    ? !selectedMacrocycle.roadmap &&
      !hasAnyRoadmap &&
      scheduledAssessment &&
      fallbackCurrentPeriod
      ? fallbackCurrentPeriod.stats
      : selectedMacrocycle.stats
    : fallbackCurrentPeriod?.stats ?? null;

  const showActiveCountdown = Boolean(
    selectedMacrocycle
      ? selectedMacrocycle.isCurrent && selectedMacrocycle.progress.scheduledDate
      : scheduledAssessment && fallbackCurrentPeriod
  );

  const showLegacyCountdown = Boolean(
    selectedMacrocycle &&
      !selectedMacrocycle.roadmap &&
      !hasAnyRoadmap &&
      scheduledAssessment &&
      fallbackCurrentPeriod
  );

  const activeCountdown = showLegacyCountdown
    ? fallbackCurrentPeriod
    : showActiveCountdown && selectedMacrocycle
      ? {
          scheduledDate: selectedMacrocycle.progress.scheduledDate!,
          totalDays: selectedMacrocycle.progress.totalDays,
          daysUntil: selectedMacrocycle.progress.daysUntil,
          elapsedDays: selectedMacrocycle.progress.elapsedDays,
          progressPct: selectedMacrocycle.progress.progressPct,
        }
      : null;

  return (
    <div className="space-y-7 sm:space-y-8">
      <h1 className="sr-only">Roadmap</h1>

      {/* ==================== TOP HEADER BAND: MACROCYCLE SELECTOR + PROGRESS & STATS ==================== */}
      {(selectedMacrocycle || (scheduledAssessment && fallbackCurrentPeriod)) && (
        <div className="flex flex-col gap-4 border-b border-black/[0.08] pb-5 dark:border-white/[0.08] xl:flex-row xl:items-center xl:gap-8">
          {selectedMacrocycle && (
            <div className="flex shrink-0 flex-col gap-2">
              <RoadmapSelector
                macrocycles={macrocycles}
                selectedMacrocycle={selectedMacrocycle}
                defaultMacrocycleId={defaultMacrocycleId}
                units={units}
                hasOlderMacrocycle={hasOlder}
                hasNewerMacrocycle={hasNewer}
                onStepMacrocycle={stepMacrocycle}
                onSelectMacrocycle={(id) => onSelectMacrocycleId(id)}
              />
            </div>
          )}

          {headerStats && (
            <section
              aria-label="Macrocycle progress and period stats"
              className="min-w-0 flex-1"
            >
              <div className="flex flex-col gap-3.5 sm:flex-row sm:items-center sm:gap-6">
                {/* Progress / Countdown */}
                <div className="min-w-0 flex-1">
                  {activeCountdown ? (
                    <>
                      <div className="flex flex-wrap items-baseline justify-between gap-x-2.5 gap-y-0.5">
                        <div className="flex flex-wrap items-baseline gap-1.5">
                          <span className="text-[0.6875rem] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                            Next assessment
                          </span>
                          <span className="font-mono-num text-xl font-bold text-slop-ink sm:text-2xl">
                            {activeCountdown.daysUntil <= 0 ? (
                              'Due'
                            ) : (
                              <>
                                {activeCountdown.daysUntil}{' '}
                                <span className="text-xs font-semibold text-stone-500 dark:text-stone-400">
                                  {activeCountdown.daysUntil === 1 ? 'day' : 'days'}
                                </span>
                              </>
                            )}
                          </span>
                          <time
                            dateTime={activeCountdown.scheduledDate}
                            className="text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400"
                          >
                            ({formatShortDate(activeCountdown.scheduledDate)})
                          </time>
                        </div>

                        <span className="font-mono-num text-[0.6875rem] font-bold text-slop-accent">
                          {activeCountdown.daysUntil <= 0
                            ? `Next review · ${activeCountdown.totalDays}d`
                            : `${activeCountdown.progressPct}% · ${activeCountdown.elapsedDays}/${activeCountdown.totalDays}d`}
                        </span>
                      </div>

                      <progress
                        className="slop-progress mt-2"
                        value={activeCountdown.progressPct}
                        max={100}
                        aria-label={
                          activeCountdown.daysUntil <= 0
                            ? `Next assessment due on next review (${formatShortDate(activeCountdown.scheduledDate)})`
                            : `Next assessment in ${activeCountdown.daysUntil} ${activeCountdown.daysUntil === 1 ? 'day' : 'days'} on ${formatShortDate(activeCountdown.scheduledDate)}: ${activeCountdown.elapsedDays} of ${activeCountdown.totalDays} days elapsed (${activeCountdown.progressPct}%)`
                        }
                      />

                      {scheduledAssessment &&
                        (scheduledAssessment.raceName || scheduledAssessment.reason) && (
                          <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5 text-[0.6875rem] text-stone-500 dark:text-stone-400">
                            {scheduledAssessment.raceName && (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-fuchsia-100 px-1.5 py-0.5 text-[10px] font-bold text-fuchsia-900 dark:bg-fuchsia-500/20 dark:text-fuchsia-300">
                                <Flag aria-hidden="true" className="h-2.5 w-2.5" />
                                {scheduledAssessment.raceName}
                              </span>
                            )}
                            {scheduledAssessment.reason && (
                              <span className="min-w-0 break-words">
                                {scheduledAssessment.reason}
                              </span>
                            )}
                          </div>
                        )}
                    </>
                  ) : selectedMacrocycle ? (
                    <>
                      <div className="flex flex-wrap items-baseline justify-between gap-x-2.5 gap-y-0.5">
                        <div className="flex flex-wrap items-baseline gap-1.5">
                          <span className="text-[0.6875rem] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                            {selectedMacrocycle.isInitialBaseline
                              ? 'Initial baseline'
                              : selectedMacrocycle.assessment
                                ? 'Completed cycle'
                                : 'Macrocycle'}
                          </span>
                          <span className="font-mono-num text-xl font-bold text-slop-ink sm:text-2xl">
                            {selectedMacrocycle.totalWeeks}{' '}
                            <span className="text-xs font-semibold text-stone-500 dark:text-stone-400">
                              {selectedMacrocycle.totalWeeks === 1 ? 'week' : 'weeks'}
                            </span>
                          </span>
                        </div>
                        <span className="font-mono-num text-[0.6875rem] font-bold text-emerald-700 dark:text-emerald-400">
                          {selectedMacrocycle.assessment ? 'Assessed' : 'Completed'}
                        </span>
                      </div>

                      <progress
                        className="slop-progress mt-2"
                        value={selectedMacrocycle.progress.progressPct}
                        max={100}
                        aria-label={`Macrocycle progress: ${selectedMacrocycle.progress.progressPct}%`}
                      />
                    </>
                  ) : null}
                </div>

                {/* 3-Column Period Stat Strip */}
                <div className="grid shrink-0 grid-cols-3 gap-4 border-t border-black/[0.07] pt-3 text-xs dark:border-white/[0.08] sm:gap-6 sm:border-l sm:border-t-0 sm:pl-6 sm:pt-0">
                  <div className="min-w-0">
                    <div className="text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">
                      Distance
                    </div>
                    <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-slop-ink sm:text-sm">
                      {formatDistance(headerStats.totalDistanceKm, units)}
                    </div>
                    <div className="text-[0.6875rem] text-stone-500 dark:text-stone-400">
                      {headerStats.runsCount}{' '}
                      {headerStats.runsCount === 1 ? 'run' : 'runs'}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">
                      Avg Pace
                    </div>
                    <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-slop-ink sm:text-sm">
                      {formatPace(headerStats.avgSpeedMps, units)}
                    </div>
                    <div className="text-[0.6875rem] text-stone-500 dark:text-stone-400">
                      {headerStats.totalMovingSeconds > 0
                        ? formatMinutes(Math.round(headerStats.totalMovingSeconds / 60))
                        : 'logged'}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">
                      Avg HR
                    </div>
                    <div className="font-mono-num mt-0.5 truncate text-xs font-bold text-slop-ink sm:text-sm">
                      {headerStats.avgHeartrate
                        ? `${Math.round(headerStats.avgHeartrate)} bpm`
                        : '—'}
                    </div>
                    <div className="truncate text-[0.6875rem] text-stone-500 dark:text-stone-400">
                      +{formatElevation(headerStats.totalElevationMeters, units)}
                    </div>
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>
      )}

      {/* ==================== EMPTY STATE (NO ROADMAPS AND NO ASSESSMENTS YET) ==================== */}
      {!selectedMacrocycle ? (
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
          <h2 className="font-display text-xl font-bold text-slop-ink sm:text-2xl">
            No roadmap yet
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-stone-500 dark:text-stone-400">
            Your macrocycle roadmap maps out multi-week training phases, target volume, and
            milestones. Coach builds your initial assessment and first roadmap during setup, then
            reviews and updates it automatically at each assessment.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            {!hasReports ? (
              <button
                type="button"
                onClick={onRunInitialAssessmentAndPlan}
                disabled={isBusy}
                className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold text-white disabled:opacity-60"
              >
                <RefreshCw className={`h-4 w-4 ${isGeneratingReview ? 'animate-spin' : ''}`} />
                {isGeneratingReview ? 'Generating...' : 'Run Initial Assessment & First Plan'}
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenCoach}
                className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold text-white"
              >
                <span>Build Roadmap with Coach</span>
                <ArrowRight aria-hidden="true" className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      ) : (
        <div key={selectedMacrocycle.id} className="slop-msg-in space-y-8">
          {/* Gentle banner ONLY for upgraded existing DBs that have an assessment & schedule but zero roadmaps yet */}
          {!selectedRoadmap && !hasAnyRoadmap && scheduledAssessment && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-black/[0.08] bg-slop-panel px-4 py-3 text-xs dark:border-white/[0.1]">
              <div className="flex min-w-0 items-center gap-2.5">
                <Compass aria-hidden="true" className="h-4 w-4 shrink-0 text-slop-accent" />
                <span className="min-w-0 text-stone-700 dark:text-stone-300">
                  No macrocycle roadmap has been created for your current block yet. Ask Coach in
                  Chat to design one now, or one will be created at your next assessment.
                </span>
              </div>
              <button
                type="button"
                onClick={onOpenCoach}
                className="slop-btn bg-slop-accent inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold text-white"
              >
                <span>Talk to Coach</span>
                <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* ==================== MACROCYCLE ROADMAP SECTION (OMITTED FOR INITIAL ASSESSMENT) ==================== */}
          {selectedRoadmap && (
            <section className="space-y-6">
              {/* Roadmap Header & Actions */}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                      Macrocycle Roadmap
                    </span>
                    <span className="font-mono-num text-xs font-semibold text-stone-600 dark:text-stone-400">
                      {formatShortDate(selectedRoadmap.startDate)} –{' '}
                      {formatShortDate(selectedRoadmap.endDate)} ({selectedMacrocycle.totalWeeks}w ·{' '}
                      {phases.length} {phases.length === 1 ? 'phase' : 'phases'})
                    </span>
                    {selectedRoadmap.goalRaceName && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-fuchsia-100 px-2 py-0.5 text-[10px] font-bold text-fuchsia-900 dark:bg-fuchsia-500/20 dark:text-fuchsia-300">
                        <Flag aria-hidden="true" className="h-2.5 w-2.5" />
                        {selectedRoadmap.goalRaceName}
                        {selectedRoadmap.goalRaceDate
                          ? ` · ${formatShortDate(selectedRoadmap.goalRaceDate)}`
                          : ''}
                      </span>
                    )}
                    <span className="inline-flex max-w-full items-center gap-1 text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                      <Sparkles aria-hidden="true" className="h-3 w-3 shrink-0 text-slop-accent" />
                      <span className="truncate">
                        {selectedRoadmap.generatorMode !== 'demo_fallback'
                          ? selectedRoadmap.modelUsed
                          : 'Preview'}
                      </span>
                    </span>
                    {sourceAssessmentPeriod && (
                      <button
                        type="button"
                        onClick={() => onSelectMacrocycleId(sourceAssessmentPeriod.id)}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-slop-accent hover:underline"
                      >
                        <ArrowLeft aria-hidden="true" className="h-3 w-3" />
                        {sourceAssessmentPeriod.isInitialBaseline
                          ? 'Initial assessment'
                          : 'Prior assessment'}
                      </button>
                    )}
                  </div>

                  <h2 className="font-display mt-1.5 text-xl font-bold text-slop-ink sm:text-2xl">
                    {selectedRoadmap.title}
                  </h2>

                  {selectedRoadmap.summary && (
                    <div className="mt-2">
                      <MarkdownContent
                        content={selectedRoadmap.summary}
                        className="text-sm text-stone-700 dark:text-stone-300"
                      />
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {confirmingDeleteRoadmapId === selectedRoadmap.id ? (
                    <div className="flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/75 px-3 py-1.5 dark:border-rose-500/30 dark:bg-rose-950/50">
                      <span className="text-[11px] font-semibold text-rose-900 dark:text-rose-200">
                        Delete roadmap?
                      </span>
                      <button
                        type="button"
                        onClick={() => setConfirmingDeleteRoadmapId(null)}
                        className="rounded-lg border border-black/[0.09] bg-slop-ground px-2.5 py-1 text-[11px] font-bold text-stone-600 hover:text-slop-ink dark:border-white/[0.12] dark:text-stone-300"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmingDeleteRoadmapId(null);
                          onDeleteRoadmap(selectedRoadmap.id);
                        }}
                        className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-700"
                      >
                        Delete
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyText(
                            formatRoadmapAsMarkdown(selectedRoadmap, units),
                            'roadmap'
                          )
                        }
                        aria-label="Copy roadmap as Markdown"
                        title="Copy roadmap as Markdown"
                        className="slop-btn inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[0.6875rem] font-bold text-stone-600 hover:bg-slop-panel hover:text-slop-ink dark:text-stone-400"
                      >
                        {copiedKey === 'roadmap' ? (
                          <>
                            <Check
                              aria-hidden="true"
                              className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400"
                            />
                            <span>Copied</span>
                          </>
                        ) : copiedKey === 'failed' ? (
                          <span>Copy failed</span>
                        ) : (
                          <>
                            <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingDeleteRoadmapId(selectedRoadmap.id)}
                        aria-label="Delete roadmap"
                        title="Delete roadmap"
                        className="slop-btn inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[0.6875rem] font-bold text-stone-500 hover:bg-rose-50 hover:text-rose-700 dark:text-stone-400 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>Delete</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              <span role="status" aria-live="polite" className="sr-only">
                {copiedKey === 'roadmap'
                  ? 'Roadmap copied to clipboard'
                  : copiedKey === 'assessment'
                    ? 'Assessment copied to clipboard'
                    : copiedKey === 'failed'
                      ? 'Copy failed'
                      : ''}
              </span>

              {/* ==================== TRAINING PHASES: MOBILE ACCORDION (< lg) ==================== */}
              {phases.length > 0 && (
                <div className="divide-y divide-black/[0.07] overflow-hidden rounded-xl border border-black/[0.08] dark:divide-white/[0.08] dark:border-white/[0.1] lg:hidden">
                  {phases.map((phase) => {
                    const isOpen = expandedMobilePhaseId === phase.id;
                    const style = PHASE_STYLES[phase.phaseType] ?? PHASE_STYLES.build;
                    const isCurrentPhase =
                      selectedMacrocycle.isCurrent &&
                      selectedMacrocycle.currentPhaseId === phase.id;
                    const weekSpan = phaseWeekSpans.get(phase.id) ?? `${phase.weeksCount}w`;
                    const distRange = formatDistanceRange(
                      phase.targetWeeklyDistanceKmMin,
                      phase.targetWeeklyDistanceKmMax,
                      units
                    );
                    const phaseMilestones = (selectedRoadmap.milestones ?? []).filter(
                      (m) => m.date >= phase.startDate && m.date <= phase.endDate
                    );

                    return (
                      <div
                        key={phase.id}
                        className={isOpen ? 'bg-slop-panel/60' : 'bg-slop-ground'}
                      >
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() => {
                            const next = isOpen ? null : phase.id;
                            setExpandedMobilePhaseId(next);
                            if (next) setSelectedPhaseId(next);
                          }}
                          className="flex w-full items-center gap-3 px-3.5 py-3 text-left transition hover:bg-slop-panel/60"
                        >
                          <span
                            aria-hidden="true"
                            className="h-9 w-1 shrink-0 rounded-full"
                            style={{ backgroundColor: style.hex }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${style.bg} ${style.text}`}
                              >
                                {style.label}
                              </span>
                              <span className="font-mono-num text-[10px] font-bold text-stone-500 dark:text-stone-400">
                                {weekSpan} · {phase.weeksCount}w
                              </span>
                              {isCurrentPhase && (
                                <span className="rounded bg-slop-accent px-1.5 py-0.25 text-[10px] font-bold text-white">
                                  Now
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 truncate text-sm font-bold text-slop-ink">
                              {phase.name}
                            </div>
                            <div className="font-mono-num mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] font-medium text-stone-500 dark:text-stone-400">
                              <span>
                                {formatShortDate(phase.startDate)} –{' '}
                                {formatShortDate(phase.endDate)}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-semibold text-slop-ink">
                                {formatVolumeRange(
                                  phase.targetWeeklyMinutesMin,
                                  phase.targetWeeklyMinutesMax
                                )}
                              </span>
                            </div>
                          </div>
                          <ChevronDown
                            aria-hidden="true"
                            className={`h-4 w-4 shrink-0 text-stone-400 transition-transform duration-200 dark:text-stone-500 ${
                              isOpen ? 'rotate-180 text-slop-accent' : ''
                            }`}
                          />
                        </button>

                        {isOpen && (
                          <div className="slop-msg-in space-y-3 border-t border-black/[0.06] bg-slop-ground px-4 py-3.5 text-xs dark:border-white/[0.08]">
                            {distRange && (
                              <div className="font-mono-num text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                                Est. distance: <span className="text-slop-ink">{distRange}</span>
                              </div>
                            )}
                            {phase.focus && (
                              <p className="text-sm font-medium text-slop-ink">{phase.focus}</p>
                            )}
                            {phase.keyWorkouts.length > 0 && (
                              <div>
                                <div className="text-[11px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                                  Key Workouts
                                </div>
                                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-stone-700 dark:text-stone-300">
                                  {phase.keyWorkouts.map((kw, i) => (
                                    <li key={i}>{kw}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {phase.details && (
                              <MarkdownContent
                                content={phase.details}
                                className="text-xs text-stone-600 dark:text-stone-400"
                              />
                            )}
                            {phaseMilestones.length > 0 && (
                              <div className="flex flex-wrap gap-1.5 pt-1">
                                {phaseMilestones.map((m, i) => {
                                  const mStyle =
                                    MILESTONE_STYLES[m.kind] ?? MILESTONE_STYLES.checkpoint;
                                  return (
                                    <span
                                      key={`${m.date}-${i}`}
                                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold ${mStyle.bg} ${mStyle.text}`}
                                    >
                                      <span>{formatShortDate(m.date)}</span>
                                      <span>·</span>
                                      <span>{m.title}</span>
                                    </span>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* ==================== TRAINING PHASES: DESKTOP PROPORTIONAL TIMELINE STRIP + DETAIL PANEL (lg+) ==================== */}
              {phases.length > 0 && (
                <div className="hidden lg:block">
                  <div className="flex divide-x divide-black/[0.07] overflow-hidden rounded-xl border border-black/[0.09] dark:divide-white/[0.08] dark:border-white/[0.1]">
                    {phases.map((phase) => {
                      const active = selectedPhase?.id === phase.id;
                      const style = PHASE_STYLES[phase.phaseType] ?? PHASE_STYLES.build;
                      const isCurrentPhase =
                        selectedMacrocycle.isCurrent &&
                        selectedMacrocycle.currentPhaseId === phase.id;
                      const isCompletedPhase =
                        !selectedMacrocycle.isFuture && phase.endDate < todayIso;
                      const weekSpan = phaseWeekSpans.get(phase.id) ?? `${phase.weeksCount}w`;

                      return (
                        <button
                          key={phase.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            setSelectedPhaseId(phase.id);
                            setExpandedMobilePhaseId(phase.id);
                          }}
                          style={{ flexGrow: Math.max(1, phase.weeksCount), flexBasis: 0 }}
                          className={`group relative flex min-h-[140px] min-w-[140px] flex-col justify-between p-3.5 text-left transition ${
                            active
                              ? 'bg-slop-soft-tint/60'
                              : 'bg-slop-ground hover:bg-slop-panel/80'
                          }`}
                        >
                          {active && (
                            <span
                              aria-hidden="true"
                              className="bg-slop-accent absolute inset-x-0 bottom-0 h-[3px]"
                            />
                          )}

                          <div>
                            <div
                              className="mb-2.5 h-[3px] w-full rounded-full"
                              style={{
                                backgroundColor: style.hex,
                                opacity: isCompletedPhase ? 0.55 : 0.92,
                              }}
                            />

                            <div className="flex items-center justify-between gap-1.5">
                              <span
                                className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${style.bg} ${style.text}`}
                              >
                                {style.label}
                              </span>
                              <div className="flex items-center gap-1">
                                {isCurrentPhase && (
                                  <span className="rounded bg-slop-accent px-1.5 py-0.25 text-[10px] font-bold text-white">
                                    Now
                                  </span>
                                )}
                                <span className="font-mono-num text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                                  {weekSpan}
                                </span>
                              </div>
                            </div>

                            <div className="mt-2 line-clamp-2 text-[13px] font-bold leading-snug text-slop-ink">
                              {phase.name}
                            </div>
                          </div>

                          <div className="mt-3 flex items-baseline justify-between gap-2 text-[11px]">
                            <span className="font-mono-num truncate text-stone-500 dark:text-stone-400">
                              {formatShortDate(phase.startDate)} – {formatShortDate(phase.endDate)}
                            </span>
                            <span className="font-mono-num shrink-0 font-bold text-slop-ink">
                              {formatVolumeRange(
                                phase.targetWeeklyMinutesMin,
                                phase.targetWeeklyMinutesMax
                              )}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Selected Phase Detail Panel (mirrors DayDetailPanel in TrainingView) */}
                  {selectedPhase && (
                    <div
                      key={selectedPhase.id}
                      className="slop-msg-in mt-5 border-t border-black/[0.08] pt-5 dark:border-white/[0.08]"
                    >
                      {(() => {
                        const style =
                          PHASE_STYLES[selectedPhase.phaseType] ?? PHASE_STYLES.build;
                        const weekSpan =
                          phaseWeekSpans.get(selectedPhase.id) ?? `${selectedPhase.weeksCount}w`;
                        const distRange = formatDistanceRange(
                          selectedPhase.targetWeeklyDistanceKmMin,
                          selectedPhase.targetWeeklyDistanceKmMax,
                          units
                        );
                        const phaseMilestones = (selectedRoadmap.milestones ?? []).filter(
                          (m) =>
                            m.date >= selectedPhase.startDate && m.date <= selectedPhase.endDate
                        );

                        return (
                          <div className="space-y-4">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${style.bg} ${style.text}`}
                                  >
                                    {style.label}
                                  </span>
                                  <span className="font-mono-num text-xs font-bold text-stone-600 dark:text-stone-400">
                                    {weekSpan} · {selectedPhase.weeksCount}{' '}
                                    {selectedPhase.weeksCount === 1 ? 'week' : 'weeks'} ·{' '}
                                    {formatShortDate(selectedPhase.startDate)} –{' '}
                                    {formatShortDate(selectedPhase.endDate)}
                                  </span>
                                  {selectedMacrocycle.isCurrent &&
                                    selectedMacrocycle.currentPhaseId === selectedPhase.id && (
                                      <span className="rounded bg-slop-accent px-1.5 py-0.5 text-[10px] font-bold text-white">
                                        Current Phase
                                      </span>
                                    )}
                                </div>
                                <h3 className="font-display mt-1 text-lg font-bold text-slop-ink">
                                  {selectedPhase.name}
                                </h3>
                              </div>

                              <div className="flex shrink-0 items-center gap-3">
                                <div className="text-right">
                                  <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                                    Weekly Target
                                  </div>
                                  <div className="font-mono-num text-sm font-bold text-slop-ink">
                                    {formatVolumeRange(
                                      selectedPhase.targetWeeklyMinutesMin,
                                      selectedPhase.targetWeeklyMinutesMax
                                    )}
                                    {distRange ? (
                                      <span className="ml-1.5 text-xs font-medium text-stone-500 dark:text-stone-400">
                                        ({distRange})
                                      </span>
                                    ) : null}
                                  </div>
                                </div>

                                {phases.length > 1 && (
                                  <div className="inline-flex overflow-hidden rounded-lg border border-black/[0.09] dark:border-white/[0.12]">
                                    <button
                                      type="button"
                                      disabled={selectedPhaseIndex <= 0}
                                      onClick={() => {
                                        if (selectedPhaseIndex > 0) {
                                          const prevId = phases[selectedPhaseIndex - 1].id;
                                          setSelectedPhaseId(prevId);
                                          setExpandedMobilePhaseId(prevId);
                                        }
                                      }}
                                      aria-label="Previous phase"
                                      className="flex h-8 w-8 items-center justify-center text-stone-600 transition hover:bg-slop-panel disabled:opacity-35 dark:text-stone-300"
                                    >
                                      <ChevronLeft aria-hidden="true" className="h-4 w-4" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={selectedPhaseIndex >= phases.length - 1}
                                      onClick={() => {
                                        if (selectedPhaseIndex < phases.length - 1) {
                                          const nextId = phases[selectedPhaseIndex + 1].id;
                                          setSelectedPhaseId(nextId);
                                          setExpandedMobilePhaseId(nextId);
                                        }
                                      }}
                                      aria-label="Next phase"
                                      className="flex h-8 w-8 items-center justify-center border-l border-black/[0.08] text-stone-600 transition hover:bg-slop-panel disabled:opacity-35 dark:border-white/[0.1] dark:text-stone-300"
                                    >
                                      <ChevronRight aria-hidden="true" className="h-4 w-4" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>

                            {selectedPhase.focus && (
                              <p className="text-sm font-medium text-slop-ink">
                                {selectedPhase.focus}
                              </p>
                            )}

                            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                              {selectedPhase.keyWorkouts.length > 0 && (
                                <div className="lg:col-span-5">
                                  <div className="text-[11px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                                    Key Sessions
                                  </div>
                                  <ul className="mt-2 space-y-1.5 text-sm text-stone-700 dark:text-stone-300">
                                    {selectedPhase.keyWorkouts.map((kw, i) => (
                                      <li key={i} className="flex items-start gap-2">
                                        <span
                                          aria-hidden="true"
                                          className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full"
                                          style={{ backgroundColor: style.hex }}
                                        />
                                        <span>{kw}</span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}

                              {(selectedPhase.details || phaseMilestones.length > 0) && (
                                <div
                                  className={
                                    selectedPhase.keyWorkouts.length > 0
                                      ? 'lg:col-span-7'
                                      : 'lg:col-span-12'
                                  }
                                >
                                  {selectedPhase.details && (
                                    <div>
                                      <div className="text-[11px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                                        Phase Guidance
                                      </div>
                                      <div className="mt-1.5">
                                        <MarkdownContent
                                          content={selectedPhase.details}
                                          className="text-sm text-stone-700 dark:text-stone-300"
                                        />
                                      </div>
                                    </div>
                                  )}

                                  {phaseMilestones.length > 0 && (
                                    <div className={selectedPhase.details ? 'mt-4' : ''}>
                                      <div className="text-[11px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                                        Milestones in This Phase
                                      </div>
                                      <div className="mt-2 flex flex-wrap gap-2">
                                        {phaseMilestones.map((m, i) => {
                                          const mStyle =
                                            MILESTONE_STYLES[m.kind] ??
                                            MILESTONE_STYLES.checkpoint;
                                          return (
                                            <span
                                              key={`${m.date}-${i}`}
                                              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold ${mStyle.bg} ${mStyle.text}`}
                                            >
                                              <span className="font-mono-num">
                                                {formatShortDate(m.date)}
                                              </span>
                                              <span aria-hidden="true">·</span>
                                              <span>{m.title}</span>
                                            </span>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              )}

              {/* ==================== MILESTONES & GUARDRAILS ==================== */}
              {((selectedRoadmap.milestones?.length ?? 0) > 0 ||
                (selectedRoadmap.guardrails?.length ?? 0) > 0) && (
                <div className="grid grid-cols-1 gap-6 border-t border-black/[0.08] pt-6 dark:border-white/[0.08] lg:grid-cols-12">
                  {(selectedRoadmap.milestones?.length ?? 0) > 0 && (
                    <div
                      className={
                        (selectedRoadmap.guardrails?.length ?? 0) > 0
                          ? 'lg:col-span-7'
                          : 'lg:col-span-12'
                      }
                    >
                      <h3 className="flex items-center gap-1.5 font-display text-base font-bold text-slop-ink">
                        <Milestone aria-hidden="true" className="h-4 w-4 text-slop-accent" />
                        <span>Milestones</span>
                      </h3>
                      <ol className="mt-3 divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                        {selectedRoadmap.milestones!.map((m, idx) => {
                          const mStyle =
                            MILESTONE_STYLES[m.kind] ?? MILESTONE_STYLES.checkpoint;
                          const isPastMilestone = m.date < todayIso;
                          return (
                            <li
                              key={`${m.date}-${idx}`}
                              className="flex flex-wrap items-baseline justify-between gap-2 py-2.5 first:pt-0 last:pb-0"
                            >
                              <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
                                <time
                                  dateTime={m.date}
                                  className={`font-mono-num w-14 shrink-0 text-xs font-bold ${
                                    isPastMilestone
                                      ? 'text-stone-400 dark:text-stone-500'
                                      : 'text-slop-ink'
                                  }`}
                                >
                                  {formatShortDate(m.date)}
                                </time>
                                <div className="min-w-0">
                                  <span
                                    className={`text-sm font-bold ${
                                      isPastMilestone
                                        ? 'text-stone-500 line-through dark:text-stone-400'
                                        : 'text-slop-ink'
                                    }`}
                                  >
                                    {m.title}
                                  </span>
                                  {m.notes && (
                                    <p className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">
                                      {m.notes}
                                    </p>
                                  )}
                                </div>
                              </div>
                              <span
                                className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-bold ${mStyle.bg} ${mStyle.text}`}
                              >
                                {mStyle.label}
                              </span>
                            </li>
                          );
                        })}
                      </ol>
                    </div>
                  )}

                  {(selectedRoadmap.guardrails?.length ?? 0) > 0 && (
                    <div
                      className={
                        (selectedRoadmap.milestones?.length ?? 0) > 0
                          ? 'border-t border-black/[0.07] pt-5 dark:border-white/[0.08] lg:col-span-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0'
                          : 'lg:col-span-12'
                      }
                    >
                      <h3 className="flex items-center gap-1.5 font-display text-base font-bold text-slop-ink">
                        <ShieldCheck aria-hidden="true" className="h-4 w-4 text-slop-accent" />
                        <span>Block Guardrails</span>
                      </h3>
                      <ul className="mt-3 space-y-2 text-sm text-stone-700 dark:text-stone-300">
                        {selectedRoadmap.guardrails!.map((g, idx) => (
                          <li key={idx} className="flex items-start gap-2">
                            <span
                              aria-hidden="true"
                              className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-slop-accent"
                            />
                            <span>{g}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* ==================== MACROCYCLE VOLUME PROGRESSION CHART ==================== */}
              {chartData.length >= 2 && (
                <section className="min-w-0 overflow-hidden border-t border-black/[0.08] pt-6 dark:border-white/[0.08]">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <h3 className="font-display text-base font-bold text-slop-ink">
                        Volume Trajectory
                      </h3>
                      <p className="text-[0.6875rem] text-stone-500 dark:text-stone-400">
                        Planned weekly target (bars) vs. logged minutes (line)
                      </p>
                    </div>
                    <span className="font-mono-num text-xs font-medium text-stone-500 dark:text-stone-400">
                      {chartData.length} weeks
                    </span>
                  </div>

                  <figure className="mt-4">
                    <div className="h-52 w-full sm:h-56" aria-hidden="true">
                      <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart
                          data={chartData}
                          margin={{ top: 8, right: 12, left: -16, bottom: 0 }}
                        >
                          <CartesianGrid
                            strokeDasharray="4 4"
                            stroke={theme.canvasDot}
                            vertical={false}
                          />
                          <XAxis
                            dataKey="weekLabel"
                            tick={{ fontSize: 11, fill: isDark ? '#A8A29E' : '#57534E' }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <YAxis
                            tick={{ fontSize: 11, fill: isDark ? '#A8A29E' : '#57534E' }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <Tooltip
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
                            labelFormatter={(_label, payload) => {
                              const row = payload?.[0]?.payload as
                                | (typeof chartData)[number]
                                | undefined;
                              return row
                                ? `${row.weekLabel} (${row.dateLabel}) · ${row.phaseName}`
                                : '';
                            }}
                          />
                          <Bar
                            dataKey="targetMid"
                            name="Target (min)"
                            fill={theme.accentSoft}
                            stroke={theme.accent}
                            strokeOpacity={0.35}
                            radius={[6, 6, 0, 0]}
                            maxBarSize={32}
                          />
                          <Line
                            type="monotone"
                            dataKey="actualMinutes"
                            name="Logged (min)"
                            stroke={theme.accent}
                            strokeWidth={2.4}
                            dot={{ r: 3.5, fill: theme.accent }}
                            connectNulls={false}
                          />
                        </ComposedChart>
                      </ResponsiveContainer>
                    </div>

                    <figcaption className="mt-3">
                      <details className="border-t border-black/[0.06] pt-2.5 text-xs dark:border-white/[0.08]">
                        <summary className="cursor-pointer font-semibold text-stone-600 hover:text-slop-ink dark:text-stone-400 dark:hover:text-stone-200">
                          View macrocycle weekly target table ({chartData.length} weeks)
                        </summary>
                        <div
                          tabIndex={0}
                          role="region"
                          aria-label="Macrocycle weekly volume targets and logged totals"
                          className="mt-2.5 overflow-x-auto"
                        >
                          <table className="w-full border-collapse text-left text-xs">
                            <caption className="sr-only">
                              Weekly planned target minutes and logged minutes across this
                              macrocycle
                            </caption>
                            <thead>
                              <tr className="border-b border-black/[0.08] dark:border-white/[0.1]">
                                <th scope="col" className="py-1.5 pr-4 font-bold text-slop-ink">
                                  Week
                                </th>
                                <th scope="col" className="py-1.5 pr-4 font-bold text-slop-ink">
                                  Phase
                                </th>
                                <th scope="col" className="py-1.5 pr-4 font-bold text-slop-ink">
                                  Target
                                </th>
                                <th scope="col" className="py-1.5 font-bold text-slop-ink">
                                  Logged
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {chartData.map((row) => (
                                <tr
                                  key={row.weekStartDate}
                                  className="border-b border-black/[0.05] last:border-b-0 dark:border-white/[0.06]"
                                >
                                  <td className="py-1.5 pr-4 font-medium text-slop-ink">
                                    {row.weekLabel} ({row.dateLabel})
                                  </td>
                                  <td className="py-1.5 pr-4 text-stone-600 dark:text-stone-400">
                                    {row.phaseName}
                                  </td>
                                  <td className="font-mono-num py-1.5 pr-4 text-stone-700 dark:text-stone-300">
                                    {formatVolumeRange(row.targetMin, row.targetMax)}
                                  </td>
                                  <td className="font-mono-num py-1.5 font-semibold text-slop-ink">
                                    {row.actualMinutes !== null
                                      ? `${row.actualMinutes} min`
                                      : '—'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </details>
                    </figcaption>
                  </figure>
                </section>
              )}
            </section>
          )}

          {/* ==================== ASSESSMENT SECTION (RETROSPECTIVE — BELOW ROADMAP WHEN PAIRED) ==================== */}
          {selectedAssessment && (
            <section
              key={selectedAssessment.id}
              className={
                selectedRoadmap
                  ? 'border-t border-black/[0.08] pt-7 dark:border-white/[0.08]'
                  : ''
              }
            >
              {/* Compact Metadata Header */}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                      {selectedAssessment.triggerType === 'initial'
                        ? 'Initial Assessment'
                        : 'Macrocycle Assessment'}
                    </span>
                    <span className="font-mono-num text-xs font-bold text-slop-ink">
                      {formatShortDate(selectedAssessment.windowStartDate)} –{' '}
                      {formatShortDate(selectedAssessment.windowEndDate)} (
                      {Math.max(1, Math.round(selectedAssessment.lookbackDays / 7))}w)
                    </span>
                    {selectedAssessment.raceName && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-fuchsia-100 px-2 py-0.5 text-[10px] font-bold text-fuchsia-900 dark:bg-fuchsia-500/20 dark:text-fuchsia-300">
                        <Flag aria-hidden="true" className="h-2.5 w-2.5" />
                        {selectedAssessment.raceName}
                      </span>
                    )}
                    <span className="inline-flex max-w-full items-center gap-1 text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                      <Sparkles aria-hidden="true" className="h-3 w-3 shrink-0 text-slop-accent" />
                      <span className="truncate">
                        {selectedAssessment.generatorMode !== 'demo_fallback'
                          ? selectedAssessment.modelUsed
                          : 'Preview'}
                      </span>
                    </span>
                  </div>

                  <p className="font-mono-num mt-1 text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">
                    {selectedAssessment.runsCount}{' '}
                    {selectedAssessment.runsCount === 1 ? 'run' : 'runs'} ·{' '}
                    {formatMinutes(Math.round(selectedAssessment.totalMovingSeconds / 60))} ·{' '}
                    {formatDistance(selectedAssessment.totalDistanceKm, units)}
                    {selectedAssessment.avgHeartrate
                      ? ` · ${Math.round(selectedAssessment.avgHeartrate)} bpm avg`
                      : ''}{' '}
                    · Generated {formatDateTime(selectedAssessment.createdAt)}
                  </p>

                  {selectedAssessment.triggerReason && (
                    <p className="mt-1 text-xs italic text-stone-500 dark:text-stone-400">
                      {selectedAssessment.triggerReason}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {confirmingDeleteAssessmentId === selectedAssessment.id ? (
                    <div className="flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/75 px-3 py-1.5 dark:border-rose-500/30 dark:bg-rose-950/50">
                      <span className="text-[11px] font-semibold text-rose-900 dark:text-rose-200">
                        Delete?
                      </span>
                      <button
                        type="button"
                        onClick={() => setConfirmingDeleteAssessmentId(null)}
                        className="rounded-lg border border-black/[0.09] bg-slop-ground px-2.5 py-1 text-[11px] font-bold text-stone-600 hover:text-slop-ink dark:border-white/[0.12] dark:text-stone-300"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmingDeleteAssessmentId(null);
                          onDeleteAssessment(selectedAssessment.id);
                        }}
                        className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-700"
                      >
                        Delete
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyText(selectedAssessment.markdown, 'assessment')
                        }
                        aria-label="Copy assessment as Markdown"
                        title="Copy assessment as Markdown"
                        className="slop-btn inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[0.6875rem] font-bold text-stone-600 hover:bg-slop-panel hover:text-slop-ink dark:text-stone-400"
                      >
                        {copiedKey === 'assessment' ? (
                          <>
                            <Check
                              aria-hidden="true"
                              className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400"
                            />
                            <span>Copied</span>
                          </>
                        ) : copiedKey === 'failed' ? (
                          <span>Copy failed</span>
                        ) : (
                          <>
                            <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingDeleteAssessmentId(selectedAssessment.id)}
                        aria-label="Delete assessment"
                        title="Delete assessment"
                        className="slop-btn inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[0.6875rem] font-bold text-stone-500 hover:bg-rose-50 hover:text-rose-700 dark:text-stone-400 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>Delete</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Pure Markdown Assessment Body directly on open canvas */}
              <div className="mt-5 border-t border-black/[0.06] pt-6 dark:border-white/[0.08]">
                <MarkdownContent
                  content={selectedAssessment.markdown}
                  variant="article"
                  className="text-sm text-stone-700 dark:text-stone-300"
                />
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
