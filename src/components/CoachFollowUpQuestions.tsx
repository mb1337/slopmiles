import { useEffect, useId, useState } from 'react';
import { MessageCircleQuestion, Send } from 'lucide-react';
import type { CoachFollowUpQuestion } from '../../shared/types';
import {
  MAX_FOLLOW_UP_ANSWER_LENGTH,
  isFollowUpAnswered,
} from '../../shared/followUpQuestions';
import { formatDateTime } from '../lib/format';

interface CoachFollowUpQuestionsProps {
  reportId: string;
  questions: CoachFollowUpQuestion[];
  isOffline?: boolean;
  isCoachBusy?: boolean;
  onSubmit?: (
    reportId: string,
    answers: Array<{ questionId: string; answer: string }>
  ) => Promise<boolean>;
  className?: string;
}

export function CoachFollowUpQuestions({
  reportId,
  questions,
  isOffline = false,
  isCoachBusy = false,
  onSubmit,
  className = '',
}: CoachFollowUpQuestionsProps) {
  const idPrefix = useId();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    setDrafts({});
  }, [reportId]);

  if (questions.length === 0) return null;

  const pending = questions.filter((q) => !isFollowUpAnswered(q));
  const filledAnswers = pending
    .map((q) => ({ questionId: q.id, answer: (drafts[q.id] ?? '').trim() }))
    .filter((a) => a.answer.length > 0);
  const canAnswer = Boolean(onSubmit) && !isOffline;
  const submitDisabled = !canAnswer || isCoachBusy || isSubmitting || filledAnswers.length === 0;

  const handleSubmit = async () => {
    if (submitDisabled || !onSubmit) return;
    setIsSubmitting(true);
    try {
      const ok = await onSubmit(reportId, filledAnswers);
      if (ok) {
        setDrafts((prev) => {
          const next = { ...prev };
          for (const a of filledAnswers) delete next[a.questionId];
          return next;
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <section
      aria-labelledby={`${idPrefix}-heading`}
      className={`rounded-2xl border border-black/[0.08] bg-slop-panel/60 p-4 dark:border-white/[0.1] sm:p-5 ${className}`}
    >
      <div className="flex items-center gap-2">
        <MessageCircleQuestion aria-hidden="true" className="h-4 w-4 shrink-0 text-slop-accent" />
        <h3 id={`${idPrefix}-heading`} className="text-sm font-bold text-slop-ink">
          {pending.length > 0 ? 'Your coach has a few questions' : 'Follow-up questions'}
        </h3>
      </div>
      {pending.length > 0 && (
        <p className="mt-1 text-[0.6875rem] text-stone-500 dark:text-stone-400">
          Answer any you like. Your coach uses your answers to adjust this week&rsquo;s plan.
        </p>
      )}

      <ol className="mt-4 space-y-4">
        {questions.map((q, idx) => {
          const answered = isFollowUpAnswered(q);
          const inputId = `${idPrefix}-answer-${idx}`;
          return (
            <li key={q.id} className="min-w-0">
              {answered ? (
                <>
                  <p className="text-sm font-semibold text-slop-ink">{q.question}</p>
                  <p className="mt-1.5 whitespace-pre-wrap border-l-2 border-slop-accent/60 pl-3 text-sm text-stone-700 dark:text-stone-300">
                    {q.answer}
                  </p>
                  {q.answeredAt && (
                    <p className="mt-1 pl-3 text-[0.6875rem] text-stone-500 dark:text-stone-400">
                      Answered {formatDateTime(q.answeredAt)}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <label htmlFor={inputId} className="block text-sm font-semibold text-slop-ink">
                    {q.question}
                  </label>
                  <textarea
                    id={inputId}
                    name={`followUpAnswer-${idx}`}
                    rows={2}
                    maxLength={MAX_FOLLOW_UP_ANSWER_LENGTH}
                    value={drafts[q.id] ?? ''}
                    disabled={!canAnswer || isSubmitting}
                    onChange={(e) => setDrafts((prev) => ({ ...prev, [q.id]: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        void handleSubmit();
                      }
                    }}
                    placeholder={canAnswer ? 'Your answer…' : 'Reconnect to answer'}
                    className="slop-input mt-1.5 max-h-60 w-full rounded-xl px-3 py-2 text-base [field-sizing:content] disabled:opacity-60 sm:text-sm"
                  />
                </>
              )}
            </li>
          );
        })}
      </ol>

      {pending.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
          {isCoachBusy && canAnswer && (
            <span className="text-[0.6875rem] text-stone-500 dark:text-stone-400">
              Your coach is busy — you can send once it finishes.
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={submitDisabled}
            className="slop-btn bg-slop-accent inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold text-white disabled:opacity-45"
          >
            <Send aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{isSubmitting ? 'Sending…' : filledAnswers.length > 1 ? 'Send answers' : 'Send answer'}</span>
          </button>
        </div>
      )}
    </section>
  );
}
