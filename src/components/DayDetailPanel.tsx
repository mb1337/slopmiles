import { useMemo, useState, type ReactNode } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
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
  SyncedRun,
  UnitPreference,
  WorkoutPart,
} from '../../shared/types';
import { describeCourse, workoutPlaceLabel } from '../../shared/courses';
import type { TrainingDay } from '../../shared/trainingWeeks';
import {
  hasCorrectedDistance,
  isTreadmillRun,
} from '../../shared/runCorrections';
import { dayWorkoutsInOrder } from '../../shared/doubles';
import { combineRuns, getSessionRuns } from '../../shared/workoutSession';
import {
  describeSyncedStrength,
  formatScheduledTime12h,
  healthStrengthActivityLabel,
  getRunLocalTimestamp,
  getSyncedStrength,
  hasSeparateStrengthAddon,
  isPartSkipped,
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
import { type Figure, Figures } from './Figures';
import { MarkdownContent } from './MarkdownContent';
import { AddNoteButton, NoteEditor } from './NoteEditor';
import { hasWorkoutTargets, isMeaningfulMetricLabel, PlanVsActual } from './PlanVsActual';
import { RunBreakdown } from './RunBreakdown';
import { RunShoeQuickPicker } from './RunShoeQuickPicker';
import { TreadmillDistanceEditor } from './TreadmillDistanceEditor';
import { hasDescriptions, isStrengthNameOnly, workoutOutline } from '../../shared/workoutOutline';
import { adHocPlannedWorkout } from '../../shared/workoutTemplates';
import { getDayScheduledTime, getDayTitle, isMissedDay } from './WeekDayRow';
import { WorkoutActions } from './WorkoutActions';
import { AddWorkoutButton, type DayPlanning } from './workouts/DayPlanActions';
import { WorkoutOutline } from './workouts/WorkoutOutline';
import { WorkoutEffortLine } from './WorkoutEffortLine';

export interface DayDetailContentProps {
  day: TrainingDay;
  units: UnitPreference;
  /** Shown beside the week, rather than below the day's row. */
  isSplit?: boolean;
  /** For start times of runs that don't carry their own local time. */
  timezone?: string;
  defaultWorkoutTimes?: DefaultWorkoutTimes;
  /** False where no runs arrive, so planned ones are checked off by hand. */
  receivesRuns?: boolean;
  /** Whether there's a coach to write notes for. */
  hasCoach?: boolean;
  /** Missing when the plan can't be changed. */
  planning?: DayPlanning;
  onToggleWorkout: (reportId: string, workoutId: string, completed: boolean) => void;
  onToggleStrength: (reportId: string, workoutId: string, strengthCompleted: boolean) => void;
  onSkipWorkout?: (reportId: string, workoutId: string, part: WorkoutPart, skipped: boolean) => void;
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
}

const FIGURE_ROW_CLASS = 'grid grid-cols-2 gap-x-6 gap-y-3 sm:flex sm:flex-wrap sm:gap-x-9';
const SECTION_CLASS = 'border-t border-black/[0.07] pt-5 dark:border-white/[0.08]';
const QUIET_BUTTON_CLASS =
  'inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs font-bold text-stone-600 transition-colors hover:bg-slop-panel hover:text-slop-ink disabled:opacity-50 dark:text-stone-300 pointer-coarse:min-h-11';

/** The mark on a recorded run or workout that counts toward the day's plan. */
function MatchedToPlan() {
  return (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
      <Check aria-hidden="true" className="h-3.5 w-3.5 stroke-[3]" />
      Matched to Plan
    </span>
  );
}

/** The Apple Health strength workout that completed the day's strength, shown like a logged run. */
function LoggedStrength({
  strength,
  timezone,
  title,
}: {
  strength: MatchedHealthStrength;
  /** What it was started as, when that was by itself and not as the day's strength. */
  title?: string;
  timezone?: string;
}) {
  const { telemetry } = describeSyncedStrength(strength, timezone);

  return (
    <div>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="font-display min-w-0 break-words text-lg font-semibold text-slop-ink">
          {title ?? healthStrengthActivityLabel(strength.activityType)}
        </h3>
        {!title && <MatchedToPlan />}
      </div>
      {telemetry.length > 0 && (
        <div className="font-mono-num mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-stone-600 dark:text-stone-400">
          {telemetry.map((part) => (
            <span key={part}>{part}</span>
          ))}
        </div>
      )}
    </div>
  );
}

/** A run started as a workout of its own, next to that workout's targets. */
function AdHocTargets({
  run,
  date,
  units,
  isOffline,
}: {
  run: SyncedRun;
  date: string;
  units: UnitPreference;
  isOffline: boolean;
}) {
  const workout = useMemo(() => adHocPlannedWorkout(run, date), [run, date]);
  const runs = useMemo(() => [run], [run]);
  const comparison = useWorkoutComparison(null, workout, runs, isOffline);
  if (!workout || !hasAdHocTargets(workout)) return null;
  return (
    <div className="mb-3 mt-3">
      <PlanVsActual workout={workout} session={combineRuns(runs)} comparison={comparison} runs={runs} units={units} />
    </div>
  );
}

const hasAdHocTargets = (workout: PlannedWorkout) => hasWorkoutTargets(workout) || Boolean(workout.structure);

function LoggedRun({
  run,
  units,
  timezone,
  isMatchedToWorkout,
  isComparedToPlan,
  isTreadmill,
  targets,
  shoes = [],
  isOffline = false,
  onSelectRunShoe,
  onAddShoe,
  onSaveRunCorrection,
  onRevertRunCorrection,
  onSaveRunNote,
  onDeleteRunNote,
  hasCoach,
}: {
  run: SyncedRun;
  units: UnitPreference;
  timezone?: string;
  isMatchedToWorkout: boolean;
  /** This run alone is next to the plan's targets, so leave its main metrics out here. */
  isComparedToPlan: boolean;
  isTreadmill: boolean;
  /** What it was started as by itself, next to what was run. */
  targets?: ReactNode;
  shoes?: ShoeWithStats[];
  isOffline?: boolean;
  onSelectRunShoe?: (runId: string, shoeId: string | null) => Promise<void>;
  onAddShoe?: () => void;
  onSaveRunCorrection?: (runId: string, distanceMeters: number) => Promise<void>;
  onRevertRunCorrection?: (runId: string) => Promise<void>;
  onSaveRunNote?: (noteId: string | null, content: string) => Promise<void>;
  onDeleteRunNote?: (noteId: string) => Promise<void>;
  hasCoach: boolean;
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

  const telemetry = [
    startTime,
    (hasHeartrate || isComparedToPlan) && `+${formatElevation(run.totalElevationGainMeters, units)}`,
    typeof run.maxHeartrate === 'number' && run.maxHeartrate > 0 && `Max ${Math.round(run.maxHeartrate)} bpm`,
    typeof run.averageCadence === 'number' && run.averageCadence > 0 && `${Math.round(run.averageCadence * 2)} spm`,
    typeof run.perceivedExertion === 'number' && run.perceivedExertion > 0 && `RPE ${run.perceivedExertion}/10`,
  ].filter((part): part is string => Boolean(part));

  return (
    <div>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="font-display min-w-0 break-words text-lg font-semibold text-slop-ink">{run.name}</h3>
        {isMatchedToWorkout && <MatchedToPlan />}
        {run.sportType && run.sportType !== 'Run' && (
          <span className="text-xs font-semibold text-stone-500 dark:text-stone-400">{run.sportType}</span>
        )}
      </div>

      {targets}
      {!isComparedToPlan && (
        <Figures
          className={`mt-2 ${FIGURE_ROW_CLASS}`}
          items={[
            { label: 'Moving Time', value: formatDuration(run.movingTimeSeconds) },
            { label: 'Distance', value: formatDistanceFromMeters(run.distanceMeters, units) },
            { label: 'Avg Pace', value: formatPace(run.averageSpeedMps, units) },
            hasHeartrate
              ? { label: 'Avg HR', value: `${Math.round(run.averageHeartrate ?? 0)} bpm` }
              : { label: 'Elevation', value: `+${formatElevation(run.totalElevationGainMeters, units)}` },
          ]}
        />
      )}

      <div className="font-mono-num mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-stone-500 dark:text-stone-400">
        {telemetry.map((part) => (
          <span key={part}>{part}</span>
        ))}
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
        <div className="mt-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-sm font-bold text-amber-800 dark:text-amber-300">
              <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
              Corrected Workout
            </span>
            <div className="flex items-center gap-1.5">
              {canCorrectDistance && !editingDistance && (
                <button
                  type="button"
                  onClick={() => setEditingDistance(true)}
                  className={QUIET_BUTTON_CLASS}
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
                  className={QUIET_BUTTON_CLASS}
                >
                  <RotateCcw className="h-3 w-3" />
                  {reverting ? 'Reverting...' : 'Revert'}
                </button>
              )}
            </div>
          </div>
          <p className="mt-1 max-w-prose text-sm text-stone-700 dark:text-stone-300">
            {run.correction.reason}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-stone-500 dark:text-stone-400">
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
        <p className="mt-3 max-w-3xl break-words text-sm italic leading-relaxed text-stone-600 dark:text-stone-400">
          “{run.description}”
        </p>
      )}

      {/* Attached Run Notes (from Coach Chat or manual) */}
      {runNotes.length > 0 && (
        <div className="mt-4 max-w-3xl">
          <div className="flex items-center gap-1.5 text-sm font-bold text-slop-ink">
            <StickyNote aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-sky-700 dark:text-sky-400" />
            <span>{runNotes.length === 1 ? 'Run Note' : `Run Notes (${runNotes.length})`}</span>
          </div>
          <ul className="mt-1 space-y-1">
            {runNotes.map((note) => {
              const isDeleting = deletingNoteId === note.id;
              if (onSaveRunNote && editingNoteId === note.id) {
                return (
                  <li key={note.id} className="py-1">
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
                  className="flex items-start justify-between gap-2 py-1"
                >
                  <div className="min-w-0 flex-1">
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-stone-700 dark:text-stone-300">
                      {note.content}
                    </p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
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
                      className="flex h-8 w-8 shrink-0 pointer-coarse:h-11 pointer-coarse:w-11 items-center justify-center rounded-lg text-stone-400 transition hover:bg-slop-panel hover:text-slop-ink dark:text-stone-500"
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
                      className="flex h-8 w-8 shrink-0 pointer-coarse:h-11 pointer-coarse:w-11 items-center justify-center rounded-lg text-stone-400 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-45 dark:text-stone-500 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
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
              placeholder={
                hasCoach
                  ? 'Tell your coach how this run felt, or why it was cut short.'
                  : 'How this run felt, or why it was cut short.'
              }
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

/** One planned workout of a day, next to what was run for it. */
function PlannedWorkoutSection({
  day,
  workout,
  title,
  units,
  isSplit = false,
  defaultWorkoutTimes,
  receivesRuns,
  hasCoach = true,
  onToggleWorkout,
  onToggleStrength,
  onSkipWorkout,
  onUpdateWorkoutTime,
  onSaveWorkoutNotes,
  planning,
  isOffline = false,
}: DayDetailContentProps & {
  workout: PlannedWorkout;
  /** Names the workout on a day with two. */
  title?: string;
}) {
  const [editingNotes, setEditingNotes] = useState(false);
  const reportId = day.workoutReportId;
  const canEditNotes = Boolean(reportId && onSaveWorkoutNotes);
  // The plan keeps a summary of each matched run, for when the run itself isn't loaded.
  const sessionRuns = useMemo(
    () =>
      getSessionRuns(workout).map((matched) => day.runs.find((run) => run.id === matched.runId) ?? matched),
    [workout, day.runs]
  );
  // A logged run takes its own notes, so the workout only offers one when there is no run.
  const canAddNotes =
    canEditNotes && !day.isFuture && (title ? sessionRuns.length === 0 : day.runs.length === 0);
  // Until there's something to say about the workout, adding notes waits in its menu.
  const addsNotesFromMenu =
    canAddNotes &&
    !day.isPast &&
    !workout.completed &&
    !workout.strengthCompleted &&
    !isPartSkipped(workout, 'main') &&
    !isPartSkipped(workout, 'strength');
  const comparedSession =
    sessionRuns.length > 0 && hasWorkoutTargets(workout)
      ? combineRuns(sessionRuns)
      : undefined;
  const comparison = useWorkoutComparison(reportId, workout, sessionRuns, isOffline);
  // Strength added to a run has its own section below.
  const steps = {
    structure: workout.structure,
    treadmill: workout.treadmill,
    strengthStructure: workout.workoutType === 'strength' ? workout.strengthStructure : undefined,
  };
  // Markdown from older plans lists the steps itself. Next to a run, the comparison has them, but not what the coach
  // says about them.
  const showsSteps =
    !workout.details && (!comparedSession || comparison === null || hasDescriptions(workoutOutline(steps, units)));
  const strengthContent = normalizeStrengthAddon(workout.strengthAddon);
  const hasSeparateStrength = hasSeparateStrengthAddon(workout);
  const updateTime =
    reportId && onUpdateWorkoutTime
      ? (time: string | null) => onUpdateWorkoutTime(reportId, workout.id, time)
      : undefined;

  const targets: Figure[] = [];
  if (!comparedSession) {
    // Below its row, a day leaves out the duration and distance, which the row shows.
    if ((isSplit || title) && workout.targetDurationMinutes > 0) {
      targets.push({ label: 'Duration', value: `${workout.targetDurationMinutes} min` });
    }
    if ((isSplit || title) && workout.targetDistanceKm > 0) {
      targets.push({ label: 'Distance', value: `~${formatDistance(workout.targetDistanceKm, units)}` });
    }
    if (isMeaningfulMetricLabel(workout, workout.targetPaceDescription)) {
      targets.push({ label: workout.treadmill ? 'Treadmill pace' : 'Pace', value: workout.targetPaceDescription });
    }
    if (isMeaningfulMetricLabel(workout, workout.targetHrZone)) {
      targets.push({ label: 'Heart rate', value: workout.targetHrZone });
    }
    const place = workoutPlaceLabel(workout);
    if (place) {
      targets.push({
        label: 'Where',
        value: workout.course ? `${place} (${describeCourse(workout.course, units)})` : place,
      });
    }
  }


  return (
    <>
      {title && (
        <h3 className="font-display flex flex-wrap items-baseline gap-x-2 text-lg font-semibold text-slop-ink">
          {title}
          <span className={`text-sm font-bold ${(WORKOUT_STYLES[workout.workoutType] ?? WORKOUT_STYLES.easy).text}`}>
            {[(WORKOUT_STYLES[workout.workoutType] ?? WORKOUT_STYLES.easy).label, formatScheduledTime12h(resolveWorkoutScheduledTime(workout, defaultWorkoutTimes))]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </h3>
      )}
      {comparedSession ? (
        <div>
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
      ) : (
        targets.length > 0 && <Figures className={FIGURE_ROW_CLASS} items={targets} />
      )}

      <WorkoutActions
        key={workout.id}
        day={day}
        workout={workout}
        defaultWorkoutTimes={defaultWorkoutTimes}
        receivesRuns={receivesRuns}
        onSetDone={
          reportId
            ? (done) =>
                workout.workoutType === 'strength'
                  ? onToggleStrength(reportId, workout.id, done)
                  : onToggleWorkout(reportId, workout.id, done)
            : undefined
        }
        onUpdateTime={updateTime}
        onSkip={
          reportId && onSkipWorkout
            ? (part, skipped) => onSkipWorkout(reportId, workout.id, part, skipped)
            : undefined
        }
        onAddNotes={
          addsNotesFromMenu && !workout.athleteNotes && !editingNotes ? () => setEditingNotes(true) : undefined
        }
        planning={planning}
      >
        {workout.description && (
          <p className="max-w-3xl break-words text-sm leading-relaxed text-stone-700 dark:text-stone-300">
            {workout.description}
          </p>
        )}
        {showsSteps && <WorkoutOutline workout={steps} units={units} />}
        {(workout.details || workout.rationale) && (
          <div className="max-w-3xl space-y-3 text-sm leading-relaxed">
            {workout.details && (
              <MarkdownContent
                content={workout.details}
                className="leading-relaxed text-stone-700 dark:text-stone-300"
              />
            )}
            {workout.rationale && (
              <p className="max-w-[68ch] text-stone-500 dark:text-stone-400">
                <span className="font-bold text-stone-600 dark:text-stone-300">Coach&apos;s Note: </span>
                {workout.rationale}
              </p>
            )}
          </div>
        )}
      </WorkoutActions>

      {strengthContent && (
        <section className={`${SECTION_CLASS} space-y-3.5`}>
          <h3 className="font-display flex items-center gap-2 text-lg font-semibold text-slop-ink">
            <Dumbbell aria-hidden="true" className="h-4 w-4 text-violet-600 dark:text-violet-400" />
            Strength &amp; Stability
          </h3>
          <WorkoutActions
            key={workout.id}
            day={day}
            workout={workout}
            isAddedStrength
            defaultWorkoutTimes={defaultWorkoutTimes}
            onSetDone={
              reportId && hasSeparateStrength
                ? (done) => onToggleStrength(reportId, workout.id, done)
                : undefined
            }
            onUpdateTime={hasSeparateStrength ? updateTime : undefined}
            onSkip={
              reportId && onSkipWorkout
                ? (part, skipped) => onSkipWorkout(reportId, workout.id, part, skipped)
                : undefined
            }
            planning={planning}
          >
            <MarkdownContent
              content={strengthContent}
              className={`max-w-3xl text-sm leading-relaxed ${
                hasSeparateStrength && workout.strengthCompleted
                  ? 'text-stone-500 dark:text-stone-400'
                  : 'text-stone-700 dark:text-stone-300'
              }`}
            />
            {workout.strengthStructure && isStrengthNameOnly(strengthContent) && (
              <WorkoutOutline workout={{ strengthStructure: workout.strengthStructure }} units={units} />
            )}
          </WorkoutActions>
        </section>
      )}

      {editingNotes && reportId && onSaveWorkoutNotes ? (
        <div>
          <NoteEditor
            label="Your notes"
            placeholder={hasCoach ? 'How did it go? Anything your coach should know?' : 'How did it go?'}
            initialText={workout.athleteNotes}
            allowEmpty={Boolean(workout.athleteNotes)}
            onSave={(text) => onSaveWorkoutNotes(reportId, workout.id, text)}
            onClose={() => setEditingNotes(false)}
          />
        </div>
      ) : workout.athleteNotes ? (
        <div className="max-w-3xl text-sm leading-relaxed text-stone-700 dark:text-stone-300">
          <p className="whitespace-pre-wrap break-words">
            <strong className="text-slop-ink">Your Notes: </strong>
            {workout.athleteNotes}
          </p>
          {canEditNotes && (
            <button
              type="button"
              onClick={() => setEditingNotes(true)}
              className="mt-1 text-xs font-bold text-slop-accent hover:underline pointer-coarse:py-3"
            >
              Edit notes
            </button>
          )}
        </div>
      ) : (
        canAddNotes &&
        !addsNotesFromMenu && (
          <div>
            <AddNoteButton onClick={() => setEditingNotes(true)}>
              <SquarePen aria-hidden="true" className="h-3.5 w-3.5" />
              {hasCoach ? 'Add notes for your coach' : 'Add notes'}
            </AddNoteButton>
          </div>
        )
      )}

    </>
  );
}

export function DayDetailContent(props: DayDetailContentProps) {
  const {
  day,
  units,
  timezone,
  hasCoach = true,
  planning,
  onSaveRunCorrection,
  onRevertRunCorrection,
  onSaveRunNote,
  onDeleteRunNote,
  shoes = [],
  isOffline = false,
  onSelectRunShoe,
  onAddShoe,
  } = props;
  const workout = day.workout;
  const workouts = dayWorkoutsInOrder(workout);
  const syncedStrength = workout ? getSyncedStrength(workout) : undefined;
  const workoutOfRun = (run: SyncedRun) =>
    workouts.find((planned) => getSessionRuns(planned).some(({ runId }) => runId === run.id));

  return (
    <div className="space-y-5">
      {day.races.map((race) => (
        <p key={race.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-stone-600 dark:text-stone-400">
          <span className="inline-flex items-center gap-2 font-bold text-fuchsia-800 dark:text-fuchsia-300">
            <Flag aria-hidden="true" className="h-4 w-4 shrink-0" />
            {race.name}
          </span>
          <span>{race.distance}</span>
          {(race.finishTime || race.goalTime) && (
            <span className="font-mono-num font-bold text-slop-ink">
              {race.finishTime ? `Finished: ${race.finishTime}` : `Goal: ${race.goalTime}`}
            </span>
          )}
        </p>
      ))}

      {workouts.map((planned, index) => (
        <div key={planned.id} className={`space-y-5 ${index > 0 ? SECTION_CLASS : ''}`}>
          <PlannedWorkoutSection {...props} workout={planned} title={workouts.length > 1 ? planned.title : undefined} />
        </div>
      ))}

      {(day.runs.length > 0 || syncedStrength || day.adHocStrength.length > 0) && (
        <div className={workout ? SECTION_CLASS : ''}>
          {day.runs.length > 1 && (
            <p className="mb-4 text-sm text-stone-600 dark:text-stone-400">
              {day.runs.length} runs,{' '}
              <span className="font-mono-num font-bold text-slop-ink">
                {formatDuration(day.loggedMovingSeconds)}
              </span>
              , {formatDistanceFromMeters(day.loggedDistanceMeters, units)}
            </p>
          )}
          <div className="space-y-7">
            {syncedStrength && (
              <div>
                <LoggedStrength strength={syncedStrength} timezone={timezone} />
              </div>
            )}
            {day.adHocStrength.map((strength) => (
              <LoggedStrength
                key={strength.workoutId}
                strength={strength}
                title={strength.title}
                timezone={timezone}
              />
            ))}
            {day.runs.map((run) => {
              const planned = workoutOfRun(run);
              return (
                <div key={run.id}>
                  <LoggedRun
                    run={run}
                    units={units}
                    timezone={timezone}
                    isMatchedToWorkout={planned !== undefined}
                    isComparedToPlan={
                      run.adHocWorkout
                        ? hasAdHocTargets(adHocPlannedWorkout(run, day.date)!)
                        : planned !== undefined && hasWorkoutTargets(planned) && getSessionRuns(planned).length === 1
                    }
                    isTreadmill={isTreadmillRun(
                      run,
                      planned ?? null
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
                    hasCoach={hasCoach}
                    targets={
                      run.adHocWorkout && (
                        <AdHocTargets run={run} date={day.date} units={units} isOffline={isOffline} />
                      )
                    }
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}

      {!workout && day.runs.length === 0 && day.races.length === 0 && day.adHocStrength.length === 0 && (
        <p className="text-sm text-stone-500 dark:text-stone-400">
          {day.isPast ? 'No run was planned or logged.' : 'Nothing is planned for this day yet.'}
        </p>
      )}

      {planning && <AddWorkoutButton key={day.date} day={day} planning={planning} />}
    </div>
  );
}

/** Names the day when it is shown beside the week. Below a row of the week list, the row does that. */
export function DayDetailHeader({
  day,
  defaultWorkoutTimes,
  canStepPrev,
  canStepNext,
  onStepDay,
}: {
  day: TrainingDay;
  defaultWorkoutTimes?: DefaultWorkoutTimes;
  canStepPrev: boolean;
  canStepNext: boolean;
  onStepDay: (delta: -1 | 1) => void;
}) {
  const { workout } = day;
  const style = workout ? (WORKOUT_STYLES[workout.workoutType] ?? WORKOUT_STYLES.easy) : null;
  const scheduledTime = getDayScheduledTime(day, defaultWorkoutTimes);
  const stepButtonClass =
    'flex h-9 w-9 items-center justify-center rounded-lg text-stone-600 transition-colors hover:bg-slop-panel hover:text-slop-ink disabled:opacity-30 disabled:hover:bg-transparent dark:text-stone-300 pointer-coarse:h-11 pointer-coarse:w-11';

  return (
    <div className="mb-5">
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 text-sm text-stone-600 dark:text-stone-400">
          <span className="font-semibold">
            {day.dayOfWeek}, {formatShortDate(day.date)}
          </span>
          {day.isToday && <span className="font-bold text-slop-accent"> · Today</span>}
          {style && <span className={`font-bold ${style.text}`}> · {style.label}</span>}
          {scheduledTime && <span className="whitespace-nowrap"> · {scheduledTime}</span>}
          {isMissedDay(day) && <span className="font-bold text-rose-700 dark:text-rose-400"> · Missed</span>}
        </p>
        <div className="-mr-2 flex shrink-0 items-center">
          <button
            type="button"
            onClick={() => onStepDay(-1)}
            disabled={!canStepPrev}
            aria-label="Previous day"
            title="Previous day"
            className={stepButtonClass}
          >
            <ChevronLeft aria-hidden="true" className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => onStepDay(1)}
            disabled={!canStepNext}
            aria-label="Next day"
            title="Next day"
            className={stepButtonClass}
          >
            <ChevronRight aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>
      </div>
      <h2 className="font-display break-words text-2xl font-semibold text-slop-ink sm:text-3xl">{getDayTitle(day)}</h2>
    </div>
  );
}
