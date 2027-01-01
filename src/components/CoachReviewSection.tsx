import { useMemo } from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
import type { AssessmentRecord } from '../../shared/types';
import type { TrainingWeek } from '../../shared/trainingWeeks';
import { formatDateTime, formatShortDate } from '../lib/format';
import { MarkdownContent } from './MarkdownContent';
import { MarkReadWhenSeen } from './MarkReadWhenSeen';
import { CoachFollowUpQuestions } from './CoachFollowUpQuestions';

interface CoachReviewSectionProps {
  selectedWeek: TrainingWeek;
  assessments: AssessmentRecord[];
  isOffline?: boolean;
  isCoachBusy?: boolean;
  onAnswerFollowUps?: (
    reportId: string,
    answers: Array<{ questionId: string; answer: string }>
  ) => Promise<boolean>;
  onOpenAssessment: (assessmentId: string) => void;
  unreadReportIds: string[];
  onReviewRead: (reportId: string) => void;
}

export function CoachReviewSection({
  selectedWeek,
  assessments,
  isOffline = false,
  isCoachBusy = false,
  onAnswerFollowUps,
  onOpenAssessment,
  unreadReportIds,
  onReviewRead,
}: CoachReviewSectionProps) {
  const activeReport = selectedWeek.reviewReport;
  const linkedAssessment = useMemo(() => {
    if (!activeReport?.assessmentId) return null;
    return assessments.find((a) => a.id === activeReport.assessmentId) ?? null;
  }, [activeReport?.assessmentId, assessments]);

  if (!activeReport) return null;

  return (
    <div id="coach-review-section" className="scroll-mt-20">
      <MarkReadWhenSeen
        key={`${selectedWeek.id}:${activeReport.id}`}
        isUnread={unreadReportIds.includes(activeReport.id)}
        onRead={() => onReviewRead(activeReport.id)}
        className="slop-msg-in border-t border-black/[0.08] pt-7 dark:border-white/[0.08]"
      >
        {/* Compact Metadata Header */}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slop-accent">
              Weekly Review
            </span>
            <span className="font-mono-num text-xs font-semibold text-stone-600 dark:text-stone-400">
              {formatShortDate(activeReport.weekStartDate)} –{' '}
              {formatShortDate(activeReport.weekEndDate)}
            </span>
            <span className="inline-flex max-w-full items-center gap-1 text-[11px] font-semibold text-stone-500 dark:text-stone-400">
              <Sparkles className="h-3 w-3 shrink-0 text-slop-accent" />
              <span className="truncate">
                {activeReport.generatorMode !== 'demo_fallback'
                  ? activeReport.modelUsed
                  : 'Preview'}
              </span>
            </span>
            {linkedAssessment && (
              <button
                type="button"
                onClick={() => onOpenAssessment(linkedAssessment.id)}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-slop-accent hover:underline"
              >
                <span>Assessment</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            )}
          </div>
          <p className="mt-1 text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">
            Generated {formatDateTime(activeReport.createdAt)}
            {activeReport.amendedAt
              ? ` · Amended ${formatDateTime(activeReport.amendedAt)}`
              : ''}
          </p>
        </div>

        {/* The review directly on open canvas, beside its questions when wide, as on iPad */}
        <div className="@container mt-5">
          <div className="@4xl:flex @4xl:items-start @4xl:gap-10">
            <MarkdownContent
              content={activeReport.analysis.reviewMarkdown}
              variant="article"
              className="min-w-0 flex-1 text-sm text-stone-700 dark:text-stone-300"
            />
            <CoachFollowUpQuestions
              reportId={activeReport.id}
              questions={activeReport.analysis.followUpQuestions ?? []}
              isOffline={isOffline}
              isCoachBusy={isCoachBusy}
              onSubmit={onAnswerFollowUps}
              className="mt-6 @4xl:mt-0 @4xl:w-[22rem] @4xl:shrink-0"
            />
          </div>
        </div>
      </MarkReadWhenSeen>
    </div>
  );
}
