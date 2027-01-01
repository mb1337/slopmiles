import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, CircleCheck, Clock, Ellipsis, FlagTriangleRight, RotateCcw, SkipForward, Undo2 } from 'lucide-react';
import { secondRunTime } from '../../shared/doubles';
import type { TrainingDay } from '../../shared/trainingWeeks';
import type { DefaultWorkoutTimes, PlannedWorkout, WorkoutPart } from '../../shared/types';
import {
  canManuallyCompleteWorkout,
  canSkipPart,
  formatScheduledTime12h,
  getWeekdayKeyFromDateIso,
  isPartSkipped,
  isStrengthCompletionLocked,
  isStrengthTrainingCompleted,
  isWorkoutScheduleSettled,
  normalizeDefaultWorkoutTimes,
  normalizeScheduledTime,
  resolveWorkoutScheduledTime,
  skippableParts,
} from '../../shared/workoutUtils';
import { supportsAnchorPositionArea } from '../lib/browser';
import { WORKOUT_STYLES } from '../lib/format';
import { ConfirmDialog } from './ConfirmDialog';

interface Action {
  label: string;
  Icon: typeof Clock;
  run: () => void;
}

const MAIN_SIZE = 'min-h-12 rounded-[0.875rem] px-4 text-base';
const SMALL_SIZE = 'min-h-9.5 rounded-[0.6875rem] px-3 text-sm pointer-coarse:min-h-11';

/**
 * A planned workout's text, or that of the strength added to one, with what can be done about it in
 * the workout's color. The main action leads, with the rest in a menu beside it. Without a main
 * action, the likeliest of the rest is a small button after the text.
 */
export function WorkoutActions({
  day,
  workout,
  isAddedStrength = false,
  defaultWorkoutTimes,
  onSetDone,
  receivesRuns = true,
  onUpdateTime,
  onSkip,
  children,
}: {
  day: TrainingDay;
  workout: PlannedWorkout;
  /** For the strength added to a run, cross-training or rest day, rather than the day's own workout. */
  isAddedStrength?: boolean;
  defaultWorkoutTimes?: DefaultWorkoutTimes;
  /** Runs are checked off by what was recorded. Where none arrive, they are by hand. */
  receivesRuns?: boolean;
  /** Both are missing when the workout can't be changed. */
  onSetDone?: (done: boolean) => void;
  onUpdateTime?: (time: string | null) => Promise<void>;
  /** Skips a part of the day, or plans it again. */
  onSkip?: (part: WorkoutPart, skipped: boolean) => void;
  children: ReactNode;
}) {
  const [isChangingTime, setIsChangingTime] = useState(false);
  const isStrength = isAddedStrength || workout.workoutType === 'strength';
  const isDone = isAddedStrength
    ? Boolean(workout.strengthCompleted)
    : workout.workoutType === 'strength'
      ? isStrengthTrainingCompleted(workout)
      : Boolean(workout.completed);

  const mainPart: WorkoutPart = isAddedStrength ? 'strength' : 'main';
  const isSkipped = isPartSkipped(workout, mainPart);

  // Strength that Apple Health or Garmin recorded is checked off by what was recorded.
  const canCheckOff = Boolean(
    onSetDone &&
      (isAddedStrength || canManuallyCompleteWorkout(workout, { receivesRuns })) &&
      !(isStrength && isStrengthCompletionLocked(workout)) &&
      (isDone || !day.isFuture)
  );

  // The time matters until the day or the workout is over. A rest day has no workout of its own, so
  // its strength has the time.
  const time =
    onUpdateTime &&
    !day.isPast &&
    !isDone &&
    !isSkipped &&
    !isWorkoutScheduleSettled(workout) &&
    isAddedStrength === (workout.workoutType === 'rest')
      ? resolveWorkoutScheduledTime(workout, defaultWorkoutTimes)
      : undefined;
  const defaultTime =
    day.workout?.secondRun?.id === workout.id
      ? secondRunTime(day.workout.scheduledTime)
      : normalizeDefaultWorkoutTimes(defaultWorkoutTimes)[getWeekdayKeyFromDateIso(workout.date)];

  const showsDone = isDone && canCheckOff;
  // Strength is usually recorded, so checking it off by hand isn't its main action.
  const showsMarkComplete = !isDone && !isSkipped && !isStrength && canCheckOff;
  const hasMain = showsDone || showsMarkComplete;

  const actions: Action[] = [];
  if (time) {
    actions.push({ label: 'Change Time', Icon: Clock, run: () => setIsChangingTime(true) });
    if (workout.scheduledTimeCustomized && defaultTime !== time) {
      actions.push({
        label: `Reset to ${formatScheduledTime12h(defaultTime)}`,
        Icon: RotateCcw,
        run: () => void onUpdateTime?.(null),
      });
    }
  }
  if (showsDone) {
    actions.push({ label: 'Mark Not Complete', Icon: Undo2, run: () => onSetDone?.(false) });
  } else if (canCheckOff && !showsMarkComplete) {
    actions.push({ label: 'Mark Complete', Icon: FlagTriangleRight, run: () => onSetDone?.(true) });
  }
  if (onSkip) {
    // A race day's warmup and cooldown are recorded apart from the race, so each can be skipped.
    const parts = skippableParts(workout).filter((part) => (part === 'strength') === isAddedStrength);
    for (const part of parts) {
      const name =
        part === 'warmup' ? 'Warm-up' : part === 'cooldown' ? 'Cooldown' : isStrength ? 'Strength' : parts.length > 1 ? 'Race' : 'Workout';
      if (isPartSkipped(workout, part)) {
        // First, so it's the button that shows.
        actions.unshift({ label: `Undo Skip ${name}`, Icon: Undo2, run: () => onSkip(part, false) });
      } else if (canSkipPart(workout, part)) {
        actions.push({ label: `Skip ${name}`, Icon: SkipForward, run: () => onSkip(part, true) });
      }
    }
  }

  const { tint } = WORKOUT_STYLES[isStrength ? 'strength' : workout.workoutType] ?? WORKOUT_STYLES.easy;
  const [first, ...others] = actions;

  return (
    <div className="space-y-4">
      {hasMain && (
        <div className="flex items-center gap-2">
          {showsDone ? (
            <p className="flex min-h-12 flex-1 items-center gap-2 text-base font-bold text-emerald-700 sm:flex-none sm:pr-2 dark:text-emerald-400">
              <CircleCheck aria-hidden="true" className="h-5 w-5 stroke-[2.5]" />
              Completed
            </p>
          ) : (
            <button
              type="button"
              onClick={() => onSetDone?.(true)}
              className={`slop-btn inline-flex flex-1 items-center justify-center gap-2 bg-cyan-700 font-bold text-white hover:bg-cyan-800 sm:flex-none sm:px-6 ${MAIN_SIZE}`}
            >
              <Check aria-hidden="true" className="h-5 w-5 stroke-[2.8]" />
              Mark Complete
            </button>
          )}
          {actions.length > 0 && (
            <ActionMenu
              actions={actions}
              label={isStrength ? 'Strength options' : 'Workout options'}
              className={`min-w-12 ${MAIN_SIZE} ${showsDone ? WORKOUT_STYLES.rest.tint : tint}`}
            />
          )}
        </div>
      )}

      {isSkipped && (
        <p className="flex items-center gap-2 text-base font-bold text-stone-500 dark:text-stone-400">
          <SkipForward aria-hidden="true" className="h-5 w-5 stroke-[2.5]" />
          Skipped
        </p>
      )}

      {children}

      {!hasMain && first && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={first.run}
            className={`slop-btn inline-flex items-center gap-2 font-bold ${SMALL_SIZE} ${tint}`}
          >
            <first.Icon aria-hidden="true" className="h-4 w-4 stroke-[2.4]" />
            {first.label}
          </button>
          {others.length > 0 && (
            <ActionMenu
              actions={others}
              label={isStrength ? 'More strength options' : 'More workout options'}
              className={`${SMALL_SIZE} ${tint}`}
            />
          )}
        </div>
      )}

      {onUpdateTime && time && isChangingTime && (
        <TimeDialog time={time} onSave={onUpdateTime} onClose={() => setIsChangingTime(false)} />
      )}
    </div>
  );
}

function ActionMenu({ actions, label, className }: { actions: Action[]; label: string; className: string }) {
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const handleToggle = (e: Event) => {
      const isOpen = (e as ToggleEvent).newState === 'open';
      setOpen(isOpen);
      if (!isOpen) return;
      const trigger = triggerRef.current;
      if (trigger && !supportsAnchorPositionArea()) {
        const rect = trigger.getBoundingClientRect();
        const fitsBelow = window.innerHeight - rect.bottom >= menu.offsetHeight + 14;
        menu.style.inset = 'auto';
        menu.style.top = `${fitsBelow ? rect.bottom + 6 : Math.max(8, rect.top - menu.offsetHeight - 6)}px`;
        menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8))}px`;
      }
      menu.querySelector('button')?.focus({ preventScroll: true });
    };
    menu.addEventListener('toggle', handleToggle);
    return () => menu.removeEventListener('toggle', handleToggle);
  }, []);

  // Without anchor positioning the menu can't follow its button, so it closes instead.
  useEffect(() => {
    if (!open || supportsAnchorPositionArea()) return;
    const close = () => menuRef.current?.hidePopover();
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') {
      menuRef.current?.hidePopover();
      return;
    }
    const items = [...e.currentTarget.querySelectorAll('button')];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = {
      ArrowDown: (index + 1) % items.length,
      ArrowUp: (index - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    items[next].focus();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        popoverTarget={menuId}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        className={`slop-btn inline-flex shrink-0 items-center justify-center ${className}`}
      >
        <Ellipsis aria-hidden="true" className="h-5 w-5 stroke-[2.5]" />
      </button>
      <div
        ref={menuRef}
        id={menuId}
        popover="auto"
        role="menu"
        aria-label={label}
        onKeyDown={handleKeyDown}
        className="slop-popover min-w-52 rounded-2xl border border-black/[0.1] bg-slop-surface p-1.5 shadow-xl dark:border-white/[0.12]"
      >
        {actions.map(({ label: actionLabel, Icon, run }) => (
          <button
            key={actionLabel}
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              menuRef.current?.hidePopover();
              run();
            }}
            className="flex min-h-10 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-semibold text-slop-ink transition-colors hover:bg-slop-panel focus-visible:bg-slop-panel pointer-coarse:min-h-11"
          >
            <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-stone-500 dark:text-stone-400" />
            {actionLabel}
          </button>
        ))}
      </div>
    </>
  );
}

function TimeDialog({
  time,
  onSave,
  onClose,
}: {
  time: string;
  onSave: (time: string) => Promise<void>;
  onClose: () => void;
}) {
  const formId = useId();
  const [draft, setDraft] = useState(time);
  const [saving, setSaving] = useState(false);
  const next = normalizeScheduledTime(draft);

  const save = async () => {
    if (!next || saving) return;
    if (next !== time) {
      setSaving(true);
      try {
        await onSave(next);
      } finally {
        setSaving(false);
      }
    }
    onClose();
  };

  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title="Change Time"
      maxWidthClass="max-w-xs"
      actions={
        <>
          <button
            type="button"
            onClick={onClose}
            className="slop-btn min-h-10 rounded-xl border border-black/[0.09] bg-slop-ground px-4 text-sm font-bold text-stone-700 hover:bg-slop-panel dark:border-white/[0.12] dark:text-stone-300 pointer-coarse:min-h-11"
          >
            Cancel
          </button>
          <button
            type="submit"
            form={formId}
            disabled={!next || saving}
            className="slop-btn min-h-10 rounded-xl bg-slop-accent px-5 text-sm font-bold text-white disabled:opacity-50 pointer-coarse:min-h-11"
          >
            {saving ? 'Saving...' : 'Save'}
          </button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          type="time"
          aria-label="Workout time"
          autoFocus
          required
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="slop-input font-mono-num mt-2 min-h-14 w-full rounded-xl px-4 text-2xl font-bold"
        />
      </form>
    </ConfirmDialog>
  );
}
