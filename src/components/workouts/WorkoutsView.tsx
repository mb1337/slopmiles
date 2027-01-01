import { useState } from 'react';
import { CalendarPlus, CopyPlus, Download, Pencil, Plus, Trash2 } from 'lucide-react';
import type { PlanDayChange } from '../../../shared/planEditing';
import type { AppSettings, SavedWorkout, WeeklyReportRecord, WorkoutTemplate } from '../../../shared/types';
import { workoutFileName, writeWorkoutFile, type SharedFile } from '../../../shared/workoutFiles';
import { downloadText } from '../../lib/planDays';
import { useAthleteZones } from '../../lib/useAthleteZones';
import { useWorkoutLibrary } from '../../lib/useWorkoutLibrary';
import { STARTER_WORKOUTS } from '../../lib/workoutDraft';
import { ConfirmDialog } from '../ConfirmDialog';
import { ImportButton } from './ImportButton';
import { AddToDayDialog, ImportDialog, useUpcomingDays, WorkoutSteps, WorkoutSummary } from './PlanDialogs';
import { errorText, PRIMARY_BUTTON_CLASS, QUIET_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from './WorkoutDialog';
import { WorkoutEditorDialog } from './WorkoutEditorDialog';

/** The athlete's own workouts, to plan, share and start on the watch from the iPhone. */
export function WorkoutsView({
  todayIso,
  reports,
  settings,
  onChangePlan,
}: {
  todayIso: string;
  reports: WeeklyReportRecord[];
  settings: AppSettings;
  /** Rejects when the plan wasn't changed. */
  onChangePlan: (days: PlanDayChange[]) => Promise<void>;
}) {
  const { units } = settings.athlete;
  const library = useWorkoutLibrary();
  const { athlete } = useAthleteZones(settings.currentVdot?.value, settings.athlete.maxHeartRate);
  const days = useUpcomingDays(reports, settings, todayIso);
  const [editing, setEditing] = useState<{ saved?: SavedWorkout; workout: WorkoutTemplate | null } | null>(null);
  const [adding, setAdding] = useState<{ saved?: SavedWorkout; workout: WorkoutTemplate } | null>(null);
  const [deleting, setDeleting] = useState<SavedWorkout | null>(null);
  const [importing, setImporting] = useState<SharedFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = error ?? library.error;

  const row = (key: string, workout: WorkoutTemplate, saved?: SavedWorkout) => {
    const courseName = library.courses.find(({ id }) => id === workout.courseId)?.name;
    return (
      <li key={key} className="py-1">
        <details className="group">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 py-2 [&::-webkit-details-marker]:hidden">
            <WorkoutSummary workout={workout} units={units} courseName={courseName} athlete={athlete} />
            <span aria-hidden="true" className="shrink-0 text-stone-400 transition-transform group-open:rotate-90">
              ›
            </span>
          </summary>
          <div className="pb-3">
            <WorkoutSteps workout={workout} units={units} athlete={athlete} />
            <div className="-ml-2.5 mt-2 flex flex-wrap">
              <button type="button" onClick={() => setAdding({ saved, workout })} className={QUIET_BUTTON_CLASS}>
                <CalendarPlus aria-hidden="true" className="h-3.5 w-3.5" />
                Add to a day
              </button>
              <button type="button" onClick={() => setEditing({ saved, workout })} className={QUIET_BUTTON_CLASS}>
                <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
                {saved ? 'Edit' : 'Make it mine'}
              </button>
              {saved && (
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    library.save(workout).catch((err: unknown) => setError(errorText(err)));
                  }}
                  className={QUIET_BUTTON_CLASS}
                >
                  <CopyPlus aria-hidden="true" className="h-3.5 w-3.5" />
                  Duplicate
                </button>
              )}
              <button
                type="button"
                onClick={() => downloadText(workoutFileName(workout.title), writeWorkoutFile({ kind: 'workout', workout }))}
                className={QUIET_BUTTON_CLASS}
              >
                <Download aria-hidden="true" className="h-3.5 w-3.5" />
                Save as file
              </button>
              {saved && (
                <button type="button" onClick={() => setDeleting(saved)} className={QUIET_BUTTON_CLASS}>
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                  Delete
                </button>
              )}
            </div>
          </div>
        </details>
      </li>
    );
  };

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold text-slop-ink sm:text-3xl">Workouts</h1>
        <div className="flex flex-wrap items-center gap-2">
          <ImportButton
            onRead={(file) => {
              setError(null);
              setImporting(file);
            }}
            onError={setError}
          />
          <button type="button" onClick={() => setEditing({ workout: null })} className={PRIMARY_BUTTON_CLASS}>
            <Plus aria-hidden="true" className="h-4 w-4" />
            New Workout
          </button>
        </div>
      </div>
      {shown && (
        <p role="alert" className="text-sm font-semibold text-rose-700 dark:text-rose-400">
          {shown}
        </p>
      )}

      <section>
        <h2 className="font-display text-lg font-bold text-slop-ink">My Workouts</h2>
        {library.workouts?.length ? (
          <ul className="mt-2 divide-y divide-black/[0.07] dark:divide-white/[0.08]">
            {library.workouts.map((saved) => row(saved.id, saved.workout, saved))}
          </ul>
        ) : (
          <p className="mt-2 max-w-prose text-sm text-stone-600 dark:text-stone-400">
            {library.workouts || library.error
              ? 'Nothing saved yet. Build a workout, or start from one below. Saved workouts also show up in the iPhone app, which starts them on your Apple Watch.'
              : 'Loading...'}
          </p>
        )}
      </section>

      <section>
        <h2 className="font-display text-lg font-bold text-slop-ink">Starters</h2>
        <ul className="mt-2 divide-y divide-black/[0.07] dark:divide-white/[0.08]">
          {STARTER_WORKOUTS.map((workout) => row(workout.title, workout))}
        </ul>
      </section>

      {editing && (
        <WorkoutEditorDialog
          title={editing.saved ? 'Edit Workout' : 'New Workout'}
          workout={editing.workout}
          units={units}
          vdot={settings.currentVdot?.value}
          maxHeartRate={settings.athlete.maxHeartRate}
          courses={library.courses}
          submitLabel="Save"
          onSubmit={(workout) => library.save(workout, editing.saved?.id)}
          onClose={() => setEditing(null)}
        />
      )}
      {adding && (
        <AddToDayDialog
          workout={adding.workout}
          days={days}
          onChangePlan={async (changes) => {
            await onChangePlan(changes);
            if (adding.saved) library.markUsed(adding.saved);
          }}
          onClose={() => setAdding(null)}
        />
      )}
      {importing && (
        <ImportDialog
          file={importing}
          units={units}
          athlete={athlete}
          submitLabel={importing.kind === 'week' ? 'Save These Workouts' : 'Save to My Workouts'}
          note={
            importing.kind === 'week'
              ? 'To put them on days instead, import the file from a week in Training. Zones, such as Easy or Z2, use your own VDOT and heart rate. Other paces are the ones in the file.'
              : 'Zones, such as Easy or Z2, use your own VDOT and heart rate. Other paces are the ones in the file.'
          }
          onSubmit={async () => {
            const workouts =
              importing.kind === 'workout'
                ? [importing.workout]
                : importing.days.flatMap(({ workout, strength }) => [workout, strength].filter((shared) => shared !== undefined));
            for (const workout of workouts) await library.save(workout);
          }}
          onClose={() => setImporting(null)}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this workout?"
        actions={
          <>
            <button type="button" onClick={() => setDeleting(null)} className={SECONDARY_BUTTON_CLASS}>
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (deleting) library.remove(deleting.id).catch((err: unknown) => setError(errorText(err)));
                setDeleting(null);
              }}
              className={PRIMARY_BUTTON_CLASS}
            >
              Delete
            </button>
          </>
        }
      >
        <p className="text-sm text-stone-600 dark:text-stone-400">
          “{deleting?.workout.title}” leaves your library. Days you planned it on keep it.
        </p>
      </ConfirmDialog>
    </div>
  );
}
