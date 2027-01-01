import { dataSourceLabel, sharesHistory } from '../shared/dataSources';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LogOut, Moon, RefreshCw, Sun, WifiOff, X } from 'lucide-react';
import type {
  AdHocStrength,
  AppSettings,
  AssessmentRecord,
  LiveRunsSyncState,
  MacrocycleRoadmap,
  RaceEvent,
  ScheduleConfig,
  SchedulerStatus,
  ShoeWithStats,
  SyncedRun,
  ThemeColorId,
  UnreadResponse,
  WeeklyReportRecord,
  WorkoutPart,
} from '../shared/types';
import { computeShoesWithStats, sortShoesForDisplay } from '../shared/runShoes';
import type { PlanDayChange } from '../shared/planEditing';
import { mergeRunsById } from '../shared/trainingWeeks';
import {
  api,
  ApiError,
  AuthRequiredError,
  isOfflineNetworkError,
  setOnAuthRequired,
} from './lib/api';
import { getScrollBehavior } from './lib/browser';
import { countHandBuilt } from './lib/planDays';
import { clearCoachDraft } from './lib/coachDraft';
import { lazyView } from './lib/lazyView';
import { useHideOnScroll } from './lib/hideOnScroll';
import { useMobileKeyboard } from './lib/mobileKeyboard';
import {
  buildOfflineCurrentWeekSnapshot,
  clearAllOfflineState,
  loadOfflineSnapshot,
  saveOfflineSnapshot,
} from './lib/offlineCache';
import {
  clearAppBadge,
  clearPwaCaches,
  closeNotifications,
  unsubscribeCurrentDeviceFromPush,
} from './lib/pwa';
import {
  formatShortDate,
  formatTimeAgo,
  getTodayIsoInTimezone,
} from './lib/format';
import {
  applyTheme,
  applyThemeMode,
  getNextQuickToggleThemeMode,
  getThemePalette,
  useResolvedThemeMode,
} from './lib/themes';
import { MascotImage } from './components/MascotImage';
import { NavIcon } from './components/NavIcons';
import { UnreadDot } from './components/UnreadDot';
import type { NavIconId } from '../shared/navIcons';
import { SETTINGS_TABS, type SettingsTab } from './lib/settingsTabs';
import type { ShoeFormSubmitPayload } from './components/ShoeFormDialog';
import {
  WeeklyReviewLoadingBanner,
  type LoadingBannerMode,
} from './components/WeeklyReviewLoadingBanner';

const RoadmapView = lazyView(() => import('./components/RoadmapView').then((m) => m.RoadmapView));
const CoachChatView = lazyView(() => import('./components/CoachChatView').then((m) => m.CoachChatView));
const LoginView = lazyView(() => import('./components/LoginView').then((m) => m.LoginView));
const RacesView = lazyView(() => import('./components/RacesView').then((m) => m.RacesView));
const SettingsView = lazyView(() => import('./components/SettingsView').then((m) => m.SettingsView));
const OnboardingView = lazyView(() => import('./components/OnboardingView').then((m) => m.OnboardingView));
const WorkoutsView = lazyView(() => import('./components/workouts/WorkoutsView').then((m) => m.WorkoutsView));
const TrainingView = lazyView(() => import('./components/TrainingView').then((m) => m.TrainingView));

type TabKey = 'training' | 'workouts' | 'roadmap' | 'coach' | 'races' | 'settings';

interface AppRoute {
  tab: TabKey;
  settingsTab: SettingsTab;
  focusReview?: boolean;
}

function parseRouteFromPathname(pathname: string): AppRoute {
  const segments = pathname
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase()
    .split('/')
    .filter(Boolean);
  const first = segments[0] ?? '';

  if (first === 'reviews') {
    return { tab: 'training', settingsTab: 'general', focusReview: true };
  }
  if (first === 'roadmap' || first === 'roadmaps' || first === 'assessments' || first === 'assessment') {
    return { tab: 'roadmap', settingsTab: 'general' };
  }
  if (first === 'chat' || first === 'coach') return { tab: 'coach', settingsTab: 'general' };
  if (first === 'races') return { tab: 'races', settingsTab: 'general' };
  if (first === 'workouts') return { tab: 'workouts', settingsTab: 'general' };
  if (first === 'settings') {
    const second = segments[1] ?? '';
    if (second === 'coach') {
      return { tab: 'settings', settingsTab: 'coach' };
    }
    if (second === 'notifications' || second === 'push') {
      return { tab: 'settings', settingsTab: 'notifications' };
    }
    if (second === 'connection') {
      return { tab: 'settings', settingsTab: 'connection' };
    }
    return { tab: 'settings', settingsTab: 'general' };
  }
  return { tab: 'training', settingsTab: 'general' };
}

function routeToPathname(route: AppRoute): string {
  switch (route.tab) {
    case 'roadmap':
      return '/roadmap';
    case 'coach':
      return '/chat';
    case 'races':
      return '/races';
    case 'workouts':
      return '/workouts';
    case 'settings':
      if (route.settingsTab === 'coach') return '/settings/coach';
      if (route.settingsTab === 'notifications') return '/settings/notifications';
      if (route.settingsTab === 'connection') return '/settings/connection';
      return '/settings';
    case 'training':
    default:
      return '/';
  }
}

function getDocumentTitle(authState: 'checking' | 'authenticated' | 'unauthenticated', route: AppRoute): string {
  if (authState === 'unauthenticated') return 'Sign In | SlopMiles';
  switch (route.tab) {
    case 'roadmap':
      return 'Roadmap | SlopMiles';
    case 'coach':
      return 'Chat | SlopMiles';
    case 'races':
      return 'Races | SlopMiles';
    case 'workouts':
      return 'Workouts | SlopMiles';
    case 'settings':
      if (route.settingsTab === 'coach') return 'Coach · Settings | SlopMiles';
      if (route.settingsTab === 'notifications') return 'Notifications · Settings | SlopMiles';
      if (route.settingsTab === 'connection') return 'Connection · Settings | SlopMiles';
      return 'Settings | SlopMiles';
    case 'training':
    default:
      return 'Training | SlopMiles';
  }
}

function isPlainLeftClick(event: React.MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

function SlopMascotLogo({
  themeColor,
  size = 'md',
}: {
  themeColor?: ThemeColorId;
  size?: 'sm' | 'md';
}) {
  const resolvedMode = useResolvedThemeMode();
  const palette = getThemePalette(themeColor, resolvedMode);
  const dim = size === 'sm' ? 'h-8 w-8 rounded-xl' : 'h-10 w-10 rounded-2xl';
  return (
    <div
      className={`${dim} shrink-0 overflow-hidden shadow-xs transition-transform duration-150 motion-safe:hover:rotate-3`}
      style={{ backgroundColor: palette.highlight }}
    >
      <MascotImage
        src={palette.mascotSrc}
        avifSrc={palette.mascotAvifSrc}
        alt=""
        ariaHidden={true}
      />
    </div>
  );
}

/** True when a settings change means other runs: another source, or a Garmin sync or data deletion. */
function haveRunsChanged(prev: AppSettings, next: AppSettings): boolean {
  return (
    prev.dataSource !== next.dataSource ||
    prev.garmin?.lastSyncAt !== next.garmin?.lastSyncAt ||
    // Their time in zones and training load go by it.
    (prev.athlete.maxHeartRate ?? null) !== (next.athlete.maxHeartRate ?? null)
  );
}

function formatReviewCompletionBanner(
  report: WeeklyReportRecord,
  assessment?: AssessmentRecord,
  roadmap?: MacrocycleRoadmap,
): string | null {
  const isFirstSetup = Boolean(assessment && !report.analysis.reviewMarkdown?.trim());
  // A preview (demo fallback) isn't a success: the Training view's Preview banner explains
  // what happened and how to fix it, so don't also show a green "generated" notice.
  if (report.generatorMode === 'demo_fallback') return null;
  if (isFirstSetup) {
    const planDays = report.analysis.plan.length;
    const planDesc = planDays < 7 ? `${planDays}-day partial first plan` : 'first weekly plan';
    return `Assessment, roadmap & ${planDesc} generated by ${report.modelUsed}. View them in the Roadmap tab.`;
  }
  if (assessment || roadmap) {
    return `Weekly plan, assessment${roadmap ? ' & next roadmap' : ''} generated by ${report.modelUsed}.`;
  }
  return `New weekly plan generated by ${report.modelUsed}.`;
}

// Minimum gap between automatic refreshes when the app regains focus or visibility
const FOREGROUND_REFRESH_MIN_INTERVAL_MS = 15_000;

const NOTHING_UNREAD: UnreadResponse = { reportIds: [], assessmentIds: [] };

const NAV_ITEMS: ReadonlyArray<{
  id: TabKey;
  label: string;
  icon: NavIconId;
  /** Hidden while the coach is off. */
  needsCoach?: boolean;
}> = [
  { id: 'training', label: 'Training', icon: 'training' },
  { id: 'workouts', label: 'Workouts', icon: 'workouts' },
  { id: 'roadmap', label: 'Roadmap', icon: 'roadmap', needsCoach: true },
  { id: 'coach', label: 'Chat', icon: 'chat', needsCoach: true },
  { id: 'races', label: 'Races', icon: 'races' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];

export default function App() {
  const [route, setRoute] = useState<AppRoute>(() =>
    parseRouteFromPathname(window.location.pathname)
  );
  const tab = route.tab;
  const settingsTab = route.settingsTab;
  const [focusReviewSignal, setFocusReviewSignal] = useState(() =>
    parseRouteFromPathname(window.location.pathname).focusReview ? 1 : 0
  );
  const [focusDateSignal, setFocusDateSignal] = useState<{ date: string; seq: number } | null>(() => {
    const dateParam = new URLSearchParams(window.location.search).get('date');
    return dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
      ? { date: dateParam, seq: 1 }
      : null;
  });
  const [pendingAssessmentId, setPendingAssessmentId] = useState<string | null>(() => {
    const param = new URLSearchParams(window.location.search).get('assessment')?.trim();
    return param || null;
  });
  const [requestedChatId, setRequestedChatId] = useState<string | null>(
    () => new URLSearchParams(window.location.search).get('session')?.trim() || null
  );
  const [hasUnreadChat, setHasUnreadChat] = useState(false);
  const [unread, setUnread] = useState<UnreadResponse>(NOTHING_UNREAD);
  const [authState, setAuthState] = useState<'checking' | 'authenticated' | 'unauthenticated'>(
    'checking'
  );
  const [authRequired, setAuthRequired] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [reports, setReports] = useState<WeeklyReportRecord[]>([]);
  const [assessments, setAssessments] = useState<AssessmentRecord[]>([]);
  const [roadmaps, setRoadmaps] = useState<MacrocycleRoadmap[]>([]);
  const [selectedMacrocycleId, setSelectedMacrocycleId] = useState<string | null>(null);
  const [persistedRuns, setPersistedRuns] = useState<SyncedRun[]>([]);
  const [adHocStrength, setAdHocStrength] = useState<AdHocStrength[]>([]);
  const [races, setRaces] = useState<RaceEvent[]>([]);
  const [shoes, setShoes] = useState<ShoeWithStats[]>([]);
  const [scheduler, setScheduler] = useState<SchedulerStatus | null>(null);
  const [liveSync, setLiveSync] = useState<LiveRunsSyncState | null>(null);
  const [isSyncingRuns, setIsSyncingRuns] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [isGenerating, setIsGenerating] = useState(false);
  const [localGenerationStartedAt, setLocalGenerationStartedAt] = useState<string | null>(null);
  const [isAutoAmending, setIsAutoAmending] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);
  const [isOfflineMode, setIsOfflineMode] = useState(false);
  const isOfflineModeRef = useRef(false);
  isOfflineModeRef.current = isOfflineMode;
  const [offlineSavedAt, setOfflineSavedAt] = useState<string | null>(() => {
    const snap = loadOfflineSnapshot();
    return snap?.savedAt ?? null;
  });
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [offlineUnavailableOnBoot, setOfflineUnavailableOnBoot] = useState(false);
  const isReconnectingRef = useRef(false);

  const notifyAutoAmendmentStarted = useCallback(() => {
    setIsAutoAmending(true);
    setInfoBanner("Previous week's run data changed — amending your review in the background...");
  }, []);

  const refreshPersistedRuns = useCallback(async () => {
    try {
      const [res, shoesRes] = await Promise.all([api.getRuns(), api.getShoes()]);
      setPersistedRuns(res.runs);
      setAdHocStrength(res.adHocStrength);
      setShoes(shoesRes.shoes);
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
    }
  }, []);

  const hydrateFromOfflineSnapshot = useCallback((): boolean => {
    const snapshot = loadOfflineSnapshot();
    if (!snapshot) return false;
    setAuthRequired(snapshot.authRequired);
    setSettings(snapshot.settings);
    applyTheme(snapshot.settings.themeColor, snapshot.settings.themeMode);
    setReports(snapshot.reports);
    setAssessments(snapshot.assessments);
    setRoadmaps([]);
    setPersistedRuns(snapshot.runs);
    setAdHocStrength(snapshot.adHocStrength ?? []);
    setRaces(snapshot.races);
    setShoes(snapshot.shoes ?? []);
    setLiveSync(snapshot.liveSync);
    setScheduler(null);
    setOfflineSavedAt(snapshot.savedAt);
    setIsOfflineMode(true);
    setOfflineUnavailableOnBoot(false);
    setSyncError(null);
    setErrorBanner(null);
    setAuthState('authenticated');
    setLoading(false);
    return true;
  }, []);

  const syncLiveRuns = useCallback(
    async (force = false) => {
      if (isOfflineModeRef.current) return;
      setIsSyncingRuns(true);
      setSyncError(null);
      try {
        const state = await api.getLiveRuns(force);
        setLiveSync(state);
        const deletedSet = new Set(state.deletedRunIds ?? []);
        setPersistedRuns((prev) =>
          mergeRunsById(
            state.runs,
            prev.filter((r) => r.source === state.source && !deletedSet.has(r.id))
          )
        );
        if (state.updatedReports?.length) {
          const byId = new Map(state.updatedReports.map((r) => [r.id, r]));
          setReports((prev) => prev.map((r) => byId.get(r.id) ?? r));
        }
        if (state.autoAmendmentStarted) {
          notifyAutoAmendmentStarted();
        }
      } catch (err) {
        if (err instanceof AuthRequiredError) return;
        if (isOfflineNetworkError(err)) {
          setIsOfflineMode(true);
          setSyncError(null);
          return;
        }
        setSyncError(err instanceof Error ? err.message : String(err));
        // The server drops a Garmin key that no longer works, which Settings has to show.
        if (force) void api.getSettings().then(setSettings, () => undefined);
      } finally {
        setIsSyncingRuns(false);
      }
    },
    [notifyAutoAmendmentStarted]
  );

  const isChatOpenRef = useRef(false);
  isChatOpenRef.current = tab === 'coach';
  const refreshUnreadChat = useCallback(async () => {
    const res = await api.getCoachSessions().catch(() => null);
    // While the chat is open it keeps track itself, and may have just marked a reply read.
    if (res && !isChatOpenRef.current) setHasUnreadChat(res.sessions.some((s) => s.unread));
  }, []);

  const refreshUnread = useCallback(async () => {
    const res = await api.getUnread().catch(() => null);
    if (res) setUnread(res);
  }, []);

  // Gone from the dots right away. If a request fails, the next refresh brings the dot back.
  const markReportRead = useCallback((id: string) => {
    setUnread((prev) => ({ ...prev, reportIds: prev.reportIds.filter((other) => other !== id) }));
    api.markReportRead(id).then(setUnread, () => undefined);
    closeNotifications(`slopmiles-review-${id}`);
  }, []);
  const markAssessmentRead = useCallback((id: string) => {
    setUnread((prev) => ({
      ...prev,
      assessmentIds: prev.assessmentIds.filter((other) => other !== id),
    }));
    api.markAssessmentRead(id).then(setUnread, () => undefined);
    closeNotifications(`slopmiles-assessment-${id}`);
  }, []);

  /** Loads runs again after the source, or what it holds, changed. */
  const reloadRuns = useCallback(() => {
    setLiveSync(null);
    void refreshPersistedRuns().then(() => syncLiveRuns(false));
  }, [refreshPersistedRuns, syncLiveRuns]);

  const lastLoadedAtRef = useRef(0);
  const isBackgroundRefreshingRef = useRef(false);

  const loadAll = useCallback(async (options?: { background?: boolean }) => {
    const background = Boolean(options?.background);
    if (background) {
      if (isBackgroundRefreshingRef.current) return;
      isBackgroundRefreshingRef.current = true;
    } else {
      setLoading(true);
    }
    void refreshUnreadChat();
    void refreshUnread();
    try {
      const [s, r, a, sched, racesRes, runsRes, shoesRes] = await Promise.all([
        api.getSettings(),
        api.getReports(),
        api.getAssessments(),
        api.getSchedulerStatus(),
        api.getRaces(),
        api.getRuns(),
        api.getShoes(),
      ]);
      setSettings(s);
      applyTheme(s.themeColor, s.themeMode);
      setReports(r.reports);
      setAssessments(a.assessments);
      setRoadmaps(a.roadmaps ?? []);
      setScheduler(sched);
      if (sched.isRunningNow && sched.activeJob?.kind === 'auto_amendment') {
        setIsAutoAmending(true);
        setInfoBanner("Previous week's run data changed — amending your review in the background...");
      }
      setRaces(racesRes.races);
      setPersistedRuns(runsRes.runs);
      setAdHocStrength(runsRes.adHocStrength);
      setShoes(shoesRes.shoes);
      setLiveSync(runsRes.liveSync);
      setIsOfflineMode(false);
      setOfflineUnavailableOnBoot(false);
      lastLoadedAtRef.current = Date.now();
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      // Background refreshes keep the data already on screen if the server is unreachable
      if (background) return;
      if (isOfflineNetworkError(err) && hydrateFromOfflineSnapshot()) {
        return;
      }
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      if (background) {
        isBackgroundRefreshingRef.current = false;
      } else {
        setLoading(false);
      }
    }
  }, [hydrateFromOfflineSnapshot, refreshUnread, refreshUnreadChat]);

  const clearAuthenticatedState = useCallback(() => {
    clearCoachDraft();
    clearAllOfflineState();
    clearPwaCaches();
    setSettings(null);
    setReports([]);
    setAssessments([]);
    setRoadmaps([]);
    setSelectedMacrocycleId(null);
    setPersistedRuns([]);
    setAdHocStrength([]);
    setRaces([]);
    setShoes([]);
    setHasUnreadChat(false);
    setUnread(NOTHING_UNREAD);
    setRequestedChatId(null);
    setScheduler(null);
    setLiveSync(null);
    setErrorBanner(null);
    setInfoBanner(null);
    setIsGenerating(false);
    setLocalGenerationStartedAt(null);
    setIsAutoAmending(false);
    setIsOfflineMode(false);
    setOfflineSavedAt(null);
    setOfflineUnavailableOnBoot(false);
    setLoading(false);
  }, []);

  const handleReconnect = useCallback(
    async (options?: { silent?: boolean }) => {
      if (isReconnectingRef.current) return;
      isReconnectingRef.current = true;
      setIsReconnecting(true);
      if (!options?.silent) {
        setErrorBanner(null);
      }
      try {
        const status = await api.getAuthStatus();
        setAuthRequired(status.authRequired);
        if (!status.authenticated) {
          clearAuthenticatedState();
          setAuthState('unauthenticated');
          return;
        }
        setOfflineUnavailableOnBoot(false);
        setAuthState('authenticated');
        await loadAll();
        setIsOfflineMode(false);
        setSyncError(null);
      } catch (err) {
        if (err instanceof AuthRequiredError) return;
        if (isOfflineNetworkError(err)) {
          if (!settings && !hydrateFromOfflineSnapshot()) {
            setOfflineUnavailableOnBoot(true);
          } else {
            setIsOfflineMode(true);
          }
          if (!options?.silent) {
            setErrorBanner('Still offline — unable to reach your SlopMiles server.');
          }
          return;
        }
        if (!options?.silent) {
          setErrorBanner(err instanceof Error ? err.message : String(err));
        }
      } finally {
        isReconnectingRef.current = false;
        setIsReconnecting(false);
      }
    },
    [clearAuthenticatedState, hydrateFromOfflineSnapshot, loadAll, settings]
  );

  useEffect(() => {
    setOnAuthRequired(() => {
      clearAuthenticatedState();
      setAuthState('unauthenticated');
    });
    return () => setOnAuthRequired(null);
  }, [clearAuthenticatedState]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authErrParam = params.get('auth_error');
    if (authErrParam) {
      const msg =
        authErrParam === 'rate_limited'
          ? 'Too many login attempts. Please wait a few minutes and try again.'
          : authErrParam === 'missing_code'
            ? 'Login link is missing its one-time code.'
            : 'That login link is invalid, expired, or has already been used. Generate a new one from the CLI.';
      setAuthError(msg);
      window.history.replaceState({}, '', window.location.pathname);
    }

    let active = true;
    api
      .getAuthStatus()
      .then(async (status) => {
        if (!active) return;
        setAuthRequired(status.authRequired);
        if (!status.authenticated) {
          clearAllOfflineState();
          setIsOfflineMode(false);
          setOfflineUnavailableOnBoot(false);
          setAuthState('unauthenticated');
          setLoading(false);
          return;
        }
        setIsOfflineMode(false);
        setOfflineUnavailableOnBoot(false);
        setAuthState('authenticated');
        await loadAll();
        if (!active) return;

        if (window.location.pathname.toLowerCase().replace(/^\/+|\/+$/g, '') === 'reviews') {
          window.history.replaceState({}, '', '/');
        } else if (params.has('date') || params.has('assessment')) {
          window.history.replaceState({}, '', window.location.pathname || '/');
        }
      })
      .catch((err) => {
        if (!active) return;
        if (isOfflineNetworkError(err)) {
          if (hydrateFromOfflineSnapshot()) {
            return;
          }
          setOfflineUnavailableOnBoot(true);
          setLoading(false);
          return;
        }
        setAuthError(err instanceof Error ? err.message : String(err));
        setAuthState('unauthenticated');
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [clearAuthenticatedState, hydrateFromOfflineSnapshot, loadAll]);

  const handleLogout = useCallback(async () => {
    try {
      const removedEndpoint = await unsubscribeCurrentDeviceFromPush();
      if (removedEndpoint) {
        await api.unsubscribePush({ endpoint: removedEndpoint }).catch(() => undefined);
      }
    } catch {
      // ignore push cleanup errors during logout
    }
    try {
      await api.logout();
    } catch {
      // ignore error and clear local state anyway
    }
    clearAuthenticatedState();
    setAuthError(null);
    setAuthState('unauthenticated');
  }, [clearAuthenticatedState]);

  // A finished review, amendment or assessment, or another data source's history, changes what's
  // unread, whichever way it got here.
  const writtenByCoachKey = [
    settings?.dataSource,
    ...reports.map((r) => `${r.id}@${r.amendedAt ?? ''}`),
    ...assessments.map((a) => a.id),
  ].join('|');
  useEffect(() => {
    if (authState === 'authenticated' && !isOfflineModeRef.current) void refreshUnread();
  }, [authState, writtenByCoachKey, refreshUnread]);

  // Servers from before the switch always have a coach.
  const hasCoach = settings?.coachEnabled !== false;
  const navItems = NAV_ITEMS.filter((item) => hasCoach || !item.needsCoach);
  // The bar at the bottom fits five. Training links to the workouts there.
  const mobileNavItems = navItems.filter((item) => !hasCoach || item.id !== 'workouts');

  const unreadTabs: Partial<Record<TabKey, string>> = {
    ...(unread.reportIds.length > 0 ? { training: 'New review' } : {}),
    ...(unread.assessmentIds.length > 0 ? { roadmap: 'New assessment' } : {}),
    ...(hasUnreadChat ? { coach: 'New reply' } : {}),
  };

  const handleRequestedChatOpened = useCallback(() => {
    setRequestedChatId(null);
    if (window.location.search) {
      window.history.replaceState(window.history.state, '', window.location.pathname);
    }
  }, []);

  useEffect(() => {
    document.title = getDocumentTitle(authState, route);
  }, [authState, route]);

  useEffect(() => {
    const handlePopState = () => {
      setRoute(parseRouteFromPathname(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Clear PWA app badge on open & when returning to foreground
  useEffect(() => {
    clearAppBadge();
    const handleBadgeClear = () => {
      if (document.visibilityState === 'visible') {
        clearAppBadge();
      }
    };
    document.addEventListener('visibilitychange', handleBadgeClear);
    window.addEventListener('focus', clearAppBadge);
    return () => {
      document.removeEventListener('visibilitychange', handleBadgeClear);
      window.removeEventListener('focus', clearAppBadge);
    };
  }, []);

  // Resolve pending assessment deep link once assessments have loaded
  useEffect(() => {
    if (!pendingAssessmentId || assessments.length === 0) return;
    const matched = assessments.find((a) => a.id === pendingAssessmentId);
    if (matched) {
      if (matched.roadmapId && matched.triggerType !== 'initial') {
        setSelectedMacrocycleId(`roadmap:${matched.roadmapId}`);
      } else {
        const linkedRoadmap = roadmaps.find((rm) => rm.sourceAssessmentId === matched.id);
        setSelectedMacrocycleId(
          linkedRoadmap ? `roadmap:${linkedRoadmap.id}` : `assessment:${matched.id}`
        );
      }
    }
    setPendingAssessmentId(null);
  }, [assessments, pendingAssessmentId, roadmaps]);

  // Listen for Service Worker notification click navigation messages in an already-open PWA
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const handleSwMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== 'object' || data.type !== 'NOTIFICATION_NAVIGATE') return;
      const rawUrl = typeof data.url === 'string' ? data.url : '/';
      clearAppBadge();
      try {
        const parsed = new URL(rawUrl, window.location.origin);
        const nextRoute = parseRouteFromPathname(parsed.pathname);
        const dateParam = parsed.searchParams.get('date');
        const assessmentParam = parsed.searchParams.get('assessment')?.trim();

        setRoute(nextRoute);
        const canonicalPath = routeToPathname(nextRoute);
        if (window.location.pathname !== canonicalPath || window.location.search) {
          window.history.pushState({}, '', canonicalPath);
        }

        if (nextRoute.focusReview) {
          setFocusReviewSignal((n) => n + 1);
        }
        if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
          setFocusDateSignal((prev) => ({ date: dateParam, seq: (prev?.seq ?? 0) + 1 }));
        }
        if (assessmentParam) {
          setPendingAssessmentId(assessmentParam);
        }
        if (nextRoute.tab === 'coach') {
          setRequestedChatId(parsed.searchParams.get('session')?.trim() || null);
        }

        if (authState === 'authenticated' && navigator.onLine) {
          void loadAll();
        }
      } catch {
        // Ignore malformed notification URLs
      }
    };
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, [authState, loadAll]);

  // Pick up runs synced in the background (Apple Health uploads) when opening Training or Roadmap
  useEffect(() => {
    if (
      authState === 'authenticated' &&
      !isOfflineMode &&
      (tab === 'training' || tab === 'roadmap') &&
      !loading
    ) {
      void syncLiveRuns(false);
    }
  }, [authState, isOfflineMode, tab, loading, syncLiveRuns]);

  // Refresh data when the app returns to the foreground so changes made on another device
  // (e.g. completing a workout on desktop) show up in an already-open tab or installed PWA.
  useEffect(() => {
    if (authState !== 'authenticated' || isOfflineMode || loading) return;

    const refreshIfStale = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      if (offlineUnavailableOnBoot) return;
      if (Date.now() - lastLoadedAtRef.current < FOREGROUND_REFRESH_MIN_INTERVAL_MS) return;
      void loadAll({ background: true }).then(() => {
        if (tab === 'training' || tab === 'roadmap') void syncLiveRuns(false);
      });
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) refreshIfStale();
    };

    document.addEventListener('visibilitychange', refreshIfStale);
    window.addEventListener('focus', refreshIfStale);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      document.removeEventListener('visibilitychange', refreshIfStale);
      window.removeEventListener('focus', refreshIfStale);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [
    authState,
    isOfflineMode,
    loading,
    loadAll,
    offlineUnavailableOnBoot,
    syncLiveRuns,
    tab,
  ]);

  // Listen for browser connectivity changes & app foreground return while offline
  useEffect(() => {
    const handleOfflineEvent = () => {
      if (authState === 'authenticated' && settings) {
        setIsOfflineMode(true);
      }
    };
    const handleOnlineEvent = () => {
      if (isOfflineMode || offlineUnavailableOnBoot) {
        void handleReconnect({ silent: true });
      }
    };
    const handleVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        navigator.onLine &&
        (isOfflineMode || offlineUnavailableOnBoot)
      ) {
        void handleReconnect({ silent: true });
      }
    };

    window.addEventListener('offline', handleOfflineEvent);
    window.addEventListener('online', handleOnlineEvent);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('offline', handleOfflineEvent);
      window.removeEventListener('online', handleOnlineEvent);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [
    authState,
    handleReconnect,
    isOfflineMode,
    offlineUnavailableOnBoot,
    settings,
  ]);

  const serverActiveJob = scheduler?.isRunningNow
    ? (scheduler.activeJob ?? {
        id: 'unknown',
        kind: isAutoAmending ? ('auto_amendment' as const) : ('weekly_review' as const),
        startedAt: '',
      })
    : null;

  const effectiveIsGeneratingReview =
    isGenerating ||
    serverActiveJob?.kind === 'weekly_review' ||
    serverActiveJob?.kind === 'initial_assessment' ||
    serverActiveJob?.kind === 'assessment';
  const effectiveIsBusy =
    effectiveIsGeneratingReview ||
    isAutoAmending ||
    Boolean(serverActiveJob);

  const serverActiveBannerMode: LoadingBannerMode | null =
    serverActiveJob?.kind === 'initial_assessment'
      ? 'initial_assessment'
      : serverActiveJob?.kind === 'assessment'
        ? 'assessment'
        : serverActiveJob?.kind === 'weekly_review'
          ? 'weekly_review'
          : serverActiveJob?.kind === 'amendment'
            ? 'amendment'
            : null;

  const loadingBannerMode: LoadingBannerMode | null =
    serverActiveBannerMode ??
    (isGenerating
      ? reports.filter((r) => sharesHistory(r.dataSource, settings?.dataSource)).length === 0
        ? 'initial_assessment'
        : 'weekly_review'
      : null);

  const loadingBannerStartedAt = serverActiveJob?.startedAt || localGenerationStartedAt;

  const trackedRemoteJobId = scheduler?.isRunningNow ? (scheduler.activeJob?.id ?? null) : null;
  const trackedRemoteJobKind = scheduler?.isRunningNow
    ? (scheduler.activeJob?.kind ?? null)
    : null;
  const shouldPollScheduler =
    authState === 'authenticated' &&
    !isOfflineMode &&
    !isGenerating &&
    (isAutoAmending || Boolean(scheduler?.isRunningNow));

  // Poll scheduler status during a manual generation so phase transitions (e.g. end-of-cycle
  // assessment -> weekly review) update the banner while handleGenerateReview awaits completion.
  useEffect(() => {
    if (authState !== 'authenticated' || isOfflineMode || !isGenerating) return;
    let cancelled = false;
    let inFlight = false;

    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const sched = await api.getSchedulerStatus();
        if (!cancelled) setScheduler(sched);
      } catch (err) {
        if (err instanceof AuthRequiredError) return;
      } finally {
        inFlight = false;
      }
    };

    const interval = window.setInterval(() => {
      void poll();
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [authState, isOfflineMode, isGenerating]);

  // Poll scheduler status while a server-side generation or background auto-amendment is running
  useEffect(() => {
    if (!shouldPollScheduler) return;
    let cancelled = false;
    let inFlight = false;

    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const sched = await api.getSchedulerStatus();
        if (cancelled) return;

        const trackedJobFinished =
          !sched.isRunningNow ||
          (trackedRemoteJobId !== null && sched.activeJob?.id !== trackedRemoteJobId);

        if (!trackedJobFinished) {
          setScheduler(sched);
          return;
        }

        const [reportsRes, assessmentsRes] = await Promise.all([
          api.getReports(),
          api.getAssessments(),
        ]);
        if (cancelled) return;

        setReports(reportsRes.reports);
        setAssessments(assessmentsRes.assessments);
        setRoadmaps(assessmentsRes.roadmaps ?? []);
        setScheduler(sched);
        void refreshPersistedRuns();

        const nextAutoAmending =
          sched.isRunningNow && sched.activeJob?.kind === 'auto_amendment';
        setIsAutoAmending(nextAutoAmending);

        const completedJob =
          trackedRemoteJobId && sched.lastCompletedJob?.id === trackedRemoteJobId
            ? sched.lastCompletedJob
            : !sched.isRunningNow
              ? (sched.lastCompletedJob ?? null)
              : null;

        const finishedKind =
          completedJob?.kind ??
          trackedRemoteJobKind ??
          (isAutoAmending ? 'auto_amendment' : null);

        if (completedJob?.status === 'error') {
          const prefix =
            finishedKind === 'auto_amendment'
              ? 'Auto-amendment failed: '
              : finishedKind === 'assessment'
                ? 'Assessment failed: '
                : '';
          setErrorBanner(`${prefix}${completedJob.message || 'Generation failed.'}`);
          setInfoBanner(null);
        } else if (completedJob?.status === 'success') {
          const createdAssessment = completedJob.assessmentId
            ? assessmentsRes.assessments.find((a) => a.id === completedJob.assessmentId)
            : undefined;
          const createdRoadmap = createdAssessment
            ? (assessmentsRes.roadmaps ?? []).find(
                (rm) => rm.sourceAssessmentId === createdAssessment.id
              )
            : undefined;
          const createdReport = completedJob.reportId
            ? reportsRes.reports.find((r) => r.id === completedJob.reportId)
            : undefined;

          if (createdRoadmap) {
            setSelectedMacrocycleId(`roadmap:${createdRoadmap.id}`);
          } else if (createdAssessment) {
            setSelectedMacrocycleId(
              createdAssessment.roadmapId
                ? `roadmap:${createdAssessment.roadmapId}`
                : `assessment:${createdAssessment.id}`
            );
          }

          if (
            (finishedKind === 'initial_assessment' || finishedKind === 'weekly_review') &&
            createdReport
          ) {
            setInfoBanner(
              formatReviewCompletionBanner(
                createdReport,
                createdAssessment,
                createdRoadmap
              )
            );
          } else if (finishedKind === 'auto_amendment') {
            setInfoBanner('Review amended with updated previous-week data.');
          } else if (finishedKind === 'amendment') {
            setInfoBanner(completedJob.message || 'Weekly review updated.');
          } else if (completedJob.message) {
            setInfoBanner(completedJob.message);
          }
        } else {
          const latestLog = sched.recentLogs[0];
          if (latestLog?.status === 'error') {
            setErrorBanner(
              finishedKind === 'auto_amendment'
                ? `Auto-amendment failed: ${latestLog.message}`
                : latestLog.message
            );
            setInfoBanner(null);
          } else if (finishedKind === 'auto_amendment') {
            setInfoBanner('Review amended with updated previous-week data.');
          }
        }
      } catch (err) {
        if (err instanceof AuthRequiredError) return;
      } finally {
        inFlight = false;
      }
    };

    const interval = window.setInterval(() => {
      void poll();
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [
    shouldPollScheduler,
    trackedRemoteJobId,
    trackedRemoteJobKind,
    isAutoAmending,
    refreshPersistedRuns,
  ]);

  const timezone = settings?.schedule.timezone;
  const [todayIso, setTodayIso] = useState(() => getTodayIsoInTimezone(timezone));
  useEffect(() => {
    const refreshDate = () => setTodayIso(getTodayIsoInTimezone(timezone));
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshDate();
      }
    };
    refreshDate();
    const interval = window.setInterval(refreshDate, 60_000);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [timezone]);

  // Persist a compact read-only offline snapshot of the current week (debounced)
  useEffect(() => {
    if (authState !== 'authenticated' || loading || isOfflineMode || !settings) return;
    const timer = window.setTimeout(() => {
      const snapshot = buildOfflineCurrentWeekSnapshot({
        settings,
        reports,
        assessments,
        persistedRuns,
        races,
        adHocStrength,
        shoes,
        liveSync,
        todayIso,
        authRequired,
      });
      if (saveOfflineSnapshot(snapshot)) {
        setOfflineSavedAt(snapshot.savedAt);
      }
    }, 800);
    return () => window.clearTimeout(timer);
  }, [
    adHocStrength,
    authRequired,
    authState,
    assessments,
    isOfflineMode,
    liveSync,
    loading,
    persistedRuns,
    races,
    reports,
    settings,
    shoes,
    todayIso,
  ]);

  const nextRace = useMemo(() => {
    const upcoming = races.filter((r) => r.date >= todayIso && !r.finishTime);
    return upcoming[0] ?? null;
  }, [races, todayIso]);

  const nextRaceDays = useMemo(() => {
    if (!nextRace) return null;
    return Math.round(
      (new Date(`${nextRace.date}T12:00:00Z`).getTime() -
        new Date(`${todayIso}T12:00:00Z`).getTime()) /
        86400_000
    );
  }, [nextRace, todayIso]);

  const navigate = useCallback((next: AppRoute, options?: { scrollToTop?: boolean }) => {
    setRoute(next);
    const nextPath = routeToPathname(next);
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
    if (options?.scrollToTop) {
      window.scrollTo({ top: 0, behavior: getScrollBehavior() });
    }
  }, []);

  const switchTab = useCallback(
    (next: TabKey) => {
      navigate(
        {
          tab: next,
          settingsTab: next === 'settings' ? settingsTab : 'general',
        },
        { scrollToTop: true }
      );
    },
    [navigate, settingsTab]
  );

  const switchSettingsTab = useCallback(
    (next: SettingsTab) => {
      navigate({ tab: 'settings', settingsTab: next });
      // The pages can be switched mid-page, so each has to open at its top.
      window.scrollTo({ top: 0, behavior: 'instant' });
    },
    [navigate]
  );

  const openAssessment = useCallback(
    (assessmentId?: string) => {
      if (assessmentId) {
        const matched = assessments.find((a) => a.id === assessmentId);
        if (matched?.roadmapId && matched.triggerType !== 'initial') {
          setSelectedMacrocycleId(`roadmap:${matched.roadmapId}`);
        } else {
          setSelectedMacrocycleId(`assessment:${assessmentId}`);
        }
      } else {
        setSelectedMacrocycleId(null);
      }
      navigate({ tab: 'roadmap', settingsTab: 'general' }, { scrollToTop: true });
    },
    [assessments, navigate]
  );

  const handleGenerateReview = async () => {
    setErrorBanner(null);
    setInfoBanner(null);
    setIsGenerating(true);
    setLocalGenerationStartedAt(new Date().toISOString());
    if (window.scrollY > 120) {
      window.scrollTo({ top: 0, behavior: getScrollBehavior() });
    }
    try {
      const res = await api.generateReview();
      setReports((prev) => [res.report, ...prev.filter((r) => r.id !== res.report.id)]);
      if (res.assessment) {
        setAssessments((prev) => [
          res.assessment!,
          ...prev.filter((a) => a.id !== res.assessment!.id),
        ]);
      }
      if (res.roadmap) {
        setRoadmaps((prev) => [
          res.roadmap!,
          ...prev.filter((rm) => rm.id !== res.roadmap!.id),
        ]);
        setSelectedMacrocycleId(`roadmap:${res.roadmap.id}`);
      } else if (res.assessment) {
        setSelectedMacrocycleId(
          res.assessment.roadmapId && res.assessment.triggerType !== 'initial'
            ? `roadmap:${res.assessment.roadmapId}`
            : `assessment:${res.assessment.id}`
        );
      }
      setScheduler(res.scheduler);
      void refreshPersistedRuns();
      void syncLiveRuns(false);
      navigate({ tab: 'training', settingsTab: 'general' });
      setInfoBanner(
        formatReviewCompletionBanner(
          res.report,
          res.assessment,
          res.roadmap
        )
      );
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      if (!(err instanceof ApiError)) {
        try {
          const sched = await api.getSchedulerStatus();
          setScheduler(sched);
          if (sched.isRunningNow) return;
        } catch {
          // fall through to display original error
        }
      }
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setIsGenerating(false);
      setLocalGenerationStartedAt(null);
    }
  };

  const updateWorkoutCompletion = async (
    reportId: string,
    workoutId: string,
    patch: { completed?: boolean; strengthCompleted?: boolean; skip?: Partial<Record<WorkoutPart, boolean>> }
  ) => {
    if (isOfflineMode) {
      setErrorBanner('Offline mode is read-only — reconnect to update workout completion.');
      return;
    }
    try {
      const res = await api.updateWorkoutCompletion(reportId, workoutId, patch);
      setReports((prev) => prev.map((r) => (r.id === reportId ? res.report : r)));
    } catch (err) {
      if (isOfflineNetworkError(err)) {
        setIsOfflineMode(true);
        setErrorBanner('Offline mode is read-only — reconnect to update workout completion.');
        return;
      }
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleWorkout = (reportId: string, workoutId: string, completed: boolean) =>
    updateWorkoutCompletion(reportId, workoutId, { completed });

  const handleToggleStrength = (reportId: string, workoutId: string, strengthCompleted: boolean) =>
    updateWorkoutCompletion(reportId, workoutId, { strengthCompleted });

  const handleSkipWorkout = (reportId: string, workoutId: string, part: WorkoutPart, skipped: boolean) =>
    updateWorkoutCompletion(reportId, workoutId, { skip: { [part]: skipped } });

  /** Rejects when the plan wasn't changed, so whoever asked can show why. */
  const handleChangePlan = async (days: PlanDayChange[]) => {
    setReports((await api.changePlanDays(days)).reports);
  };

  const handleUpdateWorkoutTime = async (
    reportId: string,
    workoutId: string,
    scheduledTime: string | null
  ) => {
    try {
      const res = await api.updateWorkoutCompletion(reportId, workoutId, { scheduledTime });
      setReports((prev) => prev.map((r) => (r.id === reportId ? res.report : r)));
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  /** Rejects when the notes weren't saved, so the form can keep the text and show why. */
  const handleSaveWorkoutNotes = async (reportId: string, workoutId: string, athleteNotes: string) => {
    const res = await api.updateWorkoutCompletion(reportId, workoutId, { athleteNotes });
    setReports((prev) => prev.map((r) => (r.id === reportId ? res.report : r)));
  };

  /** Resolves true when the answers were saved, so the form can clear its drafts. */
  const handleAnswerFollowUps = async (
    reportId: string,
    answers: Array<{ questionId: string; answer: string }>
  ): Promise<boolean> => {
    setErrorBanner(null);
    try {
      const res = await api.answerFollowUpQuestions(reportId, answers);
      setReports((prev) => prev.map((r) => (r.id === reportId ? res.report : r)));
      setScheduler(res.scheduler);
      setInfoBanner(
        res.amendmentStarted
          ? 'Answers sent — your coach is updating this review and plan in the background...'
          : 'Answers saved. Your coach will see them in Coach Chat and your next review.'
      );
      return true;
    } catch (err) {
      if (err instanceof AuthRequiredError) return false;
      setErrorBanner(err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  const handleSaveSchedule = async (schedule: ScheduleConfig) => {
    const res = await api.updateSettings({ schedule });
    setSettings(res.settings);
    setScheduler(res.scheduler);
  };

  const handleDeleteAllData = useCallback(async () => {
    setErrorBanner(null);
    const res = await api.deleteAllData();
    clearCoachDraft();
    clearAllOfflineState();
    setOfflineSavedAt(null);
    setReports([]);
    setAssessments([]);
    setRoadmaps([]);
    setSelectedMacrocycleId(null);
    setPersistedRuns([]);
    setAdHocStrength([]);
    setRaces([]);
    setShoes([]);
    setLiveSync(null);
    setSyncError(null);
    setIsAutoAmending(false);
    setHasUnreadChat(false);
    setUnread(NOTHING_UNREAD);
    setScheduler(res.scheduler);
    if (res.settings) {
      setSettings(res.settings);
    }
    setInfoBanner('All training data deleted. Your connections and settings were kept.');
  }, []);

  const applyRunCorrectionResult = (
    res: {
      liveSync: LiveRunsSyncState | null;
      runs?: SyncedRun[];
      updatedReports?: WeeklyReportRecord[];
      autoAmendmentStarted?: boolean;
    },
    successMessage: string
  ) => {
    if (res.liveSync) {
      setLiveSync(res.liveSync);
    } else {
      void syncLiveRuns(false);
    }
    if (res.runs) {
      setPersistedRuns(res.runs);
    } else {
      void refreshPersistedRuns();
    }
    void api.getShoes().then((s) => setShoes(s.shoes)).catch(() => undefined);
    if (res.updatedReports?.length) {
      const byId = new Map(res.updatedReports.map((r) => [r.id, r]));
      setReports((prev) => prev.map((r) => byId.get(r.id) ?? r));
    }
    if (res.autoAmendmentStarted) {
      notifyAutoAmendmentStarted();
    } else {
      setInfoBanner(successMessage);
    }
  };

  /** Rejects when the save fails, so the distance editor can stay open and show the error. */
  const handleSaveRunCorrection = async (runId: string, distanceMeters: number) => {
    setErrorBanner(null);
    const res = await api.saveRunCorrection(runId, { distanceMeters });
    applyRunCorrectionResult(res, 'Treadmill distance saved.');
  };

  const handleRevertRunCorrection = async (runId: string) => {
    setErrorBanner(null);
    try {
      const res = await api.deleteRunCorrection(runId);
      applyRunCorrectionResult(res, 'Workout reverted to original synced data.');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const applyRunNotesResult = (res: { liveSync: LiveRunsSyncState | null; runs?: SyncedRun[] }) => {
    if (res.liveSync) {
      setLiveSync(res.liveSync);
    } else {
      void syncLiveRuns(false);
    }
    if (res.runs) {
      setPersistedRuns(res.runs);
    } else {
      void refreshPersistedRuns();
    }
  };

  /** Rejects when the note wasn't saved, so the form can keep the text and show why. */
  const handleSaveRunNote = async (runId: string, noteId: string | null, content: string) => {
    applyRunNotesResult(await api.saveRunNote(runId, noteId, content));
  };

  const handleDeleteRunNote = async (noteId: string) => {
    setErrorBanner(null);
    try {
      applyRunNotesResult(await api.deleteRunNote(noteId));
      void api.getShoes().then((s) => setShoes(s.shoes)).catch(() => undefined);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSelectRunShoe = useCallback(
    async (runId: string, shoeId: string | null) => {
      if (isOfflineMode) return;
      setErrorBanner(null);

      // Optimistic update so single-tap selection & shoe mileage respond instantaneously
      const prevPersisted = persistedRuns;
      const prevLiveSync = liveSync;
      const prevShoes = shoes;

      const patchRun = (r: SyncedRun): SyncedRun => {
        if (r.id !== runId) return r;
        if (!shoeId) {
          const { shoeId: _removed, ...rest } = r;
          return rest;
        }
        return { ...r, shoeId };
      };

      const nextPersisted = prevPersisted.map(patchRun);
      const nextLiveSync = prevLiveSync
        ? { ...prevLiveSync, runs: prevLiveSync.runs.map(patchRun) }
        : null;

      setPersistedRuns(nextPersisted);
      if (nextLiveSync) setLiveSync(nextLiveSync);

      const activeSource = settings?.dataSource;
      const liveForSource =
        nextLiveSync && (!activeSource || nextLiveSync.source === activeSource)
          ? nextLiveSync.runs
          : [];
      const mergedForStats = mergeRunsById(liveForSource, nextPersisted);
      setShoes(computeShoesWithStats(prevShoes, mergedForStats, settings?.schedule.timezone));

      try {
        const res = await api.setRunShoe(runId, shoeId);
        setShoes(res.shoes);
        if (res.liveSync) setLiveSync(res.liveSync);
        if (res.runs) setPersistedRuns(res.runs);
      } catch (err) {
        setPersistedRuns(prevPersisted);
        setLiveSync(prevLiveSync);
        setShoes(prevShoes);
        if (err instanceof AuthRequiredError) return;
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    },
    [isOfflineMode, liveSync, persistedRuns, settings?.dataSource, settings?.schedule.timezone, shoes]
  );

  // A small model fills in a shoe's blank details from its photo: reload until it has.
  const shoeCurationPending = !isOfflineMode && shoes.some((s) => s.curationPending);
  useEffect(() => {
    if (!shoeCurationPending) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      api
        .getShoes()
        .then((res) => {
          if (!cancelled) setShoes(res.shoes);
        })
        .catch(() => undefined);
    }, 4_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [shoeCurationPending]);

  const handleSaveShoe = useCallback(
    async (payload: ShoeFormSubmitPayload, editingShoeId: string | null) => {
      setErrorBanner(null);
      const res = editingShoeId
        ? await api.updateShoe(editingShoeId, {
            name: payload.name,
            brand: payload.brand,
            initialDistanceMeters: payload.initialDistanceMeters,
            maxDistanceMeters: payload.maxDistanceMeters,
            notes: payload.notes,
            accentColor: payload.accentColor,
            ...(payload.imageDataUrl ? { imageDataUrl: payload.imageDataUrl } : {}),
            ...(payload.removeImage ? { removeImage: true } : {}),
          })
        : await api.createShoe({
            name: payload.name ?? '',
            brand: payload.brand ?? undefined,
            initialDistanceMeters: payload.initialDistanceMeters,
            maxDistanceMeters: payload.maxDistanceMeters,
            notes: payload.notes ?? undefined,
            accentColor: payload.accentColor ?? undefined,
            ...(payload.imageDataUrl ? { imageDataUrl: payload.imageDataUrl } : {}),
          });
      setShoes(res.shoes);
    },
    []
  );

  const handleToggleRetireShoe = useCallback(async (shoe: ShoeWithStats) => {
    setErrorBanner(null);
    try {
      const res = await api.updateShoe(shoe.id, { retired: !shoe.retired });
      setShoes(res.shoes);
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleDeleteShoe = useCallback(async (shoeId: string) => {
    setErrorBanner(null);
    try {
      const res = await api.deleteShoe(shoeId);
      setShoes(res.shoes);
      if (res.liveSync) setLiveSync(res.liveSync);
      if (res.runs) setPersistedRuns(res.runs);
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleReorderShoes = useCallback(
    async (orderedIds: string[]) => {
      setErrorBanner(null);
      const prevShoes = shoes;
      // Optimistic so the moved shoe lands right away; the server's list replaces it.
      const position = new Map(orderedIds.map((id, index) => [id, index]));
      setShoes(
        sortShoesForDisplay(
          prevShoes.map((s) => ({ ...s, sortOrder: position.get(s.id) ?? orderedIds.length + s.sortOrder }))
        )
      );
      try {
        const res = await api.reorderShoes(orderedIds);
        setShoes(res.shoes);
      } catch (err) {
        setShoes(prevShoes);
        if (err instanceof AuthRequiredError) return;
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    },
    [shoes]
  );

  const [focusShoesSignal, setFocusShoesSignal] = useState(0);
  const openShoeSettings = useCallback(() => {
    navigate({ tab: 'settings', settingsTab: 'general' });
    setFocusShoesSignal((n) => n + 1);
  }, [navigate]);

  const [focusMemoriesSignal, setFocusMemoriesSignal] = useState(0);
  const openCoachMemories = useCallback(() => {
    navigate({ tab: 'settings', settingsTab: 'coach' });
    setFocusMemoriesSignal((n) => n + 1);
  }, [navigate]);

  const resolvedThemeMode = useResolvedThemeMode();

  const handleToggleDarkMode = useCallback(() => {
    const nextMode = getNextQuickToggleThemeMode(resolvedThemeMode);
    applyThemeMode(nextMode);
    setSettings((prev) => (prev ? { ...prev, themeMode: nextMode } : prev));
    void api
      .updateSettings({ themeMode: nextMode })
      .then((res) => setSettings(res.settings))
      .catch(() => undefined);
  }, [resolvedThemeMode]);

  // Disconnecting clears the error, so one that is left means Garmin stopped accepting the key.
  // Reading the runs already on the server still works, but no new ones arrive.
  const shownSyncError =
    syncError ||
    (settings?.dataSource === 'garmin' && !settings.garmin?.connected
      ? settings.garmin?.lastSyncError
      : undefined);
  const syncStatusDot = isOfflineMode
    ? 'bg-amber-500'
    : shownSyncError
      ? 'bg-rose-500'
      : isSyncingRuns
        ? 'animate-pulse bg-slop-accent'
        : 'bg-emerald-500';

  const syncSourceLabel = dataSourceLabel(settings?.dataSource);
  // State-or-freshness label shared by the desktop rail and the mobile header pill.
  // The last sync time comes from the server cache on load, so "Not synced" means no sync has happened yet.
  const syncLabel = isOfflineMode
    ? isReconnecting
      ? 'Reconnecting...'
      : 'Offline'
    : isSyncingRuns
      ? 'Syncing...'
      : shownSyncError
        ? 'Sync error'
        : liveSync
          ? formatTimeAgo(liveSync.fetchedAt)
          : 'Not synced';

  const isCoachFullScreen = tab === 'coach' && hasCoach && !isOfflineMode && !loading && Boolean(settings);
  const mobileHeaderRef = useRef<HTMLElement | null>(null);
  const mobileKeyboard = useMobileKeyboard({ trackViewportGeometry: isCoachFullScreen });
  // Coach pins <main> below the header and never scrolls the window, so keep the header there.
  const isMobileHeaderHidden = useHideOnScroll({ enabled: !isCoachFullScreen, revealZone: 54 });

  useEffect(() => {
    const root = document.documentElement;
    if (mobileKeyboard.isKeyboardOpen) {
      root.dataset.mobileKeyboard = 'open';
    } else {
      delete root.dataset.mobileKeyboard;
    }
    return () => {
      delete root.dataset.mobileKeyboard;
    };
  }, [mobileKeyboard.isKeyboardOpen]);

  const coachMobileMainStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!isCoachFullScreen || !mobileKeyboard.isKeyboardOpen || !mobileKeyboard.isViewportShrunk) {
      return undefined;
    }
    const headerHeight = mobileHeaderRef.current?.offsetHeight ?? 54;
    return {
      top: mobileKeyboard.visualTop > headerHeight ? `${mobileKeyboard.visualTop}px` : undefined,
      bottom: `${mobileKeyboard.visualBottomInset}px`,
    };
  }, [
    isCoachFullScreen,
    mobileKeyboard.isKeyboardOpen,
    mobileKeyboard.isViewportShrunk,
    mobileKeyboard.visualTop,
    mobileKeyboard.visualBottomInset,
  ]);

  const viewLoadingFallback = (
    <div className="flex items-center justify-center py-24 text-sm font-semibold text-stone-600 dark:text-stone-400">
      <RefreshCw aria-hidden="true" className="mr-2 h-4 w-4 animate-spin text-slop-accent" />
      Loading...
    </div>
  );

  if (offlineUnavailableOnBoot) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-slop-ground px-4 py-10 text-slop-ink">
        <div className="w-full max-w-sm space-y-5 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
            <WifiOff aria-hidden="true" className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-display text-xl font-bold text-slop-ink">You’re offline</h1>
            <p className="text-sm text-stone-600 dark:text-stone-400">
              Open SlopMiles once while connected to your server to cache your current week for offline access.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleReconnect()}
            disabled={isReconnecting}
            className="slop-btn bg-slop-accent inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-white disabled:opacity-60"
          >
            <RefreshCw aria-hidden="true" className={`h-4 w-4 ${isReconnecting ? 'animate-spin' : ''}`} />
            {isReconnecting ? 'Checking connection...' : 'Retry Connection'}
          </button>
        </div>
      </main>
    );
  }

  if (authState === 'checking') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-slop-ground text-sm font-semibold text-stone-600 dark:text-stone-400">
        <RefreshCw aria-hidden="true" className="mr-2 h-4 w-4 animate-spin text-slop-accent" />
        Loading SlopMiles...
      </div>
    );
  }

  if (authState === 'unauthenticated') {
    return (
      <Suspense fallback={viewLoadingFallback}>
        <LoginView
          initialError={authError}
          onAuthenticated={() => {
            setAuthError(null);
            setAuthState('authenticated');
            void loadAll();
          }}
        />
      </Suspense>
    );
  }

  // A fresh server: walk through setup before showing the (empty) app.
  if (settings && !loading && !isOfflineMode && !settings.onboardingCompleted) {
    return (
      <Suspense fallback={viewLoadingFallback}>
        <OnboardingView
          settings={settings}
          handBuiltCount={countHandBuilt(
            reports.filter((r) => sharesHistory(r.dataSource, settings.dataSource)),
            todayIso
          )}
          notice={
            errorBanner
              ? { type: 'err', text: errorBanner }
              : infoBanner
                ? { type: 'ok', text: infoBanner }
                : null
          }
          onSettingsUpdated={(next, nextScheduler) => {
            const runsChanged = haveRunsChanged(settings, next);
            setSettings(next);
            if (nextScheduler) setScheduler(nextScheduler);
            if (runsChanged) {
              reloadRuns();
            }
          }}
          onFinished={(next, { generatePlan }) => {
            setSettings(next);
            setErrorBanner(null);
            setInfoBanner(null);
            navigate({ tab: 'training', settingsTab: 'general' }, { scrollToTop: true });
            if (generatePlan) void handleGenerateReview();
          }}
        />
      </Suspense>
    );
  }

  return (
    <div className="min-h-dvh bg-slop-ground text-slop-ink">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <div className="flex min-h-dvh w-full flex-col lg:flex-row">
        {/* ==================== DESKTOP PERSISTENT SIDEBAR RAIL ==================== */}
        <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col justify-between gap-4 overflow-y-auto border-r border-black/[0.07] bg-slop-rail px-3.5 py-6 dark:border-white/[0.08] lg:flex">
          <div className="space-y-6">
            {/* Brand + Quick Theme Toggle */}
            <div className="flex items-center justify-between gap-2 px-1.5">
              <a
                href="/"
                onClick={(e) => {
                  if (isPlainLeftClick(e)) {
                    e.preventDefault();
                    switchTab('training');
                  }
                }}
                className="flex min-w-0 items-center gap-2.5 rounded-xl text-left"
              >
                <SlopMascotLogo themeColor={settings?.themeColor} />
                <span className="font-display text-xl font-bold leading-none tracking-tight text-slop-ink">
                  Slop<span className="text-slop-accent">Miles</span>
                </span>
              </a>

              <button
                type="button"
                onClick={handleToggleDarkMode}
                aria-label={resolvedThemeMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                title={resolvedThemeMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-stone-600 transition hover:bg-black/[0.05] hover:text-slop-ink dark:text-stone-300 dark:hover:bg-white/[0.07]"
              >
                {resolvedThemeMode === 'dark' ? (
                  <Sun aria-hidden="true" className="h-4 w-4" />
                ) : (
                  <Moon aria-hidden="true" className="h-4 w-4" />
                )}
              </button>
            </div>

            {/* Primary Navigation */}
            <nav aria-label="Primary">
              <ul className="space-y-1">
                {navItems.map((item) => {
                  const active = tab === item.id;
                  // Settings lists its pages below it while it's open, and the open page is the current one.
                  const isExpanded = active && item.id === 'settings';
                  const href = routeToPathname({
                    tab: item.id,
                    settingsTab: item.id === 'settings' ? settingsTab : 'general',
                  });
                  return (
                    <li key={item.id}>
                      <a
                        href={href}
                        onClick={(e) => {
                          if (isPlainLeftClick(e)) {
                            e.preventDefault();
                            switchTab(item.id);
                          }
                        }}
                        aria-current={active && !isExpanded ? 'page' : undefined}
                        className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-slop-ink transition ${
                          active && !isExpanded
                            ? 'bg-black/[0.08] dark:bg-white/[0.12]'
                            : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                        }`}
                      >
                        <NavIcon id={item.icon} className="h-5 w-5 shrink-0 text-slop-accent" />
                        <span>{item.label}</span>
                        {unreadTabs[item.id] && (
                          <UnreadDot label={unreadTabs[item.id]!} className="ml-auto" />
                        )}
                      </a>
                      {isExpanded && (
                        <ul
                          aria-label="Settings pages"
                          className="mt-1 space-y-0.5 transition duration-200 motion-reduce:transition-none starting:-translate-y-1 starting:opacity-0"
                        >
                          {SETTINGS_TABS.map((page) => {
                            const isCurrent = settingsTab === page.id;
                            return (
                              <li key={page.id}>
                                <a
                                  href={page.href}
                                  onClick={(e) => {
                                    if (isPlainLeftClick(e)) {
                                      e.preventDefault();
                                      switchSettingsTab(page.id);
                                    }
                                  }}
                                  aria-current={isCurrent ? 'page' : undefined}
                                  className={`block rounded-xl py-2 pl-11 pr-3 text-[0.8125rem] font-semibold transition ${
                                    isCurrent
                                      ? 'bg-black/[0.08] text-slop-ink dark:bg-white/[0.12]'
                                      : 'text-stone-600 hover:bg-black/[0.04] hover:text-slop-ink dark:text-stone-300 dark:hover:bg-white/[0.06]'
                                  }`}
                                >
                                  {page.label}
                                </a>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </nav>
          </div>

          {/* Sidebar Footer: Next Race + Run Sync */}
          <div className="space-y-2 border-t border-black/[0.07] pt-4 dark:border-white/[0.08]">
            {nextRace && (
              <a
                href="/races"
                onClick={(e) => {
                  if (isPlainLeftClick(e)) {
                    e.preventDefault();
                    switchTab('races');
                  }
                }}
                className="block w-full rounded-xl px-2.5 py-2 text-left transition hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[0.6875rem] font-bold uppercase tracking-wider text-slop-accent">
                    Next Race
                  </span>
                  <span className="font-mono-num shrink-0 text-[0.6875rem] font-bold text-slop-accent">
                    {nextRaceDays === 0 ? 'Today' : `${nextRaceDays}d`}
                  </span>
                </div>
                <div className="font-display mt-1 truncate text-sm font-bold text-slop-ink">
                  {nextRace.name}
                </div>
                <div className="mt-0.5 truncate text-[0.6875rem] text-stone-600 dark:text-stone-400">
                  {formatShortDate(nextRace.date)}
                  {nextRace.goalTime ? ` · ${nextRace.goalTime}` : ` · ${nextRace.distance}`}
                </div>
              </a>
            )}

            <div className={nextRace ? 'border-t border-black/[0.06] pt-2 dark:border-white/[0.08]' : ''}>
              <button
                type="button"
                onClick={() => (isOfflineMode ? void handleReconnect() : void syncLiveRuns(true))}
                disabled={isSyncingRuns || isReconnecting}
                title={isOfflineMode ? 'Retry connection to SlopMiles server' : shownSyncError || `Sync ${syncSourceLabel} runs`}
                className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs font-semibold text-stone-700 transition hover:bg-black/[0.04] hover:text-slop-ink disabled:opacity-60 dark:text-stone-300 dark:hover:bg-white/[0.06]"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${syncStatusDot}`} />
                  <span className="truncate">
                    {isOfflineMode
                      ? syncLabel
                      : `${syncSourceLabel} · ${syncLabel}`}
                  </span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 font-bold text-slop-accent">
                  <RefreshCw
                    aria-hidden="true"
                    className={`h-3 w-3 ${isSyncingRuns || isReconnecting ? 'animate-spin' : ''}`}
                  />
                  {isOfflineMode ? 'Retry' : 'Sync'}
                </span>
              </button>

              {authRequired && (
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="mt-0.5 flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-semibold text-stone-600 transition hover:bg-black/[0.04] hover:text-slop-ink dark:text-stone-400 dark:hover:bg-white/[0.06] dark:hover:text-stone-200"
                >
                  <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
                  Sign out
                </button>
              )}
            </div>
          </div>
        </aside>

        {/* ==================== MOBILE SLIM TOP HEADER (< lg) ==================== */}
        <header
          ref={mobileHeaderRef}
          data-scroll-hidden={isMobileHeaderHidden ? '' : undefined}
          className="sticky top-0 z-30 flex min-h-[calc(54px+env(safe-area-inset-top))] shrink-0 items-center justify-between border-b border-black/[0.07] bg-slop-ground/95 px-4 pt-[env(safe-area-inset-top)] backdrop-blur-sm transition-transform duration-300 ease-out will-change-transform data-scroll-hidden:not-focus-within:-translate-y-[calc(100%-env(safe-area-inset-top))] motion-reduce:transition-none dark:border-white/[0.08] lg:hidden"
        >
          <a
            href="/"
            onClick={(e) => {
              if (isPlainLeftClick(e)) {
                e.preventDefault();
                switchTab('training');
              }
            }}
            className="flex items-center gap-2 rounded-xl text-left"
          >
            <SlopMascotLogo themeColor={settings?.themeColor} size="sm" />
            <span className="font-display text-lg font-bold leading-none text-slop-ink">
              Slop<span className="text-slop-accent">Miles</span>
            </span>
          </a>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleToggleDarkMode}
              aria-label={resolvedThemeMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="flex h-10 w-10 items-center justify-center rounded-lg text-stone-700 transition hover:bg-black/[0.05] active:scale-95 dark:text-stone-300 dark:hover:bg-white/[0.07] pointer-coarse:h-11 pointer-coarse:w-11"
            >
              {resolvedThemeMode === 'dark' ? (
                <Sun aria-hidden="true" className="h-4 w-4" />
              ) : (
                <Moon aria-hidden="true" className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => (isOfflineMode ? void handleReconnect() : void syncLiveRuns(true))}
              disabled={isSyncingRuns || isReconnecting}
              aria-label={
                isOfflineMode ? 'Retry connection' : `Sync ${syncSourceLabel} runs (${syncLabel})`
              }
              className="inline-flex min-h-10 pointer-coarse:min-h-11 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-slop-panel px-2.5 py-1 text-[0.6875rem] font-bold text-stone-700 transition active:scale-95 disabled:opacity-60 dark:border-white/[0.1] dark:text-stone-200"
            >
              <span aria-hidden="true" className={`h-2 w-2 rounded-full ${syncStatusDot}`} />
              <span>{syncLabel}</span>
              <RefreshCw
                aria-hidden="true"
                className={`h-3 w-3 text-slop-accent ${isSyncingRuns || isReconnecting ? 'animate-spin' : ''}`}
              />
            </button>
          </div>
        </header>

        {/* ==================== MAIN CONTENT WORKSPACE ==================== */}
        <main
          id="main-content"
          tabIndex={-1}
          style={coachMobileMainStyle}
          data-fullscreen={isCoachFullScreen ? '' : undefined}
          className={
            isCoachFullScreen
              ? `fixed inset-x-0 top-[calc(54px+env(safe-area-inset-top))] ${
                  mobileKeyboard.isKeyboardOpen
                    ? 'bottom-0'
                    : 'bottom-[calc(58px+env(safe-area-inset-bottom))]'
                } z-10 flex flex-col overflow-hidden focus:outline-none lg:static lg:h-dvh lg:min-w-0 lg:flex-1`
              : 'min-w-0 flex-1 overflow-x-clip px-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] pt-5 focus:outline-none sm:px-8 sm:pt-7 lg:px-10 lg:pb-12 lg:pt-8'
          }
        >
          <div className={isCoachFullScreen ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'mx-auto w-full max-w-[1320px]'}>
          {/* Global Banners */}
          {(isOfflineMode || errorBanner || infoBanner || loadingBannerMode) && (
            <div className={isCoachFullScreen ? 'shrink-0 space-y-2 border-b border-black/[0.07] bg-slop-ground px-4 py-2.5 dark:border-white/[0.08] sm:px-6' : 'mb-6 space-y-2.5'}>
              {isOfflineMode && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-300/80 border-l-3 border-l-amber-500 bg-amber-50/80 px-4 py-2.5 text-xs font-semibold text-amber-950 dark:border-amber-500/30 dark:border-l-amber-400 dark:bg-amber-950/40 dark:text-amber-100 sm:text-sm"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <WifiOff aria-hidden="true" className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
                    <span className="min-w-0 break-words">
                      <strong>Offline</strong> · Read-only snapshot of current week
                      {offlineSavedAt ? ` (saved ${formatTimeAgo(offlineSavedAt)})` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleReconnect()}
                    disabled={isReconnecting}
                    className="slop-btn inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/70 bg-slop-ground px-3 py-1 text-xs font-bold text-amber-950 hover:bg-amber-100/70 disabled:opacity-60 dark:border-amber-400/35 dark:text-amber-100 dark:hover:bg-amber-900/40"
                  >
                    <RefreshCw aria-hidden="true" className={`h-3 w-3 ${isReconnecting ? 'animate-spin' : ''}`} />
                    {isReconnecting ? 'Retrying...' : 'Retry'}
                  </button>
                </div>
              )}

              {errorBanner && (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-3 rounded-xl border border-rose-200/90 border-l-3 border-l-rose-500 bg-rose-50/70 px-4 py-2.5 text-xs font-semibold text-rose-950 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/45 dark:text-rose-200 sm:text-sm"
                >
                  <span className="min-w-0 flex-1 break-words">{errorBanner}</span>
                  <button
                    type="button"
                    onClick={() => setErrorBanner(null)}
                    aria-label="Dismiss error"
                    className="shrink-0 rounded-lg p-1 text-rose-700 hover:bg-rose-100 dark:text-rose-300 dark:hover:bg-rose-900/60"
                  >
                    <X aria-hidden="true" className="h-4 w-4" />
                  </button>
                </div>
              )}

              {infoBanner && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200/90 border-l-3 border-l-emerald-500 bg-emerald-50/70 px-4 py-2.5 text-xs font-semibold text-emerald-950 dark:border-emerald-500/25 dark:border-l-emerald-400 dark:bg-emerald-950/45 dark:text-emerald-200 sm:text-sm"
                >
                  <span className="min-w-0 flex-1 break-words">{infoBanner}</span>
                  <button
                    type="button"
                    onClick={() => setInfoBanner(null)}
                    aria-label="Dismiss notice"
                    className="shrink-0 rounded-lg p-1 text-emerald-700 hover:bg-emerald-100 dark:text-emerald-300 dark:hover:bg-emerald-900/60"
                  >
                    <X aria-hidden="true" className="h-4 w-4" />
                  </button>
                </div>
              )}

              {loadingBannerMode && (
                <WeeklyReviewLoadingBanner
                  settings={settings}
                  mode={loadingBannerMode}
                  startedAt={loadingBannerStartedAt}
                />
              )}
            </div>
          )}

          {loading || !settings ? (
            <div className="flex items-center justify-center py-24 text-sm font-semibold text-stone-600 dark:text-stone-400">
              <RefreshCw aria-hidden="true" className="mr-2 h-4 w-4 animate-spin text-slop-accent" />
              Loading SlopMiles...
            </div>
          ) : (
            <Suspense fallback={viewLoadingFallback}>
              {tab === 'training' && (
                <TrainingView
                  todayIso={todayIso}
                  reports={reports}
                  assessments={assessments}
                  persistedRuns={persistedRuns}
                  adHocStrength={adHocStrength}
                  shoes={shoes}
                  settings={settings}
                  races={races}
                  liveSync={liveSync}
                  isGenerating={effectiveIsBusy}
                  isOffline={isOfflineMode}
                  focusReviewSignal={focusReviewSignal}
                  focusDateSignal={focusDateSignal}
                  onOpenAssessment={openAssessment}
                  unreadReportIds={unread.reportIds}
                  onReviewRead={markReportRead}
                  onGenerateReview={handleGenerateReview}
                  onAnswerFollowUps={handleAnswerFollowUps}
                  onToggleWorkout={handleToggleWorkout}
                  onToggleStrength={handleToggleStrength}
                  onSkipWorkout={handleSkipWorkout}
                  onUpdateWorkoutTime={handleUpdateWorkoutTime}
                  onSaveRunCorrection={handleSaveRunCorrection}
                  onRevertRunCorrection={handleRevertRunCorrection}
                  onSaveWorkoutNotes={handleSaveWorkoutNotes}
                  onSaveRunNote={handleSaveRunNote}
                  onDeleteRunNote={handleDeleteRunNote}
                  onSelectRunShoe={handleSelectRunShoe}
                  onSaveShoe={handleSaveShoe}
                  onChangePlan={handleChangePlan}
                  onOpenWorkouts={() => switchTab('workouts')}
                  onOpenShoes={openShoeSettings}
                  onOpenSettings={(settingsTab) => navigate({ tab: 'settings', settingsTab })}
                />
              )}

              {tab !== 'training' && isOfflineMode && (
                <section className="slop-surface mx-auto max-w-lg rounded-2xl p-6 text-center sm:p-8">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                    <WifiOff aria-hidden="true" className="h-5 w-5" />
                  </div>
                  <h1 className="font-display mt-4 text-xl font-bold text-slop-ink">
                    Offline Mode
                  </h1>
                  <p className="mt-2 text-sm text-stone-600 dark:text-stone-400">
                    {tab === 'coach'
                      ? 'Coach Chat'
                      : tab === 'roadmap'
                        ? 'Roadmap'
                        : tab === 'races'
                          ? 'Races'
                          : tab === 'workouts'
                            ? 'Workouts'
                          : 'Settings'}{' '}
                    needs a connection to your SlopMiles server. Your current training week remains available to view offline.
                  </p>
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => switchTab('training')}
                      className="slop-btn bg-slop-accent inline-flex min-h-10 items-center justify-center rounded-xl px-4 py-2 text-xs font-bold text-white"
                    >
                      View Current Week
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleReconnect()}
                      disabled={isReconnecting}
                      className="slop-btn inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-black/[0.1] bg-slop-ground px-4 py-2 text-xs font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12]"
                    >
                      <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${isReconnecting ? 'animate-spin' : ''}`} />
                      {isReconnecting ? 'Checking...' : 'Retry Connection'}
                    </button>
                  </div>
                </section>
              )}

              {tab === 'workouts' && !isOfflineMode && (
                <WorkoutsView
                  todayIso={todayIso}
                  reports={reports}
                  settings={settings}
                  onChangePlan={handleChangePlan}
                />
              )}

              {(tab === 'roadmap' || tab === 'coach') && !hasCoach && !isOfflineMode && (
                <section className="mx-auto max-w-lg py-14 text-center">
                  <h1 className="font-display text-xl font-bold text-slop-ink">The AI coach is off</h1>
                  <p className="mt-2 text-sm text-stone-600 dark:text-stone-400">
                    {tab === 'coach' ? 'Chat' : 'The roadmap'} comes from the coach. Nothing you had was
                    deleted, and it comes back when you turn the coach on.
                  </p>
                  <button
                    type="button"
                    onClick={() => navigate({ tab: 'settings', settingsTab: 'coach' })}
                    className="slop-btn bg-slop-accent mt-5 inline-flex min-h-11 items-center justify-center rounded-xl px-4 py-2 text-sm font-bold text-white"
                  >
                    Coach Settings
                  </button>
                </section>
              )}

              {tab === 'roadmap' && hasCoach && !isOfflineMode && (
                <RoadmapView
                  unreadAssessmentIds={unread.assessmentIds}
                  onAssessmentRead={markAssessmentRead}
                  roadmaps={roadmaps}
                  assessments={assessments}
                  persistedRuns={persistedRuns}
                  races={races}
                  liveSync={liveSync}
                  todayIso={todayIso}
                  hasReports={reports.some((r) => sharesHistory(r.dataSource, settings.dataSource))}
                  settings={settings}
                  selectedMacrocycleId={selectedMacrocycleId}
                  isGeneratingReview={
                    effectiveIsGeneratingReview ||
                    isAutoAmending ||
                    serverActiveJob?.kind === 'amendment'
                  }
                  onSelectMacrocycleId={setSelectedMacrocycleId}
                  onRunInitialAssessmentAndPlan={handleGenerateReview}
                  onOpenCoach={() => switchTab('coach')}
                />
              )}

              {tab === 'coach' && hasCoach && !isOfflineMode && (
                <CoachChatView
                  settings={settings}
                  onSettingsUpdated={(next) => {
                    const runsChanged = haveRunsChanged(settings, next);
                    setSettings(next);
                    if (runsChanged) {
                      reloadRuns();
                      void api
                        .getAssessments()
                        .then((res) => {
                          setAssessments(res.assessments);
                          setRoadmaps(res.roadmaps ?? []);
                        })
                        .catch(() => undefined);
                    }
                  }}
                  onReportUpdated={(updated) => {
                    setReports((prev) =>
                      prev.map((r) => (r.id === updated.id ? updated : r))
                    );
                  }}
                  onRoadmapUpdated={(updated) => {
                    setRoadmaps((prev) => [
                      updated,
                      ...prev.filter((rm) => rm.id !== updated.id),
                    ]);
                    setSelectedMacrocycleId(`roadmap:${updated.id}`);
                  }}
                  onRacesUpdated={(next) => setRaces(next)}
                  onLiveSyncUpdated={(next) => {
                    if (next) {
                      setLiveSync(next);
                    } else {
                      void syncLiveRuns(false);
                    }
                    void refreshPersistedRuns();
                  }}
                  onAutoAmendmentStarted={notifyAutoAmendmentStarted}
                  onOpenDashboard={() => switchTab('training')}
                  onOpenRunDate={(dateIso) => {
                    setFocusDateSignal((prev) => ({ date: dateIso, seq: (prev?.seq ?? 0) + 1 }));
                    navigate({ tab: 'training', settingsTab: 'general' });
                  }}
                  onOpenReviews={() => {
                    navigate({ tab: 'training', settingsTab: 'general' });
                    setFocusReviewSignal((n) => n + 1);
                  }}
                  onOpenAssessment={openAssessment}
                  onOpenRaces={() => switchTab('races')}
                  onOpenMemories={openCoachMemories}
                  onUnreadChange={setHasUnreadChat}
                  onReplyRecovered={() => void loadAll({ background: true })}
                  requestedSessionId={requestedChatId}
                  onRequestedSessionOpened={handleRequestedChatOpened}
                />
              )}

              {tab === 'races' && !isOfflineMode && (
                <RacesView
                  races={races}
                  settings={settings}
                  todayIso={todayIso}
                  runsVersion={liveSync?.fetchedAt}
                  onRacesChange={(next) => setRaces(next)}
                  onVdotChange={(next) =>
                    setSettings((prev) => (prev ? { ...prev, currentVdot: next } : prev))
                  }
                />
              )}

              {tab === 'settings' && !isOfflineMode && (
                <SettingsView
                  settings={settings}
                  scheduler={scheduler}
                  handBuiltCount={countHandBuilt(
                    reports.filter((r) => sharesHistory(r.dataSource, settings.dataSource)),
                    todayIso
                  )}
                  isGenerating={effectiveIsBusy}
                  authRequired={authRequired}
                  activeTab={settingsTab}
                  onTabChange={switchSettingsTab}
                  onUpdated={(next, updatedReports, nextScheduler) => {
                    const runsChanged = haveRunsChanged(settings, next);
                    setSettings(next);
                    if (nextScheduler) setScheduler(nextScheduler);
                    if (updatedReports && updatedReports.length > 0) {
                      const byId = new Map(updatedReports.map((r) => [r.id, r]));
                      setReports((prev) => prev.map((r) => byId.get(r.id) ?? r));
                    }
                    if (runsChanged) {
                      reloadRuns();
                      void api
                        .getAssessments()
                        .then((res) => {
                          setAssessments(res.assessments);
                          setRoadmaps(res.roadmaps ?? []);
                        })
                        .catch(() => undefined);
                    }
                  }}
                  onSaveSchedule={handleSaveSchedule}
                  onRunNow={handleGenerateReview}
                  onDeleteAllData={handleDeleteAllData}
                  onLogout={handleLogout}
                  shoes={shoes}
                  focusShoesSignal={focusShoesSignal}
                  onShoesFocused={() => setFocusShoesSignal(0)}
                  focusMemoriesSignal={focusMemoriesSignal}
                  onMemoriesFocused={() => setFocusMemoriesSignal(0)}
                  onSaveShoe={handleSaveShoe}
                  onToggleRetireShoe={handleToggleRetireShoe}
                  onDeleteShoe={handleDeleteShoe}
                  onReorderShoes={handleReorderShoes}
                  onPlanChanged={() => {
                    void api.getReports().then((r) => setReports(r.reports)).catch(() => undefined);
                  }}
                />
              )}
            </Suspense>
          )}
          </div>
        </main>

        {/* ==================== MOBILE FIXED BOTTOM TAB BAR (< lg) ==================== */}
        <nav
          aria-label="Mobile"
          hidden={mobileKeyboard.isKeyboardOpen}
          className={
            mobileKeyboard.isKeyboardOpen
              ? 'hidden'
              : 'fixed inset-x-0 bottom-0 z-30 border-t border-black/[0.08] bg-slop-ground/95 px-1.5 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-24 after:bg-slop-ground dark:border-white/[0.08] lg:hidden'
          }
        >
          <ul
            className={`grid min-h-[58px] items-center ${mobileNavItems.length === 4 ? 'grid-cols-4' : 'grid-cols-5'}`}
          >
            {mobileNavItems.map((item) => {
              const active = tab === item.id || (tab === 'workouts' && hasCoach && item.id === 'training');
              const href = routeToPathname({
                tab: item.id,
                settingsTab: item.id === 'settings' ? settingsTab : 'general',
              });
              return (
                <li key={item.id} className="min-w-0">
                  <a
                    href={href}
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        switchTab(item.id);
                      }
                    }}
                    aria-current={active ? 'page' : undefined}
                    className={`flex min-w-0 flex-col items-center justify-center gap-0.5 border-t-2 px-0.5 py-1.5 transition ${
                      active
                        ? 'border-slop-accent text-slop-accent'
                        : 'border-transparent text-stone-600 dark:text-stone-400'
                    }`}
                  >
                    <span className="relative">
                      <NavIcon id={item.icon} />
                      {unreadTabs[item.id] && (
                        <UnreadDot
                          label={unreadTabs[item.id]!}
                          className="absolute -right-1 -top-0.5 ring-2 ring-slop-ground"
                        />
                      )}
                    </span>
                    <span className="max-w-full truncate text-[0.625rem] font-bold leading-normal">
                      {item.label}
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
    </div>
  );
}
