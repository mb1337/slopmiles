import type { AppSettings, DataSourceMode, HealthDataSource, WeeklyReportRecord } from './types.js';

export const DATA_SOURCES: readonly DataSourceMode[] = ['demo', 'apple_health', 'garmin'];

export function isDataSourceMode(value: unknown): value is DataSourceMode {
  return typeof value === 'string' && (DATA_SOURCES as readonly string[]).includes(value);
}

export function isHealthDataSource(value: unknown): value is HealthDataSource {
  return value === 'apple_health' || value === 'garmin';
}

/**
 * Data sources whose plans, reviews, assessments and roadmaps form one history. Apple Health and
 * Garmin are the athlete's real training; demo data has a history of its own.
 */
export function historySourcesFor(source: DataSourceMode): DataSourceMode[] {
  return source === 'demo' ? ['demo'] : ['apple_health', 'garmin'];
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
 * when both share a history, otherwise the record's own.
 */
export function runSourceForRecord(
  recordSource: DataSourceMode,
  activeSource: DataSourceMode
): DataSourceMode {
  return sharesHistory(recordSource, activeSource) ? activeSource : recordSource;
}

/** Plans and written reviews are shared, but the coach must count runs from only one source. */
export function reportsForCoach(reports: WeeklyReportRecord[], source: DataSourceMode): WeeklyReportRecord[] {
  return reports.filter((report) => sharesHistory(report.dataSource, source)).map((report) => ({
    ...report,
    runsSnapshot: report.runsSnapshot.filter((run) => run.source === source),
  }));
}

/** Whether runs reach the app by themselves. If not, planned runs are checked off by hand. */
export function receivesRuns(
  settings: Pick<AppSettings, 'dataSource' | 'appleHealth' | 'garmin'>
): boolean {
  switch (settings.dataSource) {
    case 'apple_health':
      return Boolean(settings.appleHealth?.hasData);
    case 'garmin':
      return Boolean(settings.garmin?.connected || settings.garmin?.hasData);
    case 'demo':
      return true;
  }
}

export function dataSourceLabel(source: DataSourceMode | string | null | undefined): string {
  switch (source) {
    case 'demo':
      return 'Demo';
    case 'garmin':
      return 'Garmin';
    default:
      return 'Apple Health';
  }
}

export function watchLabelForSource(source: DataSourceMode | string | null | undefined): string {
  switch (source) {
    case 'garmin':
      return 'Garmin';
    case 'apple_health':
      return 'Apple Watch';
    default:
      return 'Watch';
  }
}
