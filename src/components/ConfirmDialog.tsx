import { useEffect, useId, useRef, type ReactNode } from 'react';

interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children?: ReactNode;
  actions: ReactNode;
  maxWidthClass?: string;
}

export function ConfirmDialog({
  open,
  onClose,
  title,
  children,
  actions,
  maxWidthClass = 'max-w-md',
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      className={`slop-confirm-dialog ${maxWidthClass} rounded-2xl border border-black/[0.08] bg-slop-surface p-0 text-slop-ink shadow-2xl dark:border-white/[0.1]`}
    >
      <div className="p-5 sm:p-6">
        <h2 id={titleId} className="font-display text-lg font-bold text-slop-ink">
          {title}
        </h2>
        {children && <div className="mt-2">{children}</div>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">{actions}</div>
      </div>
    </dialog>
  );
}
