import type { HealthLap, HealthRunSummary, RunSplit, StravaRun, UnitPreference } from './types.js';

/** One row of a run's segment, lap or split list. */
export interface BreakdownRow {
  n: number;
  seconds: number;
  meters?: number;
  speedMps?: number;
  heartRate?: number;
  /** Climbing within the row when known, otherwise the net change (Strava splits). */
  elevationMeters?: number;
}

export interface BreakdownSection {
  kind: 'segments' | 'laps' | 'splits';
  rows: BreakdownRow[];
}

/**
 * The watch laps a run card lists, or undefined when there are fewer than two. The watch can log
 * kilometer and mile segments side by side (tagged `unit`); this keeps the athlete's units, or the
 * other series when that is all there is.
 */
export function lapsForUnits(health: HealthRunSummary | undefined, units: UnitPreference): HealthLap[] | undefined {
  const laps = health?.laps;
  if (!laps?.length) return undefined;
  const tagged = laps.flatMap((l) => (l.unit ? [l.unit] : []));
  const unit = tagged.includes(units) ? units : tagged[0];
  const shown = unit ? laps.filter((l) => l.unit === unit) : laps;
  return shown.length > 1 ? shown : undefined;
}

/** Splits in the athlete's units: per mile when known and wanted, otherwise per kilometer. */
export function splitsForUnits(run: StravaRun, units: UnitPreference): RunSplit[] | undefined {
  const splits = units === 'mi' && run.mileSplits?.length ? run.mileSplits : run.splits;
  return splits?.length ? splits : undefined;
}

/**
 * What a run card lists under the run: the watch's laps or segments, then distance splits. Splits
 * are left out when the watch's segments are shown, since those already break the run down by distance.
 */
export function runBreakdown(run: StravaRun, units: UnitPreference): BreakdownSection[] {
  const sections: BreakdownSection[] = [];
  const laps = lapsForUnits(run.health, units);
  if (laps) {
    sections.push({
      kind: laps[0].kind === 'segment' ? 'segments' : 'laps',
      rows: laps.map((l) => ({
        n: l.index,
        seconds: l.durationSeconds,
        meters: l.distanceMeters,
        speedMps: l.averageSpeedMps,
        heartRate: l.averageHeartrate,
        elevationMeters: l.elevationGainMeters,
      })),
    });
  }
  const splits = sections[0]?.kind === 'segments' ? undefined : splitsForUnits(run, units);
  if (splits) {
    sections.push({
      kind: 'splits',
      rows: splits.map((s) => ({
        n: s.splitNumber,
        seconds: s.elapsedSeconds,
        meters: s.distanceMeters,
        speedMps: s.averageSpeedMps,
        heartRate: s.averageHeartrate,
        elevationMeters: s.elevationGainMeters ?? s.elevationDiffMeters,
      })),
    });
  }
  return sections;
}
