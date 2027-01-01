import type {
  AiModelInfo,
  AiProviderMode,
  AppSettings,
  AssessmentRecord,
  AthleteProfile,
  AuthSessionSummary,
  AuthStatusResponse,
  CoachChatMessage,
  CoachChatSession,
  CoachChatTurnResponse,
  CoachMemoriesResponse,
  CoachMemory,
  CoachMemoryCategory,
  DataSourceMode,
  DefaultWorkoutTimes,
  DeleteAllDataResponse,
  FitnessResponse,
  GarminStatus,
  HarnessActionResponse,
  HarnessesStatusResponse,
  LiveRunsSyncState,
  MacrocycleRoadmap,
  MobilePairingCodeResponse,
  MobilePairingStatusResponse,
  PushNotificationConfig,
  PushStatusResponse,
  PushSubscriptionSummary,
  PushTestResult,
  UnreadResponse,
  MeasuredCourse,
  RaceEvent,
  RunCorrection,
  RunNote,
  ScheduleConfig,
  SchedulerStatus,
  ShoeWithStats,
  SyncedRun,
  ThemeColorId,
  ThemeMode,
  VdotHistoryEntry,
  VdotRecord,
  VdotSource,
  WeeklyReportRecord,
  AdHocStrength,
  SavedWorkoutsResponse,
  WorkoutTemplate,
  WorkoutPart,
} from '../../shared/types';
import type { CourseFields } from '../../shared/courses';
import type { PlanDayChange } from '../../shared/planEditing';
import type { WorkoutEffortResponse } from '../../shared/workoutEffort';
import type { WorkoutComparisonResponse } from '../../shared/workoutComparison';

/** `null` clears a goal time, finish time or notes. */
export interface RacePayload {
  date?: string;
  distance?: string;
  name?: string;
  goalTime?: string | null;
  finishTime?: string | null;
  finishRunId?: string;
  notes?: string | null;
}

let onAuthRequiredCallback: (() => void) | null = null;

export function setOnAuthRequired(cb: (() => void) | null): void {
  onAuthRequiredCallback = cb;
}

export class AuthRequiredError extends Error {
  constructor(message = 'Authentication required') {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export class OfflineNetworkError extends Error {
  constructor(message = 'Unable to reach your SlopMiles server. Check your connection.') {
    super(message);
    this.name = 'OfflineNetworkError';
  }
}

export function isOfflineNetworkError(err: unknown): err is OfflineNetworkError {
  return err instanceof OfflineNetworkError;
}

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
      ...init,
    });
  } catch {
    throw new OfflineNetworkError();
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && data.code === 'AUTH_REQUIRED') {
      onAuthRequiredCallback?.();
      throw new AuthRequiredError(data.error || 'Authentication required');
    }
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data.code);
  }
  return data as T;
}

export const api = {
  getAuthStatus: () => apiRequest<AuthStatusResponse>('/api/auth/status'),

  redeemAuthCode: (code: string) =>
    apiRequest<{ ok: boolean; session: AuthSessionSummary | null }>('/api/auth/redeem', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),

  getWorkoutComparison: (reportId: string, workoutId: string) =>
    apiRequest<WorkoutComparisonResponse>(
      `/api/reports/${encodeURIComponent(reportId)}/workouts/${encodeURIComponent(workoutId)}/comparison`
    ),

  /** The steps of a workout started by itself, next to what was run for each. */
  getAdHocComparison: (runId: string) =>
    apiRequest<WorkoutComparisonResponse>(`/api/runs/${encodeURIComponent(runId)}/comparison`),

  getWorkoutEffort: (reportId: string, workoutId: string) =>
    apiRequest<WorkoutEffortResponse>(
      `/api/reports/${encodeURIComponent(reportId)}/workouts/${encodeURIComponent(workoutId)}/effort`
    ),

  logout: () => apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  getAuthSessions: () => apiRequest<{ sessions: AuthSessionSummary[] }>('/api/auth/sessions'),

  revokeAuthSession: (id: string) =>
    apiRequest<{ ok: boolean; sessions: AuthSessionSummary[] }>(
      `/api/auth/sessions/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  revokeOtherAuthSessions: () =>
    apiRequest<{ ok: boolean; revoked: number; sessions: AuthSessionSummary[] }>(
      '/api/auth/sessions/revoke-others',
      { method: 'POST' }
    ),

  createMobilePairingCode: (payload?: { label?: string; ttlMinutes?: number; serverUrl?: string }) =>
    apiRequest<MobilePairingCodeResponse>('/api/auth/pairing-code', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),

  getMobilePairingStatus: (id: string) =>
    apiRequest<MobilePairingStatusResponse>(
      `/api/auth/pairing-code/${encodeURIComponent(id)}`
    ),

  revokeMobilePairingCode: (id: string) =>
    apiRequest<{ ok: boolean; revoked: boolean }>(
      `/api/auth/pairing-code/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  getSettings: () => apiRequest<AppSettings>('/api/settings'),

  updateSettings: (
    payload: {
      dataSource?: DataSourceMode;
      coachEnabled?: boolean;
      /** When turning the coach on, saves the workouts planned by hand to the library first. */
      keepPlannedWorkouts?: boolean;
      aiProvider?: AiProviderMode;
      themeColor?: ThemeColorId;
      themeMode?: ThemeMode;
      agyModel?: string;
      agyChatModel?: string;
      agyReasoningEffort?: string;
      agyChatReasoningEffort?: string;
      agySummaryModel?: string;
      agySummaryReasoningEffort?: string;
      agyCliPath?: string;
      codexModel?: string;
      codexChatModel?: string;
      codexReasoningEffort?: string;
      codexChatReasoningEffort?: string;
      codexSummaryModel?: string;
      codexSummaryReasoningEffort?: string;
      codexCliPath?: string;
      piModel?: string;
      piChatModel?: string;
      piThinkingLevel?: string;
      piChatThinkingLevel?: string;
      piSummaryModel?: string;
      piSummaryThinkingLevel?: string;
      piCliPath?: string;
      claudeModel?: string;
      claudeChatModel?: string;
      claudeEffort?: string;
      claudeChatEffort?: string;
      claudeSummaryModel?: string;
      claudeSummaryEffort?: string;
      claudeCliPath?: string;
      athlete?: Partial<AthleteProfile>;
      schedule?: Partial<ScheduleConfig>;
      defaultWorkoutTimes?: Partial<DefaultWorkoutTimes>;
      notifications?: Partial<PushNotificationConfig>;
      onboardingCompleted?: boolean;
    },
    options?: { keepalive?: boolean }
  ) =>
    apiRequest<{
      settings: AppSettings;
      scheduler: SchedulerStatus;
      updatedReports?: WeeklyReportRecord[];
    }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
      keepalive: options?.keepalive,
    }),

  listProviderModels: (
    provider: AiProviderMode
  ): Promise<{ models: AiModelInfo[]; live: boolean; error?: string }> => {
    const endpoint =
      provider === 'codex_cli'
        ? '/api/codex/models'
        : provider === 'pi_cli'
          ? '/api/pi/models'
          : provider === 'claude_cli'
            ? '/api/claude/models'
            : '/api/agy/models';
    return apiRequest<{ models: AiModelInfo[]; live: boolean; error?: string }>(endpoint);
  },

  getHarnesses: (options?: { checkUpdates?: boolean }) =>
    apiRequest<HarnessesStatusResponse>(
      `/api/harnesses${options?.checkUpdates ? '?checkUpdates=true' : ''}`
    ),

  installHarness: (provider: AiProviderMode, options?: { select?: boolean }) =>
    apiRequest<HarnessActionResponse>(`/api/harnesses/${encodeURIComponent(provider)}/install`, {
      method: 'POST',
      body: JSON.stringify(options?.select ? { select: true } : {}),
    }),

  updateHarness: (provider: AiProviderMode) =>
    apiRequest<HarnessActionResponse>(`/api/harnesses/${encodeURIComponent(provider)}/update`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  uninstallHarness: (provider: AiProviderMode) =>
    apiRequest<HarnessActionResponse>(`/api/harnesses/${encodeURIComponent(provider)}`, {
      method: 'DELETE',
    }),

  getLiveRuns: (force = false) =>
    apiRequest<
      LiveRunsSyncState & {
        autoAmendmentStarted?: boolean;
        updatedReports?: WeeklyReportRecord[];
        deletedRunIds?: string[];
      }
    >(`/api/runs/live${force ? '?force=true' : ''}`),

  getRuns: (params?: { source?: DataSourceMode; startDate?: string; endDate?: string }) => {
    const qs = new URLSearchParams();
    if (params?.source) qs.set('source', params.source);
    if (params?.startDate) qs.set('startDate', params.startDate);
    if (params?.endDate) qs.set('endDate', params.endDate);
    const query = qs.toString();
    return apiRequest<{
      source: DataSourceMode;
      runs: SyncedRun[];
      totalCount: number;
      liveSync: LiveRunsSyncState | null;
      adHocStrength: AdHocStrength[];
    }>(
      `/api/runs${query ? `?${query}` : ''}`
    );
  },

  saveRunCorrection: (
    runId: string,
    payload: { distanceMeters: number; reason?: string }
  ) =>
    apiRequest<{
      ok: boolean;
      correction: RunCorrection;
      corrections: RunCorrection[];
      liveSync: LiveRunsSyncState | null;
      runs?: SyncedRun[];
      updatedReports?: WeeklyReportRecord[];
      autoAmendmentStarted?: boolean;
    }>(`/api/run-corrections/${encodeURIComponent(runId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteRunCorrection: (runId: string) =>
    apiRequest<{
      ok: boolean;
      corrections: RunCorrection[];
      liveSync: LiveRunsSyncState | null;
      runs?: SyncedRun[];
      updatedReports?: WeeklyReportRecord[];
      autoAmendmentStarted?: boolean;
    }>(`/api/run-corrections/${encodeURIComponent(runId)}`, {
      method: 'DELETE',
    }),

  /** Adds a note to a run, or rewrites the note `noteId`. */
  saveRunNote: (runId: string, noteId: string | null, content: string) =>
    apiRequest<{
      note: RunNote;
      notes: RunNote[];
      liveSync: LiveRunsSyncState | null;
      runs?: SyncedRun[];
    }>(
      noteId
        ? `/api/run-notes/${encodeURIComponent(noteId)}`
        : `/api/runs/${encodeURIComponent(runId)}/notes`,
      {
        method: noteId ? 'PUT' : 'POST',
        body: JSON.stringify({ content }),
      }
    ),

  deleteRunNote: (id: string) =>
    apiRequest<{
      ok: boolean;
      notes: RunNote[];
      liveSync: LiveRunsSyncState | null;
      runs?: SyncedRun[];
    }>(`/api/run-notes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getShoes: () => apiRequest<{ shoes: ShoeWithStats[] }>('/api/shoes'),

  createShoe: (payload: {
    name: string;
    brand?: string;
    initialDistanceMeters?: number;
    maxDistanceMeters?: number | null;
    notes?: string;
    accentColor?: string;
    imageDataUrl?: string;
  }) =>
    apiRequest<{ shoe: ShoeWithStats; shoes: ShoeWithStats[] }>('/api/shoes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateShoe: (
    id: string,
    payload: {
      name?: string;
      brand?: string | null;
      initialDistanceMeters?: number;
      maxDistanceMeters?: number | null;
      retired?: boolean;
      notes?: string | null;
      accentColor?: string | null;
      imageDataUrl?: string;
      removeImage?: boolean;
    }
  ) =>
    apiRequest<{ shoe: ShoeWithStats; shoes: ShoeWithStats[] }>(
      `/api/shoes/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  reorderShoes: (shoeIds: string[]) =>
    apiRequest<{ shoes: ShoeWithStats[] }>('/api/shoes/order', {
      method: 'PUT',
      body: JSON.stringify({ shoeIds }),
    }),

  deleteShoe: (id: string) =>
    apiRequest<{
      ok: boolean;
      shoes: ShoeWithStats[];
      liveSync: LiveRunsSyncState | null;
      runs?: SyncedRun[];
    }>(`/api/shoes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  uploadShoeImage: (id: string, imageDataUrl: string) =>
    apiRequest<{ shoe: ShoeWithStats; shoes: ShoeWithStats[] }>(
      `/api/shoes/${encodeURIComponent(id)}/image`,
      {
        method: 'PUT',
        body: JSON.stringify({ imageDataUrl }),
      }
    ),

  deleteShoeImage: (id: string) =>
    apiRequest<{ ok: boolean; shoe: ShoeWithStats; shoes: ShoeWithStats[] }>(
      `/api/shoes/${encodeURIComponent(id)}/image`,
      {
        method: 'DELETE',
      }
    ),

  setRunShoe: (runId: string, shoeId: string | null) =>
    apiRequest<{
      ok: boolean;
      runId: string;
      shoeId: string | null;
      shoes: ShoeWithStats[];
      liveSync: LiveRunsSyncState | null;
      runs?: SyncedRun[];
    }>(`/api/runs/${encodeURIComponent(runId)}/shoe`, {
      method: 'PUT',
      body: JSON.stringify({ shoeId }),
    }),

  getRaces: () => apiRequest<{ races: RaceEvent[] }>('/api/races'),

  createRace: (payload: RacePayload & { date: string; distance: string }) =>
    apiRequest<{ race: RaceEvent; races: RaceEvent[] }>('/api/races', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /** Fields left out keep their stored value. */
  updateRace: (id: string, payload: RacePayload) =>
    apiRequest<{ race: RaceEvent; races: RaceEvent[] }>(`/api/races/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteRace: (id: string) =>
    apiRequest<{ ok: boolean; races: RaceEvent[] }>(`/api/races/${id}`, {
      method: 'DELETE',
    }),

  getCourses: () => apiRequest<{ courses: MeasuredCourse[] }>('/api/courses'),

  createCourse: (payload: CourseFields) =>
    apiRequest<{ course: MeasuredCourse; courses: MeasuredCourse[] }>('/api/courses', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /** Workouts still to be run on the course get the changes too. */
  updateCourse: (id: string, payload: CourseFields) =>
    apiRequest<{ course: MeasuredCourse; courses: MeasuredCourse[] }>(`/api/courses/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteCourse: (id: string) =>
    apiRequest<{ ok: boolean; courses: MeasuredCourse[] }>(`/api/courses/${id}`, {
      method: 'DELETE',
    }),

  getUnread: () => apiRequest<UnreadResponse>('/api/unread'),

  markReportRead: (id: string) =>
    apiRequest<UnreadResponse>(`/api/reports/${encodeURIComponent(id)}/read`, { method: 'POST' }),

  markAssessmentRead: (id: string) =>
    apiRequest<UnreadResponse>(`/api/assessments/${encodeURIComponent(id)}/read`, {
      method: 'POST',
    }),

  getSavedWorkouts: () => apiRequest<SavedWorkoutsResponse>('/api/saved-workouts'),

  /** Adds a workout to the library, or changes the one with this ID. */
  saveWorkout: (id: string, workout: WorkoutTemplate, lastUsedAt?: string) =>
    apiRequest<SavedWorkoutsResponse>(`/api/saved-workouts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ workout, ...(lastUsedAt ? { lastUsedAt } : {}) }),
    }),

  deleteSavedWorkout: (id: string) =>
    apiRequest<SavedWorkoutsResponse>(`/api/saved-workouts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  /** Changes days of the plan, all of them or none. */
  changePlanDays: (days: PlanDayChange[]) =>
    apiRequest<{ reports: WeeklyReportRecord[] }>('/api/plan-days', {
      method: 'PUT',
      body: JSON.stringify({ days }),
    }),

  getReports: () => apiRequest<{ reports: WeeklyReportRecord[] }>('/api/reports'),

  generateReview: (opts?: { lookbackDays?: number }) =>
    apiRequest<{
      report: WeeklyReportRecord;
      assessment?: AssessmentRecord;
      roadmap?: MacrocycleRoadmap;
      scheduler: SchedulerStatus;
    }>('/api/reviews/generate', {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),

  getAssessments: () =>
    apiRequest<{
      assessments: AssessmentRecord[];
      roadmaps?: MacrocycleRoadmap[];
    }>('/api/assessments'),

  answerFollowUpQuestions: (
    reportId: string,
    answers: Array<{ questionId: string; answer: string }>,
    opts?: { updatePlan?: boolean }
  ) =>
    apiRequest<{
      report: WeeklyReportRecord;
      amendmentStarted: boolean;
      scheduler: SchedulerStatus;
    }>(`/api/reports/${reportId}/follow-up-answers`, {
      method: 'POST',
      body: JSON.stringify({ answers, updatePlan: opts?.updatePlan ?? true }),
    }),

  updateWorkoutCompletion: (
    reportId: string,
    workoutId: string,
    patch: {
      completed?: boolean;
      strengthCompleted?: boolean;
      athleteNotes?: string;
      scheduledTime?: string | null;
      skip?: Partial<Record<WorkoutPart, boolean>>;
    }
  ) =>
    apiRequest<{ report: WeeklyReportRecord }>(
      `/api/reports/${reportId}/workouts/${workoutId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  getSchedulerStatus: () => apiRequest<SchedulerStatus>('/api/scheduler/status'),

  getPushStatus: () => apiRequest<PushStatusResponse>('/api/push/status'),

  updatePushConfig: (patch: Partial<PushNotificationConfig>) =>
    apiRequest<{ config: PushNotificationConfig; settings: AppSettings }>('/api/push/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  subscribePush: (payload: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    isStandalone?: boolean;
    label?: string;
  }) =>
    apiRequest<{
      subscription: PushSubscriptionSummary;
      subscriptions: PushSubscriptionSummary[];
    }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  unsubscribePush: (payload: { endpoint?: string; id?: string }) =>
    apiRequest<{
      ok: boolean;
      removed: boolean;
      subscriptions: PushSubscriptionSummary[];
    }>('/api/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deletePushSubscription: (id: string) =>
    apiRequest<{ ok: boolean; subscriptions: PushSubscriptionSummary[] }>(
      `/api/push/subscriptions/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  sendTestPush: (endpoint?: string) =>
    apiRequest<PushTestResult & { subscriptions?: PushSubscriptionSummary[] }>('/api/push/test', {
      method: 'POST',
      body: JSON.stringify(endpoint ? { endpoint } : {}),
    }),

  getCoachChat: (sessionId?: string) =>
    apiRequest<{
      sessions: CoachChatSession[];
      activeSessionId: string | null;
      messages: CoachChatMessage[];
      memories: CoachMemory[];
      races: RaceEvent[];
    }>(`/api/coach/chat${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''}`),

  getCoachSessions: () => apiRequest<{ sessions: CoachChatSession[] }>('/api/coach/sessions'),

  markCoachSessionRead: (id: string) =>
    apiRequest<{ sessions: CoachChatSession[] }>(
      `/api/coach/sessions/${encodeURIComponent(id)}/read`,
      { method: 'POST' }
    ),

  updateCoachSession: (id: string, payload: { title?: string; archived?: boolean }) =>
    apiRequest<{ session: CoachChatSession; sessions: CoachChatSession[] }>(
      `/api/coach/sessions/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  deleteCoachSession: (id: string) =>
    apiRequest<{ ok: boolean; sessions: CoachChatSession[] }>(
      `/api/coach/sessions/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  sendCoachMessage: (payload: {
    message: string;
    sessionId?: string;
    /** Lets the turn be followed and stopped while it runs. */
    turnId?: string;
    /** This client marks replies read once they are on screen, so new ones can start unread. */
    tracksUnread?: boolean;
    allowDemoFallback?: boolean;
  }) =>
    apiRequest<{
      session: CoachChatSession;
      sessions: CoachChatSession[];
      userMessage: CoachChatMessage;
      assistantMessage: CoachChatMessage;
      /** Earlier proposals this reply replaced (now status 'superseded'). */
      supersededMessages?: CoachChatMessage[];
      updatedReport: WeeklyReportRecord | null;
      memories: CoachMemory[];
      races: RaceEvent[];
      liveSync?: LiveRunsSyncState | null;
      currentVdot?: VdotRecord | null;
    }>('/api/coach/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getCoachTurn: (turnId: string) =>
    apiRequest<CoachChatTurnResponse>(`/api/coach/chat/turns/${encodeURIComponent(turnId)}`),

  stopCoachTurn: (turnId: string) =>
    apiRequest<{ stopped: boolean }>(`/api/coach/chat/turns/${encodeURIComponent(turnId)}/stop`, {
      method: 'POST',
    }),

  applyCoachProposal: (messageId: string) =>
    apiRequest<{
      message: CoachChatMessage;
      updatedReport: WeeklyReportRecord | null;
      updatedRoadmap?: MacrocycleRoadmap | null;
      races: RaceEvent[];
      memories: CoachMemory[];
      liveSync: LiveRunsSyncState | null;
      autoAmendmentStarted?: boolean;
    }>(`/api/coach/chat/messages/${encodeURIComponent(messageId)}/apply`, {
      method: 'POST',
    }),

  discardCoachProposal: (messageId: string) =>
    apiRequest<{ message: CoachChatMessage }>(
      `/api/coach/chat/messages/${encodeURIComponent(messageId)}/discard`,
      {
        method: 'POST',
      }
    ),

  getFitness: () => apiRequest<FitnessResponse>('/api/fitness'),

  saveVdot: (payload: {
    value: number;
    source?: VdotSource;
    detail?: string;
    effortDate?: string;
    runId?: string;
  }) =>
    apiRequest<{ currentVdot: VdotRecord; history: VdotHistoryEntry[] }>('/api/vdot', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  clearVdot: () =>
    apiRequest<{ currentVdot: null; history: VdotHistoryEntry[] }>('/api/vdot', {
      method: 'DELETE',
    }),

  listCoachMemories: () => apiRequest<CoachMemoriesResponse>('/api/coach/memories'),

  createCoachMemory: (payload: { content: string; category: CoachMemoryCategory }) =>
    apiRequest<CoachMemoriesResponse & { memory: CoachMemory }>('/api/coach/memories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCoachMemory: (id: string, payload: { content: string; category: CoachMemoryCategory }) =>
    apiRequest<CoachMemoriesResponse & { memory: CoachMemory }>(`/api/coach/memories/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteCoachMemory: (id: string) =>
    apiRequest<CoachMemoriesResponse & { ok: boolean }>(`/api/coach/memories/${id}`, {
      method: 'DELETE',
    }),

  restoreCoachMemory: (id: string) =>
    apiRequest<CoachMemoriesResponse & { memory: CoachMemory }>(`/api/coach/memories/${id}/restore`, {
      method: 'POST',
    }),

  deleteAllData: () =>
    apiRequest<DeleteAllDataResponse>('/api/data', {
      method: 'DELETE',
    }),

  getGarminStatus: () => apiRequest<{ status: GarminStatus }>('/api/garmin/status'),

  garminConnect: (payload: { apiKey: string; enable?: boolean }) =>
    apiRequest<{ ok: boolean; status: GarminStatus; settings: AppSettings }>(
      '/api/garmin/connect',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  garminDisconnect: () =>
    apiRequest<{ ok: boolean; status: GarminStatus; settings: AppSettings }>(
      '/api/garmin/disconnect',
      { method: 'POST' }
    ),

  garminSync: (options?: { fullHistory?: boolean }) =>
    apiRequest<{
      ok: boolean;
      synced: { workoutsUpserted: number; runsUpserted: number; dailyMetricsUpserted: number };
      status: GarminStatus;
      settings: AppSettings;
      updatedReports?: WeeklyReportRecord[];
      autoAmendmentStarted?: boolean;
    }>('/api/garmin/sync', {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    }),

  deleteGarminData: () =>
    apiRequest<{
      ok: boolean;
      deleted: { workouts: number; dailyMetrics: number; runs: number };
      status: GarminStatus;
      settings: AppSettings;
    }>('/api/garmin/data', {
      method: 'DELETE',
    }),
};
