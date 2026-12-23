import { ChevronRight } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { CoachMemoriesResponse, CoachMemory, CoachMemoryCategory } from '../../shared/types';
import { api, AuthRequiredError } from '../lib/api';
import { getScrollBehavior } from '../lib/browser';
import { MEMORY_CATEGORY_META, MEMORY_CATEGORY_ORDER } from '../lib/coachMemories';
import { formatShortDate } from '../lib/format';

function CategoryChips({
  value,
  onChange,
  label,
}: {
  value: CoachMemoryCategory;
  onChange: (next: CoachMemoryCategory) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1">
      {MEMORY_CATEGORY_ORDER.map((cat) => {
        const meta = MEMORY_CATEGORY_META[cat];
        const active = value === cat;
        return (
          <button
            key={cat}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(cat)}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[0.6875rem] font-bold transition ${
              active
                ? 'bg-slop-ground text-slop-ink ring-1 ring-black/15 dark:ring-white/20'
                : 'text-stone-500 hover:bg-black/[0.04] dark:text-stone-400 dark:hover:bg-white/[0.06]'
            }`}
          >
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: meta.spine }} />
            {meta.label}
          </button>
        );
      })}
    </div>
  );
}

/** Notes the coach keeps about you (iOS CoachMemoriesSection): add, edit and forget them. */
export function CoachMemoriesSection({
  className = '',
  focusSignal = 0,
  onFocused,
}: {
  className?: string;
  /** Non-zero when a note in Chat opened Settings: scroll the section into view. */
  focusSignal?: number;
  onFocused?: () => void;
}) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const newInputId = useId();
  const editInputId = useId();
  const retiredListId = useId();
  const [memories, setMemories] = useState<CoachMemory[]>([]);
  const [retired, setRetired] = useState<CoachMemory[]>([]);
  const [showRetired, setShowRetired] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newText, setNewText] = useState('');
  const [newCategory, setNewCategory] = useState<CoachMemoryCategory>('general');
  const [savingNew, setSavingNew] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editCategory, setEditCategory] = useState<CoachMemoryCategory>('general');
  const [savingEdit, setSavingEdit] = useState(false);

  const applyLists = (res: CoachMemoriesResponse) => {
    setMemories(res.memories);
    setRetired(res.retired);
  };

  useEffect(() => {
    let cancelled = false;
    api
      .listCoachMemories()
      .then((res) => {
        if (!cancelled) applyLists(res);
      })
      .catch((err: unknown) => {
        if (cancelled || err instanceof AuthRequiredError) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Waits for the list, since the section is too short to reach the top of the page without it.
  useEffect(() => {
    if (!focusSignal || !loaded) return;
    const frame = window.requestAnimationFrame(() => {
      sectionRef.current?.scrollIntoView({ behavior: getScrollBehavior(), block: 'start' });
      onFocused?.();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusSignal, loaded, onFocused]);

  const attempt = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const content = newText.trim();
    if (!content || savingNew) return;
    setSavingNew(true);
    await attempt(async () => {
      const res = await api.createCoachMemory({ content, category: newCategory });
      applyLists(res);
      setNewText('');
    });
    setSavingNew(false);
  };

  const startEdit = (memory: CoachMemory) => {
    setEditingId(memory.id);
    setEditText(memory.content);
    setEditCategory(memory.category);
  };

  const handleSaveEdit = async (e: React.FormEvent, id: string) => {
    e.preventDefault();
    const content = editText.trim();
    if (!content || savingEdit) return;
    setSavingEdit(true);
    await attempt(async () => {
      const res = await api.updateCoachMemory(id, { content, category: editCategory });
      applyLists(res);
      setEditingId(null);
    });
    setSavingEdit(false);
  };

  const handleForget = (memory: CoachMemory) =>
    attempt(async () => {
      const res = await api.deleteCoachMemory(memory.id);
      applyLists(res);
      if (editingId === memory.id) setEditingId(null);
    });

  const handleRestore = (memory: CoachMemory) =>
    attempt(async () => applyLists(await api.restoreCoachMemory(memory.id)));

  return (
    <section ref={sectionRef} className={className}>
      <h2 className="font-display text-lg font-bold text-slop-ink">Coach Memories</h2>
      <p className="mt-1 text-xs text-stone-600 dark:text-stone-400">
        Injuries, preferences and goals your coach remembers. It cleans up ones that no longer matter.
      </p>

      <form onSubmit={(e) => void handleAdd(e)} className="mt-4 space-y-2">
        <div className="flex items-start gap-2">
          <label htmlFor={newInputId} className="sr-only">
            Add a memory for your coach
          </label>
          <input
            id={newInputId}
            name="newMemory"
            type="text"
            value={newText}
            onChange={(e) => setNewText(e.target.value)}
            placeholder="Left knee gets sore after back-to-back hard days"
            className="slop-input min-w-0 flex-1 rounded-xl px-3 py-2 text-base font-medium sm:text-sm"
          />
          <button
            type="submit"
            disabled={savingNew || !newText.trim()}
            className="slop-btn bg-slop-accent min-h-10 shrink-0 rounded-xl px-4 text-xs font-bold text-white disabled:opacity-45"
          >
            Add
          </button>
        </div>
        <CategoryChips value={newCategory} onChange={setNewCategory} label="New memory category" />
      </form>

      {error && (
        <p role="alert" className="mt-3 text-xs font-semibold text-rose-700 dark:text-rose-400">
          {error}
        </p>
      )}

      {!loaded ? (
        <p className="mt-4 text-xs text-stone-500 dark:text-stone-400">Loading memories…</p>
      ) : memories.length === 0 ? (
        <p className="mt-4 text-xs text-stone-500 dark:text-stone-400">
          No memories yet. Add one, or mention injuries, preferences or goals in Chat and your coach
          will remember them.
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-black/[0.06] rounded-xl border border-black/[0.08] dark:divide-white/[0.07] dark:border-white/[0.09]">
          {memories.map((memory) => {
            const meta = MEMORY_CATEGORY_META[memory.category] ?? MEMORY_CATEGORY_META.general;
            const isEditing = editingId === memory.id;
            return (
              <li key={memory.id} className="relative px-4 py-3">
                <div
                  aria-hidden="true"
                  className="absolute bottom-3 left-0 top-3 w-0.5 rounded-full"
                  style={{ backgroundColor: meta.spine }}
                />
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className={`rounded px-1.5 py-0.5 text-[0.6875rem] font-bold ${meta.badgeClass}`}>
                      {meta.label}
                    </span>
                    <span className="font-mono-num text-[0.6875rem] text-stone-500 dark:text-stone-400">
                      {formatShortDate(memory.updatedAt)}
                    </span>
                  </div>
                  {!isEditing && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => startEdit(memory)}
                        aria-label={`Edit memory: ${memory.content.slice(0, 40)}`}
                        className="rounded px-1.5 py-0.5 text-xs font-semibold text-stone-600 transition hover:bg-black/[0.05] hover:text-slop-ink dark:text-stone-400 dark:hover:bg-white/[0.08]"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleForget(memory)}
                        aria-label={`Forget memory: ${memory.content.slice(0, 40)}`}
                        className="rounded px-1.5 py-0.5 text-xs font-semibold text-stone-600 transition hover:bg-rose-50 hover:text-rose-700 dark:text-stone-400 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                      >
                        Forget
                      </button>
                    </div>
                  )}
                </div>

                {isEditing ? (
                  <form onSubmit={(e) => void handleSaveEdit(e, memory.id)} className="mt-2 space-y-2">
                    <label htmlFor={editInputId} className="sr-only">
                      Edit memory
                    </label>
                    <textarea
                      id={editInputId}
                      name="editMemory"
                      rows={2}
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                      className="slop-input max-h-60 w-full rounded-xl px-3 py-2 text-base [field-sizing:content] sm:text-sm"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CategoryChips value={editCategory} onChange={setEditCategory} label="Memory category" />
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="rounded-lg px-2.5 py-1 text-xs font-semibold text-stone-600 hover:bg-black/[0.05] dark:text-stone-400 dark:hover:bg-white/[0.08]"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingEdit || !editText.trim()}
                          className="bg-slop-accent rounded-lg px-3 py-1 text-xs font-bold text-white disabled:opacity-50"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  </form>
                ) : (
                  <p className="mt-1.5 break-words text-sm leading-relaxed text-slop-ink">
                    {memory.content}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {retired.length > 0 && (
        <div className="mt-4">
          <button
            type="button"
            aria-expanded={showRetired}
            aria-controls={retiredListId}
            onClick={() => setShowRetired((v) => !v)}
            className="slop-btn -ml-1 inline-flex items-center gap-1.5 rounded-lg px-1 py-1 text-sm font-bold text-stone-700 hover:text-slop-ink dark:text-stone-300 pointer-coarse:min-h-10"
          >
            <ChevronRight
              aria-hidden="true"
              className={`h-4 w-4 transition-transform ${showRetired ? 'rotate-90' : ''}`}
            />
            Cleaned up
            <span className="font-mono-num text-xs font-semibold text-stone-500 dark:text-stone-400">
              {retired.length}
            </span>
          </button>
          {showRetired && (
            <ul
              id={retiredListId}
              className="mt-2 divide-y divide-black/[0.06] rounded-xl border border-black/[0.08] dark:divide-white/[0.07] dark:border-white/[0.09]"
            >
              {retired.map((memory) => (
                <li key={memory.id} className="px-4 py-3">
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 break-words text-sm leading-relaxed text-stone-600 dark:text-stone-400">
                      {memory.content}
                    </p>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleRestore(memory)}
                        aria-label={`Restore memory: ${memory.content.slice(0, 40)}`}
                        className="rounded px-1.5 py-0.5 text-xs font-semibold text-stone-600 transition hover:bg-black/[0.05] hover:text-slop-ink dark:text-stone-400 dark:hover:bg-white/[0.08]"
                      >
                        Restore
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleForget(memory)}
                        aria-label={`Delete memory: ${memory.content.slice(0, 40)}`}
                        className="rounded px-1.5 py-0.5 text-xs font-semibold text-stone-600 transition hover:bg-rose-50 hover:text-rose-700 dark:text-stone-400 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                  <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
                    {[memory.retiredAt && formatShortDate(memory.retiredAt), memory.retiredReason]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
