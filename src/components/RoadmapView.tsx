import { useEffect, useId, useMemo, useState } from 'react';
import { ArrowRight, Flag, RefreshCw } from 'lucide-react';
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
  SyncedRun,
} from '../../shared/types';
import {
  buildMacrocycles,
  getDefaultMacrocycleId,
  type MacrocyclePeriod,
} from '../../shared/macrocycles';
import { diffDaysIso, mergeRunsById } from '../../shared/trainingWeeks';
import {
  formatDateTime,
  formatDistance,
  formatElevation,
  formatMinutes,
  formatPace,
  formatShortDate,
  PHASE_STYLES,
} from '../lib/format';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { useSplitLayout } from '../lib/useSplitLayout';
import { type Figure, Figures } from './Figures';
import { MarkdownContent } from './MarkdownContent';
import { MarkReadWhenSeen } from './MarkReadWhenSeen';
import { MascotImage } from './MascotImage';
import {
  buildPhaseEntries,
  formatVolumeRange,
  hasPhaseDetails,
  PhaseDetail,
  type PhaseEntry,
  PhaseRow,
} from './RoadmapPhaseViews';
import { RoadmapSelector } from './RoadmapSelector';
import { SplitList } from './SplitList';

interface RoadmapViewProps {
  roadmaps: MacrocycleRoadmap[];
  assessments: AssessmentRecord[];
  persistedRuns: SyncedRun[];
  races: RaceEvent[];
  liveSync: LiveRunsSyncState | null;
  todayIso: string;
  hasReports: boolean;
  settings: AppSettings;
  selectedMacrocycleId: string | null;
  isGeneratingReview: boolean;
  onSelectMacrocycleId: (id: string | null) => void;
  unreadAssessmentIds: string[];
  onAssessmentRead: (assessmentId: string) => void;
  onRunInitialAssessmentAndPlan: () => void;
  onOpenCoach: () => void;
}

/** The cycle's progress, with each phase in its own color: solid once elapsed, tinted while ahead. */
function CycleProgressBar({ macrocycle, label }: { macrocycle: MacrocyclePeriod; label: string }) {
  const { progressPct, elapsedDays } = macrocycle.progress;
  const phases = macrocycle.roadmap?.phases ?? [];

  if (phases.length === 0) {
    return (
      <progress className="slop-progress mt-4 !h-1" value={progressPct} max={100} aria-label={label} />
    );
  }

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={progressPct}
      className="mt-4 flex h-1 w-full gap-0.5 overflow-clip rounded-full forced-color-adjust-none"
    >
      {phases.map((phase) => {
        const { hex, label: phaseLabel } = PHASE_STYLES[phase.phaseType] ?? PHASE_STYLES.build;
        const days = Math.max(1, diffDaysIso(phase.endDate, phase.startDate) + 1);
        const daysBefore = diffDaysIso(phase.startDate, macrocycle.startDate);
        const elapsedPct = Math.min(1, Math.max(0, (elapsedDays - daysBefore) / days)) * 100;
        return (
          <div
            key={phase.id}
            title={`${phaseLabel}: ${phase.name}`}
            className="min-w-0"
            style={{
              flexGrow: days,
              flexBasis: 0,
              background: `linear-gradient(to right, ${hex} ${elapsedPct}%, color-mix(in srgb, ${hex} 30%, transparent) ${elapsedPct}%)`,
            }}
          />
        );
      })}
    </div>
  );
}

function GoalRace({ name, date }: { name: string; date?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-bold text-fuchsia-800 dark:text-fuchsia-300">
      <Flag aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      {name}
      {date ? `, ${formatShortDate(date)}` : ''}
    </span>
  );
}

export function RoadmapView({
  roadmaps,
  assessments,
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
  unreadAssessmentIds,
  onAssessmentRead,
}: RoadmapViewProps) {
  const [selectedPhaseId, setSelectedPhaseId] = useState<string | null>(null);
  const [expandedMobilePhaseId, setExpandedMobilePhaseId] = useState<string | null>(null);

  const [splitRef, isSplit] = useSplitLayout();
  const phaseDetailId = useId();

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

  // Reset selected phase when switching macrocycles
  useEffect(() => {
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

  const stepMacrocycle = (direction: 'older' | 'newer') => {
    if (direction === 'older' && hasOlder) {
      onSelectMacrocycleId(macrocycles[currentIndex + 1].id);
    } else if (direction === 'newer' && hasNewer) {
      onSelectMacrocycleId(macrocycles[currentIndex - 1].id);
    }
  };

  const selectedRoadmap = selectedMacrocycle?.roadmap ?? null;
  const selectedAssessment = selectedMacrocycle?.assessment ?? null;
  const phases = selectedRoadmap?.phases ?? [];

  const phaseEntries = useMemo(
    () =>
      selectedMacrocycle
        ? buildPhaseEntries({
            phases: selectedMacrocycle.roadmap?.phases ?? [],
            weeks: selectedMacrocycle.weeks,
            currentPhaseId: selectedMacrocycle.isCurrent ? selectedMacrocycle.currentPhaseId : null,
            todayIso,
          })
        : [],
    [selectedMacrocycle, todayIso]
  );
  const phaseScaleMinutes = Math.max(
    1,
    ...phaseEntries.flatMap((entry) => [entry.plannedMinutes, entry.loggedMinutes])
  );
  const shownPhaseId = phases.some((phase) => phase.id === selectedPhaseId)
    ? selectedPhaseId
    : (phases[0]?.id ?? null);

  const selectPhase = (entry: PhaseEntry) => {
    const { id } = entry.phase;
    const isClosing = !isSplit && (expandedMobilePhaseId === id || !hasPhaseDetails(entry));
    setExpandedMobilePhaseId(isClosing ? null : id);
    setSelectedPhaseId(id);
  };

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

  const cycleFigures: Figure[] = [];
  let cycleLabel = '';
  if (selectedMacrocycle) {
    const { progress, stats, totalWeeks, assessment } = selectedMacrocycle;
    const muted = 'font-semibold text-stone-500 dark:text-stone-400';
    if (selectedMacrocycle.isCurrent && selectedRoadmap) {
      const isComplete = progress.daysUntil <= 0;
      const daysLeft = `${progress.daysUntil} ${progress.daysUntil === 1 ? 'day' : 'days'}`;
      cycleFigures.push({
        label: isComplete ? 'Assessment on next review' : `${daysLeft} left`,
        value: (
          <>
            {progress.elapsedDays}
            <span className={muted}> / {progress.totalDays} days</span>
          </>
        ),
        className: 'col-span-2',
      });
      cycleLabel = isComplete
        ? `Macrocycle complete (${progress.totalDays} days); end-of-cycle assessment runs on next weekly review`
        : `Macrocycle progress: ${progress.elapsedDays} of ${progress.totalDays} days elapsed (${progress.progressPct}%), ${daysLeft} remaining`;
    } else {
      cycleFigures.push({
        label: selectedMacrocycle.isInitialBaseline
          ? 'Initial baseline'
          : assessment
            ? 'Assessed'
            : selectedMacrocycle.isFuture
              ? 'Upcoming'
              : 'Completed',
        value: (
          <>
            {totalWeeks}
            <span className={muted}> {totalWeeks === 1 ? 'week' : 'weeks'}</span>
          </>
        ),
        className: 'col-span-2',
      });
      cycleLabel = `Macrocycle progress: ${progress.progressPct}%`;
    }
    cycleFigures.push(
      {
        label: stats.runsCount === 1 ? '1 run' : `${stats.runsCount} runs`,
        value: formatMinutes(Math.round(stats.totalMovingSeconds / 60)),
        className: 'col-span-2',
      },
      { label: 'Distance', value: formatDistance(stats.totalDistanceKm, units) },
      { label: 'Avg Pace', value: formatPace(stats.avgSpeedMps, units) },
      { label: 'Elevation', value: `+${formatElevation(stats.totalElevationMeters, units)}` },
      { label: 'Avg HR', value: stats.avgHeartrate ? `${Math.round(stats.avgHeartrate)} bpm` : '—' }
    );
  }

  return (
    <div ref={splitRef} className="space-y-8">
      <h1 className="sr-only">Roadmap</h1>

      {selectedMacrocycle && (
        <section aria-label="Macrocycle progress and totals">
          <RoadmapSelector
            macrocycles={macrocycles}
            unreadAssessmentIds={unreadAssessmentIds}
            selectedMacrocycle={selectedMacrocycle}
            defaultMacrocycleId={defaultMacrocycleId}
            units={units}
            hasOlderMacrocycle={hasOlder}
            hasNewerMacrocycle={hasNewer}
            onStepMacrocycle={stepMacrocycle}
            onSelectMacrocycle={(id) => onSelectMacrocycleId(id)}
          />
          <Figures
            className={`mt-3 ${
              isSplit ? 'flex flex-wrap gap-x-6 gap-y-3 xl:gap-x-9' : 'grid grid-cols-4 gap-x-3 gap-y-3'
            }`}
            items={cycleFigures}
          />
          <CycleProgressBar macrocycle={selectedMacrocycle} label={cycleLabel} />
        </section>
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
            Your macrocycle roadmap maps out multi-week training phases and target volume. Coach
            builds your initial assessment and first roadmap during setup, then
            assesses each completed cycle and designs the next one automatically.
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
          {selectedRoadmap && (
            <section className="space-y-6">
              <div className="min-w-0">
                <h2 className="font-display text-xl font-semibold text-slop-ink">{selectedRoadmap.title}</h2>
                <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500 dark:text-stone-400">
                  {selectedRoadmap.goalRaceName && (
                    <GoalRace name={selectedRoadmap.goalRaceName} date={selectedRoadmap.goalRaceDate} />
                  )}
                  <span>
                    {selectedMacrocycle.totalWeeks} {selectedMacrocycle.totalWeeks === 1 ? 'week' : 'weeks'},{' '}
                    {phases.length} {phases.length === 1 ? 'phase' : 'phases'}
                  </span>
                  <span className="min-w-0 truncate">
                    {selectedRoadmap.generatorMode !== 'demo_fallback'
                      ? `By ${selectedRoadmap.modelUsed}`
                      : 'Preview'}
                  </span>
                </p>
                {selectedRoadmap.summary && (
                  <MarkdownContent
                    content={selectedRoadmap.summary}
                    className="mt-3 text-sm leading-relaxed text-stone-700 dark:text-stone-300"
                  />
                )}
              </div>

              {phaseEntries.length > 0 && (
                <SplitList
                  items={phaseEntries}
                  getKey={(entry) => entry.phase.id}
                  selectedKey={isSplit ? shownPhaseId : expandedMobilePhaseId}
                  isSplit={isSplit}
                  detailId={phaseDetailId}
                  onSelect={selectPhase}
                  renderRow={(entry, isSelected) => (
                    <PhaseRow
                      entry={entry}
                      scaleMinutes={phaseScaleMinutes}
                      isSelected={isSelected}
                      isSplit={isSplit}
                      detailId={phaseDetailId}
                      onSelect={() => selectPhase(entry)}
                    />
                  )}
                  renderDetail={(entry) => {
                    const index = phaseEntries.indexOf(entry);
                    const previous = phaseEntries[index - 1];
                    const next = phaseEntries[index + 1];
                    return (
                      <PhaseDetail
                        entry={entry}
                        units={units}
                        isSplit={isSplit}
                        onStep={{
                          previous: previous && (() => selectPhase(previous)),
                          next: next && (() => selectPhase(next)),
                        }}
                      />
                    );
                  }}
                />
              )}

              {/* ==================== MACROCYCLE VOLUME PROGRESSION CHART ==================== */}
              {chartData.length >= 2 && (
                <section className="min-w-0 overflow-hidden border-t border-black/[0.08] pt-6 dark:border-white/[0.08]">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <h3 className="font-display text-lg font-semibold text-slop-ink">
                        Volume Trajectory
                      </h3>
                      <p className="text-xs text-stone-500 dark:text-stone-400">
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
                          margin={{ top: 8, right: 12, left: -8, bottom: 0 }}
                        >
                          <CartesianGrid
                            strokeDasharray="4 4"
                            stroke={theme.canvasDot}
                            vertical={false}
                          />
                          <XAxis
                            dataKey="weekLabel"
                            tick={{ fontSize: 10, fill: isDark ? '#A8A29E' : '#57534E' }}
                            // Label every week on typical (≤16 week) cycles instead of letting Recharts drop some.
                            interval={chartData.length > 16 ? 'preserveStartEnd' : 0}
                            axisLine={false}
                            tickLine={false}
                          />
                          <YAxis
                            tick={{ fontSize: 11, fill: isDark ? '#A8A29E' : '#57534E' }}
                            axisLine={false}
                            tickLine={false}
                            tickFormatter={(v: number) => `${v}m`}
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
            <MarkReadWhenSeen
              key={selectedAssessment.id}
              isUnread={unreadAssessmentIds.includes(selectedAssessment.id)}
              onRead={() => onAssessmentRead(selectedAssessment.id)}
              className={
                selectedRoadmap
                  ? 'border-t border-black/[0.08] pt-7 dark:border-white/[0.08]'
                  : ''
              }
            >
              <div className="min-w-0">
                <h2 className="font-display text-xl font-semibold text-slop-ink">
                  {selectedAssessment.triggerType === 'initial'
                    ? 'Initial Assessment'
                    : 'Macrocycle Assessment'}
                </h2>
                <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500 dark:text-stone-400">
                  {selectedAssessment.raceName && <GoalRace name={selectedAssessment.raceName} />}
                  <span>
                    {formatShortDate(selectedAssessment.windowStartDate)} –{' '}
                    {formatShortDate(selectedAssessment.windowEndDate)} (
                    {Math.max(1, Math.round(selectedAssessment.lookbackDays / 7))}w)
                  </span>
                  <span>
                    {selectedAssessment.runsCount} {selectedAssessment.runsCount === 1 ? 'run' : 'runs'},{' '}
                    {formatMinutes(Math.round(selectedAssessment.totalMovingSeconds / 60))},{' '}
                    {formatDistance(selectedAssessment.totalDistanceKm, units)}
                    {selectedAssessment.avgHeartrate
                      ? `, ${Math.round(selectedAssessment.avgHeartrate)} bpm avg`
                      : ''}
                  </span>
                  <span>
                    {selectedAssessment.generatorMode !== 'demo_fallback'
                      ? `By ${selectedAssessment.modelUsed}`
                      : 'Preview'}
                    , {formatDateTime(selectedAssessment.createdAt)}
                  </span>
                </p>

                {selectedAssessment.triggerReason && (
                  <p className="mt-1 text-xs italic text-stone-500 dark:text-stone-400">
                    {selectedAssessment.triggerReason}
                  </p>
                )}
              </div>

              <div className="mt-5">
                <MarkdownContent
                  content={selectedAssessment.markdown}
                  variant="article"
                  className="text-sm text-stone-700 dark:text-stone-300"
                />
              </div>
            </MarkReadWhenSeen>
          )}
        </div>
      )}
    </div>
  );
}
