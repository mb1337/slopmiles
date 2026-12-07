import { useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Dumbbell,
  Flag,
  Pencil,
  RotateCcw,
  StickyNote,
  Trash2,
} from 'lucide-react';
import type { PlannedWorkout, StravaRun, UnitPreference } from '../../shared/types';
import type { TrainingDay } from '../../shared/trainingWeeks';
import {
  hasSeparateStrengthAddon,
  isRunWorkoutType,
  isStrengthTrainingCompleted,
  isWorkoutFullyComplete,
  normalizeStrengthAddon,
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
import { MarkdownContent } from './MarkdownContent';

export interface DayDetailContentProps {
  day: TrainingDay;
  units: UnitPreference;
  onToggleWorkout: (reportId: string, workoutId: string, completed: boolean) => void;
  onToggleStrength: (reportId: string, workoutId: string, strengthCompleted: boolean) => void;
  onRevertRunCorrection?: (runId: string) => Promise<void>;
  onDeleteRunNote?: (noteId: string) => Promise<void>;
  compact?: boolean;
}

interface DayDetailPanelProps extends DayDetailContentProps {
  canStepPrev: boolean;
  canStepNext: boolean;
  onStepDay: (delta: -1 | 1) => void;
}

const REDUNDANT_REST_LABEL_RE = /^(rest(\s+day)?|recovery|n\/?a|none|-+)$/i;

function isMeaningfulMetricLabel(workout: PlannedWorkout, value?: string): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (workout.workoutType === 'rest' && REDUNDANT_REST_LABEL_RE.test(trimmed)) {
    return false;
  }
  return true;
}

function getPrimaryActionLabel(workout: PlannedWorkout): string {
  if (workout.workoutType === 'strength') {
    return isStrengthTrainingCompleted(workout) ? 'Strength Completed' : 'Mark Strength Complete';
  }
  if (isRunWorkoutType(workout.workoutType)) {
    if (workout.completed) {
      return workout.matchedRun ? 'Run Synced' : 'Run Completed';
    }
    return 'Complete Run';
  }
  return workout.completed ? 'Completed' : 'Mark Complete';
}

function StrengthAddonCard({
  content,
  completed,
  onToggle,
  showToggle = true,
  disabled = false,
}: {
  content: string;
  completed: boolean;
  onToggle?: () => void;
  showToggle?: boolean;
  disabled?: boolean;
}) {
  return (
    <div
      className={`mt-3 rounded-2xl p-3.5 text-xs leading-relaxed transition sm:p-4 sm:text-sm ${
        showToggle && completed
          ? 'bg-emerald-50/80 text-emerald-950 ring-1 ring-emerald-200/70 dark:bg-emerald-950/45 dark:text-emerald-200 dark:ring-emerald-500/30'
          : 'bg-violet-50/90 text-violet-950 dark:bg-violet-950/45 dark:text-violet-200 dark:ring-1 dark:ring-violet-500/25'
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
        {showToggle && onToggle && (
          <button
            type="button"
            disabled={disabled}
            title={disabled ? 'Available once this day arrives' : undefined}
            onClick={onToggle}
            className={`slop-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[11px] font-bold transition disabled:cursor-not-allowed disabled:opacity-45 ${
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
        className={`mt-1.5 leading-relaxed ${showToggle && completed ? 'opacity-70' : ''}`}
      />
    </div>
  );
}

function LoggedRunDetailCard({
  run,
  units,
  isMatchedToWorkout,
  onRevertRunCorrection,
  onDeleteRunNote,
}: {
  run: StravaRun;
  units: UnitPreference;
  isMatchedToWorkout: boolean;
  onRevertRunCorrection?: (runId: string) => Promise<void>;
  onDeleteRunNote?: (noteId: string) => Promise<void>;
}) {
  const [reverting, setReverting] = useState(false);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);
  const runNotes = run.notes ?? [];

  return (
    <div className="rounded-2xl bg-slop-surface p-3.5 shadow-2xs ring-1 ring-black/[0.06] dark:ring-white/[0.08] sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white">
            <Check className="h-3 w-3 stroke-[3]" />
          </span>
          <h4 className="font-display min-w-0 break-words text-sm font-bold text-slop-ink sm:text-base">
            {run.name}
          </h4>
          {isMatchedToWorkout && (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300">
              Matched to Plan
            </span>
          )}
          {run.sportType && run.sportType !== 'Run' && (
            <span className="rounded-full bg-slop-canvas px-2 py-0.5 text-[10px] font-bold text-stone-600 dark:text-stone-300">
              {run.sportType}
            </span>
          )}
          {run.correction && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900 dark:bg-amber-500/20 dark:text-amber-300">
              <Pencil className="h-2.5 w-2.5" />
              Corrected
            </span>
          )}
          {runNotes.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-900 dark:bg-sky-500/20 dark:text-sky-300">
              <StickyNote className="h-2.5 w-2.5" />
              {runNotes.length === 1 ? 'Note' : `${runNotes.length} Notes`}
            </span>
          )}
        </div>
      </div>

      {/* Primary 4-metric strip: 2x2 on mobile, 4-col on sm+ */}
      <div className="mt-3 grid grid-cols-2 gap-2 rounded-2xl bg-slop-canvas/85 p-3 sm:grid-cols-4">
        <div className="min-w-0">
          <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-stone-600 dark:text-stone-400">
            Distance
          </div>
          <div className="font-mono-num mt-0.5 text-sm font-bold text-slop-ink">
            {formatDistanceFromMeters(run.distanceMeters, units)}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-stone-600 dark:text-stone-400">
            Moving Time
          </div>
          <div className="font-mono-num mt-0.5 text-sm font-bold text-slop-ink">
            {formatDuration(run.movingTimeSeconds)}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-stone-600 dark:text-stone-400">
            Avg Pace
          </div>
          <div className="font-mono-num mt-0.5 text-sm font-bold text-slop-ink">
            {formatPace(run.averageSpeedMps, units)}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-stone-600 dark:text-stone-400">
            {typeof run.averageHeartrate === 'number' && run.averageHeartrate > 0
              ? 'Avg HR'
              : 'Elevation'}
          </div>
          <div className="font-mono-num mt-0.5 text-sm font-bold text-slop-ink">
            {typeof run.averageHeartrate === 'number' && run.averageHeartrate > 0
              ? `${Math.round(run.averageHeartrate)} bpm`
              : `+${formatElevation(run.totalElevationGainMeters, units)}`}
          </div>
        </div>
      </div>

      {/* Secondary telemetry chips */}
      <div className="font-mono-num mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-semibold text-stone-500 dark:text-stone-400">
        {typeof run.averageHeartrate === 'number' && run.averageHeartrate > 0 && (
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

      {/* Correction details */}
      {run.correction && (
        <div className="mt-3 rounded-xl bg-amber-50/90 px-3 py-2.5 text-xs text-amber-950 ring-1 ring-amber-200/80 dark:bg-amber-950/45 dark:text-amber-200 dark:ring-amber-500/30">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold">
              <Pencil className="h-3 w-3 text-amber-700 dark:text-amber-400" />
              Corrected Workout
            </span>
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
                className="inline-flex items-center gap-1 rounded-lg bg-slop-surface px-2.5 py-1 text-[11px] font-bold text-stone-700 shadow-2xs transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:text-stone-200 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
              >
                <RotateCcw className="h-3 w-3" />
                {reverting ? 'Reverting...' : 'Revert'}
              </button>
            )}
          </div>
          <p className="mt-1 text-[11px] leading-snug text-amber-950/90 dark:text-amber-200/90">
            {run.correction.reason}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-stone-600 dark:text-stone-400">
            <span className="font-bold text-stone-500 dark:text-stone-400">Original:</span>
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

      {run.description && (
        <p className="mt-2.5 break-words text-xs italic leading-relaxed text-stone-600 dark:text-stone-400">
          “{run.description}”
        </p>
      )}

      {/* Attached Run Notes (from Coach Chat or manual) */}
      {runNotes.length > 0 && (
        <div className="mt-3 rounded-xl bg-sky-50/85 px-3 py-2.5 text-xs text-sky-950 ring-1 ring-sky-200/75 dark:bg-sky-950/40 dark:text-sky-100 dark:ring-sky-500/25">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-sky-900 dark:text-sky-300">
            <StickyNote className="h-3 w-3 shrink-0 text-sky-600 dark:text-sky-400" />
            <span>{runNotes.length === 1 ? 'Run Note' : `Run Notes (${runNotes.length})`}</span>
          </div>
          <ul className="mt-1.5 space-y-2">
            {runNotes.map((note) => {
              const isDeleting = deletingNoteId === note.id;
              return (
                <li
                  key={note.id}
                  className="flex items-start justify-between gap-2 rounded-lg bg-slop-surface/85 px-2.5 py-2 ring-1 ring-black/[0.04] dark:ring-white/[0.06]"
                >
                  <div className="min-w-0 flex-1">
                    <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-slop-ink">
                      {note.content}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-semibold text-stone-500 dark:text-stone-400">
                      {note.source === 'coach_chat' && (
                        <span className="rounded-full bg-sky-100 px-1.5 py-0.5 text-sky-900 dark:bg-sky-500/20 dark:text-sky-300">
                          Coach
                        </span>
                      )}
                      <span>{formatShortDate(note.updatedAt)}</span>
                    </div>
                  </div>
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

      {run.splits && run.splits.length > 0 && (
        <div className="mt-3 space-y-1.5">
          <div className="text-[0.6875rem] font-bold uppercase tracking-wider text-stone-600 dark:text-stone-400">
            {run.correction &&
            (run.correction.overrides.distanceMeters !== undefined ||
              run.correction.overrides.movingTimeSeconds !== undefined)
              ? 'Original Watch Splits'
              : 'Splits'}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {run.splits.map((s) => (
              <span
                key={s.splitNumber}
                className="font-mono-num rounded-xl bg-slop-canvas px-2.5 py-1 text-[0.6875rem] font-semibold text-slop-ink"
              >
                <span className="text-stone-600 dark:text-stone-400">#{s.splitNumber}</span>{' '}
                {formatPace(s.averageSpeedMps, units)}
                {typeof s.averageHeartrate === 'number' && s.averageHeartrate > 0 && (
                  <span className="ml-1 text-rose-600 dark:text-rose-400">{Math.round(s.averageHeartrate)}♥</span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function DayDetailContent({
  day,
  units,
  onToggleWorkout,
  onToggleStrength,
  onRevertRunCorrection,
  onDeleteRunNote,
  compact = false,
}: DayDetailContentProps) {
  const workout = day.workout;
  const reportId = day.workoutReportId;
  const strengthContent = workout ? normalizeStrengthAddon(workout.strengthAddon) : '';
  const hasSeparateStrength = workout ? hasSeparateStrengthAddon(workout) : false;
  const isFutureIncomplete = day.isFuture && Boolean(workout && !workout.completed);
  const isFutureStrengthIncomplete =
    day.isFuture && Boolean(workout && !workout.strengthCompleted);

  const showPacePill = workout && isMeaningfulMetricLabel(workout, workout.targetPaceDescription);
  const showHrPill = workout && isMeaningfulMetricLabel(workout, workout.targetHrZone);

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4'}>
      {/* Race Day Banner */}
      {day.races.length > 0 && (
        <div className="space-y-2">
          {day.races.map((race) => (
            <div
              key={race.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-fuchsia-50 px-3.5 py-2.5 text-xs text-fuchsia-950 ring-1 ring-fuchsia-200/80 dark:bg-fuchsia-950/45 dark:text-fuchsia-200 dark:ring-fuchsia-500/30"
            >
              <div className="flex items-center gap-2 font-bold">
                <Flag className="h-3.5 w-3.5 shrink-0 text-fuchsia-600 dark:text-fuchsia-400" />
                <span>{race.name}</span>
                <span className="rounded-full bg-slop-surface px-2 py-0.5 text-[10px] text-fuchsia-800 dark:text-fuchsia-300">
                  {race.distance}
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
                    isWorkoutFullyComplete(workout) ? 'line-through opacity-55' : ''
                  }`}
                >
                  {workout.title}
                </h3>
              )}

              {/* Target metrics pills */}
              {(workout.targetDurationMinutes > 0 ||
                workout.targetDistanceKm > 0 ||
                showPacePill ||
                showHrPill) && (
                <div
                  className={`flex flex-wrap items-center gap-1.5 text-xs ${compact ? '' : 'mt-2'}`}
                >
                  {workout.targetDurationMinutes > 0 && (
                    <span className="font-mono-num rounded-xl bg-slop-surface px-2.5 py-1 font-bold text-slop-ink shadow-2xs ring-1 ring-black/[0.04] dark:ring-white/[0.08]">
                      {workout.targetDurationMinutes} min
                    </span>
                  )}
                  {workout.targetDistanceKm > 0 && (
                    <span className="font-mono-num rounded-xl bg-slop-surface px-2.5 py-1 font-semibold text-stone-700 shadow-2xs ring-1 ring-black/[0.04] dark:text-stone-300 dark:ring-white/[0.08]">
                      ~{formatDistance(workout.targetDistanceKm, units)}
                    </span>
                  )}
                  {showPacePill && (
                    <span className="font-mono-num rounded-xl bg-slop-surface px-2.5 py-1 font-semibold text-stone-700 shadow-2xs ring-1 ring-black/[0.04] dark:text-stone-300 dark:ring-white/[0.08]">
                      {workout.targetPaceDescription}
                    </span>
                  )}
                  {showHrPill && (
                    <span className="rounded-xl bg-slop-surface px-2.5 py-1 font-semibold text-stone-600 shadow-2xs ring-1 ring-black/[0.04] dark:text-stone-400 dark:ring-white/[0.08]">
                      {workout.targetHrZone}
                    </span>
                  )}
                </div>
              )}
            </div>

            {reportId && (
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
                title={
                  isFutureIncomplete
                    ? 'Available once this day arrives'
                    : workout.matchedRun
                      ? `Matched to "${workout.matchedRun.name}" — click to mark incomplete`
                      : undefined
                }
                className={`slop-btn inline-flex w-full shrink-0 items-center justify-center gap-1.5 rounded-2xl px-4 py-2.5 text-xs font-bold shadow-xs disabled:cursor-not-allowed disabled:opacity-45 sm:w-auto ${
                  workout.completed
                    ? 'bg-emerald-500 text-white'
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

          {/* Workout Details */}
          {workout.details && (
            <div className="mt-3 rounded-2xl bg-slop-surface p-3.5 text-xs ring-1 ring-black/[0.06] dark:ring-white/[0.08] sm:p-4 sm:text-sm">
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

          {workout.athleteNotes && (
            <div className="mt-3 rounded-2xl bg-slop-surface/80 px-3.5 py-2.5 text-xs leading-relaxed text-stone-700 dark:text-stone-300">
              <strong className="text-slop-ink">Your Notes: </strong>
              {workout.athleteNotes}
            </div>
          )}

          {workout.rationale && (
            <p className="mt-3 text-xs italic leading-relaxed text-stone-500 dark:text-stone-400">
              <span className="font-bold not-italic text-stone-600 dark:text-stone-300">Coach&apos;s Note: </span>
              {workout.rationale}
            </p>
          )}
        </div>
      )}

      {/* ==================== LOGGED RUNS ON THIS DAY ==================== */}
      {day.runs.length > 0 && (
        <div className={workout ? 'border-t border-black/[0.06] pt-3.5 dark:border-white/[0.08]' : ''}>
          {(workout || day.runs.length > 1) && (
            <div className="mb-2.5 flex items-center justify-between gap-2">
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
          <div className="space-y-2.5">
            {day.runs.map((run) => (
              <LoggedRunDetailCard
                key={run.id}
                run={run}
                units={units}
                isMatchedToWorkout={workout?.matchedRun?.runId === run.id}
                onRevertRunCorrection={onRevertRunCorrection}
                onDeleteRunNote={onDeleteRunNote}
              />
            ))}
          </div>
        </div>
      )}

      {/* ==================== EMPTY DAY STATE ==================== */}
      {!workout && day.runs.length === 0 && (
        <div className="rounded-2xl border border-dashed border-black/10 bg-slop-surface/60 px-4 py-6 text-center text-xs text-stone-500 dark:border-white/12 dark:text-stone-400">
          Rest day — no runs logged on {day.dayOfWeek}, {formatShortDate(day.date)}.
        </div>
      )}
    </div>
  );
}

export function DayDetailPanel({
  day,
  units,
  canStepPrev,
  canStepNext,
  onStepDay,
  onToggleWorkout,
  onToggleStrength,
  onRevertRunCorrection,
  onDeleteRunNote,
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
    <div
      key={day.date}
      className="slop-msg-in mt-4 rounded-3xl border border-black/[0.05] bg-slop-canvas/90 p-5 dark:border-white/[0.07]"
    >
      {/* Day Header + Prev/Next Day Controls */}
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-display text-lg font-bold text-slop-ink">
            {day.dayOfWeek}, {formatShortDate(day.date)}
          </span>
          {day.isToday && (
            <span className="bg-slop-accent rounded-full px-2.5 py-0.5 text-[10px] font-bold text-white">
              Today
            </span>
          )}
          {style && (
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${style.bg} ${style.text}`}
            >
              {style.label}
            </span>
          )}
          {isMissed && (
            <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[11px] font-bold text-rose-800 dark:bg-rose-500/20 dark:text-rose-300">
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
            className="flex h-8 w-8 items-center justify-center rounded-xl border border-black/[0.06] bg-slop-surface text-stone-600 shadow-2xs transition hover:text-slop-ink disabled:opacity-35 dark:border-white/[0.09] dark:text-stone-400"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onStepDay(1)}
            disabled={!canStepNext}
            aria-label="Next day"
            title="Next day"
            className="flex h-8 w-8 items-center justify-center rounded-xl border border-black/[0.06] bg-slop-surface text-stone-600 shadow-2xs transition hover:text-slop-ink disabled:opacity-35 dark:border-white/[0.09] dark:text-stone-400"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      <DayDetailContent
        day={day}
        units={units}
        onToggleWorkout={onToggleWorkout}
        onToggleStrength={onToggleStrength}
        onRevertRunCorrection={onRevertRunCorrection}
        onDeleteRunNote={onDeleteRunNote}
      />
    </div>
  );
}
