import { Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import type { MacrocycleWeekPoint } from '../../shared/macrocycles';
import type { RoadmapPhase, UnitPreference } from '../../shared/types';
import { formatShortDate, PHASE_STYLES } from '../lib/format';
import { type Figure, Figures } from './Figures';
import { MarkdownContent } from './MarkdownContent';
import { PlanBar } from './PlanBar';
import { splitRowClass } from './SplitList';

export function formatVolumeRange(minMin: number, maxMin: number): string {
  if (minMin <= 0 && maxMin <= 0) return 'Flexible';
  if (minMin === maxMin || maxMin <= 0) return `${minMin}m/wk`;
  return `${minMin}–${maxMin}m/wk`;
}

function formatDistanceRange(
  minKm: number | undefined,
  maxKm: number | undefined,
  units: UnitPreference
): string | null {
  if (!minKm && !maxKm) return null;
  const factor = units === 'mi' ? 1 / 1.609344 : 1;
  const a = minKm ? Math.round(minKm * factor) : null;
  const b = maxKm ? Math.round(maxKm * factor) : null;
  if (a && b && a !== b) return `${a}–${b} ${units}/wk`;
  if (a || b) return `~${a ?? b} ${units}/wk`;
  return null;
}

/** One phase of the cycle, with what the row and its details need worked out. */
export interface PhaseEntry {
  phase: RoadmapPhase;
  /** The cycle's weeks it covers, such as "1–4". */
  weekSpan: string;
  isCurrent: boolean;
  isDone: boolean;
  /** Minutes the phase's weeks add up to, at the middle of the weekly target. */
  plannedMinutes: number;
  loggedMinutes: number;
}

export function buildPhaseEntries({
  phases,
  weeks,
  currentPhaseId,
  todayIso,
}: {
  phases: readonly RoadmapPhase[];
  weeks: readonly MacrocycleWeekPoint[];
  currentPhaseId: string | null;
  todayIso: string;
}): PhaseEntry[] {
  let nextWeek = 1;
  return phases.map((phase) => {
    const first = nextWeek;
    const last = first + Math.max(1, phase.weeksCount) - 1;
    nextWeek = last + 1;
    const phaseWeeks = weeks.filter((week) => week.phaseId === phase.id);
    return {
      phase,
      weekSpan: first === last ? `${first}` : `${first}–${last}`,
      isCurrent: phase.id === currentPhaseId,
      isDone: phase.endDate < todayIso,
      plannedMinutes: phaseWeeks.reduce((sum, week) => sum + week.targetMinutesMid, 0),
      loggedMinutes: phaseWeeks.reduce((sum, week) => sum + (week.actualMinutes ?? 0), 0),
    };
  });
}

export function hasPhaseDetails({ phase }: PhaseEntry): boolean {
  return Boolean(
    phase.targetWeeklyDistanceKmMin || phase.targetWeeklyDistanceKmMax || phase.details.trim()
  );
}

/** One phase in the cycle's list, laid out like a day in the week's. */
export function PhaseRow({
  entry,
  scaleMinutes,
  isSelected,
  isSplit,
  detailId,
  onSelect,
}: {
  entry: PhaseEntry;
  scaleMinutes: number;
  isSelected: boolean;
  isSplit: boolean;
  detailId: string;
  onSelect: () => void;
}) {
  const { phase, weekSpan, isCurrent, isDone, plannedMinutes, loggedMinutes } = entry;
  const style = PHASE_STYLES[phase.phaseType] ?? PHASE_STYLES.build;
  const canExpand = !isSplit && hasPhaseDetails(entry);

  return (
    <button
      type="button"
      aria-expanded={canExpand ? isSelected : undefined}
      aria-current={isSplit && isSelected ? 'true' : undefined}
      aria-controls={isSelected ? detailId : undefined}
      onClick={onSelect}
      className={splitRowClass(isSplit, isSelected)}
    >
      <span className={`w-11 shrink-0 text-center ${isCurrent ? 'text-slop-accent' : 'text-slop-ink'}`}>
        <span
          className={`block text-xs font-semibold ${isCurrent ? '' : 'text-stone-500 dark:text-stone-400'}`}
        >
          {isCurrent ? 'Now' : phase.weeksCount > 1 ? 'Weeks' : 'Week'}
        </span>
        <span className="font-display block whitespace-nowrap text-base font-semibold leading-tight tabular-nums">
          {isCurrent && <span className="sr-only">{phase.weeksCount > 1 ? 'Weeks ' : 'Week '}</span>}
          {weekSpan}
        </span>
      </span>

      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-3">
          <span
            className={`text-sm font-bold text-slop-ink ${isSelected && !isSplit ? 'min-w-0 break-words' : 'truncate'}`}
          >
            {phase.name}
          </span>
          {isDone && (
            <span className="shrink-0 text-emerald-600 dark:text-emerald-400">
              <Check aria-hidden="true" className="h-3.5 w-3.5 stroke-[3]" />
              <span className="sr-only">Finished</span>
            </span>
          )}
        </span>
        <span className="mt-0.5 flex items-baseline justify-between gap-3 text-xs text-stone-500 dark:text-stone-400">
          <span className="truncate">
            <span className={`font-semibold ${style.text}`}>{style.label}</span>
            {/* Beside the list, the open phase gives its dates; the narrower rows have no room */}
            {!isSplit && ` · ${formatShortDate(phase.startDate)} – ${formatShortDate(phase.endDate)}`}
          </span>
          <span className="font-mono-num shrink-0 font-bold text-slop-ink">
            {formatVolumeRange(phase.targetWeeklyMinutesMin, phase.targetWeeklyMinutesMax)}
          </span>
        </span>
        <PlanBar planned={plannedMinutes} done={loggedMinutes} scale={scaleMinutes} color={style.hex} />
      </span>

      {canExpand && (
        <ChevronDown
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 text-stone-400 transition-transform duration-200 motion-reduce:transition-none dark:text-stone-500 ${
            isSelected ? 'rotate-180' : ''
          }`}
        />
      )}
    </button>
  );
}

export function PhaseDetail({
  entry,
  units,
  isSplit,
  onStep,
}: {
  entry: PhaseEntry;
  units: UnitPreference;
  isSplit: boolean;
  /** Moves to the phase before or after; missing at either end of the cycle. */
  onStep: { previous?: () => void; next?: () => void };
}) {
  const { phase, weekSpan, isCurrent, plannedMinutes, loggedMinutes } = entry;
  const style = PHASE_STYLES[phase.phaseType] ?? PHASE_STYLES.build;
  const distance = formatDistanceRange(
    phase.targetWeeklyDistanceKmMin,
    phase.targetWeeklyDistanceKmMax,
    units
  );
  const figures: Figure[] = [
    {
      label: 'Weekly Target',
      value: formatVolumeRange(phase.targetWeeklyMinutesMin, phase.targetWeeklyMinutesMax),
    },
  ];
  if (distance) figures.push({ label: 'Est. Distance', value: distance });
  if (loggedMinutes > 0) {
    figures.push({
      label: 'Logged in Phase',
      value: (
        <>
          {loggedMinutes}
          <span className="font-semibold text-stone-500 dark:text-stone-400">
            {plannedMinutes > 0 ? ` / ~${plannedMinutes} min` : ' min'}
          </span>
        </>
      ),
    });
  }
  const stepButtonClass =
    'flex h-9 w-9 items-center justify-center rounded-lg text-stone-600 transition-colors hover:bg-slop-panel hover:text-slop-ink disabled:opacity-30 disabled:hover:bg-transparent dark:text-stone-300 pointer-coarse:h-11 pointer-coarse:w-11';

  return (
    <div className="space-y-5">
      {isSplit && (
        <div>
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 text-sm text-stone-600 dark:text-stone-400">
              <span className="font-semibold">
                {phase.weeksCount > 1 ? 'Weeks' : 'Week'} {weekSpan}, {formatShortDate(phase.startDate)} –{' '}
                {formatShortDate(phase.endDate)}
              </span>
              {isCurrent && <span className="font-bold text-slop-accent"> · Now</span>}
              <span className={`font-bold ${style.text}`}> · {style.label}</span>
            </p>
            <div className="-mr-2 flex shrink-0 items-center">
              <button
                type="button"
                onClick={onStep.previous}
                disabled={!onStep.previous}
                aria-label="Previous phase"
                title="Previous phase"
                className={stepButtonClass}
              >
                <ChevronLeft aria-hidden="true" className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={onStep.next}
                disabled={!onStep.next}
                aria-label="Next phase"
                title="Next phase"
                className={stepButtonClass}
              >
                <ChevronRight aria-hidden="true" className="h-5 w-5" />
              </button>
            </div>
          </div>
          <h3 className="font-display break-words text-2xl font-semibold text-slop-ink sm:text-3xl">{phase.name}</h3>
        </div>
      )}
      <Figures className="flex flex-wrap gap-x-9 gap-y-3" items={figures} />
      {phase.details.trim() && (
        <MarkdownContent
          content={phase.details}
          className="max-w-3xl text-sm leading-relaxed text-stone-700 dark:text-stone-300"
        />
      )}
    </div>
  );
}
