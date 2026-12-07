import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Dumbbell,
  ExternalLink,
  Eye,
  EyeOff,
  History,
  LogOut,
  Monitor,
  Moon,
  Plug,
  RefreshCw,
  ShieldCheck,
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
  ScheduleConfig,
  SchedulerStatus,
  ThemeColorId,
  ThemeMode,
} from '../../shared/types';
import { api, AuthRequiredError } from '../lib/api';
import { copyTextToClipboard } from '../lib/browser';
import { DAYS_OF_WEEK, formatDistanceFromMeters, formatShortDate } from '../lib/format';
import {
  applyThemeColor,
  applyThemeMode,
  getSystemPrefersDark,
  getThemePalette,
  THEME_LIST,
  useResolvedThemeMode,
} from '../lib/themes';
import { MascotImage } from './MascotImage';
import { ScheduleView } from './ScheduleView';

export type SettingsTab = 'general' | 'auto_review' | 'connections';

interface SettingsViewProps {
  settings: AppSettings;
  scheduler: SchedulerStatus | null;
  isGenerating: boolean;
  isBackfillingRuns: boolean;
  authRequired: boolean;
  activeTab: SettingsTab;
  onTabChange: (next: SettingsTab) => void;
  onUpdated: (next: AppSettings) => void;
  onSaveSchedule: (schedule: ScheduleConfig) => Promise<void>;
  onRunNow: () => void;
  onBackfillRuns: (days?: number) => Promise<void>;
  onDeleteAllData: () => Promise<void>;
  onLogout: () => Promise<void>;
}

type ProfileSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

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
}: SettingsViewProps) {

  const nameId = useId();
  const goalEventId = useId();
  const runDaysId = useId();
  const longRunDayId = useId();
  const unitsId = useId();
  const philosophyId = useId();
  const injuriesId = useId();
  const strengthDaysId = useId();
  const strengthEquipId = useId();
  const strengthNotesId = useId();
  const agyCliPathId = useId();
  const stravaClientIdInputId = useId();
  const stravaSecretInputId = useId();
  const stravaRefreshInputId = useId();
  const deleteDataTitleId = useId();
  const deleteDataDescId = useId();

  const deleteDataDialogRef = useRef<HTMLDialogElement | null>(null);
  const cancelDeleteDataBtnRef = useRef<HTMLButtonElement | null>(null);

  const [aiProvider, setAiProvider] = useState<AiProviderMode>(settings.aiProvider);
  const [agyCliPath, setAgyCliPath] = useState(settings.agyCliPath);
  const [modelsLive, setModelsLive] = useState<boolean | null>(null);

  const [dataSource, setDataSource] = useState<DataSourceMode>(settings.dataSource);
  const [stravaClientId, setStravaClientId] = useState('');
  const [stravaClientSecret, setStravaClientSecret] = useState('');
  const [stravaRefreshToken, setStravaRefreshToken] = useState('');
  const [showStravaSecret, setShowStravaSecret] = useState(false);
  const [showStravaRefresh, setShowStravaRefresh] = useState(false);
  const [athlete, setAthlete] = useState<AthleteProfile>(settings.athlete);

  const [saving, setSaving] = useState(false);
  const [profileSaveStatus, setProfileSaveStatus] = useState<ProfileSaveStatus>('idle');
  const [autoSavedLabel, setAutoSavedLabel] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedAuthUrl, setCopiedAuthUrl] = useState(false);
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
  const profileSavedBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSavedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 4500);
  }, []);

  const flashAutoSaved = useCallback((label: string) => {
    setAutoSavedLabel(label);
    if (autoSavedTimerRef.current) clearTimeout(autoSavedTimerRef.current);
    autoSavedTimerRef.current = setTimeout(() => setAutoSavedLabel(null), 2200);
  }, []);

  useEffect(() => {
    setAiProvider(settings.aiProvider);
  }, [settings.aiProvider]);

  useEffect(() => {
    setAgyCliPath(settings.agyCliPath);
  }, [settings.agyCliPath]);

  useEffect(() => {
    setDataSource(settings.dataSource);
  }, [settings.dataSource]);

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
      if (profileSavedBadgeTimerRef.current) {
        clearTimeout(profileSavedBadgeTimerRef.current);
        profileSavedBadgeTimerRef.current = null;
      }
      if (isMountedRef.current) {
        setProfileSaveStatus('saving');
      }

      let persistedAny = false;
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

          persistedAny = true;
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
          if (athleteEditVersionRef.current === athleteSavedVersionRef.current && persistedAny) {
            setProfileSaveStatus('saved');
            profileSavedBadgeTimerRef.current = setTimeout(() => {
              setProfileSaveStatus((curr) => (curr === 'saved' ? 'idle' : curr));
            }, 2200);
          } else {
            setProfileSaveStatus('idle');
          }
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

      if (profileSavedBadgeTimerRef.current) {
        clearTimeout(profileSavedBadgeTimerRef.current);
        profileSavedBadgeTimerRef.current = null;
      }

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
      if (profileSavedBadgeTimerRef.current) clearTimeout(profileSavedBadgeTimerRef.current);
      if (autoSavedTimerRef.current) clearTimeout(autoSavedTimerRef.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (athleteEditVersionRef.current > athleteSavedVersionRef.current) {
        void flushAthleteSave({ keepalive: true });
      }
    };
  }, [flushAthleteSave]);

  const persistInstant = async (
    patch: Parameters<typeof api.updateSettings>[0],
    label: string
  ) => {
    try {
      const res = await api.updateSettings(patch);
      onUpdated(res.settings);
      flashAutoSaved(label);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    }
  };

  const handleSelectAiProvider = (next: AiProviderMode) => {
    setAiProvider(next);
    void persistInstant({ aiProvider: next }, 'Saved');
  };

  const handleSelectDataSource = (next: DataSourceMode) => {
    setDataSource(next);
    void persistInstant({ dataSource: next }, 'Saved');
  };

  const handleSelectThemeColor = (next: ThemeColorId) => {
    applyThemeColor(next);
    void persistInstant({ themeColor: next }, 'Theme saved');
  };

  const handleSelectThemeMode = (next: ThemeMode) => {
    applyThemeMode(next);
    void persistInstant({ themeMode: next }, 'Appearance saved');
  };

  const resolvedThemeMode = useResolvedThemeMode();

  useEffect(() => {
    if (settings.agyCliAvailable) {
      void api
        .listAgyModels()
        .then((res) => {
          setModelsLive(res.live);
        })
        .catch(() => undefined);
    }
  }, [settings.agyCliAvailable]);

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
        await persistInstant({ dataSource: 'strava_api' }, 'Saved');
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
      const ok = await copyTextToClipboard(url);
      if (ok) {
        setCopiedAuthUrl(true);
        setTimeout(() => setCopiedAuthUrl(false), 3000);
        showToast('ok', 'Auth URL copied.');
      } else {
        showToast('err', 'Could not copy Auth URL to clipboard.');
      }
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

  useEffect(() => {
    cancelDeleteDataBtnRef.current?.setAttribute('autofocus', '');
  }, []);

  useEffect(() => {
    const dialog = deleteDataDialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      );
    };

    let pressedOutside = false;
    const handlePointerDown = (e: PointerEvent) => {
      if (!dialog.open) return;
      pressedOutside = isOutside(e);
    };
    const handlePointerUp = (e: PointerEvent) => {
      if (dialog.open && pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, []);

  const openDeleteDataDialog = () => {
    if (deletingAllData || isGenerating) return;
    const dialog = deleteDataDialogRef.current;
    if (dialog && !dialog.open) {
      dialog.returnValue = '';
      dialog.showModal();
    }
  };

  const handleDeleteAllData = async () => {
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

  const handleDeleteDataDialogClose = () => {
    const dialog = deleteDataDialogRef.current;
    if (!dialog) return;
    const choice = dialog.returnValue;
    dialog.returnValue = '';
    if (choice === 'delete') {
      void handleDeleteAllData();
    }
  };

  const units = athlete.units;

  return (
    <div className="max-w-5xl space-y-5 sm:space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold text-slop-ink sm:text-3xl">Settings</h1>
        {autoSavedLabel && (
          <span
            role="status"
            aria-live="polite"
            className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300"
          >
            <Check aria-hidden="true" className="h-3 w-3" />
            {autoSavedLabel}
          </span>
        )}
      </div>

      {/* Sub-Navigation inside Settings */}
      <nav aria-label="Settings">
        <ul className="flex gap-1.5 overflow-x-auto rounded-2xl bg-black/[0.05] p-1 text-xs font-bold dark:bg-white/[0.06]">
          {(
            [
              { id: 'general', label: 'Theme & Profile', href: '/settings' },
              { id: 'auto_review', label: 'Auto-Review', href: '/settings/auto-review' },
              { id: 'connections', label: 'Strava & AI', href: '/settings/connections' },
            ] as const
          ).map((tb) => {
            const isCurrent = activeTab === tb.id;
            return (
              <li key={tb.id} className="flex flex-1">
                <a
                  href={tb.href}
                  aria-current={isCurrent ? 'page' : undefined}
                  onClick={(e) => {
                    if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                      e.preventDefault();
                      handleSelectTab(tb.id);
                    }
                  }}
                  className={`flex-1 whitespace-nowrap rounded-xl border-b-2 px-4 py-2 text-center transition ${
                    isCurrent
                      ? 'border-slop-accent bg-slop-surface text-slop-ink shadow-2xs'
                      : 'border-transparent text-stone-600 hover:text-slop-ink dark:text-stone-400'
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
          className={`slop-surface break-words rounded-2xl px-4 py-3 text-xs font-bold sm:text-sm ${
            toast.type === 'ok'
              ? 'bg-emerald-50 text-emerald-950 dark:bg-emerald-950/60 dark:text-emerald-200'
              : 'bg-rose-50 text-rose-950 dark:bg-rose-950/60 dark:text-rose-200'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* ==================== TAB 1: THEME & ATHLETE PROFILE ==================== */}
      {activeTab === 'general' && (
        <div className="slop-msg-in space-y-5">
          {/* Theme & Appearance */}
          <section className="slop-surface rounded-3xl p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-lg font-bold text-slop-ink">Theme</h2>

              {/* Appearance Mode Segmented Control */}
              <div
                role="radiogroup"
                aria-label="Appearance mode"
                className="inline-flex items-center gap-1 rounded-2xl bg-slop-canvas p-1 text-xs font-bold ring-1 ring-black/[0.05] dark:ring-white/[0.08]"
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
                      className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 transition ${
                        active
                          ? 'bg-slop-surface text-slop-ink shadow-2xs'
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

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {THEME_LIST.map((t) => {
                const active = settings.themeColor === t.id;
                const resolvedPalette = getThemePalette(t.id, resolvedThemeMode);
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSelectThemeColor(t.id)}
                    className={`flex min-w-0 flex-col items-start gap-2.5 rounded-2xl p-3 text-left transition ${
                      active
                        ? 'bg-slop-surface'
                        : 'bg-slop-canvas hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                    }`}
                    style={
                      active
                        ? {
                            boxShadow: `0 0 0 2px ${resolvedPalette.accent}, 0 4px 12px -4px rgba(0,0,0,0.16)`,
                          }
                        : undefined
                    }
                  >
                    <div className="flex w-full items-center justify-between">
                      <div
                        className="h-9 w-9 overflow-hidden rounded-xl shadow-2xs"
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
                          className="flex h-5 w-5 items-center justify-center rounded-full text-white"
                          style={{ backgroundColor: resolvedPalette.accentSolid }}
                        >
                          <Check className="h-3 w-3 stroke-[3]" />
                        </span>
                      )}
                    </div>
                    <span className="font-display text-xs font-bold text-slop-ink">{t.name}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Athlete Profile */}
          <section className="slop-surface rounded-3xl p-5 sm:p-6">
            <div className="flex min-h-[28px] flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-slop-ink">Training Profile</h2>
              <div role="status" aria-live="polite">
                {profileSaveStatus === 'saving' && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-slop-canvas px-3 py-1 text-xs font-bold text-stone-700 dark:text-stone-300">
                    <RefreshCw aria-hidden="true" className="h-3 w-3 animate-spin" />
                    Saving...
                  </span>
                )}
                {profileSaveStatus === 'saved' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300">
                    <Check aria-hidden="true" className="h-3 w-3" />
                    Saved
                  </span>
                )}
                {profileSaveStatus === 'error' && (
                  <button
                    type="button"
                    onClick={() => void flushAthleteSave()}
                    className="inline-flex items-center gap-1.5 rounded-full bg-rose-100 px-3 py-1 text-xs font-bold text-rose-900 transition hover:bg-rose-200 dark:bg-rose-500/20 dark:text-rose-200 dark:hover:bg-rose-500/30"
                  >
                    Save failed · Retry
                  </button>
                )}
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
                  className="slop-input mt-1 w-full rounded-2xl px-3 py-2 text-sm font-medium"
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
                  className="slop-input mt-1 w-full rounded-2xl px-3 py-2 text-sm font-medium"
                />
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
                  className="slop-input mt-1 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-slop-ink"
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
                  className="slop-input mt-1 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-slop-ink"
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
                  className="slop-input mt-1 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-slop-ink"
                >
                  <option value="mi">Miles (mi &amp; min/mi)</option>
                  <option value="km">Kilometers (km &amp; min/km)</option>
                </select>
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
                  className="slop-input mt-1 w-full rounded-2xl px-3 py-2 text-sm"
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
                  className="slop-input mt-1 w-full rounded-2xl px-3 py-2 text-sm"
                />
              </div>
            </div>

            {/* Strength & Stability */}
            <div className="mt-6 rounded-2xl bg-violet-50/75 p-4 dark:bg-violet-950/35 dark:ring-1 dark:ring-violet-500/20 sm:p-5">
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
                    className="slop-input mt-1 w-full rounded-2xl bg-slop-surface px-3 py-2 font-mono-num text-sm font-semibold text-slop-ink"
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
                    className="slop-input mt-1 w-full rounded-2xl bg-slop-surface px-3 py-2 text-sm text-slop-ink"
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
                          className={`rounded-full px-2.5 py-0.5 text-[0.6875rem] font-bold transition ${
                            already
                              ? 'bg-slop-accent text-white'
                              : 'bg-slop-surface text-stone-700 hover:bg-slop-surface/80 dark:text-stone-300 dark:ring-1 dark:ring-white/10'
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
                    className="slop-input mt-1 w-full rounded-2xl bg-slop-surface px-3 py-2 text-sm text-slop-ink"
                  />
                </div>
              </div>
            </div>
          </section>

          {authRequired && (
            <section className="slop-surface rounded-3xl p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-5 w-5 text-slop-accent" />
                  <h2 className="font-display text-lg font-bold text-slop-ink">
                    Access &amp; Signed-In Devices
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {sessions.filter((s) => !s.current).length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleRevokeOtherSessions()}
                      disabled={revokingOthers}
                      className="slop-btn rounded-2xl bg-slop-surface-subtle px-3 py-1.5 text-xs font-bold text-stone-700 ring-1 ring-black/[0.08] transition hover:bg-slop-canvas disabled:opacity-50 dark:text-stone-200 dark:ring-white/[0.1]"
                    >
                      {revokingOthers ? 'Signing out...' : 'Sign Out Other Devices'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void onLogout()}
                    className="slop-btn inline-flex items-center gap-1.5 rounded-2xl bg-rose-50 px-3.5 py-1.5 text-xs font-bold text-rose-800 transition hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300 dark:hover:bg-rose-500/25"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    Sign Out
                  </button>
                </div>
              </div>

              <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
                To sign in another browser or phone, run{' '}
                <code className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slop-ink dark:bg-white/[0.08]">
                  npm run auth:link
                </code>{' '}
                on your SlopMiles host and open the one-time link.
              </p>

              <div className="mt-4 space-y-2">
                {loadingSessions ? (
                  <div className="text-xs font-medium text-stone-400 dark:text-stone-500">Loading sessions...</div>
                ) : sessions.length === 0 ? (
                  <div className="text-xs text-stone-500 dark:text-stone-400">No active sessions found.</div>
                ) : (
                  sessions.map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between gap-3 rounded-2xl bg-slop-surface-subtle px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 font-bold text-slop-ink">
                          <span className="truncate">{s.label}</span>
                          {s.current && (
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                              This device
                            </span>
                          )}
                        </div>
                        <div className="font-mono-num mt-0.5 text-[11px] text-stone-500 dark:text-stone-400">
                          Signed in {formatShortDate(s.createdAt)} · Last active{' '}
                          {formatShortDate(s.lastSeenAt)} · Expires {formatShortDate(s.expiresAt)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRevokeSession(s.id, s.current)}
                        disabled={revokingSessionId === s.id}
                        title={s.current ? 'Sign out this device' : 'Revoke session'}
                        className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-slop-surface px-2.5 py-1.5 text-[11px] font-bold text-stone-600 shadow-2xs transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:text-stone-300 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                        {s.current ? 'Sign out' : 'Revoke'}
                      </button>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}

          {/* Reset Training Data */}
          <section className="slop-surface rounded-3xl border border-rose-200/70 p-5 dark:border-rose-500/20 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <AlertTriangle
                    aria-hidden="true"
                    className="h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400"
                  />
                  <h2 className="font-display text-lg font-bold text-slop-ink">
                    Delete All Data
                  </h2>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-stone-600 dark:text-stone-400 sm:text-sm">
                  Permanently remove all synced runs, training plans, weekly reviews, assessments,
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
                className="slop-btn inline-flex shrink-0 items-center gap-1.5 rounded-2xl bg-rose-600 px-4 py-2 text-xs font-bold text-white shadow-2xs transition hover:bg-rose-700 disabled:opacity-50"
              >
                <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                {deletingAllData ? 'Deleting...' : 'Delete All Data...'}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* ==================== TAB 2: AUTO-REVIEW SCHEDULE ==================== */}
      {activeTab === 'auto_review' && (
        <div className="slop-msg-in">
          <ScheduleView
            settings={settings}
            scheduler={scheduler}
            isGenerating={isGenerating}
            onUpdated={onUpdated}
            onSaveSchedule={onSaveSchedule}
            onRunNow={onRunNow}
          />
        </div>
      )}

      {/* ==================== TAB 3: STRAVA & AI CONNECTIONS ==================== */}
      {activeTab === 'connections' && (
        <div className="slop-msg-in space-y-5">
          {/* AI Provider */}
          <section className="slop-surface rounded-3xl p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-slop-ink">AI Provider</h2>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${
                  settings.agyCliAvailable
                    ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300'
                    : 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-300'
                }`}
              >
                <Terminal className="h-3.5 w-3.5" />
                {settings.agyCliAvailable
                  ? modelsLive
                    ? 'agy signed in'
                    : 'agy detected'
                  : 'agy not found'}
              </span>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => handleSelectAiProvider('antigravity_cli')}
                className={`rounded-2xl p-4 text-left transition ${
                  aiProvider === 'antigravity_cli'
                    ? 'bg-slop-soft-tint ring-2 ring-slop-accent'
                    : 'bg-slop-canvas hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <Terminal className="h-5 w-5 text-slop-ink" />
                  {aiProvider === 'antigravity_cli' && (
                    <span className="bg-slop-accent rounded-full px-2 py-0.5 text-[10px] font-bold text-white">
                      Active
                    </span>
                  )}
                </div>
                <div className="font-display mt-2 text-base font-bold text-slop-ink">
                  Antigravity CLI (<code>agy</code>)
                </div>
              </button>
            </div>

            <div className="mt-4 rounded-2xl bg-slop-canvas p-4">
              <div className="min-w-0">
                <label
                  htmlFor={agyCliPathId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  <code>agy</code> Binary Path
                </label>
                <input
                  id={agyCliPathId}
                  name="agyCliPath"
                  type="text"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={agyCliPath}
                  onChange={(e) => setAgyCliPath(e.target.value)}
                  onBlur={() => void persistInstant({ agyCliPath }, 'CLI path saved')}
                  placeholder="/usr/local/bin/agy"
                  className="slop-input mt-1.5 w-full rounded-2xl bg-slop-surface px-3 py-2 font-mono-num text-sm text-slop-ink"
                />
              </div>
              <p className="mt-2.5 text-[11px] text-stone-500 dark:text-stone-400">
                Choose models directly in <strong>Chat</strong> and{' '}
                <button
                  type="button"
                  onClick={() => handleSelectTab('auto_review')}
                  className="font-bold text-slop-accent hover:underline"
                >
                  Auto-Review
                </button>
                .
              </p>
            </div>
          </section>

          {/* Strava Data Source */}
          <section className="slop-surface rounded-3xl p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-slop-ink">Strava</h2>
              {settings.stravaConnected && (
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Connected{settings.stravaAthleteName ? ` · ${settings.stravaAthleteName}` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={handleDisconnectStrava}
                    className="slop-btn inline-flex items-center gap-1 rounded-xl bg-slop-canvas px-2.5 py-1 text-xs font-bold text-stone-600 hover:bg-rose-50 hover:text-rose-700 dark:text-stone-300 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                  >
                    <Unlink className="h-3 w-3" />
                    Clear
                  </button>
                </div>
              )}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(
                [
                  { id: 'strava_api' as const, title: 'Strava REST API v3', icon: Plug },
                  { id: 'demo' as const, title: 'Demo Runs', icon: Database },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const selected = dataSource === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSelectDataSource(opt.id)}
                    className={`rounded-2xl p-4 text-left transition ${
                      selected
                        ? 'bg-slop-soft-tint ring-2 ring-slop-accent'
                        : 'bg-slop-canvas hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <Icon className="h-5 w-5 text-slop-ink" />
                      {selected && (
                        <span className="bg-slop-accent rounded-full px-2 py-0.5 text-[10px] font-bold text-white">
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

            {dataSource === 'strava_api' && (
              <div className="mt-4 space-y-4 rounded-2xl bg-slop-canvas p-4 sm:p-5">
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
                  <code className="rounded bg-slop-surface px-1.5 py-0.5 font-mono-num font-bold text-slop-ink">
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
                      className="slop-input mt-1 w-full rounded-2xl bg-slop-surface px-3 py-2 text-sm text-slop-ink"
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
                        className="slop-input w-full rounded-2xl bg-slop-surface py-2 pl-3 pr-10 text-sm text-slop-ink"
                      />
                      <button
                        type="button"
                        aria-pressed={showStravaSecret}
                        aria-label={showStravaSecret ? 'Hide Client Secret' : 'Show Client Secret'}
                        onClick={() => setShowStravaSecret((v) => !v)}
                        className="absolute inset-y-0 right-1.5 my-auto flex h-8 w-8 items-center justify-center rounded-xl text-stone-600 hover:text-slop-ink dark:text-stone-400"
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
                        className="slop-input w-full rounded-2xl bg-slop-surface py-2 pl-3 pr-10 text-sm text-slop-ink"
                      />
                      <button
                        type="button"
                        aria-pressed={showStravaRefresh}
                        aria-label={showStravaRefresh ? 'Hide Refresh Token' : 'Show Refresh Token'}
                        onClick={() => setShowStravaRefresh((v) => !v)}
                        className="absolute inset-y-0 right-1.5 my-auto flex h-8 w-8 items-center justify-center rounded-xl text-stone-600 hover:text-slop-ink dark:text-stone-400"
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
                      className="slop-btn inline-flex items-center gap-1.5 rounded-2xl bg-[#1F1D1A] px-3.5 py-2 text-xs font-bold text-white dark:bg-stone-100 dark:text-[#171614]"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Save Credentials
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleConnectStrava}
                    className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-2xl px-4 py-2 text-xs font-bold text-white"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Authorize Strava
                  </button>

                  <button
                    type="button"
                    onClick={handleCopyAuthUrl}
                    className="slop-btn inline-flex items-center gap-1.5 rounded-2xl bg-slop-surface px-3.5 py-2 text-xs font-bold text-slop-ink shadow-2xs ring-1 ring-black/[0.05] dark:ring-white/[0.08]"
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
                    className="slop-btn inline-flex items-center gap-1.5 rounded-2xl bg-slop-surface px-3.5 py-2 text-xs font-bold text-slop-ink shadow-2xs ring-1 ring-black/[0.05] disabled:opacity-60 dark:ring-white/[0.08]"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${testingStrava ? 'animate-spin' : ''}`} />
                    {testingStrava ? 'Testing...' : 'Test Connection'}
                  </button>

                  {settings.stravaConnected && (
                    <button
                      type="button"
                      onClick={() => void onBackfillRuns(90)}
                      disabled={isBackfillingRuns}
                      className="slop-btn inline-flex items-center gap-1.5 rounded-2xl bg-slop-surface px-3.5 py-2 text-xs font-bold text-slop-ink shadow-2xs ring-1 ring-black/[0.05] disabled:opacity-60 dark:ring-white/[0.08]"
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
                    className={`rounded-2xl p-3.5 text-xs ${
                      stravaTestResult.ok
                        ? 'bg-emerald-50 text-emerald-950 dark:bg-emerald-950/60 dark:text-emerald-200'
                        : 'bg-rose-50 text-rose-950 dark:bg-rose-950/60 dark:text-rose-200'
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
              </div>
            )}
          </section>
        </div>
      )}

      <dialog
        ref={deleteDataDialogRef}
        aria-labelledby={deleteDataTitleId}
        aria-describedby={deleteDataDescId}
        onClose={handleDeleteDataDialogClose}
        className="slop-confirm-dialog overflow-y-auto"
        {...({ closedby: 'any' } as Record<string, unknown>)}
      >
        <form method="dialog" className="p-5 sm:p-6">
          <h1 id={deleteDataTitleId} className="font-display text-lg font-bold text-slop-ink">
            Delete all data?
          </h1>
          <div
            id={deleteDataDescId}
            className="mt-2.5 space-y-2.5 text-sm leading-relaxed text-stone-600 dark:text-stone-300"
          >
            <p>
              This permanently removes your training data and can&apos;t be undone:
            </p>
            <ul className="list-disc space-y-1 pl-5 text-xs text-stone-700 dark:text-stone-300 sm:text-sm">
              <li>Synced runs &amp; run corrections</li>
              <li>Training plans &amp; weekly reviews</li>
              <li>Assessments &amp; scheduled assessments</li>
              <li>Coach notes &amp; chat history</li>
              <li>Races &amp; review logs</li>
            </ul>
            <p className="rounded-2xl bg-slop-canvas px-3.5 py-2.5 text-xs text-stone-600 dark:text-stone-300">
              <strong className="font-semibold text-slop-ink">Kept:</strong> Strava &amp; AI
              connections, signed-in devices, theme, training profile, and auto-review schedule
              settings.
            </p>
          </div>
          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              ref={cancelDeleteDataBtnRef}
              type="submit"
              value="cancel"
              className="slop-btn rounded-2xl bg-slop-canvas px-4 py-2 text-xs font-bold text-stone-700 hover:bg-black/[0.06] dark:text-stone-300 dark:hover:bg-white/[0.08]"
            >
              Cancel
            </button>
            <button
              type="submit"
              value="delete"
              className="slop-btn rounded-2xl bg-rose-600 px-4 py-2 text-xs font-bold text-white shadow-2xs hover:bg-rose-700"
            >
              Delete All Data
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
