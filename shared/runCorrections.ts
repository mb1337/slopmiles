import {
  formatDistanceFromMeters,
  formatDuration,
  formatElevation,
  formatPace,
} from './format.js';
import type {
  MatchedSyncedRun,
  PlannedWorkout,
  RunCorrection,
  RunCorrectionFields,
  RunCorrectionOriginal,
  StravaRun,
  UnitPreference,
} from './types.js';

export const DEFAULT_TREADMILL_DISTANCE_REASON = 'Treadmill distance';
export const MAX_CORRECTED_DISTANCE_METERS = 500_000;
const METERS_PER_MILE = 1609.344;
const TREADMILL_NAME_RE = /\b(treadmill|indoor)\b/i;

export const RUN_CORRECTION_OVERRIDE_KEYS = [
  'name',
  'sportType',
  'distanceMeters',
  'movingTimeSeconds',
  'elapsedTimeSeconds',
  'totalElevationGainMeters',
  'averageHeartrate',
  'maxHeartrate',
  'perceivedExertion',
  'description',
] as const;

export function getBaseRunValues(run: StravaRun): RunCorrectionOriginal {
  if (run.correction?.original) {
    return { ...run.correction.original };
  }
  return {
    name: run.name,
    sportType: run.sportType,
    distanceMeters: run.distanceMeters,
    movingTimeSeconds: run.movingTimeSeconds,
    elapsedTimeSeconds: run.elapsedTimeSeconds,
    totalElevationGainMeters: run.totalElevationGainMeters,
    averageSpeedMps: run.averageSpeedMps,
    averageHeartrate: run.averageHeartrate,
    maxHeartrate: run.maxHeartrate,
    perceivedExertion: run.perceivedExertion,
    description: run.description,
  };
}

export function stripRunCorrection(run: StravaRun): StravaRun {
  if (!run.correction) return run;
  const base = getBaseRunValues(run);
  const { correction: _removed, ...rest } = run;
  return {
    ...rest,
    name: base.name,
    sportType: base.sportType,
    distanceMeters: base.distanceMeters,
    movingTimeSeconds: base.movingTimeSeconds,
    elapsedTimeSeconds: base.elapsedTimeSeconds,
    totalElevationGainMeters: base.totalElevationGainMeters,
    averageSpeedMps: base.averageSpeedMps,
    averageHeartrate: base.averageHeartrate,
    maxHeartrate: base.maxHeartrate,
    perceivedExertion: base.perceivedExertion,
    description: base.description,
  };
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function sanitizeRunCorrectionFields(
  raw: Record<string, unknown> | RunCorrectionFields | undefined | null,
  base?: RunCorrectionOriginal
): RunCorrectionFields {
  if (!raw || typeof raw !== 'object') return {};
  const input = raw as Record<string, unknown>;
  const out: RunCorrectionFields = {};

  if (typeof input.name === 'string') {
    const trimmed = input.name.trim();
    if (trimmed && (!base || trimmed !== base.name.trim())) {
      out.name = trimmed;
    }
  }

  if (typeof input.sportType === 'string') {
    const trimmed = input.sportType.trim();
    if (trimmed && (!base || trimmed !== base.sportType.trim())) {
      out.sportType = trimmed;
    }
  }

  if (typeof input.distanceMeters === 'number' && Number.isFinite(input.distanceMeters)) {
    const val = roundTo(Math.max(0, input.distanceMeters), 1);
    if (!base || Math.abs(val - base.distanceMeters) >= 1) {
      out.distanceMeters = val;
    }
  }

  if (typeof input.movingTimeSeconds === 'number' && Number.isFinite(input.movingTimeSeconds)) {
    const val = Math.round(input.movingTimeSeconds);
    if (val > 0 && (!base || val !== Math.round(base.movingTimeSeconds))) {
      out.movingTimeSeconds = val;
    }
  }

  if (typeof input.elapsedTimeSeconds === 'number' && Number.isFinite(input.elapsedTimeSeconds)) {
    const val = Math.round(input.elapsedTimeSeconds);
    if (val > 0 && (!base || val !== Math.round(base.elapsedTimeSeconds))) {
      out.elapsedTimeSeconds = val;
    }
  }

  if (
    typeof input.totalElevationGainMeters === 'number' &&
    Number.isFinite(input.totalElevationGainMeters)
  ) {
    const val = roundTo(Math.max(0, input.totalElevationGainMeters), 1);
    if (!base || Math.abs(val - base.totalElevationGainMeters) >= 0.5) {
      out.totalElevationGainMeters = val;
    }
  }

  if (input.averageHeartrate === null) {
    if (!base || base.averageHeartrate !== undefined) {
      out.averageHeartrate = null;
    }
  } else if (
    typeof input.averageHeartrate === 'number' &&
    Number.isFinite(input.averageHeartrate)
  ) {
    const val = Math.round(input.averageHeartrate);
    if (val >= 30 && val <= 250 && (!base || val !== Math.round(base.averageHeartrate ?? -1))) {
      out.averageHeartrate = val;
    }
  }

  if (input.maxHeartrate === null) {
    if (!base || base.maxHeartrate !== undefined) {
      out.maxHeartrate = null;
    }
  } else if (typeof input.maxHeartrate === 'number' && Number.isFinite(input.maxHeartrate)) {
    const val = Math.round(input.maxHeartrate);
    if (val >= 30 && val <= 250 && (!base || val !== Math.round(base.maxHeartrate ?? -1))) {
      out.maxHeartrate = val;
    }
  }

  if (input.perceivedExertion === null) {
    if (!base || base.perceivedExertion !== undefined) {
      out.perceivedExertion = null;
    }
  } else if (
    typeof input.perceivedExertion === 'number' &&
    Number.isFinite(input.perceivedExertion)
  ) {
    const val = Math.round(input.perceivedExertion);
    if (val >= 1 && val <= 10 && (!base || val !== Math.round(base.perceivedExertion ?? -1))) {
      out.perceivedExertion = val;
    }
  }

  if (typeof input.description === 'string') {
    const trimmed = input.description.trim();
    if (!base || trimmed !== (base.description ?? '').trim()) {
      out.description = trimmed;
    }
  }

  return out;
}

export function hasCorrectedDistance(
  run: Pick<StravaRun, 'correction'> | MatchedSyncedRun | null | undefined
): boolean {
  return Boolean(
    run &&
      'correction' in run &&
      run.correction &&
      run.correction.overrides.distanceMeters !== undefined
  );
}

export function sessionHasCorrectedDistance(
  runs: ReadonlyArray<Pick<StravaRun, 'correction'> | MatchedSyncedRun>
): boolean {
  return runs.length > 0 && runs.every((run) => hasCorrectedDistance(run));
}

export function isTreadmillRun(
  run: Pick<StravaRun, 'name' | 'sportType' | 'isIndoor' | 'health'>,
  workout?: Pick<PlannedWorkout, 'treadmill'> | null
): boolean {
  if (workout?.treadmill) return true;
  if (run.isIndoor || run.health?.isIndoor) return true;
  if (run.sportType === 'VirtualRun') return true;
  return TREADMILL_NAME_RE.test(run.name);
}

/** Parses a user-entered distance string (in `units`) to meters, or null if invalid. */
export function parseDistanceInputToMeters(raw: string, units: UnitPreference): number | null {
  const normalized = raw.trim().replace(/,/g, '.');
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized)) return null;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0) return null;
  const meters = roundTo(value * (units === 'mi' ? METERS_PER_MILE : 1000), 1);
  if (meters <= 0 || meters > MAX_CORRECTED_DISTANCE_METERS) return null;
  return meters;
}

/** Formats a meter distance as a decimal input value in `units` (e.g. "5.00"). */
export function formatDistanceInputValue(meters: number, units: UnitPreference): string {
  if (!Number.isFinite(meters) || meters <= 0) return '';
  const value = meters / (units === 'mi' ? METERS_PER_MILE : 1000);
  return value.toFixed(2);
}

/**
 * Validates and builds a manual run correction overlay for `PUT /api/run-corrections/:runId`.
 * Preserves unrelated existing overrides and keeps an explicit valid `distanceMeters` even when it
 * is within 1 m of the watch reading (so confirming a treadmill distance still marks it verified).
 */
export function buildManualRunCorrection(params: {
  runId: string;
  body: Record<string, unknown>;
  original: RunCorrectionOriginal;
  existing?: RunCorrection | null;
  nowIso: string;
}): { ok: true; correction: RunCorrection } | { ok: false; error: string } {
  const { runId, body, original, existing, nowIso } = params;
  const incomingRaw =
    body.overrides && typeof body.overrides === 'object' && !Array.isArray(body.overrides)
      ? (body.overrides as Record<string, unknown>)
      : body;

  let explicitDistanceMeters: number | undefined;
  if ('distanceMeters' in incomingRaw && incomingRaw.distanceMeters !== undefined) {
    const rawDist = incomingRaw.distanceMeters;
    if (
      typeof rawDist !== 'number' ||
      !Number.isFinite(rawDist) ||
      rawDist <= 0 ||
      rawDist > MAX_CORRECTED_DISTANCE_METERS
    ) {
      return { ok: false, error: 'Distance must be a positive number within a realistic range.' };
    }
    explicitDistanceMeters = roundTo(rawDist, 1);
  }

  const mergedRaw: Record<string, unknown> = {
    ...(existing?.overrides ?? {}),
    ...incomingRaw,
  };
  const sanitized = sanitizeRunCorrectionFields(mergedRaw, original);
  if (explicitDistanceMeters !== undefined) {
    sanitized.distanceMeters = explicitDistanceMeters;
  }

  if (!hasRunCorrectionOverrides(sanitized)) {
    return { ok: false, error: 'At least one corrected field is required.' };
  }

  const rawReason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
  const reason =
    rawReason ||
    existing?.reason?.trim() ||
    (explicitDistanceMeters !== undefined ? DEFAULT_TREADMILL_DISTANCE_REASON : 'Manual correction');

  return {
    ok: true,
    correction: {
      runId,
      reason,
      overrides: sanitized,
      originalSnapshot: existing?.originalSnapshot ?? original,
      source: 'manual',
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    },
  };
}

export function hasRunCorrectionOverrides(overrides?: RunCorrectionFields | null): boolean {
  if (!overrides) return false;
  return RUN_CORRECTION_OVERRIDE_KEYS.some((k) => overrides[k] !== undefined);
}

export function runCorrectionOverridesEqual(
  a?: RunCorrectionFields | null,
  b?: RunCorrectionFields | null
): boolean {
  const normA = sanitizeRunCorrectionFields(a);
  const normB = sanitizeRunCorrectionFields(b);
  return RUN_CORRECTION_OVERRIDE_KEYS.every((key) => normA[key] === normB[key]);
}

export function computeEffectiveRunValues(
  base: RunCorrectionOriginal,
  overrides?: RunCorrectionFields | null
): RunCorrectionOriginal {
  const ov = overrides ?? {};
  const name = ov.name !== undefined ? ov.name : base.name;
  const sportType = ov.sportType !== undefined ? ov.sportType : base.sportType;
  const distanceMeters = ov.distanceMeters !== undefined ? ov.distanceMeters : base.distanceMeters;
  const movingTimeSeconds =
    ov.movingTimeSeconds !== undefined ? ov.movingTimeSeconds : base.movingTimeSeconds;

  let elapsedTimeSeconds: number;
  if (ov.elapsedTimeSeconds !== undefined) {
    elapsedTimeSeconds = Math.max(movingTimeSeconds, ov.elapsedTimeSeconds);
  } else if (ov.movingTimeSeconds !== undefined) {
    const basePause = Math.max(0, base.elapsedTimeSeconds - base.movingTimeSeconds);
    elapsedTimeSeconds = Math.max(movingTimeSeconds, movingTimeSeconds + basePause);
  } else {
    elapsedTimeSeconds = base.elapsedTimeSeconds;
  }

  const totalElevationGainMeters =
    ov.totalElevationGainMeters !== undefined
      ? ov.totalElevationGainMeters
      : base.totalElevationGainMeters;

  const averageHeartrate =
    ov.averageHeartrate === null
      ? undefined
      : ov.averageHeartrate !== undefined
        ? ov.averageHeartrate
        : base.averageHeartrate;

  const maxHeartrate =
    ov.maxHeartrate === null
      ? undefined
      : ov.maxHeartrate !== undefined
        ? ov.maxHeartrate
        : base.maxHeartrate;

  const perceivedExertion =
    ov.perceivedExertion === null
      ? undefined
      : ov.perceivedExertion !== undefined
        ? ov.perceivedExertion
        : base.perceivedExertion;

  const description =
    ov.description !== undefined ? ov.description || undefined : base.description;

  const averageSpeedMps =
    ov.distanceMeters !== undefined || ov.movingTimeSeconds !== undefined
      ? movingTimeSeconds > 0
        ? distanceMeters / movingTimeSeconds
        : 0
      : base.averageSpeedMps;

  return {
    name,
    sportType,
    distanceMeters,
    movingTimeSeconds,
    elapsedTimeSeconds,
    totalElevationGainMeters,
    averageSpeedMps,
    averageHeartrate,
    maxHeartrate,
    perceivedExertion,
    description,
  };
}

export function applyCorrectionToRun(run: StravaRun, correction: RunCorrection): StravaRun {
  const base = getBaseRunValues(run);
  const effective = computeEffectiveRunValues(base, correction.overrides);

  return {
    ...run,
    name: effective.name,
    sportType: effective.sportType,
    distanceMeters: effective.distanceMeters,
    movingTimeSeconds: effective.movingTimeSeconds,
    elapsedTimeSeconds: effective.elapsedTimeSeconds,
    totalElevationGainMeters: effective.totalElevationGainMeters,
    averageSpeedMps: effective.averageSpeedMps,
    averageHeartrate: effective.averageHeartrate,
    maxHeartrate: effective.maxHeartrate,
    perceivedExertion: effective.perceivedExertion,
    description: effective.description,
    correction: {
      reason: correction.reason,
      correctedAt: correction.updatedAt,
      source: correction.source,
      overrides: correction.overrides,
      original: base,
    },
  };
}

export function applyRunCorrections(
  runs: StravaRun[],
  corrections: RunCorrection[]
): StravaRun[] {
  const byRunId = new Map(corrections.map((c) => [c.runId, c]));
  return runs.map((run) => {
    const corr = byRunId.get(run.id);
    if (!corr) {
      return stripRunCorrection(run);
    }
    return applyCorrectionToRun(run, corr);
  });
}

const fmtDist = (meters: number, units: UnitPreference) =>
  formatDistanceFromMeters(meters, units, 2);
const fmtDur = formatDuration;
const fmtPace = formatPace;
const fmtElev = formatElevation;

export function buildRunCorrectionChangeSummary(
  original: RunCorrectionOriginal,
  overrides: RunCorrectionFields,
  units: UnitPreference,
  previousOverrides?: RunCorrectionFields
): string {
  const before = computeEffectiveRunValues(original, previousOverrides);
  const after = computeEffectiveRunValues(original, overrides);
  const parts: string[] = [];

  if (Math.abs(before.distanceMeters - after.distanceMeters) >= 1) {
    parts.push(`Distance ${fmtDist(before.distanceMeters, units)} → ${fmtDist(after.distanceMeters, units)}`);
  }
  if (Math.round(before.movingTimeSeconds) !== Math.round(after.movingTimeSeconds)) {
    parts.push(`Time ${fmtDur(before.movingTimeSeconds)} → ${fmtDur(after.movingTimeSeconds)}`);
  }
  if (
    (Math.abs(before.distanceMeters - after.distanceMeters) >= 1 ||
      Math.round(before.movingTimeSeconds) !== Math.round(after.movingTimeSeconds)) &&
    (before.averageSpeedMps > 0 || after.averageSpeedMps > 0)
  ) {
    parts.push(`Pace ${fmtPace(before.averageSpeedMps, units)} → ${fmtPace(after.averageSpeedMps, units)}`);
  }
  if (Math.abs(before.totalElevationGainMeters - after.totalElevationGainMeters) >= 0.5) {
    parts.push(
      `Elev +${fmtElev(before.totalElevationGainMeters, units)} → +${fmtElev(after.totalElevationGainMeters, units)}`
    );
  }
  if (before.averageHeartrate !== after.averageHeartrate) {
    parts.push(
      `Avg HR ${before.averageHeartrate ? `${Math.round(before.averageHeartrate)} bpm` : '—'} → ${after.averageHeartrate ? `${Math.round(after.averageHeartrate)} bpm` : 'cleared'}`
    );
  }
  if (before.maxHeartrate !== after.maxHeartrate) {
    parts.push(
      `Max HR ${before.maxHeartrate ? `${Math.round(before.maxHeartrate)} bpm` : '—'} → ${after.maxHeartrate ? `${Math.round(after.maxHeartrate)} bpm` : 'cleared'}`
    );
  }
  if (before.perceivedExertion !== after.perceivedExertion) {
    parts.push(
      `RPE ${before.perceivedExertion ?? '—'} → ${after.perceivedExertion ?? 'cleared'}`
    );
  }
  if (before.sportType !== after.sportType) {
    parts.push(`Type ${before.sportType} → ${after.sportType}`);
  }
  if (before.name !== after.name) {
    parts.push(`Renamed to "${after.name}"`);
  }
  if (before.description !== after.description) {
    parts.push(after.description ? 'Updated run notes' : 'Cleared run notes');
  }

  return parts.length > 0 ? parts.join(' · ') : 'Updated correction note';
}
