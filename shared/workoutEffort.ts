/** How hard a run was against its plan, from easiest to hardest. Index 2 is "as planned". */
export const WORKOUT_EFFORT_LABELS = [
  'Much easier than planned',
  'A little easier than planned',
  'As planned',
  'A little harder than planned',
  'Much harder than planned',
] as const;

export const WORKOUT_EFFORT_AS_PLANNED = 2;

/** Below this the answer is too spread out to show as a verdict. */
export const MIN_WORKOUT_EFFORT_CONFIDENCE = 0.5;

export interface WorkoutEffort {
  /** 0 (much easier) to 4 (much harder), and can fall between levels. */
  score: number;
  /** 0–1. */
  confidence: number;
}

export interface WorkoutEffortResponse {
  /** Null when scoring is off, or the workout has no matched run. */
  effort: WorkoutEffort | null;
}

export function workoutEffortLabel(effort: WorkoutEffort): string {
  return effort.confidence < MIN_WORKOUT_EFFORT_CONFIDENCE
    ? 'Hard to tell'
    : WORKOUT_EFFORT_LABELS[Math.round(effort.score)];
}
