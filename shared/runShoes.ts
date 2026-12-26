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

/** A `#rrggbb` color in lower case, or null for anything else. */
export function normalizeAccentColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  return match ? `#${match[1].toLowerCase()}` : null;
}

/** The least forgiving surfaces of all the themes, and WCAG's contrast for graphics. */
const LIGHT_SURFACE = '#f5f2eb';
const DARK_SURFACE = '#2b2026';
const MIN_ACCENT_CONTRAST = 3;

const hexChannels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

export function colorContrast(a: string, b: string): number {
  const [x, y] = [a, b].map((hex) => {
    const [r, g, bl] = hexChannels(hex).map((channel) => {
      const c = channel / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  });
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function shadeUntilVisible(hex: string, toward: number, surface: string): string {
  for (let step = 0; step <= 20; step++) {
    const mixed = `#${hexChannels(hex)
      .map((c) => Math.round(c + ((toward - c) * step) / 20).toString(16).padStart(2, '0'))
      .join('')}`;
    if (colorContrast(mixed, surface) >= MIN_ACCENT_CONTRAST) return mixed;
  }
  return hex;
}

/**
 * Shades of a shoe's own color that show against the app's surfaces: a black shoe's accent is lifted
 * in dark mode and a pale one is darkened in light mode. As `ShoeAccent` in the iOS app.
 */
export function shoeAccentShades(hex: string): { light: string; dark: string } {
  return {
    light: shadeUntilVisible(hex, 0, LIGHT_SURFACE),
    dark: shadeUntilVisible(hex, 255, DARK_SURFACE),
  };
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
