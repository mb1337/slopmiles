interface InlineDeleteConfirmProps {
  label?: string;
  confirmLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function InlineDeleteConfirm({
  label = 'Delete?',
  confirmLabel = 'Yes, Delete',
  busy = false,
  onConfirm,
  onCancel,
}: InlineDeleteConfirmProps) {
  return (
    <div className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300/80 bg-rose-50/90 px-2.5 py-1 text-xs font-bold text-rose-900 dark:border-rose-500/35 dark:bg-rose-950/50 dark:text-rose-200">
      <span>{label}</span>
      <button
        type="button"
        disabled={busy}
        onClick={onConfirm}
        className="rounded-lg bg-rose-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-rose-700 disabled:opacity-60"
      >
        {confirmLabel}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={onCancel}
        className="rounded-lg px-1.5 py-0.5 text-[11px] font-bold text-rose-800 hover:bg-rose-200/70 dark:text-rose-200 dark:hover:bg-rose-900/60"
      >
        Cancel
      </button>
    </div>
  );
}
