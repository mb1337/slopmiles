import type { UnitPreference } from '../../../shared/types';
import { workoutOutline, type OutlinePart, type OutlineStep } from '../../../shared/workoutOutline';

const PART_NAMES = { warmup: 'Warmup', set: 'Main', cooldown: 'Cooldown' } as const;

/** A workout's sets and steps, with their targets and what the coach says about each. */
export function WorkoutOutline({
  workout,
  units,
}: {
  workout: Parameters<typeof workoutOutline>[0];
  units: UnitPreference;
}) {
  const parts = workoutOutline(workout, units);
  if (parts.length === 0) return null;
  return (
    <ol className="max-w-3xl divide-y divide-black/[0.06] border-y border-black/[0.06] text-sm leading-relaxed dark:divide-white/[0.08] dark:border-white/[0.08]">
      {parts.map((part, index) => (
        <li key={index} className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 py-2.5">
          <span className="pt-px text-xs font-bold leading-relaxed text-stone-500 dark:text-stone-400">
            {part.repeat > 1 ? (
              <span className="font-mono-num text-sm text-slop-ink">{part.repeat}×</span>
            ) : (
              PART_NAMES[part.kind]
            )}
          </span>
          <Part part={part} />
        </li>
      ))}
    </ol>
  );
}

function Part({ part: { description, steps, optional } }: { part: OutlinePart }) {
  return (
    <div className="min-w-0 space-y-1.5 break-words">
      {description && <p className="text-stone-700 dark:text-stone-300">{description}</p>}
      <ul className="space-y-1.5">
        {steps.map((step, index) => (
          <Step key={index} step={step} />
        ))}
      </ul>
      {optional && (
        <p className="text-stone-600 dark:text-stone-400">
          +{optional.repeat} if {optional.condition}
        </p>
      )}
    </div>
  );
}

function Step({ step: { kind, name, amount, target, cue, description } }: { step: OutlineStep }) {
  const isRest = kind === 'recovery';
  const title = name ?? (isRest ? 'Rest' : undefined);
  const facts = [title && amount, target, cue].filter(Boolean);
  return (
    <li>
      <span className={isRest ? 'text-stone-600 dark:text-stone-400' : 'font-bold text-slop-ink'}>
        {title ?? amount ?? 'Open'}
      </span>
      {facts.length > 0 && <span className="text-stone-600 dark:text-stone-400"> · {facts.join(' · ')}</span>}
      {description && <p className="text-stone-600 dark:text-stone-400">{description}</p>}
    </li>
  );
}
