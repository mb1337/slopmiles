import { useState } from 'react';
import {
  ArrowRight,
  Calendar,
  Check,
  Flag,
  Pencil,
  RefreshCw,
  RotateCcw,
  StickyNote,
} from 'lucide-react';
import { workoutPlaceLabel } from '../../shared/courses';
import { computeEffectiveRunValues } from '../../shared/runCorrections';
import type { CoachChatProposal, UnitPreference } from '../../shared/types';
import { isStrengthNameOnly } from '../../shared/workoutOutline';
import { normalizeStrengthAddon } from '../../shared/workoutUtils';
import {
  formatDistanceFromMeters,
  formatDuration,
  formatElevation,
  formatPace,
  formatShortDate,
  WORKOUT_STYLES,
} from '../lib/format';
import { MarkdownContent } from './MarkdownContent';
import { WorkoutOutline } from './workouts/WorkoutOutline';

interface CoachProposalCardProps {
  messageId: string;
  proposal: CoachChatProposal;
  units: UnitPreference;
  isDeciding: boolean;
  onApply: () => void;
  onDiscard: () => void;
  onOpenDashboard: () => void;
  onOpenRaces: () => void;
  onOpenReviews?: () => void;
  onOpenAssessment?: (assessmentId?: string) => void;
}

function hasOtherProposalItems(proposal: CoachChatProposal): boolean {
  return Boolean(
    proposal.workouts?.length ||
      proposal.racesAdded?.length ||
      proposal.racesUpdated?.length ||
      proposal.racesRemoved?.length ||
      proposal.notesRemoved?.length ||
      proposal.runNotesRemoved?.length ||
      proposal.runCorrections?.length ||
      proposal.runCorrectionsRemoved?.length
  );
}

function getProposalApplyLabel(proposal: CoachChatProposal, isDeciding: boolean): string {
  if (isDeciding) {
    return proposal.reviewAmendment ? 'Amending review...' : 'Applying...';
  }
  const hasOthers = hasOtherProposalItems(proposal);
  if (proposal.roadmap && !proposal.reviewAmendment && !hasOthers) {
    return proposal.roadmap.isNew ? 'Create Roadmap' : 'Update Roadmap';
  }
  if (proposal.reviewAmendment && !proposal.roadmap && !hasOthers) {
    return 'Amend Review';
  }
  return 'Apply Changes';
}

export function CoachProposalCard({
  messageId,
  proposal,
  units,
  isDeciding,
  onApply,
  onDiscard,
  onOpenDashboard,
  onOpenRaces,
  onOpenReviews,
  onOpenAssessment,
}: CoachProposalCardProps) {
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const toggleDetail = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div
      className={`mt-3.5 rounded-xl border border-l-3 p-3.5 text-xs ${
        proposal.status === 'pending'
          ? 'border-amber-200/90 border-l-amber-500 bg-amber-50/55 text-amber-950 dark:border-amber-500/25 dark:border-l-amber-400 dark:bg-amber-950/30 dark:text-amber-200'
          : proposal.status === 'applied'
            ? 'border-emerald-200/90 border-l-emerald-500 bg-emerald-50/50 text-emerald-950 dark:border-emerald-500/25 dark:border-l-emerald-400 dark:bg-emerald-950/30 dark:text-emerald-200'
            : 'border-black/[0.08] border-l-stone-400 bg-slop-panel text-stone-600 dark:border-white/[0.08] dark:text-stone-400'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-display font-bold">
          <Calendar className="h-3.5 w-3.5" />
          {proposal.status === 'pending'
            ? 'Proposed Changes'
            : proposal.status === 'applied'
              ? 'Changes Applied'
              : proposal.status === 'superseded'
                ? 'Replaced by a Newer Proposal'
                : 'Proposed Changes Discarded'}
        </span>

        {proposal.status === 'applied' && (
          <div className="flex items-center gap-2.5">
            {((proposal.workouts?.length ?? 0) > 0 || Boolean(proposal.reviewAmendment)) && (
              <button
                type="button"
                onClick={onOpenDashboard}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:underline dark:text-emerald-300"
              >
                Full Plan <ArrowRight className="h-3 w-3" />
              </button>
            )}
            {proposal.reviewAmendment && onOpenReviews && (
              <button
                type="button"
                onClick={onOpenReviews}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:underline dark:text-emerald-300"
              >
                Review <ArrowRight className="h-3 w-3" />
              </button>
            )}
            {proposal.roadmap && onOpenAssessment && (
              <button
                type="button"
                onClick={() => onOpenAssessment()}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:underline dark:text-emerald-300"
              >
                Roadmap <ArrowRight className="h-3 w-3" />
              </button>
            )}
            {(proposal.workouts?.length ?? 0) === 0 &&
              !proposal.reviewAmendment &&
              ((proposal.runCorrections?.length ?? 0) > 0 ||
                (proposal.runCorrectionsRemoved?.length ?? 0) > 0 ||
                (proposal.runNotesRemoved?.length ?? 0) > 0) && (
                <button
                  type="button"
                  onClick={onOpenDashboard}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:underline dark:text-emerald-300"
                >
                  View Runs <ArrowRight className="h-3 w-3" />
                </button>
              )}
            {(proposal.racesAdded?.length ?? 0) +
              (proposal.racesUpdated?.length ?? 0) +
              (proposal.racesRemoved?.length ?? 0) >
              0 && (
              <button
                type="button"
                onClick={onOpenRaces}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:underline dark:text-emerald-300"
              >
                Races <ArrowRight className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </div>

      {(proposal.status === 'pending' || proposal.status === 'applied') && (
        <div className="mt-2.5 space-y-2 border-t border-black/[0.06] pt-2 dark:border-white/[0.08]">
          {proposal.workouts && proposal.workouts.length > 0 && (
            <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
              {proposal.workouts.map((u) => {
                const newStyle = WORKOUT_STYLES[u.newType] ?? WORKOUT_STYLES.easy;
                const detailKey = `${messageId}-${u.date}`;
                const expanded = expandedKeys.has(detailKey);
                const strength = normalizeStrengthAddon(u.patch.strengthAddon);
                return (
                  <li key={detailKey} className="py-2 first:pt-0.5 last:pb-0.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                          <span>
                            {u.dayOfWeek.slice(0, 3)} ({formatShortDate(u.date)})
                          </span>
                          <span className="text-stone-400 dark:text-stone-500">·</span>
                          <span className="text-stone-400 line-through dark:text-stone-500">
                            {u.previousTitle}
                          </span>
                          <span>→</span>
                          <span>{u.newTitle}</span>
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${newStyle.bg} ${newStyle.text}`}
                          >
                            {newStyle.label}
                            {u.newDurationMinutes > 0 ? ` · ${u.newDurationMinutes}m` : ''}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-stone-600 dark:text-stone-400">
                          {u.changeSummary}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleDetail(detailKey)}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold text-stone-500 hover:bg-black/[0.05] hover:text-slop-ink dark:text-stone-400 dark:hover:bg-white/[0.08]"
                      >
                        {expanded ? 'Hide' : 'Details'}
                      </button>
                    </div>

                    {expanded && (
                      <div className="mt-2 space-y-1.5 border-l-2 border-black/[0.1] pl-3 text-[11px] text-stone-700 dark:border-white/[0.12] dark:text-stone-300">
                        {(workoutPlaceLabel(u.patch) || u.patch.targetPaceDescription?.trim() || u.patch.targetHrZone?.trim()) && (
                          <div className="font-mono-num text-stone-600 dark:text-stone-400">
                            {[workoutPlaceLabel(u.patch), u.patch.targetPaceDescription?.trim(), u.patch.targetHrZone?.trim()]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        )}
                        {u.patch.description && <p>{u.patch.description}</p>}
                        {u.patch.details ? (
                          <MarkdownContent content={u.patch.details} />
                        ) : (
                          <WorkoutOutline
                            workout={{
                              structure: u.patch.structure,
                              treadmill: u.patch.treadmill,
                              strengthStructure: u.newType === 'strength' ? u.patch.strengthStructure : undefined,
                            }}
                            units={units}
                          />
                        )}
                        {strength && (
                          <div className="border-l-2 border-violet-500 pl-2.5 text-violet-950 dark:text-violet-200">
                            <span className="font-bold">Strength: </span>
                            <MarkdownContent content={strength} />
                            {u.newType !== 'strength' && isStrengthNameOnly(strength) && (
                              <WorkoutOutline workout={{ strengthStructure: u.patch.strengthStructure }} units={units} />
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {((proposal.racesAdded?.length ?? 0) > 0 ||
            (proposal.racesUpdated?.length ?? 0) > 0 ||
            (proposal.racesRemoved?.length ?? 0) > 0) && (
            <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
              {(proposal.racesAdded ?? []).map((r) => (
                <li key={`${messageId}-padd-${r.tempId}`} className="py-1.5 first:pt-0.5 last:pb-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                    <Flag className="h-3 w-3 text-rose-600 dark:text-rose-400" />
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                      Add Race
                    </span>
                    <span>{r.name}</span>
                    <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                      · {r.distance} · {formatShortDate(r.date)}
                      {r.goalTime ? ` · Goal ${r.goalTime}` : ''}
                      {r.finishTime ? ` · Finished ${r.finishTime}` : ''}
                    </span>
                  </div>
                  {r.notes && (
                    <p className="mt-0.5 text-[11px] text-stone-600 dark:text-stone-400">{r.notes}</p>
                  )}
                </li>
              ))}
              {(proposal.racesUpdated ?? []).map((r) => (
                <li key={`${messageId}-pupd-${r.id}`} className="py-1.5 first:pt-0.5 last:pb-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                    <Flag className="h-3 w-3 text-rose-600 dark:text-rose-400" />
                    <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] text-sky-800 dark:bg-sky-500/20 dark:text-sky-300">
                      Edit Race
                    </span>
                    <span>{r.name}</span>
                    <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                      · {formatShortDate(r.date)}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-stone-600 dark:text-stone-400">
                    {r.changeSummary}
                  </p>
                </li>
              ))}
              {(proposal.racesRemoved ?? []).map((r) => (
                <li key={`${messageId}-prem-${r.id}`} className="py-1.5 first:pt-0.5 last:pb-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                    <Flag className="h-3 w-3 text-rose-600 dark:text-rose-400" />
                    <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-800 dark:bg-rose-500/20 dark:text-rose-300">
                      Remove Race
                    </span>
                    <span className="text-stone-500 line-through dark:text-stone-400">{r.name}</span>
                    <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                      · {r.distance} · {formatShortDate(r.date)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {(proposal.notesRemoved?.length ?? 0) > 0 && (
            <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
              {(proposal.notesRemoved ?? []).map((n) => (
                <li key={`${messageId}-pnrem-${n.id}`} className="py-1.5 first:pt-0.5 last:pb-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                    <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-800 dark:bg-rose-500/20 dark:text-rose-300">
                      Retire Note
                    </span>
                    <span className="text-stone-500 line-through dark:text-stone-400">
                      {n.content}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {(proposal.runNotesRemoved?.length ?? 0) > 0 && (
            <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
              {(proposal.runNotesRemoved ?? []).map((n) => (
                <li key={`${messageId}-prnrem-${n.id}`} className="py-1.5 first:pt-0.5 last:pb-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                    <StickyNote className="h-3 w-3 shrink-0 text-rose-600 dark:text-rose-400" />
                    <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-800 dark:bg-rose-500/20 dark:text-rose-300">
                      Remove Run Note
                    </span>
                    <span className="truncate">{n.runName}</span>
                    <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                      · {formatShortDate(n.runDate)}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-stone-500 line-through dark:text-stone-400">
                    {n.content}
                  </p>
                </li>
              ))}
            </ul>
          )}

          {((proposal.runCorrections?.length ?? 0) > 0 ||
            (proposal.runCorrectionsRemoved?.length ?? 0) > 0) && (
            <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
              {(proposal.runCorrections ?? []).map((c) => {
                const detailKey = `${messageId}-rcorr-${c.runId}`;
                const expanded = expandedKeys.has(detailKey);
                const after = computeEffectiveRunValues(c.original, c.overrides);
                return (
                  <li key={detailKey} className="py-2 first:pt-0.5 last:pb-0.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                          <Pencil className="h-3 w-3 shrink-0 text-amber-600 dark:text-amber-400" />
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-900 dark:bg-amber-500/20 dark:text-amber-300">
                            {c.isUpdate ? 'Update Correction' : 'Correct Run'}
                          </span>
                          <span className="truncate">{c.runName}</span>
                          <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                            · {formatShortDate(c.runDate)}
                          </span>
                        </div>
                        <p className="font-mono-num mt-0.5 text-[11px] font-semibold text-stone-700 dark:text-stone-300">
                          {c.changeSummary}
                        </p>
                        <p className="mt-0.5 text-[11px] italic text-stone-500 dark:text-stone-400">
                          “{c.reason}”
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleDetail(detailKey)}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold text-stone-500 hover:bg-black/[0.05] hover:text-slop-ink dark:text-stone-400 dark:hover:bg-white/[0.08]"
                      >
                        {expanded ? 'Hide' : 'Details'}
                      </button>
                    </div>

                    {expanded && (
                      <div className="mt-2 space-y-1.5 border-l-2 border-black/[0.1] pl-3 text-[11px] text-stone-700 dark:border-white/[0.12] dark:text-stone-300">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <div>
                            <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400 dark:text-stone-500">
                              Original (Synced)
                            </div>
                            <div className="font-mono-num mt-0.5 text-stone-600 dark:text-stone-400">
                              {formatDistanceFromMeters(c.original.distanceMeters, units)} ·{' '}
                              {formatDuration(c.original.movingTimeSeconds)} ·{' '}
                              {formatPace(c.original.averageSpeedMps, units)}
                              {c.original.averageHeartrate
                                ? ` · ${Math.round(c.original.averageHeartrate)} bpm`
                                : ''}
                              {c.original.totalElevationGainMeters > 0
                                ? ` · +${formatElevation(c.original.totalElevationGainMeters, units)}`
                                : ''}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                              Corrected
                            </div>
                            <div className="font-mono-num mt-0.5 font-semibold text-slop-ink">
                              {formatDistanceFromMeters(after.distanceMeters, units)} ·{' '}
                              {formatDuration(after.movingTimeSeconds)} ·{' '}
                              {formatPace(after.averageSpeedMps, units)}
                              {after.averageHeartrate
                                ? ` · ${Math.round(after.averageHeartrate)} bpm`
                                : ''}
                              {after.totalElevationGainMeters > 0
                                ? ` · +${formatElevation(after.totalElevationGainMeters, units)}`
                                : ''}
                            </div>
                          </div>
                        </div>
                        <p className="text-[10px] text-stone-500 dark:text-stone-400">
                          Original synced data is preserved and can be reverted anytime.
                        </p>
                      </div>
                    )}
                  </li>
                );
              })}

              {(proposal.runCorrectionsRemoved ?? []).map((rem) => (
                <li key={`${messageId}-prrem-${rem.runId}`} className="py-2 first:pt-0.5 last:pb-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                    <RotateCcw className="h-3 w-3 shrink-0 text-rose-600 dark:text-rose-400" />
                    <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-800 dark:bg-rose-500/20 dark:text-rose-300">
                      Revert Run
                    </span>
                    <span className="truncate">{rem.runName}</span>
                    <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                      · {formatShortDate(rem.runDate)}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-stone-600 dark:text-stone-400">
                    Restores original synced metrics
                    {rem.previousReason ? ` (was: “${rem.previousReason}”)` : ''}.
                  </p>
                </li>
              ))}
            </ul>
          )}

          {proposal.reviewAmendment && (
            <div className="py-1">
              <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                <span className="rounded bg-slop-soft-tint px-1.5 py-0.5 text-[10px] text-slop-accent">
                  Amend Review
                </span>
                <span className="font-mono-num text-[11px] text-stone-700 dark:text-stone-300">
                  {formatShortDate(proposal.reviewAmendment.weekStartDate)} –{' '}
                  {formatShortDate(
                    proposal.reviewAmendment.extendedWeekEndDate ??
                      proposal.reviewAmendment.weekEndDate
                  )}
                </span>
                <span className="text-[11px] font-normal text-stone-400 dark:text-stone-500">
                  · Plan {formatShortDate(proposal.reviewAmendment.planStartDate)} –{' '}
                  {formatShortDate(proposal.reviewAmendment.planEndDate)}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-stone-700 dark:text-stone-300">
                {proposal.reviewAmendment.summary ?? proposal.reviewAmendment.reason}
              </p>
              {proposal.status === 'pending' && (
                <p className="mt-0.5 text-[10px] text-stone-500 dark:text-stone-400">
                  Syncs latest runs and amends this review &amp; plan in place with any extra data
                  added since.
                </p>
              )}
            </div>
          )}

          {proposal.roadmap && (
            <div className="py-1">
              <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-900 dark:bg-amber-500/20 dark:text-amber-300">
                  {proposal.roadmap.isNew ? 'New Roadmap' : 'Macrocycle Roadmap'}
                </span>
                <span className="text-[11px] text-slop-ink">{proposal.roadmap.draft.title}</span>
                <span className="font-mono-num text-[11px] font-normal text-stone-500 dark:text-stone-400">
                  · {formatShortDate(proposal.roadmap.draft.startDate)} –{' '}
                  {formatShortDate(proposal.roadmap.draft.endDate)}
                </span>
                {proposal.roadmap.draft.goalRaceName && (
                  <span className="rounded bg-fuchsia-100 px-1.5 py-0.5 text-[10px] text-fuchsia-900 dark:bg-fuchsia-500/20 dark:text-fuchsia-300">
                    {proposal.roadmap.draft.goalRaceName}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[11px] text-stone-700 dark:text-stone-300">
                {proposal.roadmap.changeSummary}
              </p>
              {proposal.roadmap.draft.phases.length > 0 && (
                <ul className="mt-1.5 space-y-1 text-[11px] text-stone-600 dark:text-stone-400">
                  {proposal.roadmap.draft.phases.map((phase) => (
                    <li
                      key={phase.id}
                      className="flex flex-wrap items-baseline justify-between gap-x-2"
                    >
                      <span className="font-semibold text-slop-ink">
                        {phase.name}{' '}
                        <span className="font-normal text-stone-500 dark:text-stone-400">
                          ({phase.weeksCount}w · {formatShortDate(phase.startDate)} –{' '}
                          {formatShortDate(phase.endDate)})
                        </span>
                      </span>
                      <span className="font-mono-num text-[10px] font-bold text-slop-accent">
                        {phase.targetWeeklyMinutesMin === phase.targetWeeklyMinutesMax
                          ? `${phase.targetWeeklyMinutesMin}m/wk`
                          : `${phase.targetWeeklyMinutesMin}–${phase.targetWeeklyMinutesMax}m/wk`}
                      </span>
                      {phase.details && (
                        <details className="basis-full">
                          <summary className="w-fit cursor-pointer font-semibold">
                            Guidance for {phase.name}
                          </summary>
                          <MarkdownContent content={phase.details} className="mt-1" />
                        </details>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {proposal.status === 'pending' && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isDeciding}
            onClick={onApply}
            className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold text-white disabled:opacity-50"
          >
            {isDeciding && proposal.reviewAmendment ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Check className="h-3.5 w-3.5 stroke-[2.8]" />
            )}
            {getProposalApplyLabel(proposal, isDeciding)}
          </button>
          <button
            type="button"
            disabled={isDeciding}
            onClick={onDiscard}
            className="slop-btn rounded-xl border border-black/[0.09] bg-slop-ground px-3 py-1.5 text-xs font-bold text-stone-600 hover:bg-slop-panel disabled:opacity-50 dark:border-white/[0.12] dark:text-stone-300"
          >
            Discard
          </button>
        </div>
      )}
    </div>
  );
}
