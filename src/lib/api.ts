import type {
  AgyModelInfo,
  AiProviderMode,
  AppSettings,
  AthleteProfile,
  DataSourceMode,
  LiveRunsSyncState,
  McpConfig,
  RaceEvent,
  ScheduleConfig,
  SchedulerStatus,
  StravaRun,
  ThemeColorId,
  WeeklyReportRecord,
} from '../../shared/types';

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getSettings: () => apiRequest<AppSettings>('/api/settings'),

  updateSettings: (payload: {
    dataSource?: DataSourceMode;
    aiProvider?: AiProviderMode;
    themeColor?: ThemeColorId;
    agyModel?: string;
    agyCliPath?: string;
    geminiModel?: string;
    athlete?: Partial<AthleteProfile>;
    schedule?: Partial<ScheduleConfig>;
    mcp?: Partial<McpConfig>;
    secrets?: {
      geminiApiKey?: string;
      stravaClientId?: string;
      stravaClientSecret?: string;
      stravaRefreshToken?: string;
    };
  }) =>
    apiRequest<{ settings: AppSettings; scheduler: SchedulerStatus }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  listAgyModels: () =>
    apiRequest<{ models: AgyModelInfo[]; live: boolean; error?: string }>('/api/agy/models'),

  getStravaAuthUrl: () => apiRequest<{ url: string; callbackUrl: string }>('/api/strava/auth-url'),

  testStrava: () =>
    apiRequest<{
      ok: boolean;
      athleteName: string;
      recentRuns7d: number;
      recentRuns30d: number;
      latestRun: {
        name: string;
        startDate: string;
        distanceMeters: number;
        movingTimeSeconds: number;
      } | null;
      settings: AppSettings;
    }>('/api/strava/test', { method: 'POST' }),

  disconnectStrava: () =>
    apiRequest<{ settings: AppSettings }>('/api/strava/disconnect', { method: 'POST' }),

  testMcp: () =>
    apiRequest<{ ok: boolean; tools: Array<{ name: string; description?: string }> }>(
      '/api/mcp/test',
      { method: 'POST' }
    ),

  getLiveRuns: (force = false) =>
    apiRequest<LiveRunsSyncState>(`/api/runs/live${force ? '?force=true' : ''}`),

  getRuns: (days?: number) =>
    apiRequest<{ source: DataSourceMode; lookbackDays: number; runs: StravaRun[] }>(
      `/api/runs${days ? `?days=${days}` : ''}`
    ),

  getRaces: () => apiRequest<{ races: RaceEvent[] }>('/api/races'),

  createRace: (payload: {
    date: string;
    distance: string;
    name?: string;
    goalTime?: string;
    notes?: string;
  }) =>
    apiRequest<{ race: RaceEvent; races: RaceEvent[] }>('/api/races', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateRace: (
    id: string,
    payload: {
      date: string;
      distance: string;
      name?: string;
      goalTime?: string;
      notes?: string;
    }
  ) =>
    apiRequest<{ race: RaceEvent; races: RaceEvent[] }>(`/api/races/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteRace: (id: string) =>
    apiRequest<{ ok: boolean; races: RaceEvent[] }>(`/api/races/${id}`, {
      method: 'DELETE',
    }),

  getReports: () => apiRequest<{ reports: WeeklyReportRecord[] }>('/api/reports'),

  generateReview: (opts?: { allowDemoFallback?: boolean; lookbackDays?: number }) =>
    apiRequest<{ report: WeeklyReportRecord; scheduler: SchedulerStatus }>(
      '/api/reviews/generate',
      {
        method: 'POST',
        body: JSON.stringify(opts ?? { allowDemoFallback: true }),
      }
    ),

  toggleWorkout: (reportId: string, workoutId: string, completed: boolean, athleteNotes?: string) =>
    apiRequest<{ report: WeeklyReportRecord }>(
      `/api/reports/${reportId}/workouts/${workoutId}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ completed, athleteNotes }),
      }
    ),

  deleteReport: (id: string) =>
    apiRequest<{ ok: boolean }>(`/api/reports/${id}`, { method: 'DELETE' }),

  getSchedulerStatus: () => apiRequest<SchedulerStatus>('/api/scheduler/status'),
};
