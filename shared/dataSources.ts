import type { DataSourceMode } from './types.js';

export const DATA_SOURCES: readonly DataSourceMode[] = ['demo', 'strava_api', 'apple_health'];

export function isDataSourceMode(value: unknown): value is DataSourceMode {
  return typeof value === 'string' && (DATA_SOURCES as readonly string[]).includes(value);
}

/**
 * Data sources whose plans, reviews, assessments and roadmaps form one history. Strava and
 * Apple Health are both the athlete's real training, so switching between them keeps the plan;
 * demo data has a history of its own.
 */
export function historySourcesFor(source: DataSourceMode): DataSourceMode[] {
  return source === 'demo' ? ['demo'] : ['strava_api', 'apple_health'];
}

/** True when records from `a` belong to the same history as `b` (see historySourcesFor). */
export function sharesHistory(
  a: DataSourceMode | string | null | undefined,
  b: DataSourceMode | string | null | undefined
): boolean {
  if (!a || !b) return true;
  if (a === b) return true;
  return (a === 'demo') === (b === 'demo');
}

/**
 * Which source to read runs from for a record saved under `recordSource`: the active source
 * when both share a history (a Strava-era review amended after switching to Apple Health reads
 * Apple Health runs), otherwise the record's own.
 */
export function runSourceForRecord(
  recordSource: DataSourceMode,
  activeSource: DataSourceMode
): DataSourceMode {
  return sharesHistory(recordSource, activeSource) ? activeSource : recordSource;
}

export function dataSourceLabel(source: DataSourceMode | string | null | undefined): string {
  switch (source) {
    case 'strava_api':
      return 'Strava';
    case 'apple_health':
      return 'Apple Health';
    default:
      return 'Demo';
  }
}
