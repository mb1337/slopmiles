import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Flag,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  AssessmentRecord,
  AssessmentTriggerType,
} from '../../shared/types';
import { copyTextToClipboard } from '../lib/browser';
import {
  formatDateTime,
  formatDistance,
  formatMinutes,
  formatShortDate,
} from '../lib/format';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { MarkdownContent } from './MarkdownContent';
import { MascotImage } from './MascotImage';

interface AssessmentsViewProps {
  assessments: AssessmentRecord[];
  hasReports: boolean;
  settings: AppSettings;
  selectedAssessmentId: string | null;
  isGeneratingAssessment: boolean;
  isGeneratingReview: boolean;
  onSelectAssessmentId: (id: string | null) => void;
  onGenerateAssessment: (opts: { lookbackDays: number; reason?: string }) => Promise<void>;
  onRunInitialAssessmentAndPlan: () => void;
  onDeleteAssessment: (id: string) => void;
}

const TRIGGER_META: Record<
  AssessmentTriggerType,
  { label: string; shortLabel: string; badgeClass: string }
> = {
  initial: {
    label: 'Initial Assessment',
    shortLabel: 'Initial',
    badgeClass: 'bg-slop-soft-tint text-slop-accent',
  },
  post_race: {
    label: 'Post-Race Assessment',
    shortLabel: 'Post-Race',
    badgeClass: 'bg-fuchsia-100 text-fuchsia-900 dark:bg-fuchsia-500/20 dark:text-fuchsia-300',
  },
  end_of_cycle: {
    label: 'End-of-Cycle Assessment',
    shortLabel: 'Cycle',
    badgeClass: 'bg-sky-100 text-sky-900 dark:bg-sky-500/20 dark:text-sky-300',
  },
  coach: {
    label: 'Coach Assessment',
    shortLabel: 'Coach',
    badgeClass: 'bg-violet-100 text-violet-900 dark:bg-violet-500/20 dark:text-violet-300',
  },
  manual: {
    label: 'Ad-Hoc Assessment',
    shortLabel: 'Ad-Hoc',
    badgeClass: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300',
  },
};

const LOOKBACK_PRESETS = [
  { days: 28, label: '4 weeks (28d)' },
  { days: 42, label: '6 weeks (42d)' },
  { days: 56, label: '8 weeks (56d)' },
  { days: 84, label: '12 weeks (84d)' },
  { days: 112, label: '16 weeks (112d)' },
  { days: 168, label: '24 weeks (168d)' },
];

export function AssessmentsView({
  assessments,
  hasReports,
  settings,
  selectedAssessmentId,
  isGeneratingAssessment,
  isGeneratingReview,
  onSelectAssessmentId,
  onGenerateAssessment,
  onRunInitialAssessmentAndPlan,
  onDeleteAssessment,
}: AssessmentsViewProps) {
  const defaultLookbackDays = settings.schedule.assessmentLookbackDays ?? 84;
  const [composerOpen, setComposerOpen] = useState(false);
  const [lookbackDays, setLookbackDays] = useState<number>(defaultLookbackDays);
  const [reason, setReason] = useState('');
  const [copiedMarkdown, setCopiedMarkdown] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const units = settings.athlete.units;
  const resolvedMode = useResolvedThemeMode();
  const theme = getThemePalette(settings.themeColor, resolvedMode);
  const isBusy = isGeneratingAssessment || isGeneratingReview;

  useEffect(() => {
    setLookbackDays(defaultLookbackDays);
  }, [defaultLookbackDays]);

  const sourceAssessments = useMemo(
    () => assessments.filter((a) => a.dataSource === settings.dataSource),
    [assessments, settings.dataSource]
  );

  useEffect(() => {
    if (sourceAssessments.length === 0) {
      if (selectedAssessmentId !== null) onSelectAssessmentId(null);
      return;
    }
    if (!selectedAssessmentId || !sourceAssessments.some((a) => a.id === selectedAssessmentId)) {
      onSelectAssessmentId(sourceAssessments[0].id);
    }
  }, [sourceAssessments, selectedAssessmentId, onSelectAssessmentId]);

  const currentIndex = useMemo(() => {
    if (sourceAssessments.length === 0) return -1;
    const idx = selectedAssessmentId
      ? sourceAssessments.findIndex((a) => a.id === selectedAssessmentId)
      : 0;
    return idx >= 0 ? idx : 0;
  }, [sourceAssessments, selectedAssessmentId]);

  const selectedAssessment = currentIndex >= 0 ? sourceAssessments[currentIndex] : null;
  const hasOlder = currentIndex >= 0 && currentIndex < sourceAssessments.length - 1;
  const hasNewer = currentIndex > 0;

  useEffect(() => {
    setCopiedMarkdown('idle');
    setConfirmingDeleteId(null);
  }, [selectedAssessment?.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const duplicateRangeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of sourceAssessments) {
      const key = `${a.windowStartDate}:${a.windowEndDate}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [sourceAssessments]);

  const stepOlder = () => {
    if (!hasOlder) return;
    onSelectAssessmentId(sourceAssessments[currentIndex + 1].id);
  };

  const stepNewer = () => {
    if (!hasNewer) return;
    onSelectAssessmentId(sourceAssessments[currentIndex - 1].id);
  };

  const handleCopyMarkdown = async () => {
    if (!selectedAssessment?.markdown) return;
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    const ok = await copyTextToClipboard(selectedAssessment.markdown);
    setCopiedMarkdown(ok ? 'copied' : 'failed');
    copyTimerRef.current = setTimeout(() => setCopiedMarkdown('idle'), 2000);
  };

  const handleSubmitNewAssessment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isBusy) return;
    await onGenerateAssessment({
      lookbackDays,
      reason: reason.trim() || undefined,
    });
    setReason('');
    setComposerOpen(false);
  };

  const triggerMeta = selectedAssessment
    ? (TRIGGER_META[selectedAssessment.triggerType] ?? TRIGGER_META.manual)
    : TRIGGER_META.manual;
  const selectedWeeks = selectedAssessment
    ? Math.max(1, Math.round(selectedAssessment.lookbackDays / 7))
    : 12;

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Page Header + Old-Reviews-Style Date / Arrow Navigator */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slop-ink sm:text-3xl">
            Assessments
          </h1>
          {selectedAssessment && (
            <p className="mt-0.5 text-xs font-medium text-stone-500 dark:text-stone-400">
              {currentIndex === 0
                ? 'Latest assessment'
                : `Assessment ${sourceAssessments.length - currentIndex} of ${sourceAssessments.length}`}{' '}
              · {formatDateTime(selectedAssessment.createdAt)}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedAssessment && (
            <div className="slop-surface inline-flex items-center gap-1 rounded-2xl p-1">
              <button
                type="button"
                onClick={stepOlder}
                disabled={!hasOlder}
                aria-label="Older assessment"
                title="Older assessment"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-stone-600 transition hover:bg-slop-canvas hover:text-slop-ink disabled:opacity-35 dark:text-stone-400"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>

              <select
                aria-label="Select assessment by date"
                value={selectedAssessment.id}
                onChange={(e) => onSelectAssessmentId(e.target.value)}
                className="!min-h-8 max-w-[230px] truncate rounded-xl bg-slop-canvas/75 py-1 pl-3 pr-8 text-xs font-bold text-slop-ink transition hover:bg-slop-canvas sm:max-w-[300px]"
              >
                {sourceAssessments.map((item, idx) => {
                  const rangeKey = `${item.windowStartDate}:${item.windowEndDate}`;
                  const rangeLabel = `${formatShortDate(item.windowStartDate)} – ${formatShortDate(item.windowEndDate)}`;
                  const kind = TRIGGER_META[item.triggerType]?.shortLabel ?? 'Assessment';
                  const hasDup = (duplicateRangeCounts.get(rangeKey) ?? 0) > 1;
                  const suffix = hasDup
                    ? ` · ${kind} (${formatDateTime(item.createdAt)})`
                    : idx === 0
                      ? ` · ${kind} · Latest`
                      : ` · ${kind}`;
                  return (
                    <option key={item.id} value={item.id}>
                      {rangeLabel}
                      {suffix}
                    </option>
                  );
                })}
              </select>

              <button
                type="button"
                onClick={stepNewer}
                disabled={!hasNewer}
                aria-label="Newer assessment"
                title="Newer assessment"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-stone-600 transition hover:bg-slop-canvas hover:text-slop-ink disabled:opacity-35 dark:text-stone-400"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setComposerOpen((prev) => !prev)}
            disabled={isBusy}
            className="slop-btn bg-slop-accent inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-2xl px-4 py-2 text-xs font-bold text-white shadow-xs disabled:opacity-60"
          >
            {composerOpen ? (
              <>
                <X className="h-3.5 w-3.5" />
                <span>Cancel</span>
              </>
            ) : isGeneratingAssessment ? (
              <>
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                <span>Generating...</span>
              </>
            ) : (
              <>
                <Plus className="h-3.5 w-3.5 stroke-[2.6]" />
                <span>New Assessment</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Ad-Hoc Assessment Composer */}
      {composerOpen && (
        <form
          onSubmit={(e) => void handleSubmitNewAssessment(e)}
          className="slop-surface slop-msg-in rounded-3xl p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-slop-ink">
                Run Multi-Week Assessment
              </h2>
              <p className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">
                Deep-dive review of volume trends, aerobic efficiency, durability, and next-cycle focus.
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-12">
            <div className="sm:col-span-4">
              <label
                htmlFor="assessment-lookback"
                className="block text-xs font-bold text-stone-600 dark:text-stone-400"
              >
                Lookback Window
              </label>
              <select
                id="assessment-lookback"
                value={lookbackDays}
                onChange={(e) => setLookbackDays(Number(e.target.value))}
                className="slop-input appearance-none mt-1.5 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-slop-ink"
              >
                {LOOKBACK_PRESETS.map((preset) => (
                  <option key={preset.days} value={preset.days}>
                    {preset.label}
                  </option>
                ))}
                {!LOOKBACK_PRESETS.some((p) => p.days === lookbackDays) && (
                  <option value={lookbackDays}>
                    {Math.round(lookbackDays / 7)} weeks ({lookbackDays}d)
                  </option>
                )}
              </select>
            </div>

            <div className="sm:col-span-8">
              <label
                htmlFor="assessment-focus"
                className="block text-xs font-bold text-stone-600 dark:text-stone-400"
              >
                Focus or Question (optional)
              </label>
              <input
                id="assessment-focus"
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Evaluate marathon build, HR drift on long runs, and readiness for spring 10K"
                className="slop-input mt-1.5 w-full rounded-2xl px-3.5 py-2 text-sm text-slop-ink"
              />
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setComposerOpen(false)}
              className="slop-btn rounded-2xl bg-slop-canvas px-4 py-2 text-xs font-bold text-stone-600 hover:text-slop-ink dark:text-stone-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isBusy}
              className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-2xl px-4 py-2 text-xs font-bold text-white shadow-xs disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isGeneratingAssessment ? 'animate-spin' : ''}`} />
              {isGeneratingAssessment ? 'Generating...' : 'Run Assessment'}
            </button>
          </div>
        </form>
      )}

      {/* Selected Assessment Markdown Document */}
      {!selectedAssessment ? (
        <div className="slop-surface mx-auto max-w-xl rounded-3xl p-8 text-center sm:p-12">
          <div
            className="mx-auto mb-5 h-20 w-20 overflow-hidden rounded-3xl shadow-sm sm:h-24 sm:w-24"
            style={{ backgroundColor: theme.highlight }}
          >
            <MascotImage
              src={theme.mascotSrc}
              avifSrc={theme.mascotAvifSrc}
              alt=""
              ariaHidden={true}
            />
          </div>
          <h2 className="font-display text-xl font-bold text-slop-ink sm:text-2xl">
            No assessments yet
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-stone-500 dark:text-stone-400">
            Assessments are multi-week deep dives (typically 12 weeks) — created on your initial
            setup, ad-hoc by you or Coach, or automatically after a major race or training cycle.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            {!hasReports ? (
              <button
                type="button"
                onClick={onRunInitialAssessmentAndPlan}
                disabled={isBusy}
                className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm font-bold text-white shadow-sm disabled:opacity-60"
              >
                <RefreshCw className={`h-4 w-4 ${isGeneratingReview ? 'animate-spin' : ''}`} />
                {isGeneratingReview ? 'Generating...' : 'Run Initial Assessment & First Plan'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setComposerOpen(true)}
                disabled={isBusy}
                className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm font-bold text-white shadow-sm disabled:opacity-60"
              >
                {isGeneratingAssessment ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    Generating...
                  </>
                ) : (
                  <>
                    <Plus className="h-4 w-4 stroke-[2.5]" />
                    Run First Assessment
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      ) : (
        <section
          key={selectedAssessment.id}
          className="slop-surface slop-msg-in rounded-3xl p-5 sm:p-7"
        >
          {/* Compact Metadata Header */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider ${triggerMeta.badgeClass}`}
                >
                  {triggerMeta.label}
                </span>
                <span className="font-mono-num text-xs font-semibold text-stone-500 dark:text-stone-400">
                  {formatShortDate(selectedAssessment.windowStartDate)} –{' '}
                  {formatShortDate(selectedAssessment.windowEndDate)} ({selectedWeeks}w)
                </span>
                {selectedAssessment.raceName && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-fuchsia-100 px-2.5 py-0.5 text-[10px] font-bold text-fuchsia-900 dark:bg-fuchsia-500/20 dark:text-fuchsia-300">
                    <Flag className="h-2.5 w-2.5" />
                    {selectedAssessment.raceName}
                  </span>
                )}
                <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[10px] font-bold text-stone-600 dark:bg-white/[0.08] dark:text-stone-300">
                  <Sparkles className="h-2.5 w-2.5 shrink-0 text-slop-accent" />
                  <span className="truncate">
                    {selectedAssessment.generatorMode !== 'demo_fallback'
                      ? selectedAssessment.modelUsed
                      : 'Preview'}
                  </span>
                </span>
              </div>

              <p className="font-mono-num mt-1.5 text-[0.6875rem] font-medium text-stone-600 dark:text-stone-400">
                {selectedAssessment.runsCount}{' '}
                {selectedAssessment.runsCount === 1 ? 'run' : 'runs'} ·{' '}
                {formatMinutes(Math.round(selectedAssessment.totalMovingSeconds / 60))} ·{' '}
                {formatDistance(selectedAssessment.totalDistanceKm, units)}
                {selectedAssessment.avgHeartrate
                  ? ` · ${Math.round(selectedAssessment.avgHeartrate)} bpm avg`
                  : ''}
              </p>

              {selectedAssessment.triggerReason && (
                <p className="mt-1 text-xs italic text-stone-500 dark:text-stone-400">
                  {selectedAssessment.triggerReason}
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {confirmingDeleteId === selectedAssessment.id ? (
                <div className="flex items-center gap-1.5 rounded-2xl bg-rose-50 px-3 py-1.5 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:ring-rose-500/30">
                  <span className="text-[11px] font-semibold text-rose-900 dark:text-rose-200">
                    Delete?
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmingDeleteId(null)}
                    className="rounded-lg bg-slop-surface px-2.5 py-1 text-[11px] font-bold text-stone-600 shadow-2xs hover:text-slop-ink dark:text-stone-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmingDeleteId(null);
                      onDeleteAssessment(selectedAssessment.id);
                    }}
                    className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-2xs hover:bg-rose-700"
                  >
                    Delete
                  </button>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void handleCopyMarkdown()}
                    aria-label="Copy assessment as Markdown"
                    title="Copy assessment as Markdown"
                    className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-slop-canvas px-3 py-2 text-[0.6875rem] font-bold text-stone-700 hover:text-slop-ink dark:text-stone-300"
                  >
                    {copiedMarkdown === 'copied' ? (
                      <>
                        <Check aria-hidden="true" className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>Copied</span>
                      </>
                    ) : copiedMarkdown === 'failed' ? (
                      <span>Copy failed</span>
                    ) : (
                      <>
                        <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                  <span role="status" aria-live="polite" className="sr-only">
                    {copiedMarkdown === 'copied'
                      ? 'Assessment copied to clipboard'
                      : copiedMarkdown === 'failed'
                        ? 'Copy failed'
                        : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmingDeleteId(selectedAssessment.id)}
                    aria-label="Delete assessment"
                    title="Delete assessment"
                    className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-slop-canvas px-3 py-2 text-[0.6875rem] font-bold text-stone-600 hover:bg-rose-50 hover:text-rose-700 dark:text-stone-300 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>Delete</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Pure Markdown Assessment Body */}
          <div className="mt-4 border-t border-black/[0.06] pt-5 dark:border-white/[0.08]">
            <MarkdownContent
              content={selectedAssessment.markdown}
              variant="article"
              className="text-sm text-stone-700 dark:text-stone-300"
            />
          </div>
        </section>
      )}
    </div>
  );
}
