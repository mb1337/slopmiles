import { Check, LocateFixed, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import {
  describeCourse,
  formatCoordinates,
  isLoopCourse,
  MAX_COURSE_NAME_LENGTH,
  MAX_COURSE_NOTES_LENGTH,
  parseCoordinates,
  parseCourseFields,
  trackLineWarning,
  type CourseFields,
} from '../../shared/courses';
import type { GeoPoint, MeasuredCourse, UnitPreference } from '../../shared/types';
import { api, AuthRequiredError } from '../lib/api';
import { ConfirmDialog } from './ConfirmDialog';

const LABEL_CLASS = 'block text-xs font-bold text-stone-700 dark:text-stone-300';
const INPUT_CLASS = 'slop-input mt-1 block w-full rounded-xl px-3 py-2 text-base sm:text-sm';
const ICON_BUTTON_CLASS =
  'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-stone-500 transition hover:bg-slop-panel hover:text-slop-ink disabled:opacity-45 dark:text-stone-400';

const UNIT_METERS = { m: 1, km: 1000, mi: 1609.344 };
type LengthUnit = keyof typeof UNIT_METERS;

const toUnit = (meters: number, unit: LengthUnit) => String(Number((meters / UNIT_METERS[unit]).toFixed(unit === 'm' ? 1 : 3)));
const toMeters = (text: string, unit: LengthUnit) => {
  const trimmed = text.trim();
  if (!trimmed) return Number.NaN;
  const normalized = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(trimmed)
    ? trimmed.replace(/,/g, '')
    : trimmed.includes('.')
      ? trimmed
      : trimmed.replace(',', '.');
  return Number(normalized) * UNIT_METERS[unit];
};

/** Browsers only share the position over HTTPS or on localhost, not over plain HTTP on the LAN. */
const canLocate = () => window.isSecureContext && 'geolocation' in navigator;

const locate = () =>
  new Promise<GeoPoint>((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(
      ({ coords }) =>
        coords.accuracy <= 20
          ? resolve({ latitude: coords.latitude, longitude: coords.longitude })
          : reject(new Error(`This device only knows where it is to within ${Math.round(coords.accuracy)} m. Try again in the open, or use a phone.`)),
      (err) => reject(new Error(err.code === err.PERMISSION_DENIED ? 'Location is blocked for this site.' : "Couldn't get a position. Try again in the open.")),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 }
    )
  );

/** The tracks and measured courses the athlete saved, for the coach to plan runs by distance on. */
export function CoursesSection({
  units,
  onPlanChanged,
}: {
  units: UnitPreference;
  /** An edited course also changes the workouts planned on it. */
  onPlanChanged: () => void;
}) {
  const [courses, setCourses] = useState<MeasuredCourse[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** null adds a course, undefined is closed. */
  const [editing, setEditing] = useState<MeasuredCourse | null | undefined>(undefined);
  const [pendingDelete, setPendingDelete] = useState<MeasuredCourse | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getCourses()
      .then((res) => {
        if (cancelled) return;
        setCourses(res.courses);
        setLoaded(true);
      })
      .catch((err: unknown) => {
        if (cancelled || err instanceof AuthRequiredError) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = async (fields: CourseFields) => {
    // An empty string clears notes that were there.
    const payload = { ...fields, notes: fields.notes ?? '' };
    const res = editing ? await api.updateCourse(editing.id, payload) : await api.createCourse(payload);
    setCourses(res.courses);
    setLoaded(true);
    setError(null);
    if (editing && !editing.track) onPlanChanged();
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    const { id } = pendingDelete;
    setPendingDelete(null);
    setError(null);
    try {
      setCourses((await api.deleteCourse(id)).courses);
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section className="border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-lg font-bold text-slop-ink">Tracks &amp; Courses</h2>
        <button
          type="button"
          onClick={() => setEditing(null)}
          className="slop-btn inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-black/[0.1] bg-slop-ground px-3 py-1.5 text-xs font-bold text-slop-ink hover:bg-slop-panel dark:border-white/[0.12]"
        >
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          Add
        </button>
      </div>
      <p className="mt-1 text-xs text-stone-600 dark:text-stone-400">
        Pick one for a workout, and your watch follows it. The AI coach, if it&rsquo;s on, plans runs by
        distance only on a track or a course you measured, and all others by time.
      </p>

      {error && (
        <p role="alert" className="mt-3 text-xs font-semibold text-rose-700 dark:text-rose-400">
          {error}
        </p>
      )}

      {loaded && courses.length === 0 && (
        <p className="mt-4 text-sm text-stone-500 dark:text-stone-400">No tracks or courses yet.</p>
      )}
      {courses.length > 0 && (
        <ul className="mt-3 divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {courses.map((course) => (
            <li key={course.id} className="flex items-center gap-2 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-slop-ink">{course.name}</p>
                <p className="font-mono-num text-xs text-stone-600 dark:text-stone-400">
                  {describeCourse(course, units)}
                </p>
                {course.notes && (
                  <p className="mt-0.5 truncate text-xs text-stone-500 dark:text-stone-400">{course.notes}</p>
                )}
              </div>
              <button type="button" onClick={() => setEditing(course)} aria-label={`Edit ${course.name}`} className={ICON_BUTTON_CLASS}>
                <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setPendingDelete(course)}
                aria-label={`Delete ${course.name}`}
                className={`${ICON_BUTTON_CLASS} hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-500/20 dark:hover:text-rose-300`}
              >
                <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <CourseFormDialog course={editing} units={units} onClose={() => setEditing(undefined)} onSubmit={save} />
      <ConfirmDialog
        open={pendingDelete !== null}
        title={`Delete ${pendingDelete?.name ?? 'course'}?`}
        onClose={() => setPendingDelete(null)}
        actions={
          <>
            <button
              type="button"
              onClick={() => setPendingDelete(null)}
              className="slop-btn inline-flex min-h-10 items-center justify-center rounded-xl border border-black/[0.1] bg-slop-ground px-4 py-2 text-sm font-bold text-slop-ink hover:bg-slop-panel dark:border-white/[0.12]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void confirmDelete()}
              className="slop-btn inline-flex min-h-10 items-center justify-center rounded-xl bg-rose-600 px-4 py-2 text-sm font-bold text-white hover:bg-rose-700"
            >
              Delete {pendingDelete?.track ? 'Track' : 'Course'}
            </button>
          </>
        }
      >
        <p className="text-sm text-stone-600 dark:text-stone-300">
          {pendingDelete?.track
            ? "Your watch won't find its lines any more. Workouts can still be on a track."
            : "New workouts can't use it. Runs already planned there stay as they are."}
        </p>
      </ConfirmDialog>
    </section>
  );
}

interface CourseFormProps {
  course: MeasuredCourse | null;
  units: UnitPreference;
  onClose: () => void;
  onSubmit: (fields: CourseFields) => Promise<void>;
}

function CourseFormDialog({
  course,
  onClose,
  ...props
}: Omit<CourseFormProps, 'course'> & { course: MeasuredCourse | null | undefined }) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pointerDownOnBackdrop = useRef(false);
  const titleId = useId();
  const open = course !== undefined;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      // The event can arrive late, after the dialog has opened again.
      onClose={(e) => {
        if (!e.currentTarget.open) onClose();
      }}
      onPointerDown={(e) => {
        pointerDownOnBackdrop.current = e.target === dialogRef.current;
      }}
      onClick={(e) => {
        if (pointerDownOnBackdrop.current && e.target === dialogRef.current) onClose();
        pointerDownOnBackdrop.current = false;
      }}
      className="slop-confirm-dialog slop-shoe-dialog rounded-2xl border border-black/[0.08] bg-slop-surface p-0 text-slop-ink shadow-2xl dark:border-white/[0.1]"
    >
      {course !== undefined && (
        <CourseForm key={course?.id ?? 'new'} course={course} titleId={titleId} onClose={onClose} {...props} />
      )}
    </dialog>
  );
}

let splitKey = 0;

function CourseForm({ course, units, titleId, onClose, onSubmit }: CourseFormProps & { titleId: string }) {
  const id = useId();
  const [unit, setUnit] = useState<LengthUnit>(() => {
    if (!course) return units;
    const inUnits = course.distanceMeters / UNIT_METERS[units];
    return Math.abs(inUnits - Math.round(inUnits * 4) / 4) * UNIT_METERS[units] < 1 ? units : 'm';
  });
  const [isTrack, setIsTrack] = useState(course?.track === true);
  const [name, setName] = useState(course?.name ?? '');
  const [distance, setDistance] = useState(course ? toUnit(course.distanceMeters, unit) : '');
  const [loop, setLoop] = useState(course ? isLoopCourse(course) : false);
  const [start, setStart] = useState(course ? formatCoordinates(course.start) : '');
  const [end, setEnd] = useState(course ? formatCoordinates(course.end) : '');
  const [splits, setSplits] = useState(() =>
    (course?.splits ?? []).map((split) => ({
      key: ++splitKey,
      at: toUnit(split.meters, unit),
      point: formatCoordinates(split),
    }))
  );
  /** The 200 m line of a track. */
  const [half, setHalf] = useState(course?.track && course.splits[0] ? formatCoordinates(course.splits[0]) : '');
  const [notes, setNotes] = useState(course?.notes ?? '');
  const [locating, setLocating] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changeUnit = (next: LengthUnit) => {
    const convert = (text: string) => {
      const meters = toMeters(text, unit);
      return Number.isFinite(meters) ? toUnit(meters, next) : text;
    };
    setDistance(convert(distance));
    setSplits(splits.map((split) => ({ ...split, at: convert(split.at) })));
    setUnit(next);
  };

  const updateSplit = (key: number, change: { at?: string; point?: string }) =>
    setSplits((prev) => prev.map((split) => (split.key === key ? { ...split, ...change } : split)));

  const useLocation = async (field: string, set: (text: string) => void) => {
    setError(null);
    setLocating(field);
    try {
      set(formatCoordinates(await locate()));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setLocating(null);
  };

  const pointField = (field: string, label: string, value: string, set: (text: string) => void, showLabel = true) => (
    <div className="min-w-0 flex-1">
      <label htmlFor={`${id}-${field}`} className={showLabel ? LABEL_CLASS : 'sr-only'}>
        {label}
      </label>
      <div className="flex items-end gap-1">
        <input
          id={`${id}-${field}`}
          type="text"
          value={value}
          onChange={(e) => set(e.target.value)}
          placeholder="41.88032, -87.62345"
          autoComplete="off"
          className={`${INPUT_CLASS} font-mono-num`}
        />
        {canLocate() && (
          <button
            type="button"
            disabled={locating !== null}
            onClick={() => void useLocation(field, set)}
            aria-label={`Use my location for ${label}`}
            title="Use my location"
            className={`${ICON_BUTTON_CLASS} mb-0.5`}
          >
            <LocateFixed aria-hidden="true" className={`h-4 w-4 ${locating === field ? 'animate-pulse' : ''}`} />
          </button>
        )}
      </div>
    </div>
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const startPoint = parseCoordinates(start);
    const parsed = parseCourseFields({
      name,
      notes,
      start: startPoint,
      ...(isTrack
        ? { track: true, splits: [parseCoordinates(half)] }
        : {
            distanceMeters: toMeters(distance, unit),
            end: loop ? startPoint : parseCoordinates(end),
            splits: splits.map((split) => ({ meters: toMeters(split.at, unit), ...parseCoordinates(split.point) })),
          }),
    });
    if (!parsed.ok) return setError(parsed.error);
    setSaving(true);
    try {
      await onSubmit(parsed.course);
      onClose();
    } catch (err) {
      if (!(err instanceof AuthRequiredError)) {
        setError(err instanceof Error ? err.message : String(err));
      }
      setSaving(false);
    }
  };

  const kind = isTrack ? 'Track' : 'Course';
  const [startLine, halfLine] = [parseCoordinates(start), parseCoordinates(half)];
  const lineWarning = isTrack && startLine && halfLine && trackLineWarning(startLine, halfLine);

  return (
    <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-5 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <h1 id={titleId} className="font-display text-lg font-bold text-slop-ink">
          {`${course ? 'Edit' : 'Add'} ${kind}`}
        </h1>
        <button type="button" onClick={onClose} aria-label="Close dialog" className={ICON_BUTTON_CLASS}>
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>

      <form aria-labelledby={titleId} onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-4 space-y-4">
        {!course && (
          <div role="radiogroup" aria-label="What to add" className="grid grid-cols-2 gap-2">
            {[false, true].map((track) => (
              <label
                key={String(track)}
                className={`flex cursor-pointer items-center justify-center rounded-xl border px-3 py-2 text-sm font-bold has-focus-visible:ring-2 has-focus-visible:ring-slop-accent ${
                  isTrack === track
                    ? 'border-slop-accent text-slop-accent'
                    : 'border-black/[0.1] text-stone-600 dark:border-white/[0.12] dark:text-stone-300'
                }`}
              >
                <input type="radio" name={`${id}-kind`} checked={isTrack === track} onChange={() => setIsTrack(track)} className="sr-only" />
                {track ? '400 m Track' : 'Measured Course'}
              </label>
            ))}
          </div>
        )}
        <div>
          <label htmlFor={`${id}-name`} className={LABEL_CLASS}>
            Name
          </label>
          <input
            id={`${id}-name`}
            type="text"
            value={name}
            maxLength={MAX_COURSE_NAME_LENGTH}
            onChange={(e) => setName(e.target.value)}
            placeholder={isTrack ? 'High school track' : 'River path mile'}
            className={INPUT_CLASS}
          />
        </div>

        {!isTrack && (
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <label htmlFor={`${id}-distance`} className={LABEL_CLASS}>
                Measured Distance
              </label>
              <input
                id={`${id}-distance`}
                type="text"
                inputMode="decimal"
                value={distance}
                onChange={(e) => setDistance(e.target.value)}
                placeholder={unit === 'm' ? '1000' : '1'}
                className={`${INPUT_CLASS} font-mono-num`}
              />
            </div>
            <select
              aria-label="Distance unit"
              value={unit}
              onChange={(e) => changeUnit(e.target.value as LengthUnit)}
              className="slop-input rounded-xl py-2 pl-3 pr-9 text-base sm:text-sm"
            >
              <option value="mi">miles</option>
              <option value="km">km</option>
              <option value="m">meters</option>
            </select>
          </div>
        )}

        <fieldset className="space-y-3">
          <legend className="text-xs text-stone-600 dark:text-stone-400">
            Enter points as latitude, longitude. You can copy them from a maps app
            {canLocate() ? ', or stand there and use your location' : ', or save them from the iPhone app while standing there'}.
          </legend>
          {pointField('start', isTrack ? 'Start Line' : loop ? 'Start and End' : 'Start', start, setStart)}
          {isTrack ? (
            <>
              {pointField('half', '200 m Line', half, setHalf)}
              {lineWarning && (
                <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">{lineWarning}</p>
              )}
            </>
          ) : (
            <>
              <label className="flex items-center gap-2 text-sm text-slop-ink">
                <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} className="accent-slop-accent" />
                It&apos;s a loop that ends where it starts
              </label>
              {!loop && pointField('end', 'End', end, setEnd)}
            </>
          )}
        </fieldset>

        {!isTrack && (
          <fieldset>
            <legend className={LABEL_CLASS}>Split Marks (optional)</legend>
            {splits.map((split, index) => (
              <div key={split.key} className="mt-2 flex flex-wrap items-end gap-1.5 sm:flex-nowrap">
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label={`Split ${index + 1} distance from the start in ${unit}`}
                  value={split.at}
                  onChange={(e) => updateSplit(split.key, { at: e.target.value })}
                  placeholder={unit === 'm' ? '400' : '0.25'}
                  className={`${INPUT_CLASS} w-20! shrink-0 font-mono-num`}
                />
                <span className="pb-2.5 text-xs text-stone-500 dark:text-stone-400">{unit}</span>
                {/* On phones the coordinates get a line of their own, so they fit. */}
                <div className="order-last flex min-w-0 basis-full sm:order-none sm:flex-1">
                  {pointField(`split-${split.key}`, `split ${index + 1}`, split.point, (point) => updateSplit(split.key, { point }), false)}
                </div>
                <button
                  type="button"
                  onClick={() => setSplits((prev) => prev.filter((s) => s.key !== split.key))}
                  aria-label={`Remove split ${index + 1}`}
                  className={`${ICON_BUTTON_CLASS} mb-0.5 ml-auto sm:ml-0`}
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => setSplits((prev) => [...prev, { key: ++splitKey, at: '', point: '' }])}
              className="mt-2 inline-flex items-center gap-1 rounded-lg border border-black/[0.08] bg-slop-panel px-2.5 py-1 text-xs font-bold text-stone-700 transition hover:bg-black/[0.05] dark:border-white/[0.09] dark:text-stone-300 dark:hover:bg-white/[0.08]"
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              Add Split
            </button>
          </fieldset>
        )}

        <div>
          <label htmlFor={`${id}-notes`} className={LABEL_CLASS}>
            Notes
          </label>
          <textarea
            id={`${id}-notes`}
            rows={2}
            value={notes}
            maxLength={MAX_COURSE_NOTES_LENGTH}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={isTrack ? 'Open to the public after 6 PM...' : 'Flat and paved, busy on weekends...'}
            className={INPUT_CLASS}
          />
        </div>

        {error && (
          <p role="alert" className="text-xs font-semibold text-rose-700 dark:text-rose-400">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={saving}
          className="slop-btn bg-slop-accent inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
        >
          {course ? <Check aria-hidden="true" className="h-4 w-4" /> : <Plus aria-hidden="true" className="h-4 w-4" />}
          {saving ? 'Saving...' : course ? 'Save Changes' : `Add ${kind}`}
        </button>
      </form>
    </div>
  );
}
