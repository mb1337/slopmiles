import { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Database,
  Dumbbell,
  ExternalLink,
  KeyRound,
  Link2,
  Palette,
  Plug,
  RefreshCw,
  Sparkles,
  Terminal,
  Unlink,
  User,
} from 'lucide-react';
import type {
  AgyModelInfo,
  AiProviderMode,
  AppSettings,
  AthleteProfile,
  DataSourceMode,
  ThemeColorId,
} from '../../shared/types';
import { api } from '../lib/api';
import { DAYS_OF_WEEK, formatDistanceFromMeters, formatShortDate } from '../lib/format';
import { applyThemeColor, THEME_LIST } from '../lib/themes';

interface SettingsViewProps {
  settings: AppSettings;
  onUpdated: (next: AppSettings) => void;
}

const DEFAULT_AGY_MODELS: AgyModelInfo[] = [
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
  { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
  { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
];

export function SettingsView({ settings, onUpdated }: SettingsViewProps) {
  const [aiProvider, setAiProvider] = useState<AiProviderMode>(settings.aiProvider);
  const [agyModel, setAgyModel] = useState(settings.agyModel);
  const [agyCliPath, setAgyCliPath] = useState(settings.agyCliPath);
  const [agyModels, setAgyModels] = useState<AgyModelInfo[]>(DEFAULT_AGY_MODELS);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsLive, setModelsLive] = useState<boolean | null>(null);

  const [dataSource, setDataSource] = useState<DataSourceMode>(settings.dataSource);
  const [geminiModel, setGeminiModel] = useState(settings.geminiModel);
  const [geminiApiKey, setGeminiApiKey] = useState('');
  const [stravaClientId, setStravaClientId] = useState('');
  const [stravaClientSecret, setStravaClientSecret] = useState('');
  const [stravaRefreshToken, setStravaRefreshToken] = useState('');
  const [athlete, setAthlete] = useState<AthleteProfile>(settings.athlete);

  const [saving, setSaving] = useState(false);
  const [autoSavedLabel, setAutoSavedLabel] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedAuthUrl, setCopiedAuthUrl] = useState(false);
  const [testingStrava, setTestingStrava] = useState(false);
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

  useEffect(() => {
    setAiProvider(settings.aiProvider);
    setAgyModel(settings.agyModel);
    setAgyCliPath(settings.agyCliPath);
    setDataSource(settings.dataSource);
    setGeminiModel(settings.geminiModel);
    setAthlete(settings.athlete);
  }, [settings]);

  const showToast = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    setTimeout(() => setToast(null), 5000);
  };

  const flashAutoSaved = (label: string) => {
    setAutoSavedLabel(label);
    setTimeout(() => setAutoSavedLabel(null), 2200);
  };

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
    void persistInstant({ aiProvider: next }, 'Provider saved');
  };

  const handleSelectAgyModel = (next: string) => {
    setAgyModel(next);
    void persistInstant({ agyModel: next }, 'Model saved');
  };

  const handleSelectGeminiModel = (next: string) => {
    setGeminiModel(next);
    void persistInstant({ geminiModel: next }, 'Model saved');
  };

  const handleSelectDataSource = (next: DataSourceMode) => {
    setDataSource(next);
    void persistInstant({ dataSource: next }, 'Data source saved');
  };

  const handleSelectThemeColor = (next: ThemeColorId) => {
    applyThemeColor(next);
    void persistInstant({ themeColor: next }, 'Theme saved');
  };

  const refreshAgyModels = async () => {
    setLoadingModels(true);
    try {
      const res = await api.listAgyModels();
      if (res.models.length > 0) {
        setAgyModels(res.models);
      }
      setModelsLive(res.live);
      if (!res.live && res.error) {
        showToast('err', `Could not fetch live agy models: ${res.error}`);
      }
    } catch (err) {
      setModelsLive(false);
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingModels(false);
    }
  };

  useEffect(() => {
    if (settings.agyCliAvailable) {
      void api
        .listAgyModels()
        .then((res) => {
          if (res.models.length > 0) setAgyModels(res.models);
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
        await persistInstant({ dataSource: 'strava_api' }, 'Strava API active');
      } else {
        showToast('ok', 'Strava credentials saved.');
      }
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAll = async () => {
    setSaving(true);
    try {
      const secrets: {
        geminiApiKey?: string;
        stravaClientId?: string;
        stravaClientSecret?: string;
        stravaRefreshToken?: string;
      } = {};
      if (geminiApiKey.trim()) secrets.geminiApiKey = geminiApiKey.trim();
      if (stravaClientId.trim()) secrets.stravaClientId = stravaClientId.trim();
      if (stravaClientSecret.trim()) secrets.stravaClientSecret = stravaClientSecret.trim();
      if (stravaRefreshToken.trim()) secrets.stravaRefreshToken = stravaRefreshToken.trim();

      const res = await api.updateSettings({
        dataSource,
        aiProvider,
        agyModel,
        agyCliPath,
        geminiModel,
        athlete,
        secrets: Object.keys(secrets).length > 0 ? secrets : undefined,
      });

      onUpdated(res.settings);
      setGeminiApiKey('');
      setStravaClientId('');
      setStravaClientSecret('');
      setStravaRefreshToken('');
      showToast('ok', 'Settings saved.');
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
      await navigator.clipboard.writeText(url);
      setCopiedAuthUrl(true);
      setTimeout(() => setCopiedAuthUrl(false), 3000);
      showToast(
        'ok',
        'Auth link copied! Paste it into Chrome/Safari, click Authorize, and SlopMiles will hook right up.'
      );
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

  const units = athlete.units;

  return (
    <div className="space-y-4 sm:space-y-6">
      {toast && (
        <div
          className={`slop-card-sm break-words rounded-2xl px-4 py-3 text-sm font-bold text-[#1E1B18] ${
            toast.type === 'ok' ? 'bg-[#C9F9DF]' : 'bg-[#FFC2E2]'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* 0. Appearance / Theme Color */}
      <section className="slop-card min-w-0 rounded-2xl bg-white p-4 sm:rounded-3xl sm:p-6">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slop-accent">
          <Palette className="h-4 w-4" />
          Appearance
        </div>
        <h2 className="mt-1 text-xl font-bold text-[#1E1B18]">Theme Color</h2>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {THEME_LIST.map((t) => {
            const active = settings.themeColor === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => handleSelectThemeColor(t.id)}
                className={`flex min-w-0 flex-col items-start gap-2.5 rounded-2xl border-2 border-[#1E1B18] p-3 text-left transition ${
                  active
                    ? 'shadow-[3px_3px_0px_#1E1B18]'
                    : 'bg-white hover:bg-stone-50'
                }`}
                style={{ backgroundColor: active ? t.highlightSoft : undefined }}
              >
                <div className="flex w-full items-center justify-between">
                  <div className="h-9 w-9 overflow-hidden rounded-xl border-2 border-[#1E1B18]">
                    <img
                      src={t.mascotSrc}
                      alt={`${t.name} mascot preview`}
                      className="h-full w-full scale-105 object-cover"
                    />
                  </div>
                  {active && (
                    <span className="flex h-5 w-5 items-center justify-center rounded-full border border-[#1E1B18] bg-[#1E1B18] text-white">
                      <Check className="h-3 w-3" />
                    </span>
                  )}
                </div>
                <span className="font-display text-sm font-bold text-[#1E1B18]">{t.name}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* AI Coach & Strava Data Source side-by-side on wide desktops */}
      <div className="grid grid-cols-1 gap-4 sm:gap-6 xl:grid-cols-2 xl:items-start">
      {/* 1. AI Slop Brain — Antigravity CLI (Google AI Pro) */}
      <section className="slop-card min-w-0 rounded-2xl bg-white p-4 sm:rounded-3xl sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs font-bold uppercase tracking-wider text-violet-700">
              <Sparkles className="h-4 w-4 shrink-0" />
              AI Coach
              {autoSavedLabel && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#1E1B18] bg-[#C9F9DF] px-2 py-0.5 text-[10px] font-bold normal-case text-[#1E1B18]">
                  <Check className="h-2.5 w-2.5" />
                  {autoSavedLabel}
                </span>
              )}
            </div>
            <h2 className="mt-1 text-xl font-bold text-[#1E1B18]">
              Google AI Pro via Antigravity CLI
            </h2>
          </div>

          <span
            className={`inline-flex max-w-full items-center gap-1.5 rounded-full border-[1.5px] border-[#1E1B18] px-3 py-1 text-xs font-bold text-[#1E1B18] ${
              aiProvider === 'antigravity_cli'
                ? settings.agyCliAvailable
                  ? 'bg-[#C9F9DF]'
                  : 'bg-[#FFD84D]'
                : settings.hasGeminiKey
                  ? 'bg-[#C9F9DF]'
                  : 'bg-[#FFD84D]'
            }`}
          >
            {aiProvider === 'antigravity_cli' ? (
              <>
                <Terminal className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {settings.agyCliAvailable
                    ? modelsLive
                      ? 'agy CLI signed in (Google AI Pro)'
                      : 'agy CLI detected'
                    : 'agy CLI not found'}
                </span>
              </>
            ) : (
              <>
                <KeyRound className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {settings.hasGeminiKey ? `API key (${settings.geminiKeySource})` : 'No API key'}
                </span>
              </>
            )}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => handleSelectAiProvider('antigravity_cli')}
            className={`min-w-0 rounded-2xl border-2 border-[#1E1B18] p-4 text-left transition ${
              aiProvider === 'antigravity_cli'
                ? 'bg-[#E9E2FF] shadow-[3px_3px_0px_#1E1B18]'
                : 'bg-slop-canvas hover:bg-stone-50'
            }`}
          >
            <div className="flex items-center justify-between">
              <Terminal className="h-5 w-5 text-[#1E1B18]" />
              {aiProvider === 'antigravity_cli' && (
                <span className="rounded-full border border-[#1E1B18] bg-slop-highlight px-2 py-0.5 text-[10px] font-bold text-[#1E1B18]">
                  Active
                </span>
              )}
            </div>
            <div className="mt-2.5 font-display text-base font-bold text-[#1E1B18]">
              Antigravity CLI (<code>agy</code>)
            </div>
            <p className="mt-1 text-xs leading-relaxed text-stone-700">
              Runs straight on your Google AI Pro plan &amp; Gemini 4 Neon models. Zero API key
              needed.
            </p>
          </button>

          <button
            type="button"
            onClick={() => handleSelectAiProvider('gemini_api')}
            className={`min-w-0 rounded-2xl border-2 border-[#1E1B18] p-4 text-left transition ${
              aiProvider === 'gemini_api'
                ? 'bg-[#E9E2FF] shadow-[3px_3px_0px_#1E1B18]'
                : 'bg-slop-canvas hover:bg-stone-50'
            }`}
          >
            <div className="flex items-center justify-between">
              <KeyRound className="h-5 w-5 text-[#1E1B18]" />
              {aiProvider === 'gemini_api' && (
                <span className="rounded-full border border-[#1E1B18] bg-slop-highlight px-2 py-0.5 text-[10px] font-bold text-[#1E1B18]">
                  Active
                </span>
              )}
            </div>
            <div className="mt-2.5 font-display text-base font-bold text-[#1E1B18]">
              Gemini Developer API (Optional)
            </div>
            <p className="mt-1 text-xs leading-relaxed text-stone-700">
              Direct <code>@google/genai</code> SDK calls with a standalone AI Studio key.
            </p>
          </button>
        </div>

        {aiProvider === 'antigravity_cli' ? (
          <div className="mt-4 grid grid-cols-1 gap-4 rounded-2xl border-2 border-[#1E1B18] bg-slop-canvas p-4 sm:grid-cols-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <label className="block text-xs font-bold text-stone-700">
                  Antigravity Model (auto-saves)
                </label>
                <button
                  type="button"
                  onClick={refreshAgyModels}
                  disabled={loadingModels}
                  className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-violet-700 hover:underline disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingModels ? 'animate-spin' : ''}`} />
                  Refresh from agy
                </button>
              </div>
              <select
                value={agyModel}
                onChange={(e) => handleSelectAgyModel(e.target.value)}
                className="mt-1.5 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 text-sm font-medium focus:outline-none"
              >
                {agyModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.id})
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-bold text-stone-700">
                <code>agy</code> Binary Path
              </label>
              <input
                type="text"
                value={agyCliPath}
                onChange={(e) => setAgyCliPath(e.target.value)}
                onBlur={() => void persistInstant({ agyCliPath }, 'CLI path saved')}
                placeholder="/Users/matt/.local/bin/agy"
                className="mt-1.5 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 font-mono-num text-sm focus:outline-none"
              />
            </div>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-4 rounded-2xl border-2 border-[#1E1B18] bg-slop-canvas p-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label className="block text-xs font-bold text-stone-700">Gemini API Key</label>
              <input
                type="password"
                value={geminiApiKey}
                onChange={(e) => setGeminiApiKey(e.target.value)}
                placeholder={
                  settings.hasGeminiKey ? '•••••••• (saved — enter new to replace)' : 'AIza...'
                }
                className="mt-1.5 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 text-sm focus:outline-none"
              />
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-bold text-stone-700">Gemini API Model</label>
              <select
                value={geminiModel}
                onChange={(e) => handleSelectGeminiModel(e.target.value)}
                className="mt-1.5 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 text-sm font-medium focus:outline-none"
              >
                <option value="gemini-2.5-flash">gemini-2.5-flash</option>
                <option value="gemini-2.5-pro">gemini-2.5-pro</option>
                <option value="gemini-2.5-flash-lite">gemini-2.5-flash-lite</option>
              </select>
            </div>
          </div>
        )}
      </section>

      {/* 2. Personal Strava Source */}
      <section className="slop-card min-w-0 rounded-2xl bg-white p-4 sm:rounded-3xl sm:p-6">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#FF5D1F]">
          <Link2 className="h-4 w-4 shrink-0" />
          Strava Data Source
        </div>
        <h2 className="mt-1 text-xl font-bold text-[#1E1B18]">How your runs are pulled</h2>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {(
            [
              {
                id: 'strava_api' as const,
                title: 'Strava REST API v3',
                desc: 'Pulls your real Strava runs & splits directly from your personal Strava app.',
                icon: Plug,
              },
              {
                id: 'demo' as const,
                title: 'Demo Runs',
                desc: 'Sample running week for testing plans without calling Strava.',
                icon: Database,
              },
            ] as const
          ).map((opt) => {
            const Icon = opt.icon;
            const selected = dataSource === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleSelectDataSource(opt.id)}
                className={`min-w-0 rounded-2xl border-2 border-[#1E1B18] p-4 text-left transition ${
                  selected
                    ? 'bg-[#FFF6C2] shadow-[3px_3px_0px_#1E1B18]'
                    : 'bg-slop-canvas hover:bg-stone-50'
                }`}
              >
                <div className="flex items-center justify-between">
                  <Icon className="h-5 w-5 text-[#1E1B18]" />
                  {selected && (
                    <span className="rounded-full border border-[#1E1B18] bg-[#FF5D1F] px-2 py-0.5 text-[10px] font-bold text-white">
                      Active
                    </span>
                  )}
                </div>
                <div className="mt-2.5 font-display text-base font-bold text-[#1E1B18]">
                  {opt.title}
                </div>
                <p className="mt-1 text-xs leading-relaxed text-stone-700">{opt.desc}</p>
              </button>
            );
          })}
        </div>

        {dataSource === 'strava_api' && (
          <div className="mt-5 min-w-0 rounded-2xl border-2 border-[#1E1B18] bg-slop-canvas p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="font-display text-base font-bold text-[#1E1B18]">
                  Strava API Credentials
                </h3>
                <p className="mt-0.5 text-xs text-stone-600">
                  In{' '}
                  <a
                    href="https://www.strava.com/settings/api"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-0.5 font-bold text-[#FF5D1F] underline"
                  >
                    strava.com/settings/api <ExternalLink className="h-3 w-3" />
                  </a>
                  , set <strong>Authorization Callback Domain</strong> to{' '}
                  <code className="rounded bg-[#FFF5CC] px-1 py-0.5 font-bold text-[#1E1B18]">
                    localhost
                  </code>
                  .
                </p>
              </div>
              {settings.stravaConnected ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border-[1.5px] border-[#1E1B18] bg-[#C9F9DF] px-3 py-1 text-xs font-bold text-[#1E1B18]">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
                    <span className="truncate">
                      Connected{settings.stravaAthleteName ? ` (${settings.stravaAthleteName})` : ''}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={handleDisconnectStrava}
                    className="slop-btn inline-flex shrink-0 items-center gap-1 rounded-xl bg-white px-3 py-1.5 text-xs font-bold text-stone-700 hover:bg-[#FFC2E2]"
                  >
                    <Unlink className="h-3.5 w-3.5" />
                    Clear
                  </button>
                </div>
              ) : (
                <span className="rounded-full border-[1.5px] border-[#1E1B18] bg-[#FFD84D] px-2.5 py-1 text-xs font-bold text-[#1E1B18]">
                  {settings.stravaClientIdConfigured
                    ? 'Credentials saved — authorize below'
                    : 'Enter Client ID & Secret'}
                </span>
              )}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3 xl:grid-cols-1 2xl:grid-cols-3">
              <div className="min-w-0">
                <label className="block text-xs font-bold text-stone-700">
                  Client ID {settings.stravaClientIdConfigured && '(saved ✓)'}
                </label>
                <input
                  type="text"
                  value={stravaClientId}
                  onChange={(e) => setStravaClientId(e.target.value)}
                  placeholder={settings.stravaClientIdConfigured ? '•••••••• (saved)' : 'e.g. 123456'}
                  className="mt-1 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 text-sm focus:outline-none"
                />
              </div>
              <div className="min-w-0">
                <label className="block text-xs font-bold text-stone-700">
                  Client Secret {settings.stravaClientIdConfigured && '(saved ✓)'}
                </label>
                <input
                  type="password"
                  value={stravaClientSecret}
                  onChange={(e) => setStravaClientSecret(e.target.value)}
                  placeholder={settings.stravaClientIdConfigured ? '•••••••• (saved)' : 'Paste secret'}
                  className="mt-1 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 text-sm focus:outline-none"
                />
              </div>
              <div className="min-w-0">
                <label className="block text-xs font-bold text-stone-700">
                  Refresh Token (optional, activity:read_all)
                </label>
                <input
                  type="password"
                  value={stravaRefreshToken}
                  onChange={(e) => setStravaRefreshToken(e.target.value)}
                  placeholder={settings.stravaConnected ? '•••••••• (saved)' : 'Use Authorize button →'}
                  className="mt-1 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 text-sm focus:outline-none"
                />
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2.5">
              {(stravaClientId.trim() || stravaClientSecret.trim() || stravaRefreshToken.trim()) && (
                <button
                  type="button"
                  onClick={handleSaveStravaOnly}
                  disabled={saving}
                  className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-[#1E1B18] px-3.5 py-2 text-xs font-bold text-white"
                >
                  <Check className="h-3.5 w-3.5" />
                  Save Credentials
                </button>
              )}

              <button
                type="button"
                onClick={handleConnectStrava}
                className="slop-btn inline-flex items-center gap-2 rounded-xl bg-[#FF5D1F] px-4 py-2 text-xs font-bold text-white hover:bg-[#E84D12]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Authorize with Strava
              </button>

              <button
                type="button"
                onClick={handleCopyAuthUrl}
                className="slop-btn inline-flex max-w-full items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-left text-xs font-bold text-[#1E1B18]"
              >
                {copiedAuthUrl ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                    Copied Auth URL
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy Auth URL (for Chrome/Safari)
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleTestStrava}
                disabled={testingStrava}
                className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-[#FFD84D] px-3.5 py-2 text-xs font-bold text-[#1E1B18] disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${testingStrava ? 'animate-spin' : ''}`} />
                {testingStrava ? 'Testing...' : 'Test Strava Connection'}
              </button>
            </div>

            {stravaTestResult && (
              <div
                className={`mt-4 break-words rounded-2xl border-2 border-[#1E1B18] p-3.5 text-xs ${
                  stravaTestResult.ok ? 'bg-[#C9F9DF] text-[#1E1B18]' : 'bg-[#FFC2E2] text-[#1E1B18]'
                }`}
              >
                {stravaTestResult.ok ? (
                  <div className="space-y-1">
                    <div className="font-bold">
                      Strava Connected ({stravaTestResult.athleteName}) — Found{' '}
                      {stravaTestResult.recentRuns7d} run(s) in the last 7 days (
                      {stravaTestResult.recentRuns30d} in the last 30 days).
                    </div>
                    {stravaTestResult.latestRun && (
                      <div>
                        Latest run: <strong>{stravaTestResult.latestRun.name}</strong> (
                        {formatShortDate(stravaTestResult.latestRun.startDate)} ·{' '}
                        {Math.round(stravaTestResult.latestRun.movingTimeSeconds / 60)} min ·{' '}
                        {formatDistanceFromMeters(stravaTestResult.latestRun.distanceMeters, units)})
                      </div>
                    )}
                  </div>
                ) : (
                  <div>
                    <strong>Strava Test Failed:</strong> {stravaTestResult.error}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
      </div>

      {/* 3. Personal Athlete Profile */}
      <section className="slop-card min-w-0 rounded-2xl bg-white p-4 sm:rounded-3xl sm:p-6">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-stone-600">
          <User className="h-4 w-4 shrink-0" />
          Training Profile
        </div>
        <h2 className="mt-1 text-xl font-bold text-[#1E1B18]">
          Preferences, philosophy &amp; equipment
        </h2>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="min-w-0">
            <label className="block text-xs font-bold text-stone-700">Name</label>
            <input
              type="text"
              value={athlete.name}
              onChange={(e) => setAthlete({ ...athlete, name: e.target.value })}
              className="mt-1 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 text-sm font-medium focus:bg-white focus:outline-none"
            />
          </div>

          <div className="min-w-0 sm:col-span-2">
            <label className="block text-xs font-bold text-stone-700">
              General Goal <span className="font-normal text-stone-500">(optional — add specific races in the Races tab)</span>
            </label>
            <input
              type="text"
              value={athlete.goalEvent ?? ''}
              onChange={(e) => setAthlete({ ...athlete, goalEvent: e.target.value })}
              placeholder="Leave blank, or e.g. Build aerobic base, stay un-injured, have fun..."
              className="mt-1 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 text-sm font-medium focus:bg-white focus:outline-none"
            />
          </div>

          <div className="min-w-0">
            <label className="block text-xs font-bold text-stone-700">
              Run Days / Week <span className="font-normal text-stone-500">(optional)</span>
            </label>
            <select
              value={athlete.runDaysPerWeek ?? ''}
              onChange={(e) =>
                setAthlete({
                  ...athlete,
                  runDaysPerWeek: e.target.value === '' ? null : Number(e.target.value),
                })
              }
              className="mt-1 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 text-sm font-medium focus:bg-white focus:outline-none"
            >
              <option value="">Coach&apos;s choice (flexible)</option>
              {[2, 3, 4, 5, 6, 7].map((n) => (
                <option key={n} value={n}>
                  {n} days / week
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label className="block text-xs font-bold text-stone-700">
              Preferred Long Run Day <span className="font-normal text-stone-500">(optional)</span>
            </label>
            <select
              value={athlete.preferredLongRunDay ?? ''}
              onChange={(e) => setAthlete({ ...athlete, preferredLongRunDay: e.target.value })}
              className="mt-1 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 text-sm font-medium focus:bg-white focus:outline-none"
            >
              <option value="">No preference (coach decides)</option>
              {DAYS_OF_WEEK.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label className="block text-xs font-bold text-stone-700">Pace Display Units</label>
            <select
              value={athlete.units}
              onChange={(e) => setAthlete({ ...athlete, units: e.target.value as 'mi' | 'km' })}
              className="mt-1 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 text-sm font-medium focus:bg-white focus:outline-none"
            >
              <option value="mi">Miles (mi &amp; min/mi)</option>
              <option value="km">Kilometers (km &amp; min/km)</option>
            </select>
          </div>

          <div className="min-w-0 rounded-2xl border-[1.5px] border-dashed border-[#1E1B18] bg-slop-highlight-soft/70 px-4 py-3 text-xs text-[#1E1B18] sm:col-span-2 lg:col-span-3">
            <span className="font-bold">Weekly Volume Target: </span>
            Dynamically prescribed in minutes by your Gemini coach each week based on your recent
            Strava load, readiness, and goal timeline.
          </div>

          <div className="min-w-0 sm:col-span-2 lg:col-span-3">
            <label className="block text-xs font-bold text-stone-700">Coaching Philosophy</label>
            <textarea
              rows={3}
              value={athlete.coachingPhilosophy}
              onChange={(e) => setAthlete({ ...athlete, coachingPhilosophy: e.target.value })}
              placeholder="e.g. Polarized 80/20 training, time-on-feet focus, aerobic base first, stay un-injured..."
              className="mt-1 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 text-sm focus:bg-white focus:outline-none"
            />
          </div>

          <div className="min-w-0 sm:col-span-2 lg:col-span-3">
            <label className="block text-xs font-bold text-stone-700">
              Injuries, Niggles &amp; Schedule Constraints
            </label>
            <textarea
              rows={2}
              value={athlete.injuriesOrConstraints}
              onChange={(e) => setAthlete({ ...athlete, injuriesOrConstraints: e.target.value })}
              className="mt-1 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 text-sm focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        {/* Strength & Stability Preferences */}
        <div className="mt-6 min-w-0 rounded-2xl border-2 border-[#1E1B18] bg-[#E9E2FF]/70 p-4 sm:p-5">
          <div className="flex items-center gap-2 font-display text-base font-bold text-[#1E1B18]">
            <Dumbbell className="h-4 w-4 shrink-0 text-violet-700" />
            Strength &amp; Stability
          </div>
          <p className="mt-1 text-xs font-medium text-stone-700">
            Coach will only prescribe exercises using the equipment you list here.
          </p>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="min-w-0">
              <label className="block text-xs font-bold text-stone-700">
                Strength Sessions / Week
              </label>
              <input
                type="number"
                min={0}
                max={7}
                value={athlete.strengthDaysPerWeek}
                onChange={(e) =>
                  setAthlete({ ...athlete, strengthDaysPerWeek: Number(e.target.value) })
                }
                className="mt-1 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 font-mono-num text-sm font-semibold focus:outline-none"
              />
            </div>

            <div className="min-w-0 sm:col-span-2">
              <label className="block text-xs font-bold text-stone-700">Available Equipment</label>
              <input
                type="text"
                value={athlete.strengthEquipment}
                onChange={(e) => setAthlete({ ...athlete, strengthEquipment: e.target.value })}
                placeholder="e.g. Adjustable dumbbells, kettlebell, mini-bands, slant board..."
                className="mt-1 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 text-sm focus:outline-none"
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
                      onClick={() => {
                        if (already) return;
                        const next = athlete.strengthEquipment.trim()
                          ? `${athlete.strengthEquipment.trim()}, ${item}`
                          : item;
                        setAthlete({ ...athlete, strengthEquipment: next });
                      }}
                      className={`rounded-full border-[1.5px] border-[#1E1B18] px-2.5 py-0.5 text-[11px] font-bold transition ${
                        already
                          ? 'bg-slop-highlight text-[#1E1B18]'
                          : 'bg-white text-stone-700 hover:bg-slop-highlight-soft'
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
              <label className="block text-xs font-bold text-stone-700">
                Strength &amp; Stability Focus / Preferences
              </label>
              <textarea
                rows={2}
                value={athlete.strengthNotes}
                onChange={(e) => setAthlete({ ...athlete, strengthNotes: e.target.value })}
                placeholder="e.g. Prefer 20-25 min post-run sessions on quality days; focus on single-leg balance, glute medius, eccentric calf raises, and core..."
                className="mt-1 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-white px-3 py-2 text-sm focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="mt-6 flex justify-end border-t-2 border-dashed border-stone-200 pt-4">
          <button
            type="button"
            onClick={handleSaveAll}
            disabled={saving}
            className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-2xl px-5 py-2.5 text-sm font-bold text-white disabled:opacity-60"
          >
            <Check className="h-4 w-4" />
            {saving ? 'Saving...' : 'Save Profile'}
          </button>
        </div>
      </section>
    </div>
  );
}
