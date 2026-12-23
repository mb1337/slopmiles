import type { VdotRecord, VdotSource } from './types.js';

export const VDOT_MIN = 20;
export const VDOT_MAX = 90;
/** A saved VDOT based on an effort older than this is flagged as possibly out of date. */
export const VDOT_STALE_DAYS = 84;

export const VALID_VDOT_SOURCES: readonly VdotSource[] = [
  'race',
  'time_trial',
  'workout',
  'estimate',
  'manual',
];

export const VDOT_SOURCE_LABELS: Record<VdotSource, string> = {
  race: 'Race',
  time_trial: 'Time trial',
  workout: 'Workout',
  estimate: 'Estimate',
  manual: 'Entered manually',
};

/** The coach- or athlete-editable part of a VDOT record. */
export type VdotDraft = Pick<VdotRecord, 'value' | 'source' | 'detail' | 'effortDate'> & {
  runId?: string;
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function roundVdot(value: number): number {
  return Math.round(value * 10) / 10;
}

export type VdotDraftParseResult =
  | { ok: true; draft: VdotDraft | null }
  | { ok: false; error: string };

/**
 * Parses a VDOT draft from untrusted JSON (workspace file or API body).
 * `null`, `undefined`, and `{}` mean "no VDOT set" and yield `draft: null`.
 */
export function parseVdotDraft(raw: unknown, options?: { todayIso?: string }): VdotDraftParseResult {
  if (raw === null || raw === undefined) return { ok: true, draft: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'VDOT must be a JSON object' };
  }
  const obj = raw as Record<string, unknown>;
  if (Object.keys(obj).length === 0) return { ok: true, draft: null };

  const value = typeof obj.value === 'number' ? obj.value : Number.NaN;
  if (!Number.isFinite(value) || value < VDOT_MIN || value > VDOT_MAX) {
    return { ok: false, error: `"value" must be a number between ${VDOT_MIN} and ${VDOT_MAX}` };
  }
  const source = obj.source as VdotSource;
  if (!VALID_VDOT_SOURCES.includes(source)) {
    return { ok: false, error: `"source" must be one of ${VALID_VDOT_SOURCES.join(' | ')}` };
  }
  const detail = typeof obj.detail === 'string' ? obj.detail.trim() : '';
  if (!detail) {
    return { ok: false, error: '"detail" is required (what the VDOT is based on)' };
  }
  const effortDate = typeof obj.effortDate === 'string' ? obj.effortDate.trim() : '';
  if (!ISO_DATE_RE.test(effortDate)) {
    return { ok: false, error: '"effortDate" (YYYY-MM-DD) is required' };
  }
  if (options?.todayIso && effortDate > options.todayIso) {
    return { ok: false, error: `"effortDate" cannot be after ${options.todayIso}` };
  }
  const runId = typeof obj.runId === 'string' && obj.runId.trim() ? obj.runId.trim() : undefined;

  return {
    ok: true,
    draft: { value: roundVdot(value), source, detail, effortDate, ...(runId ? { runId } : {}) },
  };
}

export function vdotDraftFromRecord(record: VdotRecord | null | undefined): VdotDraft | null {
  if (!record) return null;
  return {
    value: record.value,
    source: record.source,
    detail: record.detail,
    effortDate: record.effortDate,
    ...(record.runId ? { runId: record.runId } : {}),
  };
}

export function vdotDraftsEqual(a: VdotDraft | null, b: VdotDraft | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.value === b.value &&
    a.source === b.source &&
    a.detail === b.detail &&
    a.effortDate === b.effortDate &&
    (a.runId ?? '') === (b.runId ?? '')
  );
}

export function vdotAgeDays(record: Pick<VdotRecord, 'effortDate'>, todayIso: string): number {
  const ms = Date.parse(`${todayIso}T12:00:00Z`) - Date.parse(`${record.effortDate}T12:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / 86_400_000) : 0;
}

export function isVdotStale(record: Pick<VdotRecord, 'effortDate'>, todayIso: string): boolean {
  return vdotAgeDays(record, todayIso) > VDOT_STALE_DAYS;
}

export function formatVdotSummary(record: VdotRecord): string {
  return `${record.value.toFixed(1)} (${VDOT_SOURCE_LABELS[record.source].toLowerCase()}: ${record.detail}, ${record.effortDate})`;
}

// ---------------------------------------------------------------------------
// Daniels/Gilbert race model, the same one as the coach's `server/workspaceTools/vdot.mjs`
// (which runs on its own in a workspace, so it can't import this).
// ---------------------------------------------------------------------------

const vo2CostAt = (metersPerMinute: number) =>
  0.000104 * metersPerMinute * metersPerMinute + 0.182258 * metersPerMinute - 4.6;

/** The share of VO2max a runner can hold for `minutes`. */
const intensityFor = (minutes: number) =>
  0.2989558 * Math.exp(-0.1932605 * minutes) + 0.1894393 * Math.exp(-0.012778 * minutes) + 0.8;

/** The VDOT a race result is worth, or null outside the model's range. */
export function vdotFromRace(distanceMeters: number, seconds: number): number | null {
  if (!(distanceMeters > 0) || !(seconds > 0)) return null;
  const minutes = seconds / 60;
  const vdot = roundVdot(vo2CostAt(distanceMeters / minutes) / intensityFor(minutes));
  return vdot >= VDOT_MIN && vdot <= VDOT_MAX ? vdot : null;
}

/** The finish time a VDOT predicts for a race distance, in seconds. */
export function predictRaceSeconds(vdot: number, distanceMeters: number): number {
  // Slower finishes always need a lower VDOT, so bisect between 10 and 1 m/s.
  let fast = distanceMeters / 10 / 60;
  let slow = distanceMeters / 60;
  for (let i = 0; i < 60; i++) {
    const mid = (fast + slow) / 2;
    if (vo2CostAt(distanceMeters / mid) / intensityFor(mid) > vdot) fast = mid;
    else slow = mid;
  }
  return Math.round(((fast + slow) / 2) * 60);
}
