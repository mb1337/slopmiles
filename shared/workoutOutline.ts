/** What a workout consists of, in words: its sets and steps with their targets and descriptions. */
import { withoutZoneRange, zoneRangeOf } from './targetZones.js';
import type { PlannedWorkout, StrengthStep, UnitPreference, WorkoutStep, WorkoutTemplate } from './types.js';
import { formatStepGoal, formatStepTarget, type WorkoutStepKind } from './workoutStructure.js';
import { normalizeStrengthAddon } from './workoutUtils.js';

export interface OutlineStep {
  kind: WorkoutStepKind;
  /** An exercise, or what a warm-up consists of. Runs have none. */
  name?: string;
  /** "800 m", "10 min", "8/leg". Missing when the athlete ends it. */
  amount?: string;
  /** "3:12–3:17", "Easy pace 8:15–9:00 /mi". */
  target?: string;
  cue?: string;
  description?: string;
}

/** The warm-up, a set with its repeats, or the cool-down. */
export interface OutlinePart {
  kind: 'warmup' | 'set' | 'cooldown';
  repeat: number;
  description?: string;
  steps: OutlineStep[];
  optional?: { repeat: number; condition: string };
}

type Steps = Pick<WorkoutTemplate, 'structure' | 'strengthStructure' | 'treadmill'>;

/** In the order it's done. Empty for a workout without steps. */
export function workoutOutline(workout: Steps, units: UnitPreference): OutlinePart[] {
  const { structure, strengthStructure } = workout;
  if (strengthStructure) {
    return outline(strengthStructure, (step: StrengthStep, kind) => ({
      kind,
      name: step.name,
      amount: step.reps || formatStepGoal({ durationSeconds: step.durationSeconds }, units) || undefined,
      description: step.description,
    }));
  }
  if (!structure) return [];
  return outline(structure, (step: WorkoutStep, kind) => {
    const { distanceMeters, splitMeters } = step;
    const range = zoneRangeOf(step);
    return {
      kind,
      amount: formatStepGoal(step, units) || undefined,
      target:
        (range
          ? `${formatStepTarget(withoutZoneRange(step), units, workout)} ${formatStepTarget({ distanceMeters, splitMeters, ...range }, units)}`
          : formatStepTarget(step, units, workout)) || undefined,
      cue: step.cue,
      description: step.description,
    };
  });
}

function outline<Step>(
  structure: {
    warmup?: Step;
    blocks: Array<{
      repeat: number;
      description?: string;
      steps: Array<Step & { purpose: 'work' | 'recovery' }>;
      optional?: OutlinePart['optional'];
    }>;
    cooldown?: Step;
  },
  toStep: (step: Step, kind: WorkoutStepKind) => OutlineStep
): OutlinePart[] {
  const part = (step: Step | undefined, kind: 'warmup' | 'cooldown'): OutlinePart[] =>
    step ? [{ kind, repeat: 1, steps: [toStep(step, kind)] }] : [];
  return [
    ...part(structure.warmup, 'warmup'),
    ...structure.blocks.map(({ repeat, description, steps, optional }): OutlinePart => ({
      kind: 'set',
      repeat,
      description,
      steps: steps.map((step) => toStep(step, step.purpose)),
      optional,
    })),
    ...part(structure.cooldown, 'cooldown'),
  ];
}

export const hasDescriptions = (parts: readonly OutlinePart[]): boolean =>
  parts.some((part) => part.description || part.steps.some((step) => step.description));

const KIND_NAMES: Record<WorkoutStepKind, string> = {
  warmup: 'warmup',
  work: '',
  recovery: 'rest',
  cooldown: 'cooldown',
};

/** "800 m at 3:12–3:17 (Hard but controlled)", "2 min rest", "10/leg Split squat". */
function stepText({ kind, name, amount, target, cue }: OutlineStep): string {
  const what = [amount, name ?? KIND_NAMES[kind]].filter(Boolean).join(' ') || 'Open';
  return `${what}${target ? ` at ${target}` : ''}${cue ? ` (${cue})` : ''}`;
}

/** A Markdown list of the steps with their descriptions, which also reads well as plain text. */
function outlineText(parts: readonly OutlinePart[]): string {
  return parts
    .flatMap(({ repeat, description, steps, optional }) => {
      const only = steps.length === 1 ? steps[0].description : undefined;
      const line =
        `- ${repeat > 1 ? `${repeat} × ` : ''}${steps.map(stepText).join(', ')}` +
        (optional ? `, ${optional.repeat} more if ${optional.condition}` : '');
      return [
        [line, description, only].filter(Boolean).join('. '),
        ...(only
          ? []
          : steps.flatMap((step) =>
              step.description ? [`  - ${step.name ?? step.amount ?? 'Step'}: ${step.description}`] : []
            )),
      ];
    })
    .join('\n');
}

/**
 * Strength added to a run has only a name when its steps say the rest. Plans from before sets had descriptions have
 * the whole routine in Markdown instead, as `details` has for the workout.
 */
export const isStrengthNameOnly = (strengthAddon: string): boolean => !strengthAddon.includes('\n');

/** Everything to know before doing a workout, for places that only show text. Strength added to a run isn't in it. */
export function workoutInstructions(
  workout: Pick<PlannedWorkout, 'workoutType' | 'description' | 'details' | 'structure' | 'strengthStructure' | 'treadmill'>,
  units: UnitPreference
): string {
  const { structure, treadmill } = workout;
  const strengthStructure = workout.workoutType === 'strength' ? workout.strengthStructure : undefined;
  return [
    workout.description,
    workout.details?.trim() || outlineText(workoutOutline({ structure, strengthStructure, treadmill }, units)),
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** The same for the strength added to a run. Empty without any. */
export function strengthAddonInstructions(
  { strengthAddon, strengthStructure }: Pick<PlannedWorkout, 'strengthAddon' | 'strengthStructure'>,
  units: UnitPreference
): string {
  const text = normalizeStrengthAddon(strengthAddon);
  if (!text) return '';
  return [text, strengthStructure && isStrengthNameOnly(text) ? outlineText(workoutOutline({ strengthStructure }, units)) : '']
    .filter(Boolean)
    .join('\n');
}
