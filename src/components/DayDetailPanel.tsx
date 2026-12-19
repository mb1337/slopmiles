import { useId, useMemo, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Dumbbell,
  Flag,
  Pencil,
  Plus,
  RotateCcw,
  Ruler,
  SquarePen,
  StickyNote,
  Trash2,
} from 'lucide-react';
import type {
  DefaultWorkoutTimes,
  MatchedHealthStrength,
  PlannedWorkout,
  ShoeWithStats,
  StravaRun,
  UnitPreference,
} from '../../shared/types';
import type { TrainingDay } from '../../shared/trainingWeeks';
import {
  hasCorrectedDistance,
  isTreadmillRun,
} from '../../shared/runCorrections';
import { combineRuns, getSessionRuns } from '../../shared/workoutSession';
import {
  describeSyncedStrength,
  formatScheduledTime12h,
  healthStrengthActivityLabel,
  getRunLocalTimestamp,
  getSyncedStrength,
  getWeekdayKeyFromDateIso,
  hasScheduledWorkoutActivity,
  hasSeparateStrengthAddon,
  canManuallyCompleteWorkout,
  isStrengthCompletionLocked,
  isStrengthTrainingCompleted,
  isWorkoutScheduleSettled,
  isWorkoutTitleCrossedOff,
  normalizeDefaultWorkoutTimes,
  normalizeScheduledTime,
  normalizeStrengthAddon,
  resolveWorkoutScheduledTime,
} from '../../shared/workoutUtils';
import {
  formatDistance,
  formatDistanceFromMeters,
  formatDuration,
  formatElevation,
  formatPace,
  formatShortDate,
  WORKOUT_STYLES,
} from '../lib/format';
import { useWorkoutComparison } from '../lib/useWorkoutComparison';
import { MarkdownContent } from './MarkdownContent';
import { AddNoteButton, NoteEditor } from './NoteEditor';
import { hasWorkoutTargets, isMeaningfulMetricLabel, PlanVsActual } from './PlanVsActual';
import { RunBreakdown } from './RunBreakdown';
import { RunShoeQuickPicker } from './RunShoeQuickPicker';
import { TreadmillDistanceEditor } from './TreadmillDistanceEditor';
import { WorkoutEffortLine } from './WorkoutEffortLine';

export interface DayDetailContentProps {
  day: TrainingDay;
  units: UnitPreference;
  /** For start times of runs that don't carry their own local time. */
  timezone?: string;
  defaultWorkoutTimes?: DefaultWorkoutTimes;
  onToggleWorkout: (reportId: string, workoutId: string, completed: boolean) => void;
  onToggleStrength: (reportId: string, workoutId: string, strengthCompleted: boolean) => void;
  onUpdateWorkoutTime?: (
    reportId: string,
    workoutId: string,
    scheduledTime: string | null
  ) => Promise<void>;
  /** Rejects when the save fails, so the distance editor keeps the entered value. */
  onSaveRunCorrection?: (runId: string, distanceMeters: number) => Promise<void>;
  onRevertRunCorrection?: (runId: string) => Promise<void>;
  /** Both reject when the note wasn't saved. */
  onSaveWorkoutNotes?: (reportId: string, workoutId: string, notes: string) => Promise<void>;
  onSaveRunNote?: (runId: string, noteId: string | null, content: string) => Promise<void>;
  onDeleteRunNote?: (noteId: string) => Promise<void>;
  shoes?: ShoeWithStats[];
  isOffline?: boolean;
  onSelectRunShoe?: (runId: string, shoeId: string | null) => Promise<void>;
  onAddShoe?: () => void;
  compact?: boolean;
}

interface DayDetailPanelProps extends DayDetailContentProps {
  canStepPrev: boolean;
  canStepNext: boolean;
  onStepDay: (delta: -1 | 1) => void;
}

function getPrimaryActionLabel(workout: PlannedWorkout): string {
  if (workout.workoutType === 'strength') {
    return isStrengthTrainingCompleted(workout) ? 'Strength Completed' : 'Mark Strength Complete';
  }
  return workout.completed ? 'Completed' : 'Mark Complete';
}

/** The Apple Health strength workout that completed the day's strength, shown like a logged run. */
function LoggedStrengthCard({
  strength,
  timezone,
}: {
  strength: MatchedHealthStrength;
  timezone?: string;
}) {
  const { startTime } = describeSyncedStrength(strength, timezone);
  const metrics = [
    { label: 'Duration', value: formatDuration(strength.durationSeconds) },
    strength.activeEnergyKcal ? { label: 'Active Energy', value: `${strength.activeEnergyKcal} kcal` } : null,
    strength.averageHeartrate ? { label: 'Avg HR', value: `${strength.averageHeartrate} bpm` } : null,
    strength.effortScore ? { label: 'Effort', value: `${strength.effortScore}/10` } : null,
  ].filter((metric): metric is { label: string; value: string } => Boolean(metric));

  return (
    <div className="py-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white">
          <Check className="h-3 w-3 stroke-[3]" />
        </span>
        <h4 className="font-display min-w-0 break-words text-base font-bold text-slop-ink">
          {healthStrengthActivityLabel(strength.activityType)}
        </h4>
        <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300">
          Matched to Plan
        </span>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2.5 border-y border-black/[0.07] py-3 dark:border-white/[0.08] sm:grid-cols-4">
        {metrics.map((metric) => (
          <div key={metric.label} className="min-w-0">
            <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400">
              {metric.label}
            </div>
            <div className="font-mono-num mt-0.5 text-sm font-bold text-slop-ink sm:text-base">
              {metric.value}
            </div>
          </div>
        ))}
      </div>

      <div className="font-mono-num mt-2.5 flex flex-wrap gap-x-3.5 gap-y-1 text-[11px] font-semibold text-stone-500 dark:text-stone-400">
        {startTime && <span>Started {startTime}</span>}
        {strength.maxHeartrate && <span>Max {strength.maxHeartrate} bpm</span>}
      </div>
    </div>
  );
}

function StrengthAddonCard({
  content,
  completed,
  onToggle,
  showToggle = true,
  disabled = false,
  locked = false,
}: {
  content: string;
  completed: boolean;
  onToggle?: () => void;
  showToggle?: boolean;
  disabled?: boolean;
  /** Apple Health completed it: shown as done, with nothing to toggle. */
  locked?: boolean;
}) {
  return (
    <div
      className={`mt-4 border-l-2 py-1 pl-4 text-xs leading-relaxed transition sm:text-sm ${
        showToggle && completed
          ? 'border-emerald-500/70 text-emerald-950 dark:text-emerald-200'
          : 'border-violet-500/75 text-slop-ink'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className={`inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider ${
            showToggle && completed
              ? 'text-emerald-800 dark:text-emerald-300'
              : 'text-violet-800 dark:text-violet-300'
          }`}
        >
          <Dumbbell className="h-3.5 w-3.5" />
          <span>Strength &amp; Stability</span>
        </div>
        {showToggle && !locked && onToggle && (
          <button
            type="button"
            disabled={disabled}
            title={disabled ? 'Available once this day arrives' : undefined}
            onClick={onToggle}
            className={`slop-btn inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-bold transition disabled:cursor-not-allowed disabled:opacity-45 ${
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
        className={`mt-1.5 max-w-3xl leading-relaxed text-stone-700 dark:text-stone-300 ${showToggle && completed ? 'opacity-65' : ''}`}
      />
    </div>
  );
}

function LoggedRunDetailCard({
  run,
  units,
  timezone,
  isMatchedToWorkout,
  isComparedToPlan,
  isTreadmill,
  shoes = [],
  isOffline = false,
  onSelectRunShoe,
  onAddShoe,
  onSaveRunCorrection,
  onRevertRunCorrection,
  onSaveRunNote,
  onDeleteRunNote,
}: {
  run: StravaRun;
  units: UnitPreference;
  timezone?: string;
  isMatchedToWorkout: boolean;
  /** This run alone is next to the plan's targets, so leave its main metrics out here. */
  isComparedToPlan: boolean;
  isTreadmill: boolean;
  shoes?: ShoeWithStats[];
  isOffline?: boolean;
  onSelectRunShoe?: (runId: string, shoeId: string | null) => Promise<void>;
  onAddShoe?: () => void;
  onSaveRunCorrection?: (runId: string, distanceMeters: number) => Promise<void>;
  onRevertRunCorrection?: (runId: string) => Promise<void>;
  onSaveRunNote?: (noteId: string | null, content: string) => Promise<void>;
  onDeleteRunNote?: (noteId: string) => Promise<void>;
}) {
  const [reverting, setReverting] = useState(false);
  const [editingDistance, setEditingDistance] = useState(false);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);
  /** The note being edited, or 'new' while adding one. */
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const runNotes = run.notes ?? [];
  const startTime = formatScheduledTime12h(
    getRunLocalTimestamp(run.startDate, timezone, run.startDateLocal).time
  );
  const hasHeartrate = typeof run.averageHeartrate === 'number' && run.averageHeartrate > 0;
  const canCorrectDistance = Boolean(
    onSaveRunCorrection && (isTreadmill || hasCorrectedDistance(run))
  );

  return (
    <div className="py-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white">
            <Check className="h-3 w-3 stroke-[3]" />
          </span>
          <h4 className="font-display min-w-0 break-words text-base font-bold text-slop-ink">
            {run.name}
          </h4>
          {isMatchedToWorkout && (
            <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300">
              Matched to Plan
            </span>
          )}
          {run.sportType && run.sportType !== 'Run' && (
            <span className="rounded-md bg-slop-panel px-2 py-0.5 text-[10px] font-bold text-stone-600 dark:text-stone-300">
              {run.sportType}
            </span>
          )}
          {run.correction && (
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900 dark:bg-amber-500/20 dark:text-amber-300">
              <Pencil className="h-2.5 w-2.5" />
              Corrected
            </span>
          )}
          {runNotes.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-md bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-900 dark:bg-sky-500/20 dark:text-sky-300">
              <StickyNote className="h-2.5 w-2.5" />
              {runNotes.length === 1 ? 'Note' : `${runNotes.length} Notes`}
            </span>
          )}
        </div>
      </div>

      {/* Primary 4-metric strip: open hairline-bounded band */}
      {!isComparedToPlan && (
        <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2.5 border-y border-black/[0.07] py-3 dark:border-white/[0.08] sm:grid-cols-4">
          <div className="min-w-0">
            <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400">
              Distance
            </div>
            <div className="font-mono-num mt-0.5 text-sm font-bold text-slop-ink sm:text-base">
              {formatDistanceFromMeters(run.distanceMeters, units)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400">
              Moving Time
            </div>
            <div className="font-mono-num mt-0.5 text-sm font-bold text-slop-ink sm:text-base">
              {formatDuration(run.movingTimeSeconds)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400">
              Avg Pace
            </div>
            <div className="font-mono-num mt-0.5 text-sm font-bold text-slop-ink sm:text-base">
              {formatPace(run.averageSpeedMps, units)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400">
              {hasHeartrate ? 'Avg HR' : 'Elevation'}
            </div>
            <div className="font-mono-num mt-0.5 text-sm font-bold text-slop-ink sm:text-base">
              {hasHeartrate
                ? `${Math.round(run.averageHeartrate ?? 0)} bpm`
                : `+${formatElevation(run.totalElevationGainMeters, units)}`}
            </div>
          </div>
        </div>
      )}

      {/* Secondary telemetry row */}
      <div className="font-mono-num mt-2.5 flex flex-wrap gap-x-3.5 gap-y-1 text-[11px] font-semibold text-stone-500 dark:text-stone-400">
        {startTime && <span>Started {startTime}</span>}
        {(hasHeartrate || isComparedToPlan) && (
          <span>+{formatElevation(run.totalElevationGainMeters, units)}</span>
        )}
        {typeof run.maxHeartrate === 'number' && run.maxHeartrate > 0 && (
          <span>Max {Math.round(run.maxHeartrate)} bpm</span>
        )}
        {typeof run.averageCadence === 'number' && run.averageCadence > 0 && (
          <span>{Math.round(run.averageCadence * 2)} spm</span>
        )}
        {typeof run.sufferScore === 'number' && run.sufferScore > 0 && (
          <span>Effort {run.sufferScore}</span>
        )}
        {typeof run.perceivedExertion === 'number' && run.perceivedExertion > 0 && (
          <span>RPE {run.perceivedExertion}/10</span>
        )}
      </div>

      {/* Single-tap shoe selector */}
      <RunShoeQuickPicker
        run={run}
        shoes={shoes}
        units={units}
        isOffline={isOffline}
        onSelectShoe={onSelectRunShoe}
        onAddShoe={onAddShoe}
        collapsible
      />

      {/* Correction details */}
      {run.correction && (
        <div className="mt-3 border-l-2 border-amber-500/80 py-1 pl-3.5 text-xs text-amber-950 dark:text-amber-200">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-amber-800 dark:text-amber-300">
              <Pencil className="h-3 w-3" />
              Corrected Workout
            </span>
            <div className="flex items-center gap-1.5">
              {canCorrectDistance && !editingDistance && (
                <button
                  type="button"
                  onClick={() => setEditingDistance(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-black/[0.09] px-2 py-0.5 text-[11px] font-bold text-stone-700 transition hover:bg-slop-panel hover:text-slop-ink dark:border-white/[0.12] dark:text-stone-300"
                >
                  <Ruler aria-hidden="true" className="h-3 w-3" />
                  Edit distance
                </button>
              )}
              {onRevertRunCorrection && (
                <button
                  type="button"
                  disabled={reverting}
                  onClick={async () => {
                    setReverting(true);
                    try {
                      await onRevertRunCorrection(run.id);
                    } finally {
                      setReverting(false);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-black/[0.09] px-2 py-0.5 text-[11px] font-bold text-stone-700 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:border-white/[0.12] dark:text-stone-300 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                >
                  <RotateCcw className="h-3 w-3" />
                  {reverting ? 'Reverting...' : 'Revert'}
                </button>
              )}
            </div>
          </div>
          <p className="mt-1 text-xs leading-snug text-stone-700 dark:text-stone-300">
            {run.correction.reason}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-stone-500 dark:text-stone-400">
            <span className="font-bold">Original:</span>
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
            {typeof run.correction.original.averageHeartrate === 'number' &&
              run.correction.original.averageHeartrate > 0 && (
              <>
                <span>·</span>
                <span className="font-mono-num">
                  {Math.round(run.correction.original.averageHeartrate)} bpm
                </span>
              </>
            )}
          </div>
        </div>
      )}

      {editingDistance && onSaveRunCorrection && (
        <TreadmillDistanceEditor
          run={run}
          units={units}
          onSave={(distanceMeters) => onSaveRunCorrection(run.id, distanceMeters)}
          onClose={() => setEditingDistance(false)}
        />
      )}

      {run.description && (
        <p className="mt-3 max-w-3xl break-words text-xs italic leading-relaxed text-stone-600 dark:text-stone-400">
          “{run.description}”
        </p>
      )}

      {/* Attached Run Notes (from Coach Chat or manual) */}
      {runNotes.length > 0 && (
        <div className="mt-3 border-l-2 border-sky-500/75 py-1 pl-3.5 text-xs">
          <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-sky-800 dark:text-sky-300">
            <StickyNote className="h-3 w-3 shrink-0" />
            <span>{runNotes.length === 1 ? 'Run Note' : `Run Notes (${runNotes.length})`}</span>
          </div>
          <ul className="mt-1.5 divide-y divide-black/[0.06] dark:divide-white/[0.08]">
            {runNotes.map((note) => {
              const isDeleting = deletingNoteId === note.id;
              if (onSaveRunNote && editingNoteId === note.id) {
                return (
                  <li key={note.id} className="py-2 first:pt-0.5 last:pb-0">
                    <NoteEditor
                      label="Edit run note"
                      placeholder="Note"
                      initialText={note.content}
                      onSave={(text) => onSaveRunNote(note.id, text)}
                      onClose={() => setEditingNoteId(null)}
                    />
                  </li>
                );
              }
              return (
                <li
                  key={note.id}
                  className="flex items-start justify-between gap-2 py-2 first:pt-0.5 last:pb-0"
                >
                  <div className="min-w-0 flex-1">
                    <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-slop-ink">
                      {note.content}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-semibold text-stone-500 dark:text-stone-400">
                      {note.source === 'coach_chat' && (
                        <span className="font-bold text-sky-800 dark:text-sky-300">Coach ·</span>
                      )}
                      <span>{formatShortDate(note.updatedAt)}</span>
                    </div>
                  </div>
                  {onSaveRunNote && (
                    <button
                      type="button"
                      onClick={() => setEditingNoteId(note.id)}
                      aria-label="Edit run note"
                      title="Edit run note"
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-stone-400 transition hover:bg-slop-panel hover:text-slop-ink dark:text-stone-500"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {onDeleteRunNote && (
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={async () => {
                        setDeletingNoteId(note.id);
                        try {
                          await onDeleteRunNote(note.id);
                        } finally {
                          setDeletingNoteId(null);
                        }
                      }}
                      aria-label="Delete run note"
                      title="Delete run note"
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-stone-400 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-45 dark:text-stone-500 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {(onSaveRunNote || (canCorrectDistance && !run.correction)) && (
        <div className="mt-3">
          {onSaveRunNote && editingNoteId === 'new' ? (
            <NoteEditor
              label="Run note"
              placeholder="Tell your coach how this run felt, or why it was cut short."
              onSave={(text) => onSaveRunNote(null, text)}
              onClose={() => setEditingNoteId(null)}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {onSaveRunNote && (
                <AddNoteButton onClick={() => setEditingNoteId('new')}>
                  <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                  Add note
                </AddNoteButton>
              )}
              {canCorrectDistance && !run.correction && !editingDistance && (
                <AddNoteButton onClick={() => setEditingDistance(true)}>
                  <Ruler aria-hidden="true" className="h-3.5 w-3.5" />
                  Correct distance
                </AddNoteButton>
              )}
            </div>
          )}
        </div>
      )}

      <RunBreakdown run={run} units={units} />
    </div>
  );
}

export function DayDetailContent({
  day,
  units,
  timezone,
  defaultWorkoutTimes,
  onToggleWorkout,
  onToggleStrength,
  onUpdateWorkoutTime,
  onSaveRunCorrection,
  onRevertRunCorrection,
  onSaveWorkoutNotes,
  onSaveRunNote,
  onDeleteRunNote,
  shoes = [],
  isOffline = false,
  onSelectRunShoe,
  onAddShoe,
  compact = false,
}: DayDetailContentProps) {
  const scheduledTimeInputId = useId();
  const [savingTime, setSavingTime] = useState(false);
  const [editingNotes, setEditingNotes] = useState(false);
  const workout = day.workout;
  const reportId = day.workoutReportId;
  const canEditNotes = Boolean(reportId && onSaveWorkoutNotes);
  // A logged run takes its own notes, so the workout only offers one when there is no run.
  const canAddNotes = canEditNotes && !day.isFuture && day.runs.length === 0;
  const matchedRunIds = new Set(workout && getSessionRuns(workout).map((run) => run.runId));
  // The plan keeps a summary of each matched run, for when the run itself isn't loaded.
  const sessionRuns = useMemo(
    () =>
      workout
        ? getSessionRuns(workout).map(
            (matched) => day.runs.find((run) => run.id === matched.runId) ?? matched
          )
        : [],
    [workout, day.runs]
  );
  const comparedSession =
    workout && sessionRuns.length > 0 && hasWorkoutTargets(workout)
      ? combineRuns(sessionRuns)
      : undefined;
  const comparison = useWorkoutComparison(reportId, workout, sessionRuns, isOffline);
  const strengthContent = workout ? normalizeStrengthAddon(workout.strengthAddon) : '';
  const hasSeparateStrength = workout ? hasSeparateStrengthAddon(workout) : false;
  const isFutureIncomplete = day.isFuture && Boolean(workout && !workout.completed);
  const isFutureStrengthIncomplete =
    day.isFuture && Boolean(workout && !workout.strengthCompleted);

  const showPacePill = workout && isMeaningfulMetricLabel(workout, workout.targetPaceDescription);
  const showHrPill = workout && isMeaningfulMetricLabel(workout, workout.targetHrZone);
  const syncedStrength = workout ? getSyncedStrength(workout) : undefined;
  // Once the run or strength workout is in, its own start time is what matters.
  const hasActiveSchedule = workout
    ? !isWorkoutScheduleSettled(workout) && hasScheduledWorkoutActivity(workout)
    : false;
  const effectiveScheduledTime = workout
    ? resolveWorkoutScheduledTime(workout, defaultWorkoutTimes)
    : undefined;
  const defaultDayTime = workout
    ? normalizeDefaultWorkoutTimes(defaultWorkoutTimes)[getWeekdayKeyFromDateIso(workout.date)]
    : undefined;
  const isTimeCustomized = Boolean(
    workout?.scheduledTimeCustomized &&
      effectiveScheduledTime &&
      defaultDayTime &&
      effectiveScheduledTime !== defaultDayTime
  );

  const handleTimeChange = async (nextRaw: string) => {
    if (!workout || !reportId || !onUpdateWorkoutTime) return;
    const normalized = normalizeScheduledTime(nextRaw);
    if (!normalized || normalized === effectiveScheduledTime) return;
    setSavingTime(true);
    try {
      await onUpdateWorkoutTime(reportId, workout.id, normalized);
    } finally {
      setSavingTime(false);
    }
  };

  const handleResetTime = async () => {
    if (!workout || !reportId || !onUpdateWorkoutTime) return;
    setSavingTime(true);
    try {
      await onUpdateWorkoutTime(reportId, workout.id, null);
    } finally {
      setSavingTime(false);
    }
  };

  return (
    <div className={compact ? 'space-y-3.5' : 'space-y-5'}>
      {/* Race Day Banner */}
      {day.races.length > 0 && (
        <div className="space-y-2">
          {day.races.map((race) => (
            <div
              key={race.id}
              className="flex flex-wrap items-center justify-between gap-2 border-l-2 border-fuchsia-500 bg-fuchsia-50/55 py-2 pl-3.5 pr-3 text-xs text-fuchsia-950 dark:bg-fuchsia-950/30 dark:text-fuchsia-200"
            >
              <div className="flex items-center gap-2 font-bold">
                <Flag className="h-3.5 w-3.5 shrink-0 text-fuchsia-600 dark:text-fuchsia-400" />
                <span>{race.name}</span>
                <span className="text-[11px] font-semibold text-fuchsia-700 dark:text-fuchsia-300">
                  · {race.distance}
                </span>
              </div>
              {race.goalTime && (
                <span className="font-mono-num text-[11px] font-bold text-fuchsia-800 dark:text-fuchsia-300">
                  Goal: {race.goalTime}
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      {/* ==================== PLANNED WORKOUT ==================== */}
      {workout && (
        <div>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1">
              {!compact && (
                <h3
                  className={`font-display break-words text-lg font-bold text-slop-ink sm:text-xl ${
                    isWorkoutTitleCrossedOff(workout) ? 'line-through opacity-55' : ''
                  }`}
                >
                  {workout.title}
                </h3>
              )}

              {/* Target metrics inline spec row */}
              {!comparedSession && hasWorkoutTargets(workout) && (
                <div
                  className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-stone-600 dark:text-stone-400 ${compact ? '' : 'mt-1.5'}`}
                >
                  {workout.targetDurationMinutes > 0 && (
                    <span className="font-mono-num font-bold text-slop-ink">
                      {workout.targetDurationMinutes} min
                    </span>
                  )}
                  {workout.targetDistanceKm > 0 && (
                    <>
                      {workout.targetDurationMinutes > 0 && <span aria-hidden="true" className="text-stone-300 dark:text-stone-600">·</span>}
                      <span className="font-mono-num font-semibold text-stone-700 dark:text-stone-300">
                        ~{formatDistance(workout.targetDistanceKm, units)}
                      </span>
                    </>
                  )}
                  {workout.treadmill && (
                    <>
                      <span aria-hidden="true" className="text-stone-300 dark:text-stone-600">·</span>
                      <span className="font-semibold text-stone-700 dark:text-stone-300">Treadmill</span>
                    </>
                  )}
                  {showPacePill && (
                    <>
                      {(workout.targetDurationMinutes > 0 || workout.targetDistanceKm > 0) && (
                        <span aria-hidden="true" className="text-stone-300 dark:text-stone-600">·</span>
                      )}
                      <span className="font-mono-num font-semibold text-stone-700 dark:text-stone-300">
                        {workout.targetPaceDescription}
                      </span>
                    </>
                  )}
                  {showHrPill && (
                    <>
                      {(workout.targetDurationMinutes > 0 ||
                        workout.targetDistanceKm > 0 ||
                        showPacePill) && (
                        <span aria-hidden="true" className="text-stone-300 dark:text-stone-600">·</span>
                      )}
                      <span className="font-semibold text-stone-600 dark:text-stone-400">
                        {workout.targetHrZone}
                      </span>
                    </>
                  )}
                </div>
              )}

              {comparedSession && (
                <div className={compact ? '' : 'mt-3'}>
                  <PlanVsActual
                    workout={workout}
                    session={comparedSession}
                    comparison={comparison}
                    runs={sessionRuns}
                    units={units}
                  />
                  {reportId && !isOffline && (
                    <WorkoutEffortLine
                      key={workout.id}
                      reportId={reportId}
                      workout={workout}
                      runs={sessionRuns}
                    />
                  )}
                </div>
              )}

              {/* Scheduled Workout Time */}
              {hasActiveSchedule && effectiveScheduledTime && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                  {reportId && onUpdateWorkoutTime ? (
                    <>
                      <label
                        htmlFor={scheduledTimeInputId}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-stone-600 dark:text-stone-400"
                      >
                        <Clock aria-hidden="true" className="h-3.5 w-3.5 text-slop-accent" />
                        <span>Scheduled</span>
                      </label>
                      <input
                        id={scheduledTimeInputId}
                        type="time"
                        disabled={savingTime}
                        value={effectiveScheduledTime}
                        onChange={(e) => void handleTimeChange(e.target.value)}
                        className="slop-input !min-h-8 w-auto rounded-lg px-2 py-0.5 font-mono-num text-base font-bold text-slop-ink disabled:opacity-55 sm:text-xs pointer-coarse:!min-h-11"
                      />
                      {isTimeCustomized && defaultDayTime && (
                        <button
                          type="button"
                          disabled={savingTime}
                          onClick={() => void handleResetTime()}
                          title={`Reset to ${day.dayOfWeek} default (${formatScheduledTime12h(defaultDayTime)})`}
                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-bold text-stone-500 transition hover:bg-slop-panel hover:text-slop-ink disabled:opacity-50 dark:text-stone-400"
                        >
                          <RotateCcw aria-hidden="true" className="h-3 w-3" />
                          Reset
                        </button>
                      )}
                    </>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-mono-num text-[11px] font-semibold text-stone-600 dark:text-stone-400">
                      <Clock aria-hidden="true" className="h-3 w-3 text-slop-accent" />
                      {formatScheduledTime12h(effectiveScheduledTime)}
                    </span>
                  )}
                </div>
              )}
            </div>

            {reportId && canManuallyCompleteWorkout(workout) && !isStrengthCompletionLocked(workout) && (
              <button
                type="button"
                disabled={isFutureIncomplete}
                onClick={() =>
                  workout.workoutType === 'strength'
                    ? onToggleStrength(
                        reportId,
                        workout.id,
                        !isStrengthTrainingCompleted(workout)
                      )
                    : onToggleWorkout(reportId, workout.id, !workout.completed)
                }
                title={isFutureIncomplete ? 'Available once this day arrives' : undefined}
                className={`slop-btn inline-flex w-full shrink-0 items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-45 sm:w-auto ${
                  workout.completed
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : workout.workoutType === 'strength'
                      ? 'bg-violet-600 text-white hover:bg-violet-700'
                      : 'bg-slop-accent text-white'
                }`}
              >
                {workout.workoutType === 'strength' && !workout.completed ? (
                  <Dumbbell className="h-3.5 w-3.5" />
                ) : (
                  <Check className="h-3.5 w-3.5 stroke-[2.8]" />
                )}
                {getPrimaryActionLabel(workout)}
              </button>
            )}
          </div>

          {/* Workout Details directly in reading flow */}
          {workout.details && (
            <div className="mt-3.5 max-w-3xl text-xs sm:text-sm">
              <MarkdownContent
                content={workout.details}
                className="leading-relaxed text-stone-700 dark:text-stone-300"
              />
            </div>
          )}

          {/* Strength Add-on */}
          {strengthContent && (
            <StrengthAddonCard
              content={strengthContent}
              completed={Boolean(workout.strengthCompleted)}
              showToggle={hasSeparateStrength && Boolean(reportId)}
              locked={isStrengthCompletionLocked(workout)}
              disabled={isFutureStrengthIncomplete}
              onToggle={
                reportId
                  ? () =>
                      onToggleStrength(
                        reportId,
                        workout.id,
                        !workout.strengthCompleted
                      )
                  : undefined
              }
            />
          )}

          {editingNotes && reportId && onSaveWorkoutNotes ? (
            <div className="mt-3.5">
              <NoteEditor
                label="Your notes"
                placeholder="How did it go? Anything your coach should know?"
                initialText={workout.athleteNotes}
                allowEmpty={Boolean(workout.athleteNotes)}
                onSave={(text) => onSaveWorkoutNotes(reportId, workout.id, text)}
                onClose={() => setEditingNotes(false)}
              />
            </div>
          ) : workout.athleteNotes ? (
            <div className="mt-3.5 max-w-3xl border-l-2 border-stone-300 pl-3.5 text-xs leading-relaxed text-stone-700 dark:border-stone-600 dark:text-stone-300">
              <p className="whitespace-pre-wrap break-words">
                <strong className="text-slop-ink">Your Notes: </strong>
                {workout.athleteNotes}
              </p>
              {canEditNotes && (
                <button
                  type="button"
                  onClick={() => setEditingNotes(true)}
                  className="mt-1 text-[11px] font-bold text-slop-accent hover:underline pointer-coarse:py-3"
                >
                  Edit notes
                </button>
              )}
            </div>
          ) : (
            canAddNotes && (
              <div className="mt-3">
                <AddNoteButton onClick={() => setEditingNotes(true)}>
                  <SquarePen aria-hidden="true" className="h-3.5 w-3.5" />
                  Add notes for your coach
                </AddNoteButton>
              </div>
            )
          )}

          {workout.rationale && (
            <p className="mt-3 max-w-3xl text-xs italic leading-relaxed text-stone-500 dark:text-stone-400">
              <span className="font-bold not-italic text-stone-600 dark:text-stone-300">Coach&apos;s Note: </span>
              {workout.rationale}
            </p>
          )}
        </div>
      )}

      {/* ==================== LOGGED ACTIVITY ON THIS DAY ==================== */}
      {(day.runs.length > 0 || syncedStrength) && (
        <div className={workout ? 'border-t border-black/[0.07] pt-4 dark:border-white/[0.08]' : ''}>
          {(workout || day.runs.length > 1) && (
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                {workout ? 'Logged Activity' : 'Logged Runs'}
              </span>
              {day.runs.length > 1 && (
                <span className="font-mono-num text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                  Total: {formatDistanceFromMeters(day.loggedDistanceMeters, units)} ·{' '}
                  {formatDuration(day.loggedMovingSeconds)}
                </span>
              )}
            </div>
          )}
          <div className="divide-y divide-black/[0.07] dark:divide-white/[0.08]">
            {syncedStrength && (
              <div className="py-3 first:pt-0 last:pb-0">
                <LoggedStrengthCard strength={syncedStrength} timezone={timezone} />
              </div>
            )}
            {day.runs.map((run) => (
              <div key={run.id} className="py-3 first:pt-0 last:pb-0">
                <LoggedRunDetailCard
                  run={run}
                  units={units}
                  timezone={timezone}
                  isMatchedToWorkout={matchedRunIds.has(run.id)}
                  isComparedToPlan={
                    comparedSession !== undefined &&
                    sessionRuns.length === 1 &&
                    matchedRunIds.has(run.id)
                  }
                  isTreadmill={isTreadmillRun(
                    run,
                    matchedRunIds.has(run.id) ? workout : null
                  )}
                  shoes={shoes}
                  isOffline={isOffline}
                  onSelectRunShoe={onSelectRunShoe}
                  onAddShoe={onAddShoe}
                  onSaveRunCorrection={onSaveRunCorrection}
                  onRevertRunCorrection={onRevertRunCorrection}
                  onSaveRunNote={
                    onSaveRunNote ? (noteId, content) => onSaveRunNote(run.id, noteId, content) : undefined
                  }
                  onDeleteRunNote={onDeleteRunNote}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ==================== EMPTY DAY STATE ==================== */}
      {!workout && day.runs.length === 0 && (
        <p className="py-3 text-xs text-stone-500 dark:text-stone-400">
          Nothing planned — no runs logged on {day.dayOfWeek}, {formatShortDate(day.date)}.
        </p>
      )}
    </div>
  );
}

export function DayDetailPanel({
  day,
  units,
  timezone,
  defaultWorkoutTimes,
  canStepPrev,
  canStepNext,
  onStepDay,
  onToggleWorkout,
  onToggleStrength,
  onUpdateWorkoutTime,
  onSaveRunCorrection,
  onRevertRunCorrection,
  onSaveWorkoutNotes,
  onSaveRunNote,
  onDeleteRunNote,
  shoes,
  isOffline,
  onSelectRunShoe,
  onAddShoe,
}: DayDetailPanelProps) {
  const workout = day.workout;
  const style = workout ? (WORKOUT_STYLES[workout.workoutType] ?? WORKOUT_STYLES.easy) : null;
  const isMissed =
    day.isPast &&
    Boolean(workout) &&
    workout?.workoutType !== 'rest' &&
    !workout?.completed &&
    day.runs.length === 0;

  return (
    <div key={day.date} className="slop-msg-in mt-6">
      {/* Day Header + Prev/Next Day Controls */}
      <div className="mb-4 flex items-center justify-between gap-2 border-b border-black/[0.07] pb-3 dark:border-white/[0.08]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-display text-lg font-bold text-slop-ink">
            {day.dayOfWeek}, {formatShortDate(day.date)}
          </span>
          {day.isToday && (
            <span className="bg-slop-accent rounded-md px-2 py-0.5 text-[10px] font-bold text-white">
              Today
            </span>
          )}
          {style && (
            <span
              className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${style.bg} ${style.text}`}
            >
              {style.label}
            </span>
          )}
          {isMissed && (
            <span className="rounded-md bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-800 dark:bg-rose-500/20 dark:text-rose-300">
              Missed
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => onStepDay(-1)}
            disabled={!canStepPrev}
            aria-label="Previous day"
            title="Previous day"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-black/[0.09] text-stone-600 transition hover:bg-slop-panel hover:text-slop-ink disabled:opacity-35 dark:border-white/[0.1] dark:text-stone-400"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onStepDay(1)}
            disabled={!canStepNext}
            aria-label="Next day"
            title="Next day"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-black/[0.09] text-stone-600 transition hover:bg-slop-panel hover:text-slop-ink disabled:opacity-35 dark:border-white/[0.1] dark:text-stone-400"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      <DayDetailContent
        day={day}
        units={units}
        timezone={timezone}
        defaultWorkoutTimes={defaultWorkoutTimes}
        onToggleWorkout={onToggleWorkout}
        onToggleStrength={onToggleStrength}
        onUpdateWorkoutTime={onUpdateWorkoutTime}
        onSaveRunCorrection={onSaveRunCorrection}
        onRevertRunCorrection={onRevertRunCorrection}
        onSaveWorkoutNotes={onSaveWorkoutNotes}
        onSaveRunNote={onSaveRunNote}
        onDeleteRunNote={onDeleteRunNote}
        shoes={shoes}
        isOffline={isOffline}
        onSelectRunShoe={onSelectRunShoe}
        onAddShoe={onAddShoe}
      />
    </div>
  );
}
