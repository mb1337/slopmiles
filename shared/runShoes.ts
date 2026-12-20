import type { RunShoeAssignment, Shoe, ShoeWithStats, SyncedRun } from './types.js';
import { getRunLocalDateIso } from './workoutUtils.js';

export function stripRunShoe(run: SyncedRun): SyncedRun {
  if (run.shoeId === undefined) return run;
  const { shoeId: _removed, ...rest } = run;
  return rest;
}

export function applyRunShoes(
  runs: SyncedRun[],
  assignments: ReadonlyArray<Pick<RunShoeAssignment, 'runId' | 'shoeId'>>
): SyncedRun[] {
  if (runs.length === 0) return [];
  const byRunId = new Map<string, string>();
  for (const row of assignments) {
    if (row.runId && row.shoeId) {
      byRunId.set(row.runId, row.shoeId);
    }
  }
  return runs.map((run) => {
    const shoeId = byRunId.get(run.id);
    if (!shoeId) return stripRunShoe(run);
    return {
      ...run,
      shoeId,
    };
  });
}

/** Label for a shoe whose name is optional: name, then brand, then a generic fallback. */
export function shoeDisplayName(shoe: Pick<Shoe, 'name' | 'brand'>): string {
  return shoe.name?.trim() || shoe.brand?.trim() || 'Shoe';
}

export function buildShoeImageUrl(shoe: Pick<Shoe, 'id' | 'hasImage' | 'imageUpdatedAt'>): string | null {
  if (!shoe.hasImage) return null;
  const base = `/api/shoes/${encodeURIComponent(shoe.id)}/image`;
  return shoe.imageUpdatedAt ? `${base}?v=${encodeURIComponent(shoe.imageUpdatedAt)}` : base;
}

export function computeShoesWithStats(
  shoes: ReadonlyArray<Shoe>,
  runs: ReadonlyArray<SyncedRun>,
  timezone?: string
): ShoeWithStats[] {
  const statsByShoeId = new Map<
    string,
    { loggedDistanceMeters: number; runsCount: number; lastUsedDate?: string }
  >();

  for (const run of runs) {
    const shoeId = run.shoeId;
    if (!shoeId) continue;
    const distance =
      typeof run.distanceMeters === 'number' && Number.isFinite(run.distanceMeters) && run.distanceMeters > 0
        ? run.distanceMeters
        : 0;
    const localDate = getRunLocalDateIso(run.startDate, timezone, run.startDateLocal) || undefined;
    const existing = statsByShoeId.get(shoeId);
    if (existing) {
      existing.loggedDistanceMeters += distance;
      existing.runsCount += 1;
      if (localDate && (!existing.lastUsedDate || localDate > existing.lastUsedDate)) {
        existing.lastUsedDate = localDate;
      }
    } else {
      statsByShoeId.set(shoeId, {
        loggedDistanceMeters: distance,
        runsCount: 1,
        lastUsedDate: localDate,
      });
    }
  }

  return shoes.map((shoe) => {
    const stats = statsByShoeId.get(shoe.id);
    const loggedDistanceMeters = Math.round((stats?.loggedDistanceMeters ?? 0) * 100) / 100;
    const initialDistanceMeters =
      Number.isFinite(shoe.initialDistanceMeters) && shoe.initialDistanceMeters > 0
        ? shoe.initialDistanceMeters
        : 0;
    const totalDistanceMeters = Math.round((initialDistanceMeters + loggedDistanceMeters) * 100) / 100;
    return {
      ...shoe,
      initialDistanceMeters,
      loggedDistanceMeters,
      totalDistanceMeters,
      runsCount: stats?.runsCount ?? 0,
      ...(stats?.lastUsedDate ? { lastUsedDate: stats.lastUsedDate } : {}),
    };
  });
}

/** Active shoes in rotation order, then retired shoes, most recently retired first. */
export function sortShoesForDisplay<T extends Shoe>(shoes: ReadonlyArray<T>): T[] {
  return [...shoes].sort((a, b) => {
    if (a.retired !== b.retired) return a.retired ? 1 : -1;
    if (a.retired) {
      const byRetired = (b.retiredAt ?? b.updatedAt).localeCompare(a.retiredAt ?? a.updatedAt);
      if (byRetired !== 0) return byRetired;
    } else {
      const byOrder = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
      if (byOrder !== 0) return byOrder;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });
}
