import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export const LABEL_CLASS = 'block text-xs font-bold text-stone-700 dark:text-stone-300';
export const INPUT_CLASS = 'slop-input block w-full rounded-xl px-3 py-2 text-base sm:text-sm';
export const PRIMARY_BUTTON_CLASS =
  'slop-btn bg-slop-accent inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-bold text-white disabled:opacity-60 pointer-coarse:min-h-11';
export const SECONDARY_BUTTON_CLASS =
  'slop-btn inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-black/[0.1] bg-slop-ground px-4 py-2 text-sm font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12] pointer-coarse:min-h-11';
export const QUIET_BUTTON_CLASS =
  'inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-bold text-stone-600 transition-colors hover:bg-slop-panel hover:text-slop-ink disabled:opacity-50 dark:text-stone-300 pointer-coarse:min-h-11';

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** One of several choices, such as a kind of workout. */
export function ChoiceChip({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={`rounded-lg px-2.5 py-1.5 text-xs font-bold transition pointer-coarse:min-h-11 ${
        selected
          ? 'bg-slop-accent text-white'
          : 'border border-black/[0.08] bg-slop-panel text-stone-700 hover:bg-black/[0.05] dark:border-white/[0.09] dark:text-stone-300 dark:hover:bg-white/[0.08]'
      }`}
    >
      {children}
    </button>
  );
}

/** Asks before a workout takes the place of another, or puts it beside that one. */
export function ReplaceConfirmation({
  question,
  busy,
  canAddSecondRun,
  onCancel,
  onConfirm,
}: {
  question: string;
  busy: boolean;
  canAddSecondRun: boolean;
  onCancel: () => void;
  onConfirm: (asSecondRun: boolean) => void;
}) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold text-slop-ink">
      <span>{question}</span>
      <span className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={onCancel} className={SECONDARY_BUTTON_CLASS}>
          Cancel
        </button>
        {canAddSecondRun && (
          <button type="button" disabled={busy} onClick={() => onConfirm(true)} className={SECONDARY_BUTTON_CLASS}>
            Add as second run
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => onConfirm(false)} className={PRIMARY_BUTTON_CLASS}>
          Replace
        </button>
      </span>
    </div>
  );
}

/** A dialog that is open for as long as it's rendered. `onClose` may refuse, to ask about changes. */
export function WorkoutDialog({
  title,
  wide = false,
  error,
  onClose,
  children,
  footer,
}: {
  title: string;
  /** For a long form, which then takes fewer lines on a tablet or desktop. */
  wide?: boolean;
  error?: string | null;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pressedBackdropRef = useRef(false);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(e) => {
        if (e.target !== dialogRef.current) return;
        e.preventDefault();
        onClose();
      }}
      // A drag that starts on the form (selecting text) and ends outside must not close it.
      onPointerDown={(e) => {
        pressedBackdropRef.current = e.target === dialogRef.current;
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current && pressedBackdropRef.current) onClose();
      }}
      className={`slop-confirm-dialog ${wide ? 'slop-workout-dialog' : 'slop-shoe-dialog'} rounded-2xl border border-black/[0.08] bg-slop-surface p-0 text-slop-ink shadow-2xl dark:border-white/[0.1]`}
    >
      <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <div className="flex items-center justify-between gap-3 px-5 pt-5 sm:px-6 sm:pt-6">
          <h1 id={titleId} className="font-display min-w-0 break-words text-lg font-bold text-slop-ink">
            {title}
          </h1>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-stone-500 transition hover:bg-slop-panel hover:text-slop-ink dark:text-stone-400 pointer-coarse:h-11 pointer-coarse:w-11"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">{children}</div>
        {(footer || error) && (
          <div className="space-y-3 border-t border-black/[0.07] px-5 py-4 dark:border-white/[0.08] sm:px-6">
            {error && (
              <p
                role="alert"
                className="rounded-xl border border-rose-200 border-l-3 border-l-rose-500 bg-rose-50/75 px-3.5 py-2.5 text-xs font-semibold text-rose-900 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/50 dark:text-rose-200"
              >
                {error}
              </p>
            )}
            {footer}
          </div>
        )}
      </div>
    </dialog>
  );
}
