import { type ReactNode, useState } from 'react';

/** Opens a `NoteEditor`. */
export function AddNoteButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="slop-btn -ml-2 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-slop-accent transition hover:bg-slop-soft-tint pointer-coarse:min-h-11"
    >
      {children}
    </button>
  );
}

/** An inline form for writing a note, or for editing `initialText`. */
export function NoteEditor({
  label,
  placeholder,
  initialText = '',
  allowEmpty = false,
  onSave,
  onClose,
}: {
  label: string;
  placeholder: string;
  initialText?: string;
  /** Saving an empty note clears it. */
  allowEmpty?: boolean;
  /** Rejects when the note wasn't saved, which keeps the form open with the text in it. */
  onSave: (text: string) => Promise<void>;
  onClose: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = text.trim();
  const canSave = !saving && (trimmed !== '' || allowEmpty);

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  };

  return (
    <form
      className="max-w-3xl"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <textarea
        autoFocus
        aria-label={label}
        value={text}
        disabled={saving}
        placeholder={placeholder}
        // Focusing a filled textarea puts the cursor before the text.
        onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void save();
          } else if (e.key === 'Escape' && text === initialText) {
            onClose();
          }
        }}
        className="slop-input max-h-60 min-h-20 w-full rounded-xl px-3 py-2 text-base [field-sizing:content] disabled:opacity-60 sm:text-sm"
      />
      {error && (
        <p role="alert" className="mt-1 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </p>
      )}
      <div className="mt-2 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          className="slop-btn inline-flex min-h-9 items-center rounded-xl px-3 py-1.5 text-xs font-bold text-stone-600 hover:bg-slop-panel disabled:opacity-45 pointer-coarse:min-h-11 dark:text-stone-300"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!canSave}
          className="slop-btn bg-slop-accent inline-flex min-h-9 items-center rounded-xl px-3.5 py-1.5 text-xs font-bold text-white disabled:opacity-45 pointer-coarse:min-h-11"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}
