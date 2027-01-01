import { useMemo, useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import type { PlanDayChange } from '../../../shared/planEditing';
import { resolveZones, type AthleteZones } from '../../../shared/targetZones';
import { addDaysIso, buildTrainingWeeks, getDayOfWeekName, type TrainingDay } from '../../../shared/trainingWeeks';
import type { AppSettings, UnitPreference, WeeklyReportRecord, WorkoutTemplate } from '../../../shared/types';
import { sharesHistory } from '../../../shared/dataSources';
import type { SharedFile } from '../../../shared/workoutFiles';
import { formatShortDate, WORKOUT_STYLES } from '../../lib/format';
import { addToDay, canAddSecondRun, canPlanDay, plannedWorkout, replacedBy } from '../../lib/planDays';
import { STARTER_WORKOUTS, workoutFacts, workoutLines } from '../../lib/workoutDraft';
import type { WorkoutLibrary } from '../../lib/useWorkoutLibrary';
import { errorText, PRIMARY_BUTTON_CLASS, QUIET_BUTTON_CLASS, ReplaceConfirmation, WorkoutDialog } from './WorkoutDialog';

const ROW_CLASS =
  'flex min-h-12 w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-slop-panel disabled:opacity-50';

/** The next two weeks, with what is planned on them. */
export function useUpcomingDays(
  reports: WeeklyReportRecord[],
  settings: Pick<AppSettings, 'dataSource' | 'schedule'>,
  todayIso: string
): TrainingDay[] {
  const { dataSource, schedule } = settings;
  return useMemo(() => {
    const weeks = buildTrainingWeeks({
      reports: reports.filter((report) => sharesHistory(report.dataSource, dataSource)),
      runs: [],
      runsAreAuthoritative: true,
      todayIso,
      reviewDayOfWeek: schedule.dayOfWeek,
      timezone: schedule.timezone,
    });
    const byDate = new Map(weeks.flatMap((week) => week.days.map((day) => [day.date, day] as const)));
    return Array.from({ length: 14 }, (_, offset): TrainingDay => {
      const date = addDaysIso(todayIso, offset);
      return (
        byDate.get(date) ?? {
          date,
          dayOfWeek: getDayOfWeekName(date),
          isToday: offset === 0,
          isPast: false,
          isFuture: offset > 0,
          workout: null,
          workoutReportId: null,
          runs: [],
          races: [],
          adHocStrength: [],
          loggedMovingSeconds: 0,
          loggedDistanceMeters: 0,
        }
      );
    });
  }, [reports, dataSource, schedule, todayIso]);
}

const dayLabel = (day: TrainingDay) =>
  `${day.isToday ? 'Today' : day.dayOfWeek}, ${formatShortDate(day.date)}`;

/** Picks a day, for a new workout or one that moves. */
export function PickDayDialog({
  title,
  intro,
  days,
  confirmFor,
  secondRunFor,
  onPick,
  onClose,
}: {
  title: string;
  intro?: string;
  days: TrainingDay[];
  /** What picking the day would replace, to ask first. */
  confirmFor?: (day: TrainingDay) => string | null;
  /** Whether the day could have the workout as its second run, which a day whose first is done still can. */
  secondRunFor?: (day: TrainingDay) => boolean;
  /** Rejects when it couldn't be planned. */
  onPick: (day: TrainingDay, asSecondRun?: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [confirming, setConfirming] = useState<TrainingDay | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = async (day: TrainingDay, asSecondRun = false) => {
    setBusy(true);
    setError(null);
    try {
      await onPick(day, asSecondRun);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <WorkoutDialog
      title={title}
      error={error}
      onClose={onClose}
      footer={
        confirming && (
          <ReplaceConfirmation
            question={`Replace “${confirmFor?.(confirming)}” on ${dayLabel(confirming)}?`}
            busy={busy}
            canAddSecondRun={secondRunFor?.(confirming) ?? false}
            onCancel={() => setConfirming(null)}
            onConfirm={(asSecondRun) => void pick(confirming, asSecondRun)}
          />
        )
      }
    >
      {intro && <p className="mb-2 text-sm text-stone-600 dark:text-stone-400">{intro}</p>}
      <ul className="-mx-3">
        {days.filter((day) => canPlanDay(day) || secondRunFor?.(day)).map((day) => (
          <li key={day.date}>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                // What's done stays, so there's nothing to ask.
                if (!canPlanDay(day)) void pick(day, true);
                else if (confirmFor?.(day)) setConfirming(day);
                else void pick(day);
              }}
              className={ROW_CLASS}
            >
              <span className="text-sm font-bold text-slop-ink">{dayLabel(day)}</span>
              <span className="min-w-0 truncate text-sm text-stone-600 dark:text-stone-400">
                {plannedWorkout(day)?.title ?? 'Free'}
                {!canPlanDay(day) && ' · Done'}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </WorkoutDialog>
  );
}

/** Puts a workout on a day. */
export function AddToDayDialog({
  workout,
  days,
  onChangePlan,
  onClose,
}: {
  workout: WorkoutTemplate;
  days: TrainingDay[];
  onChangePlan: (days: PlanDayChange[]) => Promise<void>;
  onClose: () => void;
}) {
  return (
    <PickDayDialog
      title="Add to a Day"
      intro={workout.title}
      days={days}
      confirmFor={(day) => replacedBy(workout, day)}
      secondRunFor={(day) => canAddSecondRun(workout, day)}
      onPick={(day, asSecondRun) =>
        onChangePlan([asSecondRun ? { date: day.date, secondRun: workout } : addToDay(workout, day.date)])
      }
      onClose={onClose}
    />
  );
}

export function WorkoutSummary({
  workout,
  units,
  courseName,
  athlete = {},
}: {
  workout: WorkoutTemplate;
  units: UnitPreference;
  courseName?: string;
  /** For how long steps with a zone take. */
  athlete?: AthleteZones;
}) {
  const style = WORKOUT_STYLES[workout.workoutType];
  return (
    <span className="block min-w-0">
      <span className="block break-words text-sm font-bold text-slop-ink">{workout.title}</span>
      <span className="block text-xs text-stone-600 dark:text-stone-400">
        <span className={`font-bold ${style.text}`}>{style.label}</span>
        {workoutFacts(resolveZones(workout, athlete), units, courseName).map((fact) => ` · ${fact}`)}
      </span>
    </span>
  );
}

export function WorkoutSteps({
  workout,
  units,
  athlete = {},
}: {
  workout: Parameters<typeof workoutLines>[0];
  units: UnitPreference;
  /** For what the zones of a workout that isn't on a day are now. */
  athlete?: AthleteZones;
}) {
  const lines = workoutLines(resolveZones(workout, athlete), units);
  if (lines.length === 0) return null;
  return (
    <ul className="space-y-1 text-sm text-stone-700 dark:text-stone-300">
      {lines.map((line, index) => (
        <li key={index} className="break-words">
          {line}
        </li>
      ))}
    </ul>
  );
}

/** Picks a workout for a day: a saved one, one that comes with the app, or a new one. */
export function PickWorkoutDialog({
  title,
  day,
  library,
  units,
  athlete,
  strengthOnly = false,
  onPick,
  onNew,
  onClose,
}: {
  title: string;
  day: TrainingDay;
  library: WorkoutLibrary;
  units: UnitPreference;
  athlete?: AthleteZones;
  /** To add to the day's run. */
  strengthOnly?: boolean;
  /** Rejects when it couldn't be planned. */
  onPick: (workout: WorkoutTemplate, asSecondRun: boolean) => Promise<void>;
  onNew: () => void;
  onClose: () => void;
}) {
  const fits = (workout: WorkoutTemplate) => !strengthOnly || workout.workoutType === 'strength';
  const saved = (library.workouts ?? []).filter((entry) => fits(entry.workout));
  const [confirming, setConfirming] = useState<{ workout: WorkoutTemplate; onUsed?: () => void } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = async (workout: WorkoutTemplate, onUsed?: () => void, asSecondRun = false) => {
    setBusy(true);
    setError(null);
    try {
      await onPick(workout, asSecondRun);
      onUsed?.();
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  const row = (key: string, workout: WorkoutTemplate, onUsed?: () => void): ReactNode => (
    <li key={key}>
      <button
        type="button"
        disabled={busy}
        onClick={() => (replacedBy(workout, day) ? setConfirming({ workout, onUsed }) : void pick(workout, onUsed))}
        className={ROW_CLASS}
      >
        <WorkoutSummary workout={workout} units={units} athlete={athlete} />
      </button>
    </li>
  );
  return (
    <WorkoutDialog
      title={title}
      error={error ?? library.error}
      onClose={onClose}
      footer={
        confirming && (
          <ReplaceConfirmation
            question={`Replace “${replacedBy(confirming.workout, day)}” with “${confirming.workout.title}”?`}
            busy={busy}
            canAddSecondRun={canAddSecondRun(confirming.workout, day)}
            onCancel={() => setConfirming(null)}
            onConfirm={(asSecondRun) => void pick(confirming.workout, confirming.onUsed, asSecondRun)}
          />
        )
      }
    >
      <button type="button" onClick={onNew} className={`${QUIET_BUTTON_CLASS} -ml-2.5`}>
        <Plus aria-hidden="true" className="h-3.5 w-3.5" />
        New workout
      </button>
      {saved.length > 0 && (
        <>
          <h2 className="mt-3 text-xs font-bold text-stone-600 dark:text-stone-400">My workouts</h2>
          <ul className="-mx-3 mt-1">
            {saved.map((entry) => row(entry.id, entry.workout, () => library.markUsed(entry)))}
          </ul>
        </>
      )}
      <h2 className="mt-4 text-xs font-bold text-stone-600 dark:text-stone-400">Starters</h2>
      <ul className="-mx-3 mt-1">{STARTER_WORKOUTS.filter(fits).map((workout) => row(workout.title, workout))}</ul>
    </WorkoutDialog>
  );
}

/** Shows what is in a file before anything is saved. */
export function ImportDialog({
  file,
  units,
  athlete,
  submitLabel,
  note,
  onSubmit,
  onClose,
}: {
  file: SharedFile;
  units: UnitPreference;
  athlete?: AthleteZones;
  submitLabel: string;
  note: string;
  onSubmit: () => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const days = file.kind === 'week' ? file.days : [{ day: '', workout: file.workout, strength: undefined, secondRun: undefined }];
  return (
    <WorkoutDialog
      title={file.kind === 'week' ? 'Import a Week' : 'Import a Workout'}
      error={error}
      onClose={onClose}
      footer={
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await onSubmit();
              onClose();
            } catch (err) {
              setError(errorText(err));
              setBusy(false);
            }
          }}
          className={`${PRIMARY_BUTTON_CLASS} w-full`}
        >
          {busy ? 'Saving...' : submitLabel}
        </button>
      }
    >
      <ul className="space-y-4">
        {days.map(({ day, workout, strength, secondRun }) => (
          <li key={day} className="space-y-2">
            {day && <h2 className="text-xs font-bold text-stone-600 dark:text-stone-400">{day}</h2>}
            {[workout, strength, secondRun].map(
              (shared, index) =>
                shared && (
                  <div key={index} className="space-y-1.5">
                    <WorkoutSummary workout={shared} units={units} athlete={athlete} />
                    <WorkoutSteps workout={shared} units={units} athlete={athlete} />
                  </div>
                )
            )}
          </li>
        ))}
      </ul>
      <p className="mt-4 text-xs text-stone-600 dark:text-stone-400">{note}</p>
    </WorkoutDialog>
  );
}
