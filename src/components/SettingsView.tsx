import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  Dumbbell,
  ExternalLink,
  Eye,
  EyeOff,
  HeartPulse,
  History,
  LogOut,
  Monitor,
  Moon,
  Plug,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  Unlink,
} from 'lucide-react';
import type {
  AiProviderMode,
  AppSettings,
  AthleteProfile,
  AuthSessionSummary,
  DataSourceMode,
  DefaultWorkoutTimes,
  ScheduleConfig,
  SchedulerStatus,
  ShoeWithStats,
  ThemeColorId,
  ThemeMode,
  WeeklyReportRecord,
} from '../../shared/types';
import { api, AuthRequiredError } from '../lib/api';
import { useCopyFeedback } from '../lib/useCopyFeedback';
import {
  getHarnessSignInCommand,
  getHarnessSignInHint,
  useHarnesses,
} from '../lib/useHarnesses';
import { ConfirmDialog } from './ConfirmDialog';
import { DAYS_OF_WEEK, formatDistanceFromMeters, formatShortDate } from '../lib/format';
import {
  applyThemeColor,
  applyThemeMode,
  getSystemPrefersDark,
  getThemePalette,
  THEME_LIST,
  useResolvedThemeMode,
} from '../lib/themes';
import {
  getProviderCliName,
  getProviderDisplayName,
  isProviderCliAvailable,
} from '../lib/models';
import { DefaultWorkoutTimesEditor } from './DefaultWorkoutTimesEditor';
import { VdotSettingsCard } from './VdotSettingsCard';
import { StravaWebhookCard } from './StravaWebhookCard';
import { MascotImage } from './MascotImage';
import { MobilePairingDialog } from './MobilePairingDialog';
import { NotificationsView } from './NotificationsView';
import { AppleHealthSummary } from './AppleHealthSummary';
import { ScheduleView } from './ScheduleView';
import { CoachMemoriesSection } from './CoachMemoriesSection';
import { SummaryModelPicker } from './SummaryModelPicker';
import { ShoeRotationSettings, type ShoeRotationSettingsProps } from './ShoeRotationSettings';

export type SettingsTab = 'general' | 'coach' | 'notifications' | 'connection';

const AI_PROVIDER_OPTIONS: readonly AiProviderMode[] = [
  'antigravity_cli',
  'codex_cli',
  'pi_cli',
  'claude_cli',
];

interface SettingsViewProps {
  settings: AppSettings;
  scheduler: SchedulerStatus | null;
  isGenerating: boolean;
  isBackfillingRuns: boolean;
  authRequired: boolean;
  activeTab: SettingsTab;
  onTabChange: (next: SettingsTab) => void;
  onUpdated: (next: AppSettings, updatedReports?: WeeklyReportRecord[]) => void;
  onSaveSchedule: (schedule: ScheduleConfig) => Promise<void>;
  onRunNow: () => void;
  onBackfillRuns: (days?: number) => Promise<void>;
  onDeleteAllData: () => Promise<void>;
  onLogout: () => Promise<void>;
  shoes: ShoeWithStats[];
  focusShoesSignal?: number;
  onShoesFocused?: () => void;
  onSaveShoe: ShoeRotationSettingsProps['onSaveShoe'];
  onToggleRetireShoe: ShoeRotationSettingsProps['onToggleRetireShoe'];
  onDeleteShoe: ShoeRotationSettingsProps['onDeleteShoe'];
  onReorderShoes: ShoeRotationSettingsProps['onReorderShoes'];
}

type ProfileSaveStatus = 'idle' | 'error';

const PROFILE_AUTOSAVE_DEBOUNCE_MS = 500;

export function SettingsView({
  settings,
  scheduler,
  isGenerating,
  isBackfillingRuns,
  authRequired,
  activeTab,
  onTabChange,
  onUpdated,
  onSaveSchedule,
  onRunNow,
  onBackfillRuns,
  onDeleteAllData,
  onLogout,
  shoes,
  focusShoesSignal,
  onShoesFocused,
  onSaveShoe,
  onToggleRetireShoe,
  onDeleteShoe,
  onReorderShoes,
}: SettingsViewProps) {

  const nameId = useId();
  const goalEventId = useId();
  const runDaysId = useId();
  const longRunDayId = useId();
  const weekStartId = useId();
  const unitsId = useId();
  const locationId = useId();
  const philosophyId = useId();
  const injuriesId = useId();
  const strengthDaysId = useId();
  const strengthEquipId = useId();
  const strengthNotesId = useId();
  const agyCliPathId = useId();
  const codexCliPathId = useId();
  const piCliPathId = useId();
  const claudeCliPathId = useId();
  const stravaClientIdInputId = useId();
  const stravaSecretInputId = useId();
  const stravaRefreshInputId = useId();
  const settingsTabListRef = useRef<HTMLUListElement | null>(null);

  // On narrow screens the tab strip scrolls; keep the current tab in view (e.g. Connection).
  useEffect(() => {
    const current = settingsTabListRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    const list = settingsTabListRef.current;
    if (!current || !list || list.scrollWidth <= list.clientWidth) return;
    list.scrollTo({ left: current.offsetLeft - list.offsetLeft - 16, behavior: 'instant' });
  }, [activeTab]);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [pairDialogOpen, setPairDialogOpen] = useState(false);

  const [aiProvider, setAiProvider] = useState<AiProviderMode>(settings.aiProvider);
  const [agyCliPath, setAgyCliPath] = useState(settings.agyCliPath);
  const [codexCliPath, setCodexCliPath] = useState(settings.codexCliPath);
  const [piCliPath, setPiCliPath] = useState(settings.piCliPath);
  const [claudeCliPath, setClaudeCliPath] = useState(settings.claudeCliPath ?? '');
  const [agyModelsLive, setAgyModelsLive] = useState<boolean | null>(null);
  const [codexModelsLive, setCodexModelsLive] = useState<boolean | null>(null);
  const [piModelsLive, setPiModelsLive] = useState<boolean | null>(null);
  const [claudeModelsLive, setClaudeModelsLive] = useState<boolean | null>(null);

  const [dataSource, setDataSource] = useState<DataSourceMode>(settings.dataSource);
  const [stravaClientId, setStravaClientId] = useState('');
  const [stravaClientSecret, setStravaClientSecret] = useState('');
  const [stravaRefreshToken, setStravaRefreshToken] = useState('');
  const [showStravaSecret, setShowStravaSecret] = useState(false);
  const [showStravaRefresh, setShowStravaRefresh] = useState(false);
  const [athlete, setAthlete] = useState<AthleteProfile>(settings.athlete);

  const [saving, setSaving] = useState(false);
  const [profileSaveStatus, setProfileSaveStatus] = useState<ProfileSaveStatus>('idle');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const { copied: copiedAuthUrl, copy: copyAuthUrlText } = useCopyFeedback(3000);
  const { copied: copiedHarnessCmd, copy: copyHarnessCmd } = useCopyFeedback(2500);
  const [harnessActionBusy, setHarnessActionBusy] = useState<AiProviderMode | null>(null);
  const [testingStrava, setTestingStrava] = useState(false);
  const [sessions, setSessions] = useState<AuthSessionSummary[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [deletingAllData, setDeletingAllData] = useState(false);
  const [stravaTestResult, setStravaTestResult] = useState<{
    ok: boolean;
    athleteName?: string;
    recentRuns7d?: number;
    recentRuns30d?: number;
    latestRun?: {
      name: string;
      startDate: string;
      distanceMeters: number;
      movingTimeSeconds: number;
    } | null;
    error?: string;
  } | null>(null);

  const isMountedRef = useRef(true);
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;

  const athleteRef = useRef<AthleteProfile>(settings.athlete);
  const lastSyncedPropAthleteJsonRef = useRef<string>(JSON.stringify(settings.athlete));
  const athleteEditVersionRef = useRef(0);
  const athleteSavedVersionRef = useRef(0);
  const athleteInFlightVersionRef = useRef(0);
  const athleteSavingRef = useRef(false);
  const athleteFlushRequestedRef = useRef(false);
  const athleteDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 4500);
  }, []);

  const harnessesState = useHarnesses({
    enabled: activeTab === 'coach',
    onSettingsUpdated: (next) => onUpdatedRef.current(next),
    onJobFinished: (harness) => {
      if (harness.job?.status === 'success') {
        showToast('ok', harness.job.message || `${harness.displayName} updated.`);
      } else if (harness.job?.status === 'error') {
        showToast('err', harness.job.error || `${harness.displayName} operation failed.`);
      }
    },
  });

  const handleInstallHarness = async (provider: AiProviderMode) => {
    setHarnessActionBusy(provider);
    try {
      await harnessesState.install(provider);
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      if (isMountedRef.current) setHarnessActionBusy(null);
    }
  };

  const handleUpdateHarness = async (provider: AiProviderMode) => {
    setHarnessActionBusy(provider);
    try {
      await harnessesState.update(provider);
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      if (isMountedRef.current) setHarnessActionBusy(null);
    }
  };

  const handleUninstallHarness = async (provider: AiProviderMode) => {
    setHarnessActionBusy(provider);
    try {
      await harnessesState.uninstall(provider);
      showToast('ok', `Removed managed ${getProviderDisplayName(provider)}.`);
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      if (isMountedRef.current) setHarnessActionBusy(null);
    }
  };

  const handleCheckHarnessUpdates = async () => {
    await harnessesState.refresh({ checkUpdates: true });
    showToast('ok', 'Checked for harness updates.');
  };


  useEffect(() => {
    setAiProvider(settings.aiProvider);
  }, [settings.aiProvider]);

  useEffect(() => {
    setAgyCliPath(settings.agyCliPath);
  }, [settings.agyCliPath]);

  useEffect(() => {
    setCodexCliPath(settings.codexCliPath);
  }, [settings.codexCliPath]);

  useEffect(() => {
    setPiCliPath(settings.piCliPath);
  }, [settings.piCliPath]);

  useEffect(() => {
    setClaudeCliPath(settings.claudeCliPath ?? '');
  }, [settings.claudeCliPath]);

  useEffect(() => {
    setDataSource(settings.dataSource);
  }, [settings.dataSource]);

  const refreshSessions = useCallback(async () => {
    if (!authRequired) return;
    try {
      const res = await api.getAuthSessions();
      if (isMountedRef.current) setSessions(res.sessions);
    } catch {
      // ignore transient errors
    }
  }, [authRequired]);

  useEffect(() => {
    if (!authRequired || activeTab !== 'general') return;
    let active = true;
    setLoadingSessions(true);
    api
      .getAuthSessions()
      .then((res) => {
        if (active) setSessions(res.sessions);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoadingSessions(false);
      });
    return () => {
      active = false;
    };
  }, [authRequired, activeTab]);

  const handleRevokeSession = async (id: string, isCurrent?: boolean) => {
    setRevokingSessionId(id);
    try {
      const res = await api.revokeAuthSession(id);
      if (isCurrent) {
        await onLogout();
        return;
      }
      setSessions(res.sessions);
      showToast('ok', 'Session revoked.');
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setRevokingSessionId(null);
    }
  };

  const handleRevokeOtherSessions = async () => {
    setRevokingOthers(true);
    try {
      const res = await api.revokeOtherAuthSessions();
      setSessions(res.sessions);
      showToast(
        'ok',
        res.revoked > 0
          ? `Signed out ${res.revoked} other ${res.revoked === 1 ? 'device' : 'devices'}.`
          : 'No other devices were signed in.'
      );
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setRevokingOthers(false);
    }
  };

  useEffect(() => {
    const incomingJson = JSON.stringify(settings.athlete);
    if (incomingJson === lastSyncedPropAthleteJsonRef.current) {
      return;
    }
    lastSyncedPropAthleteJsonRef.current = incomingJson;
    if (
      athleteEditVersionRef.current > athleteSavedVersionRef.current ||
      athleteSavingRef.current
    ) {
      return;
    }
    athleteRef.current = settings.athlete;
    setAthlete(settings.athlete);
  }, [settings.athlete]);

  const flushAthleteSave = useCallback(
    async (options?: { keepalive?: boolean; forceSendOnUnload?: boolean }) => {
      if (athleteDebounceTimerRef.current) {
        clearTimeout(athleteDebounceTimerRef.current);
        athleteDebounceTimerRef.current = null;
      }

      if (athleteEditVersionRef.current <= athleteSavedVersionRef.current) {
        return;
      }

      if (athleteSavingRef.current) {
        athleteFlushRequestedRef.current = true;
        if (
          options?.forceSendOnUnload &&
          athleteEditVersionRef.current > athleteInFlightVersionRef.current
        ) {
          const snapshot = athleteRef.current;
          void api
            .updateSettings({ athlete: snapshot }, { keepalive: true })
            .catch(() => undefined);
        }
        return;
      }

      if (JSON.stringify(athleteRef.current) === lastSyncedPropAthleteJsonRef.current) {
        athleteSavedVersionRef.current = athleteEditVersionRef.current;
        if (isMountedRef.current) {
          setProfileSaveStatus('idle');
        }
        return;
      }

      athleteSavingRef.current = true;

      try {
        while (athleteEditVersionRef.current > athleteSavedVersionRef.current) {
          athleteFlushRequestedRef.current = false;
          const targetVersion = athleteEditVersionRef.current;
          const snapshot = athleteRef.current;
          const snapshotJson = JSON.stringify(snapshot);

          if (snapshotJson === lastSyncedPropAthleteJsonRef.current) {
            athleteSavedVersionRef.current = targetVersion;
            continue;
          }

          athleteInFlightVersionRef.current = targetVersion;
          const res = await api.updateSettings(
            { athlete: snapshot },
            options?.keepalive ? { keepalive: true } : undefined
          );

          athleteSavedVersionRef.current = targetVersion;
          lastSyncedPropAthleteJsonRef.current = JSON.stringify(res.settings.athlete);
          onUpdatedRef.current(res.settings);

          if (
            athleteEditVersionRef.current > athleteSavedVersionRef.current &&
            athleteDebounceTimerRef.current !== null &&
            !athleteFlushRequestedRef.current
          ) {
            break;
          }
        }

        if (isMountedRef.current) {
          setProfileSaveStatus('idle');
        }
      } catch (err) {
        if (isMountedRef.current) {
          setProfileSaveStatus('error');
          showToast('err', err instanceof Error ? err.message : String(err));
        }
      } finally {
        athleteSavingRef.current = false;
      }
    },
    [showToast]
  );

  const updateAthlete = useCallback(
    (patch: Partial<AthleteProfile>, mode: 'debounced' | 'immediate') => {
      const next: AthleteProfile = { ...athleteRef.current, ...patch };
      athleteRef.current = next;
      athleteEditVersionRef.current += 1;
      setAthlete(next);

      if (mode === 'immediate') {
        void flushAthleteSave();
        return;
      }

      if (athleteDebounceTimerRef.current) {
        clearTimeout(athleteDebounceTimerRef.current);
      }
      athleteDebounceTimerRef.current = setTimeout(() => {
        athleteDebounceTimerRef.current = null;
        void flushAthleteSave();
      }, PROFILE_AUTOSAVE_DEBOUNCE_MS);
    },
    [flushAthleteSave]
  );

  useEffect(() => {
    if (activeTab !== 'general') {
      void flushAthleteSave();
    }
  }, [activeTab, flushAthleteSave]);

  const handleSelectTab = (next: SettingsTab) => {
    if (activeTab === 'general' && next !== 'general') {
      void flushAthleteSave();
    }
    onTabChange(next);
  };

  useEffect(() => {
    isMountedRef.current = true;
    const handlePageHide = () => {
      if (athleteEditVersionRef.current > athleteSavedVersionRef.current) {
        void flushAthleteSave({ keepalive: true, forceSendOnUnload: true });
      }
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      isMountedRef.current = false;
      window.removeEventListener('pagehide', handlePageHide);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (athleteEditVersionRef.current > athleteSavedVersionRef.current) {
        void flushAthleteSave({ keepalive: true });
      }
    };
  }, [flushAthleteSave]);

  const persistInstant = async (patch: Parameters<typeof api.updateSettings>[0]) => {
    try {
      const res = await api.updateSettings(patch);
      onUpdated(res.settings, res.updatedReports);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    }
  };

  // The week start is stored as the review day (`schedule.dayOfWeek`): the coach always
  // reviews the night before a new week starts.
  const [weekStartDow, setWeekStartDow] = useState(() => (settings.schedule.dayOfWeek + 1) % 7);
  useEffect(() => {
    setWeekStartDow((settings.schedule.dayOfWeek + 1) % 7);
  }, [settings.schedule.dayOfWeek]);

  const handleSelectWeekStart = (next: number) => {
    setWeekStartDow(next);
    onSaveSchedule({ ...settings.schedule, dayOfWeek: (next + 6) % 7 }).catch((err: unknown) => {
      if (err instanceof AuthRequiredError) return;
      setWeekStartDow((settings.schedule.dayOfWeek + 1) % 7);
      showToast('err', err instanceof Error ? err.message : String(err));
    });
  };

  const handleUpdateDefaultWorkoutTimes = (patch: Partial<DefaultWorkoutTimes>) =>
    persistInstant({ defaultWorkoutTimes: patch });

  const handleSelectAiProvider = (next: AiProviderMode) => {
    setAiProvider(next);
    void persistInstant({ aiProvider: next });
  };

  const handleSelectDataSource = (next: DataSourceMode) => {
    setDataSource(next);
    void persistInstant({ dataSource: next });
  };

  const handleSelectThemeColor = (next: ThemeColorId) => {
    applyThemeColor(next);
    void persistInstant({ themeColor: next });
  };

  const handleSelectThemeMode = (next: ThemeMode) => {
    applyThemeMode(next);
    void persistInstant({ themeMode: next });
  };

  const resolvedThemeMode = useResolvedThemeMode();

  useEffect(() => {
    if (activeTab !== 'coach') return;
    let cancelled = false;
    const checks: Array<{
      provider: AiProviderMode;
      available: boolean;
      setLive: (live: boolean | null) => void;
    }> = [
      { provider: 'antigravity_cli', available: settings.agyCliAvailable, setLive: setAgyModelsLive },
      { provider: 'codex_cli', available: settings.codexCliAvailable, setLive: setCodexModelsLive },
      { provider: 'pi_cli', available: settings.piCliAvailable, setLive: setPiModelsLive },
      {
        provider: 'claude_cli',
        available: settings.claudeCliAvailable ?? false,
        setLive: setClaudeModelsLive,
      },
    ];
    for (const check of checks) {
      if (!check.available) {
        check.setLive(false);
        continue;
      }
      void api
        .listProviderModels(check.provider)
        .then((res) => {
          if (!cancelled) check.setLive(res.live);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [
    activeTab,
    settings.agyCliAvailable,
    settings.agyCliPath,
    settings.codexCliAvailable,
    settings.codexCliPath,
    settings.piCliAvailable,
    settings.piCliPath,
    settings.claudeCliAvailable,
    settings.claudeCliPath,
  ]);

  const saveTypedStravaCredentialsIfAny = async () => {
    const secrets: {
      stravaClientId?: string;
      stravaClientSecret?: string;
      stravaRefreshToken?: string;
    } = {};
    if (stravaClientId.trim()) secrets.stravaClientId = stravaClientId.trim();
    if (stravaClientSecret.trim()) secrets.stravaClientSecret = stravaClientSecret.trim();
    if (stravaRefreshToken.trim()) secrets.stravaRefreshToken = stravaRefreshToken.trim();

    if (Object.keys(secrets).length > 0) {
      const saved = await api.updateSettings({ dataSource: 'strava_api', secrets });
      onUpdated(saved.settings);
      setDataSource('strava_api');
      setStravaClientId('');
      setStravaClientSecret('');
      setStravaRefreshToken('');
      return true;
    }
    return false;
  };

  const handleSaveStravaOnly = async () => {
    setSaving(true);
    try {
      const hadChanges = await saveTypedStravaCredentialsIfAny();
      if (!hadChanges) {
        await persistInstant({ dataSource: 'strava_api' });
      } else {
        showToast('ok', 'Strava credentials saved.');
      }
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleConnectStrava = async () => {
    try {
      await saveTypedStravaCredentialsIfAny();
      const { url } = await api.getStravaAuthUrl();
      window.location.href = url;
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopyAuthUrl = async () => {
    try {
      await saveTypedStravaCredentialsIfAny();
      const { url } = await api.getStravaAuthUrl();
      const ok = await copyAuthUrlText(url);
      showToast(ok ? 'ok' : 'err', ok ? 'Auth URL copied.' : 'Could not copy Auth URL to clipboard.');
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    }
  };

  const handleTestStrava = async () => {
    setTestingStrava(true);
    setStravaTestResult(null);
    try {
      await saveTypedStravaCredentialsIfAny();
      const res = await api.testStrava();
      onUpdated(res.settings);
      setStravaTestResult(res);
    } catch (err) {
      setStravaTestResult({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingStrava(false);
    }
  };

  const handleDisconnectStrava = async () => {
    const res = await api.disconnectStrava();
    onUpdated(res.settings);
    setDataSource(res.settings.dataSource);
    setStravaTestResult(null);
    showToast('ok', 'Cleared Strava token.');
  };

  const openDeleteDataDialog = () => {
    if (deletingAllData || isGenerating) return;
    setDeleteDialogOpen(true);
  };

  const handleDeleteAllData = async () => {
    setDeleteDialogOpen(false);
    setDeletingAllData(true);
    try {
      await onDeleteAllData();
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      if (isMountedRef.current) {
        setDeletingAllData(false);
      }
    }
  };

  const units = athlete.units;

  return (
    <div className="max-w-4xl space-y-7 sm:space-y-8">
      <h1 className="sr-only">Settings</h1>

      {/* Clean Underline Sub-Navigation inside Settings */}
      <nav aria-label="Settings" className="border-b border-black/[0.08] dark:border-white/[0.1]">
        <ul
          ref={settingsTabListRef}
          className="-mb-px flex gap-6 overflow-x-auto pr-8 text-xs font-bold [mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] [scrollbar-width:none] sm:pr-0 sm:text-sm sm:[mask-image:none]"
        >
          {(
            [
              { id: 'general', label: 'Profile & Theme', href: '/settings' },
              { id: 'coach', label: 'Coach', href: '/settings/coach' },
              { id: 'notifications', label: 'Notifications', href: '/settings/notifications' },
              { id: 'connection', label: 'Connection', href: '/settings/connection' },
            ] as const
          ).map((tb) => {
            const isCurrent = activeTab === tb.id;
            return (
              <li key={tb.id} className="shrink-0">
                <a
                  href={tb.href}
                  aria-current={isCurrent ? 'page' : undefined}
                  onClick={(e) => {
                    if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                      e.preventDefault();
                      handleSelectTab(tb.id);
                    }
                  }}
                  className={`inline-block whitespace-nowrap border-b-2 pb-3 pt-1 transition ${
                    isCurrent
                      ? 'border-slop-accent text-slop-ink'
                      : 'border-transparent text-stone-500 hover:border-black/15 hover:text-slop-ink dark:text-stone-400 dark:hover:border-white/20'
                  }`}
                >
                  {tb.label}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>

      {toast && (
        <div
          role={toast.type === 'err' ? 'alert' : 'status'}
          aria-live={toast.type === 'err' ? 'assertive' : 'polite'}
          className={`break-words rounded-xl border border-l-3 px-4 py-2.5 text-xs font-bold sm:text-sm ${
            toast.type === 'ok'
              ? 'border-emerald-200 border-l-emerald-500 bg-emerald-50/75 text-emerald-950 dark:border-emerald-500/25 dark:border-l-emerald-400 dark:bg-emerald-950/50 dark:text-emerald-200'
              : 'border-rose-200 border-l-rose-500 bg-rose-50/75 text-rose-950 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/50 dark:text-rose-200'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* ==================== TAB 1: THEME & ATHLETE PROFILE ==================== */}
      {activeTab === 'general' && (
        <div className="slop-msg-in space-y-8">
          {/* Athlete Profile */}
          <section>
            <div className="flex min-h-[28px] flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-slop-ink">Training Profile</h2>
              <div className="flex items-center gap-2">
                <div role="status" aria-live="polite">
                  {profileSaveStatus === 'error' && (
                    <button
                      type="button"
                      onClick={() => void flushAthleteSave()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-rose-100 px-2.5 py-1 text-xs font-bold text-rose-900 transition hover:bg-rose-200 dark:bg-rose-500/20 dark:text-rose-200 dark:hover:bg-rose-500/30"
                    >
                      Save failed · Retry
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void (async () => {
                      await flushAthleteSave();
                      await persistInstant({ onboardingCompleted: false });
                    })();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold text-slop-accent transition hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
                >
                  <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
                  Guided setup
                </button>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="min-w-0">
                <label
                  htmlFor={nameId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  Name
                </label>
                <input
                  id={nameId}
                  name="name"
                  type="text"
                  autoComplete="name"
                  value={athlete.name}
                  onChange={(e) => updateAthlete({ name: e.target.value }, 'debounced')}
                  onBlur={() => void flushAthleteSave()}
                  placeholder="Your name"
                  className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base font-medium sm:text-sm"
                />
              </div>

              <div className="min-w-0 sm:col-span-2">
                <label
                  htmlFor={goalEventId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  General Goal
                </label>
                <input
                  id={goalEventId}
                  name="goalEvent"
                  type="text"
                  value={athlete.goalEvent ?? ''}
                  onChange={(e) => updateAthlete({ goalEvent: e.target.value }, 'debounced')}
                  onBlur={() => void flushAthleteSave()}
                  placeholder="Build aerobic base, stay un-injured..."
                  className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base font-medium sm:text-sm"
                />
              </div>

              <div className="min-w-0">
                <label
                  htmlFor={weekStartId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  Week Starts
                </label>
                <select
                  id={weekStartId}
                  name="weekStartDay"
                  aria-describedby={`${weekStartId}-hint`}
                  value={weekStartDow}
                  onChange={(e) => handleSelectWeekStart(Number(e.target.value))}
                  className="slop-input mt-1 w-full rounded-xl py-2 pl-3.5 pr-9 text-base font-medium text-slop-ink sm:text-sm"
                >
                  {DAYS_OF_WEEK.map((d, idx) => (
                    <option key={d} value={idx}>
                      {d}
                    </option>
                  ))}
                </select>
                <p
                  id={`${weekStartId}-hint`}
                  className="mt-1 text-xs text-stone-600 dark:text-stone-400"
                >
                  Your coach reviews the week {DAYS_OF_WEEK[(weekStartDow + 6) % 7]} night.
                </p>
              </div>

              <div className="min-w-0">
                <label
                  htmlFor={runDaysId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  Run Days / Week
                </label>
                <select
                  id={runDaysId}
                  name="runDaysPerWeek"
                  value={athlete.runDaysPerWeek ?? ''}
                  onChange={(e) =>
                    updateAthlete(
                      { runDaysPerWeek: e.target.value === '' ? null : Number(e.target.value) },
                      'immediate'
                    )
                  }
                  className="slop-input mt-1 w-full rounded-xl py-2 pl-3.5 pr-9 text-base font-medium text-slop-ink sm:text-sm"
                >
                  <option value="">Flexible</option>
                  {[2, 3, 4, 5, 6, 7].map((n) => (
                    <option key={n} value={n}>
                      {n} days / week
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0">
                <label
                  htmlFor={longRunDayId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  Long Run Day
                </label>
                <select
                  id={longRunDayId}
                  name="preferredLongRunDay"
                  value={athlete.preferredLongRunDay ?? ''}
                  onChange={(e) =>
                    updateAthlete({ preferredLongRunDay: e.target.value }, 'immediate')
                  }
                  className="slop-input mt-1 w-full rounded-xl py-2 pl-3.5 pr-9 text-base font-medium text-slop-ink sm:text-sm"
                >
                  <option value="">No preference</option>
                  {DAYS_OF_WEEK.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0">
                <label
                  htmlFor={unitsId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  Units
                </label>
                <select
                  id={unitsId}
                  name="units"
                  value={athlete.units}
                  onChange={(e) =>
                    updateAthlete({ units: e.target.value as 'mi' | 'km' }, 'immediate')
                  }
                  className="slop-input mt-1 w-full rounded-xl py-2 pl-3.5 pr-9 text-base font-medium text-slop-ink sm:text-sm"
                >
                  <option value="mi">Miles (mi &amp; min/mi)</option>
                  <option value="km">Kilometers (km &amp; min/km)</option>
                </select>
              </div>

              <div className="min-w-0 sm:col-span-2 lg:col-span-3">
                <label
                  htmlFor={locationId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  Where You Run
                </label>
                <input
                  id={locationId}
                  name="location"
                  type="text"
                  maxLength={200}
                  value={athlete.location ?? ''}
                  onChange={(e) => updateAthlete({ location: e.target.value }, 'debounced')}
                  onBlur={() => void flushAthleteSave()}
                  placeholder="Denver, CO"
                  aria-describedby={`${locationId}-hint`}
                  className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base font-medium sm:text-sm"
                />
                <p
                  id={`${locationId}-hint`}
                  className="mt-1 text-xs text-stone-600 dark:text-stone-400"
                >
                  Your coach searches the web for the forecast here when planning your week. Leave
                  blank to plan without weather.
                </p>
              </div>

              <div className="min-w-0 sm:col-span-2 lg:col-span-3">
                <label
                  htmlFor={philosophyId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  Coaching Style &amp; Philosophy
                </label>
                <textarea
                  id={philosophyId}
                  name="coachingPhilosophy"
                  rows={3}
                  value={athlete.coachingPhilosophy}
                  onChange={(e) =>
                    updateAthlete({ coachingPhilosophy: e.target.value }, 'debounced')
                  }
                  onBlur={() => void flushAthleteSave()}
                  placeholder="Describe your training methodology and preferred coaching tone (e.g. polarized 80/20, time-on-feet progression, direct and data-focused)..."
                  className="slop-input mt-1 max-h-72 w-full rounded-xl px-3 py-2 text-base [field-sizing:content] sm:text-sm"
                />
              </div>

              <div className="min-w-0 sm:col-span-2 lg:col-span-3">
                <label
                  htmlFor={injuriesId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  Injuries &amp; Constraints
                </label>
                <textarea
                  id={injuriesId}
                  name="injuriesOrConstraints"
                  rows={2}
                  value={athlete.injuriesOrConstraints}
                  onChange={(e) =>
                    updateAthlete({ injuriesOrConstraints: e.target.value }, 'debounced')
                  }
                  onBlur={() => void flushAthleteSave()}
                  className="slop-input mt-1 max-h-72 w-full rounded-xl px-3 py-2 text-base [field-sizing:content] sm:text-sm"
                />
              </div>
            </div>

            {/* Strength & Stability — clean left-accented subsection */}
            <div className="mt-7 border-l-2 border-violet-500/70 pl-4 sm:pl-5">
              <div className="flex items-center gap-2 font-display text-base font-bold text-violet-950 dark:text-violet-200">
                <Dumbbell aria-hidden="true" className="h-4 w-4 shrink-0 text-violet-700 dark:text-violet-400" />
                Strength &amp; Stability
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="min-w-0">
                  <label
                    htmlFor={strengthDaysId}
                    className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                  >
                    Sessions / Week
                  </label>
                  <input
                    id={strengthDaysId}
                    name="strengthDaysPerWeek"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={7}
                    value={athlete.strengthDaysPerWeek}
                    onChange={(e) => {
                      const parsed = Number(e.target.value);
                      const clamped = Number.isFinite(parsed)
                        ? Math.max(0, Math.min(7, Math.round(parsed)))
                        : 0;
                      updateAthlete({ strengthDaysPerWeek: clamped }, 'debounced');
                    }}
                    onBlur={() => void flushAthleteSave()}
                    className="slop-input mt-1 w-full rounded-xl px-3 py-2 font-mono-num text-base font-semibold text-slop-ink sm:text-sm"
                  />
                </div>

                <div className="min-w-0 sm:col-span-2">
                  <label
                    htmlFor={strengthEquipId}
                    className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                  >
                    Equipment
                  </label>
                  <input
                    id={strengthEquipId}
                    name="strengthEquipment"
                    type="text"
                    value={athlete.strengthEquipment}
                    onChange={(e) =>
                      updateAthlete({ strengthEquipment: e.target.value }, 'debounced')
                    }
                    onBlur={() => void flushAthleteSave()}
                    placeholder="Dumbbells, kettlebell, bands..."
                    className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base text-slop-ink sm:text-sm"
                  />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {[
                      'Dumbbells',
                      'Kettlebells',
                      'Resistance Bands',
                      'Barbell',
                      'Pull-up Bar',
                      'Slant Board',
                      'Plyo Box',
                      'Foam Roller',
                      'Full Gym',
                      'Bodyweight Only',
                    ].map((item) => {
                      const already = athlete.strengthEquipment
                        .toLowerCase()
                        .includes(item.toLowerCase());
                      return (
                        <button
                          key={item}
                          type="button"
                          aria-pressed={already}
                          onClick={() => {
                            if (already) return;
                            const current = athleteRef.current.strengthEquipment.trim();
                            const next = current ? `${current}, ${item}` : item;
                            updateAthlete({ strengthEquipment: next }, 'immediate');
                          }}
                          className={`rounded-lg px-2.5 py-0.5 text-[0.6875rem] font-bold transition ${
                            already
                              ? 'bg-slop-accent text-white'
                              : 'border border-black/[0.08] bg-slop-panel text-stone-700 hover:bg-black/[0.05] dark:border-white/[0.1] dark:text-stone-300 dark:hover:bg-white/[0.08]'
                          }`}
                        >
                          {already ? '✓ ' : '+ '}
                          {item}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="min-w-0 sm:col-span-3">
                  <label
                    htmlFor={strengthNotesId}
                    className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                  >
                    Strength Notes
                  </label>
                  <textarea
                    id={strengthNotesId}
                    name="strengthNotes"
                    rows={2}
                    value={athlete.strengthNotes}
                    onChange={(e) => updateAthlete({ strengthNotes: e.target.value }, 'debounced')}
                    onBlur={() => void flushAthleteSave()}
                    placeholder="20 min post-run sessions, glute medius, eccentric calf raises..."
                    className="slop-input mt-1 max-h-72 w-full rounded-xl px-3 py-2 text-base text-slop-ink [field-sizing:content] sm:text-sm"
                  />
                </div>
              </div>
            </div>

            <VdotSettingsCard
              currentVdot={settings.currentVdot ?? null}
              timezone={settings.schedule.timezone}
              onChange={(next) => onUpdated({ ...settings, currentVdot: next })}
              onError={(text) => setToast({ type: 'err', text })}
            />

            {/* Default Scheduled Workout Times per Weekday */}
            <div className="mt-7 border-t border-black/[0.06] pt-6 dark:border-white/[0.08]">
              <DefaultWorkoutTimesEditor
                value={settings.defaultWorkoutTimes}
                onChange={handleUpdateDefaultWorkoutTimes}
              />
            </div>
          </section>

          <ShoeRotationSettings
            shoes={shoes}
            units={athlete.units}
            focusSignal={focusShoesSignal}
            onFocused={onShoesFocused}
            onSaveShoe={onSaveShoe}
            onToggleRetireShoe={onToggleRetireShoe}
            onDeleteShoe={onDeleteShoe}
            onReorderShoes={onReorderShoes}
          />

          {/* Theme & Appearance */}
          <section className="border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-lg font-bold text-slop-ink">Theme</h2>

              {/* Appearance Mode Segmented Control */}
              <div
                role="radiogroup"
                aria-label="Appearance mode"
                className="inline-flex items-center gap-0.5 rounded-xl border border-black/[0.09] bg-slop-panel p-0.5 text-xs font-bold dark:border-white/[0.1]"
              >
                {(
                  [
                    {
                      id: 'system' as const,
                      label: `System (${getSystemPrefersDark() ? 'Dark' : 'Light'})`,
                      icon: Monitor,
                    },
                    { id: 'light' as const, label: 'Light', icon: Sun },
                    { id: 'dark' as const, label: 'Dark', icon: Moon },
                  ] as const
                ).map((opt) => {
                  const Icon = opt.icon;
                  const active = (settings.themeMode ?? 'system') === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => handleSelectThemeMode(opt.id)}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 transition ${
                        active
                          ? 'bg-slop-ground text-slop-ink ring-1 ring-black/[0.08] dark:ring-white/[0.1]'
                          : 'text-stone-600 hover:text-slop-ink dark:text-stone-400'
                      }`}
                    >
                      <Icon aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2 sm:gap-2.5 lg:grid-cols-6">
              {THEME_LIST.map((t) => {
                const active = settings.themeColor === t.id;
                const resolvedPalette = getThemePalette(t.id, resolvedThemeMode);
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSelectThemeColor(t.id)}
                    className={`flex min-w-0 flex-col items-start gap-2 rounded-xl border p-2.5 text-left transition ${
                      active
                        ? 'border-transparent bg-slop-ground'
                        : 'border-black/[0.07] bg-slop-panel/70 hover:border-black/[0.15] hover:bg-slop-panel dark:border-white/[0.08] dark:hover:border-white/[0.16]'
                    }`}
                    style={
                      active
                        ? {
                            boxShadow: `0 0 0 2px ${resolvedPalette.accent}`,
                          }
                        : undefined
                    }
                  >
                    <div className="flex w-full items-center justify-between">
                      <div
                        className="h-8 w-8 overflow-hidden rounded-lg"
                        style={{ backgroundColor: resolvedPalette.highlight }}
                      >
                        <MascotImage
                          src={t.mascotSrc}
                          avifSrc={t.mascotAvifSrc}
                          alt=""
                          ariaHidden={true}
                          loading="lazy"
                        />
                      </div>
                      {active && (
                        <span
                          aria-hidden="true"
                          className="flex h-4.5 w-4.5 items-center justify-center rounded-full text-white"
                          style={{ backgroundColor: resolvedPalette.accentSolid }}
                        >
                          <Check className="h-2.5 w-2.5 stroke-[3]" />
                        </span>
                      )}
                    </div>
                    <span className="font-display text-xs font-bold text-slop-ink">{t.name}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {authRequired ? (
            <section className="border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-5 w-5 text-slop-accent" />
                  <h2 className="font-display text-lg font-bold text-slop-ink">
                    Access &amp; Signed-In Devices
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPairDialogOpen(true)}
                    className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold text-white"
                  >
                    <QrCode aria-hidden="true" className="h-3.5 w-3.5" />
                    Pair Mobile App
                  </button>
                  {sessions.filter((s) => !s.current).length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleRevokeOtherSessions()}
                      disabled={revokingOthers}
                      className="slop-btn rounded-xl border border-black/[0.09] px-3 py-1.5 text-xs font-bold text-stone-700 transition hover:bg-slop-panel disabled:opacity-50 dark:border-white/[0.12] dark:text-stone-200"
                    >
                      {revokingOthers ? 'Signing out...' : 'Sign Out Other Devices'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void onLogout()}
                    className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-800 transition hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300 dark:hover:bg-rose-500/25"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    Sign Out
                  </button>
                </div>
              </div>

              <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
                Pair the SlopMiles mobile app with a QR code above, or run{' '}
                <code className="rounded bg-slop-panel px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slop-ink">
                  npm run auth:link
                </code>{' '}
                on your SlopMiles host to sign in another browser or phone.
              </p>

              <div className="mt-4 divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                {loadingSessions ? (
                  <div className="py-3 text-xs font-medium text-stone-400 dark:text-stone-500">Loading sessions...</div>
                ) : sessions.length === 0 ? (
                  <div className="py-3 text-xs text-stone-500 dark:text-stone-400">No active sessions found.</div>
                ) : (
                  sessions.map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between gap-3 py-3 text-xs first:pt-1"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 font-bold text-slop-ink">
                          <span className="truncate">{s.label}</span>
                          {s.current && (
                            <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                              This device
                            </span>
                          )}
                        </div>
                        <div className="font-mono-num mt-0.5 text-[11px] text-stone-500 dark:text-stone-400">
                          Signed in {formatShortDate(s.createdAt)} · Last active{' '}
                          {formatShortDate(s.lastSeenAt)} ·{' '}
                          {s.expiresAt.startsWith('9999-')
                            ? 'Never expires'
                            : `Expires ${formatShortDate(s.expiresAt)}`}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRevokeSession(s.id, s.current)}
                        disabled={revokingSessionId === s.id}
                        title={s.current ? 'Sign out this device' : 'Revoke session'}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-stone-600 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:text-stone-300 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                        {s.current ? 'Sign out' : 'Revoke'}
                      </button>
                    </div>
                  ))
                )}
              </div>
            </section>
          ) : (
            <section className="border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <QrCode className="h-5 w-5 text-slop-accent" />
                  <h2 className="font-display text-lg font-bold text-slop-ink">Mobile App</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setPairDialogOpen(true)}
                  className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold text-white"
                >
                  <QrCode aria-hidden="true" className="h-3.5 w-3.5" />
                  Pair Mobile App
                </button>
              </div>
              <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
                Scan a QR code from the SlopMiles iOS app to connect to this server automatically.
              </p>
            </section>
          )}

          {/* Reset Training Data */}
          <section className="border-t border-rose-200/80 pt-7 dark:border-rose-500/25">
            <div className="flex flex-col items-start gap-4 sm:flex-row sm:justify-between">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <AlertTriangle
                    aria-hidden="true"
                    className="h-4.5 w-4.5 shrink-0 text-rose-600 dark:text-rose-400"
                  />
                  <h2 className="font-display text-lg font-bold text-slop-ink">
                    Delete All Data
                  </h2>
                </div>
                <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-stone-600 dark:text-stone-400 sm:text-sm">
                  Permanently remove all synced runs, training plans, weekly reviews, roadmaps, assessments,
                  coach notes, chat history, and races. Your Strava &amp; AI connections, training
                  profile, theme, and schedule settings will stay intact.
                </p>
              </div>
              <button
                type="button"
                onClick={openDeleteDataDialog}
                disabled={deletingAllData || isGenerating}
                title={
                  isGenerating
                    ? 'Wait for the active review or assessment to finish before deleting data'
                    : undefined
                }
                className="slop-btn inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-rose-700 disabled:opacity-50"
              >
                <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                {deletingAllData ? 'Deleting...' : 'Delete All Data...'}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* ==================== TAB 2: COACH (AUTO-REVIEW, AI PROVIDER, MEMORIES) ==================== */}
      {activeTab === 'coach' && (
        <div className="slop-msg-in space-y-8">
          <ScheduleView
            settings={settings}
            scheduler={scheduler}
            isGenerating={isGenerating}
            onUpdated={onUpdated}
            onSaveSchedule={onSaveSchedule}
            onRunNow={onRunNow}
          />

          {/* AI Provider */}
          <section className="border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-slop-ink">AI Provider</h2>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCheckHarnessUpdates()}
                  disabled={harnessesState.checkingUpdates || harnessesState.loading}
                  className="slop-btn inline-flex items-center gap-1.5 rounded-lg border border-black/[0.09] bg-slop-ground px-2.5 py-1 text-xs font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12]"
                >
                  <RefreshCw
                    aria-hidden="true"
                    className={`h-3 w-3 ${harnessesState.checkingUpdates ? 'animate-spin' : ''}`}
                  />
                  {harnessesState.checkingUpdates ? 'Checking...' : 'Check for updates'}
                </button>
                {(() => {
                  const selectedHarness = harnessesState.getHarness(aiProvider);
                  const cliAvailable =
                    selectedHarness?.installed ?? isProviderCliAvailable(settings, aiProvider);
                  const cliSignedIn =
                    aiProvider === 'codex_cli'
                      ? codexModelsLive
                      : aiProvider === 'pi_cli'
                        ? piModelsLive
                        : aiProvider === 'claude_cli'
                          ? claudeModelsLive
                          : agyModelsLive;
                  const cliName = getProviderCliName(aiProvider);
                  return (
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-bold ${
                        cliAvailable
                          ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300'
                          : 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-300'
                      }`}
                    >
                      <Terminal className="h-3.5 w-3.5" />
                      {cliAvailable
                        ? cliSignedIn
                          ? `${cliName} signed in`
                          : `${cliName} installed`
                        : `${cliName} not installed`}
                    </span>
                  );
                })()}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {AI_PROVIDER_OPTIONS.map((provider) => {
                const info = harnessesState.getHarness(provider);
                const installed = info?.installed ?? isProviderCliAvailable(settings, provider);
                const isRunning = info?.job?.status === 'running';
                return (
                  <button
                    key={provider}
                    type="button"
                    aria-pressed={aiProvider === provider}
                    onClick={() => handleSelectAiProvider(provider)}
                    className={`rounded-xl border p-3.5 text-left transition ${
                      aiProvider === provider
                        ? 'border-slop-accent bg-slop-soft-tint/65'
                        : 'border-black/[0.08] bg-slop-panel/60 hover:bg-slop-panel dark:border-white/[0.1]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Terminal className="h-4.5 w-4.5 text-slop-ink" />
                      <div className="flex items-center gap-1.5">
                        {isRunning && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-black/[0.08] px-2 py-0.5 text-[10px] font-bold text-slop-ink dark:bg-white/[0.12]">
                            <RefreshCw aria-hidden="true" className="h-2.5 w-2.5 animate-spin" />
                            {info?.job?.action === 'update' ? 'Updating' : 'Installing'}
                          </span>
                        )}
                        {!isRunning && info?.updateAvailable && (
                          <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">
                            Update
                          </span>
                        )}
                        {aiProvider === provider && (
                          <span className="bg-slop-accent rounded-md px-2 py-0.5 text-[10px] font-bold text-white">
                            Active
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="font-display mt-2 text-base font-bold text-slop-ink">
                      {getProviderDisplayName(provider)} (<code>{getProviderCliName(provider)}</code>)
                    </div>
                    <div className="font-mono-num mt-1 text-[11px] text-stone-600 dark:text-stone-400">
                      {installed
                        ? [
                            info?.version ? `v${info.version}` : 'Installed',
                            info?.source === 'managed'
                              ? 'Managed'
                              : info?.source === 'system'
                                ? 'System'
                                : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : 'Not installed'}
                    </div>
                  </button>
                );
              })}
            </div>

            {(() => {
              const cliName = getProviderCliName(aiProvider);
              const selectedHarness = harnessesState.getHarness(aiProvider);
              const installed =
                selectedHarness?.installed ?? isProviderCliAvailable(settings, aiProvider);
              const cliSignedIn =
                aiProvider === 'codex_cli'
                  ? codexModelsLive
                  : aiProvider === 'pi_cli'
                    ? piModelsLive
                    : aiProvider === 'claude_cli'
                      ? claudeModelsLive
                      : agyModelsLive;
              const job = selectedHarness?.job ?? null;
              const isRunning = job?.status === 'running';
              const actionPending = harnessActionBusy === aiProvider || isRunning;
              const signInCommand = getHarnessSignInCommand(aiProvider, harnessesState.inDocker);
              const field =
                aiProvider === 'codex_cli'
                  ? {
                      id: codexCliPathId,
                      key: 'codexCliPath' as const,
                      value: codexCliPath,
                      setValue: setCodexCliPath,
                      choose: 'models and reasoning effort',
                    }
                  : aiProvider === 'pi_cli'
                    ? {
                        id: piCliPathId,
                        key: 'piCliPath' as const,
                        value: piCliPath,
                        setValue: setPiCliPath,
                        choose: 'models and thinking level',
                      }
                    : aiProvider === 'claude_cli'
                      ? {
                          id: claudeCliPathId,
                          key: 'claudeCliPath' as const,
                          value: claudeCliPath,
                          setValue: setClaudeCliPath,
                          choose: 'models and effort',
                        }
                      : {
                        id: agyCliPathId,
                        key: 'agyCliPath' as const,
                        value: agyCliPath,
                        setValue: setAgyCliPath,
                        choose: 'models and reasoning effort',
                      };

              return (
                <div className="mt-4 space-y-4">
                  {/* Install / Update controls */}
                  <div className="max-w-xl rounded-xl border border-black/[0.08] bg-slop-panel/50 p-4 dark:border-white/[0.1]">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slop-ink">
                          {getProviderDisplayName(aiProvider)} Harness
                        </div>
                        <div className="font-mono-num mt-0.5 text-xs text-stone-600 dark:text-stone-400">
                          {installed ? (
                            <>
                              {selectedHarness?.version
                                ? `v${selectedHarness.version}`
                                : 'Installed'}
                              {selectedHarness?.source === 'managed'
                                ? ' · managed by SlopMiles'
                                : selectedHarness?.source === 'system'
                                  ? ' · installed on system'
                                  : ''}
                              {selectedHarness?.updateAvailable && selectedHarness.latestVersion
                                ? ` · v${selectedHarness.latestVersion} available`
                                : ''}
                            </>
                          ) : (
                            `Not installed on this server yet`
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {!installed && (
                          <button
                            type="button"
                            disabled={actionPending}
                            onClick={() => void handleInstallHarness(aiProvider)}
                            className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white disabled:opacity-60"
                          >
                            {isRunning ? (
                              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download aria-hidden="true" className="h-3.5 w-3.5" />
                            )}
                            {isRunning ? 'Installing...' : `Install ${cliName}`}
                          </button>
                        )}

                        {installed && selectedHarness?.canUpdate && (
                          <button
                            type="button"
                            disabled={actionPending || isGenerating}
                            title={
                              isGenerating
                                ? 'Wait for the active review or assessment to finish before updating'
                                : undefined
                            }
                            onClick={() => void handleUpdateHarness(aiProvider)}
                            className={`slop-btn inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold disabled:opacity-60 ${
                              selectedHarness.updateAvailable
                                ? 'bg-slop-accent text-white'
                                : 'border border-black/[0.09] bg-slop-ground text-slop-ink hover:bg-slop-panel dark:border-white/[0.12]'
                            }`}
                          >
                            {isRunning ? (
                              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <ArrowUpCircle aria-hidden="true" className="h-3.5 w-3.5" />
                            )}
                            {isRunning
                              ? 'Updating...'
                              : selectedHarness.updateAvailable && selectedHarness.latestVersion
                                ? `Update to v${selectedHarness.latestVersion}`
                                : `Update ${cliName}`}
                          </button>
                        )}

                        {installed &&
                          selectedHarness &&
                          !selectedHarness.canUpdate &&
                          selectedHarness.canInstallManaged && (
                            <button
                              type="button"
                              disabled={actionPending || isGenerating}
                              onClick={() => void handleInstallHarness(aiProvider)}
                              className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.09] bg-slop-ground px-3.5 py-2 text-xs font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12]"
                            >
                              {isRunning ? (
                                <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Download aria-hidden="true" className="h-3.5 w-3.5" />
                              )}
                              {isRunning ? 'Installing...' : 'Install managed copy'}
                            </button>
                          )}

                        {selectedHarness?.canUninstall && (
                          <button
                            type="button"
                            disabled={actionPending || isGenerating}
                            title={
                              isGenerating
                                ? 'Wait for the active review or assessment to finish'
                                : `Remove SlopMiles-managed ${cliName}`
                            }
                            onClick={() => void handleUninstallHarness(aiProvider)}
                            className="slop-btn inline-flex items-center gap-1 rounded-xl px-2.5 py-2 text-xs font-bold text-stone-600 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:text-stone-300 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                          >
                            <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                            Remove
                          </button>
                        )}
                      </div>
                    </div>

                    {selectedHarness?.manualUpdateHint && selectedHarness.updateAvailable && (
                      <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
                        {selectedHarness.manualUpdateHint}
                      </p>
                    )}

                    {job && (
                      <div
                        role={job.status === 'error' ? 'alert' : 'status'}
                        aria-live="polite"
                        className={`mt-3 rounded-lg border border-l-3 px-3 py-2 text-xs ${
                          job.status === 'error'
                            ? 'border-rose-200 border-l-rose-500 bg-rose-50/80 text-rose-900 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/50 dark:text-rose-200'
                            : job.status === 'success'
                              ? 'border-emerald-200 border-l-emerald-500 bg-emerald-50/75 text-emerald-950 dark:border-emerald-500/25 dark:border-l-emerald-400 dark:bg-emerald-950/50 dark:text-emerald-200'
                              : 'border-black/[0.08] border-l-slop-accent bg-slop-ground/80 text-stone-700 dark:border-white/[0.1] dark:text-stone-200'
                        }`}
                      >
                        <div className="font-semibold">
                          {job.status === 'error' ? job.error || 'Operation failed' : job.message}
                        </div>
                        {job.outputTail?.trim() && (
                          <details className="mt-1.5">
                            <summary className="cursor-pointer font-semibold opacity-80">
                              Output log
                            </summary>
                            <pre className="mt-1.5 max-h-40 overflow-auto rounded-md bg-black/[0.05] p-2 font-mono-num text-[11px] whitespace-pre-wrap dark:bg-black/30">
                              {job.outputTail.trim()}
                            </pre>
                          </details>
                        )}
                      </div>
                    )}

                    {installed && cliSignedIn === false && (
                      <div className="mt-3 border-t border-black/[0.07] pt-3 text-xs dark:border-white/[0.08]">
                        <p className="text-stone-600 dark:text-stone-400">
                          {getHarnessSignInHint(aiProvider)}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <code className="min-w-0 flex-1 overflow-x-auto rounded-lg bg-slop-ground px-2.5 py-1.5 font-mono-num text-[11px] font-semibold text-slop-ink">
                            {signInCommand}
                          </code>
                          <button
                            type="button"
                            onClick={() => void copyHarnessCmd(signInCommand)}
                            className="slop-btn inline-flex items-center gap-1 rounded-lg border border-black/[0.09] bg-slop-ground px-2.5 py-1.5 text-xs font-bold text-slop-ink hover:bg-slop-panel dark:border-white/[0.12]"
                          >
                            {copiedHarnessCmd ? (
                              <>
                                <Check
                                  aria-hidden="true"
                                  className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400"
                                />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                                Copy
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="max-w-xl">
                    <label
                      htmlFor={field.id}
                      className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                    >
                      <code>{cliName}</code> Binary Path
                    </label>
                    <input
                      id={field.id}
                      name={field.key}
                      type="text"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={field.value}
                      onChange={(e) => field.setValue(e.target.value)}
                      onBlur={() => void persistInstant({ [field.key]: field.value })}
                      placeholder={`Auto-detect (${cliName})`}
                      className="slop-input mt-1.5 w-full rounded-xl px-3 py-2 font-mono-num text-base text-slop-ink sm:text-sm"
                    />
                    <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
                      Choose {field.choose} directly in <strong>Chat</strong> and in{' '}
                      <strong>Weekly Review Model</strong> above.
                    </p>
                    {aiProvider === 'pi_cli' && (
                      <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
                        pi lists models from the providers it&rsquo;s signed in to (
                        <code>pi auth login &lt;provider&gt;</code> or a provider API key). It has no
                        sandbox, so coaching turns run with this server&rsquo;s user permissions.
                      </p>
                    )}
                    {aiProvider === 'claude_cli' && (
                      <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
                        Sign in on the server with <code>claude auth login</code> to use your
                        Claude plan, or add <code>--console</code> for API billing. SlopMiles never
                        sees the sign-in. Coaching turns can edit only their own workspace and run
                        only the coach&rsquo;s tools.
                      </p>
                    )}
                  </div>

                  <SummaryModelPicker settings={settings} onSave={(patch) => persistInstant(patch)} />
                </div>
              );
            })()}
          </section>

          <CoachMemoriesSection className="border-t border-black/[0.08] pt-7 dark:border-white/[0.08]" />
        </div>
      )}

      {/* ==================== TAB 3: PUSH NOTIFICATIONS ==================== */}
      {activeTab === 'notifications' && (
        <div className="slop-msg-in">
          <NotificationsView
            settings={settings}
            onUpdated={onUpdated}
            onOpenScheduleTab={() => handleSelectTab('coach')}
            onOpenProfileTab={() => handleSelectTab('general')}
          />
        </div>
      )}

      {/* ==================== TAB 4: CONNECTION (STRAVA, DEVICES) ==================== */}
      {activeTab === 'connection' && (
        <div className="slop-msg-in space-y-8">
          {/* Strava Data Source */}
          <section>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-slop-ink">Strava</h2>
              {settings.stravaConnected && (
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Connected{settings.stravaAthleteName ? ` · ${settings.stravaAthleteName}` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={handleDisconnectStrava}
                    className="slop-btn inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-bold text-stone-600 hover:bg-rose-50 hover:text-rose-700 dark:text-stone-300 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                  >
                    <Unlink className="h-3 w-3" />
                    Clear
                  </button>
                </div>
              )}
            </div>

            {(() => {
              const showDemoOption = settings.demoDataAvailable ?? import.meta.env.DEV;
              const dataSourceOptions = [
                { id: 'strava_api' as const, title: 'Strava REST API v3', icon: Plug },
                { id: 'apple_health' as const, title: 'Apple Health', icon: HeartPulse },
                ...(showDemoOption
                  ? [{ id: 'demo' as const, title: 'Demo Runs', icon: Database }]
                  : []),
              ];
              return (
                <div
                  className={`mt-4 grid grid-cols-1 gap-3 ${
                    dataSourceOptions.length === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-3'
                  }`}
                >
                  {dataSourceOptions.map((opt) => {
                    const Icon = opt.icon;
                    const selected = dataSource === opt.id;
                    const unavailable = opt.id === 'apple_health' && !settings.appleHealth?.hasData;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={unavailable && !selected}
                        title={unavailable ? 'Turn on Apple Health in the SlopMiles iOS app first' : undefined}
                        onClick={() => handleSelectDataSource(opt.id)}
                        className={`rounded-xl border p-3.5 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
                          selected
                            ? 'border-slop-accent bg-slop-soft-tint/65'
                            : 'border-black/[0.08] bg-slop-panel/60 hover:bg-slop-panel dark:border-white/[0.1]'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <Icon className="h-4.5 w-4.5 text-slop-ink" />
                          {selected && (
                            <span className="bg-slop-accent rounded-md px-2 py-0.5 text-[10px] font-bold text-white">
                              Active
                            </span>
                          )}
                        </div>
                        <div className="font-display mt-2 text-base font-bold text-slop-ink">
                          {opt.title}
                        </div>
                      </button>
                    );
                  })}
                </div>
              );
            })()}

            {(dataSource === 'apple_health' || settings.appleHealth?.hasData) && (
              <AppleHealthSummary status={settings.appleHealth} active={dataSource === 'apple_health'} />
            )}

            {dataSource === 'strava_api' && (
              <div className="mt-5 space-y-4">
                <p className="text-xs text-stone-600 dark:text-stone-400">
                  Callback domain in{' '}
                  <a
                    href="https://www.strava.com/settings/api"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-0.5 font-bold text-slop-accent underline"
                  >
                    strava.com/settings/api <ExternalLink className="h-3 w-3" />
                  </a>
                  :{' '}
                  <code className="rounded bg-slop-panel px-1.5 py-0.5 font-mono-num font-bold text-slop-ink">
                    localhost
                  </code>
                </p>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="min-w-0">
                    <label
                      htmlFor={stravaClientIdInputId}
                      className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                    >
                      Client ID {settings.stravaClientIdConfigured && '✓'}
                    </label>
                    <input
                      id={stravaClientIdInputId}
                      name="stravaClientId"
                      type="text"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={stravaClientId}
                      onChange={(e) => setStravaClientId(e.target.value)}
                      placeholder={settings.stravaClientIdConfigured ? '••••••••' : '123456'}
                      className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base text-slop-ink sm:text-sm"
                    />
                  </div>
                  <div className="min-w-0">
                    <label
                      htmlFor={stravaSecretInputId}
                      className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                    >
                      Client Secret {settings.stravaClientIdConfigured && '✓'}
                    </label>
                    <div className="relative mt-1">
                      <input
                        id={stravaSecretInputId}
                        name="stravaClientSecret"
                        type={showStravaSecret ? 'text' : 'password'}
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={stravaClientSecret}
                        onChange={(e) => setStravaClientSecret(e.target.value)}
                        placeholder={settings.stravaClientIdConfigured ? '••••••••' : 'Secret'}
                        className="slop-input w-full rounded-xl py-2 pl-3 pr-10 text-base text-slop-ink sm:text-sm"
                      />
                      <button
                        type="button"
                        aria-pressed={showStravaSecret}
                        aria-label={showStravaSecret ? 'Hide Client Secret' : 'Show Client Secret'}
                        onClick={() => setShowStravaSecret((v) => !v)}
                        className="absolute inset-y-0 right-1.5 my-auto flex h-8 w-8 items-center justify-center rounded-lg text-stone-600 hover:text-slop-ink dark:text-stone-400"
                      >
                        {showStravaSecret ? (
                          <EyeOff aria-hidden="true" className="h-4 w-4" />
                        ) : (
                          <Eye aria-hidden="true" className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>
                  <div className="min-w-0">
                    <label
                      htmlFor={stravaRefreshInputId}
                      className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                    >
                      Refresh Token (optional)
                    </label>
                    <div className="relative mt-1">
                      <input
                        id={stravaRefreshInputId}
                        name="stravaRefreshToken"
                        type={showStravaRefresh ? 'text' : 'password'}
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={stravaRefreshToken}
                        onChange={(e) => setStravaRefreshToken(e.target.value)}
                        placeholder={settings.stravaConnected ? '••••••••' : 'Via Authorize'}
                        className="slop-input w-full rounded-xl py-2 pl-3 pr-10 text-base text-slop-ink sm:text-sm"
                      />
                      <button
                        type="button"
                        aria-pressed={showStravaRefresh}
                        aria-label={showStravaRefresh ? 'Hide Refresh Token' : 'Show Refresh Token'}
                        onClick={() => setShowStravaRefresh((v) => !v)}
                        className="absolute inset-y-0 right-1.5 my-auto flex h-8 w-8 items-center justify-center rounded-lg text-stone-600 hover:text-slop-ink dark:text-stone-400"
                      >
                        {showStravaRefresh ? (
                          <EyeOff aria-hidden="true" className="h-4 w-4" />
                        ) : (
                          <Eye aria-hidden="true" className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {(stravaClientId.trim() ||
                    stravaClientSecret.trim() ||
                    stravaRefreshToken.trim()) && (
                    <button
                      type="button"
                      onClick={handleSaveStravaOnly}
                      disabled={saving}
                      className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-[#1F1D1A] px-3.5 py-2 text-xs font-bold text-white dark:bg-stone-100 dark:text-[#171614]"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Save Credentials
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleConnectStrava}
                    className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Authorize Strava
                  </button>

                  <button
                    type="button"
                    onClick={handleCopyAuthUrl}
                    className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.09] bg-slop-ground px-3.5 py-2 text-xs font-bold text-slop-ink hover:bg-slop-panel dark:border-white/[0.12]"
                  >
                    {copiedAuthUrl ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Copy Auth URL
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleTestStrava}
                    disabled={testingStrava}
                    className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.09] bg-slop-ground px-3.5 py-2 text-xs font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12]"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${testingStrava ? 'animate-spin' : ''}`} />
                    {testingStrava ? 'Testing...' : 'Test Connection'}
                  </button>

                  {settings.stravaConnected && (
                    <button
                      type="button"
                      onClick={() => void onBackfillRuns(90)}
                      disabled={isBackfillingRuns}
                      className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.09] bg-slop-ground px-3.5 py-2 text-xs font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12]"
                    >
                      <History
                        className={`h-3.5 w-3.5 ${isBackfillingRuns ? 'animate-spin' : ''}`}
                      />
                      {isBackfillingRuns ? 'Importing...' : 'Import 90d History'}
                    </button>
                  )}
                </div>

                {stravaTestResult && (
                  <div
                    className={`rounded-xl border border-l-3 p-3.5 text-xs ${
                      stravaTestResult.ok
                        ? 'border-emerald-200 border-l-emerald-500 bg-emerald-50/75 text-emerald-950 dark:border-emerald-500/25 dark:border-l-emerald-400 dark:bg-emerald-950/50 dark:text-emerald-200'
                        : 'border-rose-200 border-l-rose-500 bg-rose-50/75 text-rose-950 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/50 dark:text-rose-200'
                    }`}
                  >
                    {stravaTestResult.ok ? (
                      <div className="space-y-1">
                        <div className="font-bold">
                          Connected ({stravaTestResult.athleteName}) ·{' '}
                          {stravaTestResult.recentRuns7d} runs (7d) ·{' '}
                          {stravaTestResult.recentRuns30d} runs (30d)
                        </div>
                        {stravaTestResult.latestRun && (
                          <div>
                            Latest: <strong>{stravaTestResult.latestRun.name}</strong> (
                            {formatShortDate(stravaTestResult.latestRun.startDate)} ·{' '}
                            {Math.round(stravaTestResult.latestRun.movingTimeSeconds / 60)}m ·{' '}
                            {formatDistanceFromMeters(
                              stravaTestResult.latestRun.distanceMeters,
                              units
                            )}
                            )
                          </div>
                        )}
                      </div>
                    ) : (
                      <div>
                        <strong>Failed:</strong> {stravaTestResult.error}
                      </div>
                    )}
                  </div>
                )}

                <StravaWebhookCard
                  stravaConnected={settings.stravaConnected}
                  onMessage={showToast}
                />
              </div>
            )}
          </section>
        </div>
      )}

      <ConfirmDialog
        open={deleteDialogOpen}
        onClose={() => setDeleteDialogOpen(false)}
        title="Delete all data?"
        actions={
          <>
            <button
              type="button"
              onClick={() => setDeleteDialogOpen(false)}
              className="slop-btn rounded-xl border border-black/[0.09] bg-slop-ground px-4 py-2 text-xs font-bold text-stone-700 hover:bg-slop-panel dark:border-white/[0.12] dark:text-stone-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteAllData()}
              className="slop-btn rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700"
            >
              Delete All Data
            </button>
          </>
        }
      >
        <div className="space-y-2.5 text-sm leading-relaxed text-stone-600 dark:text-stone-300">
          <p>This permanently removes your training data and can&apos;t be undone:</p>
          <ul className="list-disc space-y-1 pl-5 text-xs text-stone-700 dark:text-stone-300 sm:text-sm">
            <li>Synced runs &amp; run corrections</li>
            <li>Training plans &amp; weekly reviews</li>
            <li>Macrocycle roadmaps &amp; assessments</li>
            <li>Coach notes &amp; chat history</li>
            <li>Races &amp; review logs</li>
          </ul>
          <p className="border-l-2 border-black/[0.12] pl-3 text-xs text-stone-600 dark:border-white/[0.15] dark:text-stone-300">
            <strong className="font-semibold text-slop-ink">Kept:</strong> Strava &amp; AI
            connections, signed-in devices, theme, training profile, and auto-review schedule
            settings.
          </p>
        </div>
      </ConfirmDialog>

      <MobilePairingDialog
        open={pairDialogOpen}
        onClose={() => setPairDialogOpen(false)}
        onPaired={(paired) => {
          void refreshSessions();
          if (paired?.label) {
            showToast('ok', `Paired ${paired.label}.`);
          }
        }}
      />
    </div>
  );
}
