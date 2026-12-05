import { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Database,
  Dumbbell,
  ExternalLink,
  KeyRound,
  Plug,
  RefreshCw,
  Terminal,
  Unlink,
} from 'lucide-react';
import type {
  AgyModelInfo,
  AiProviderMode,
  AppSettings,
  AthleteProfile,
  DataSourceMode,
  ScheduleConfig,
  SchedulerStatus,
  ThemeColorId,
} from '../../shared/types';
import { api } from '../lib/api';
import { DAYS_OF_WEEK, formatDistanceFromMeters, formatShortDate } from '../lib/format';
import { applyThemeColor, THEME_LIST } from '../lib/themes';
import { ScheduleView } from './ScheduleView';

interface SettingsViewProps {
  settings: AppSettings;
  scheduler: SchedulerStatus | null;
  isGenerating: boolean;
  onUpdated: (next: AppSettings) => void;
  onSaveSchedule: (schedule: ScheduleConfig) => Promise<void>;
  onRunNow: () => void;
}

type SettingsTab = 'general' | 'auto_review' | 'connections';

const DEFAULT_AGY_MODELS: AgyModelInfo[] = [
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
  { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
  { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
];

export function SettingsView({
  settings,
  scheduler,
  isGenerating,
  onUpdated,
  onSaveSchedule,
  onRunNow,
}: SettingsViewProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('general');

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
    setTimeout(() => setToast(null), 4500);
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
    void persistInstant({ aiProvider: next }, 'Saved');
  };

  const handleSelectAgyModel = (next: string) => {
    setAgyModel(next);
    void persistInstant({ agyModel: next }, 'Saved');
  };

  const handleSelectGeminiModel = (next: string) => {
    setGeminiModel(next);
    void persistInstant({ geminiModel: next }, 'Saved');
  };

  const handleSelectDataSource = (next: DataSourceMode) => {
    setDataSource(next);
    void persistInstant({ dataSource: next }, 'Saved');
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
      showToast('ok', 'Auth URL copied.');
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
    <div className="max-w-5xl space-y-5 sm:space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold text-[#1F1D1A] sm:text-3xl">Settings</h1>
        {autoSavedLabel && (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-900">
            <Check className="h-3 w-3" />
            {autoSavedLabel}
          </span>
        )}
      </div>

      {/* Sub-Navigation inside Settings (Auto-Review lives cleanly right here!) */}
      <div className="flex gap-1.5 overflow-x-auto rounded-2xl bg-black/[0.05] p-1 text-xs font-bold">
        {(
          [
            { id: 'general', label: 'Theme & Profile' },
            { id: 'auto_review', label: 'Auto-Review' },
            { id: 'connections', label: 'Strava & AI' },
          ] as const
        ).map((tb) => (
          <button
            key={tb.id}
            type="button"
            onClick={() => setActiveTab(tb.id)}
            className={`flex-1 whitespace-nowrap rounded-xl px-4 py-2 transition ${
              activeTab === tb.id
                ? 'bg-white text-[#1F1D1A] shadow-2xs'
                : 'text-stone-500 hover:text-[#1F1D1A]'
            }`}
          >
            {tb.label}
          </button>
        ))}
      </div>

      {toast && (
        <div
          className={`slop-surface break-words rounded-2xl px-4 py-3 text-xs font-bold sm:text-sm ${
            toast.type === 'ok' ? 'bg-emerald-50 text-emerald-950' : 'bg-rose-50 text-rose-950'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* ==================== TAB 1: THEME & ATHLETE PROFILE ==================== */}
      {activeTab === 'general' && (
        <div className="slop-msg-in space-y-5">
          {/* Theme Color */}
          <section className="slop-surface rounded-3xl p-5 sm:p-6">
            <h2 className="font-display text-lg font-bold text-[#1F1D1A]">Theme</h2>
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {THEME_LIST.map((t) => {
                const active = settings.themeColor === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => handleSelectThemeColor(t.id)}
                    className={`flex min-w-0 flex-col items-start gap-2.5 rounded-2xl p-3 text-left transition ${
                      active ? 'bg-white' : 'bg-slop-canvas hover:bg-black/[0.04]'
                    }`}
                    style={
                      active
                        ? { boxShadow: `0 0 0 2px ${t.accent}, 0 4px 12px -4px rgba(31,29,26,0.1)` }
                        : undefined
                    }
                  >
                    <div className="flex w-full items-center justify-between">
                      <div className="h-9 w-9 overflow-hidden rounded-xl shadow-2xs">
                        <img
                          src={t.mascotSrc}
                          alt={t.name}
                          className="h-full w-full scale-105 object-cover"
                        />
                      </div>
                      {active && (
                        <span
                          className="flex h-5 w-5 items-center justify-center rounded-full text-white"
                          style={{ backgroundColor: t.accent }}
                        >
                          <Check className="h-3 w-3 stroke-[3]" />
                        </span>
                      )}
                    </div>
                    <span className="font-display text-xs font-bold text-[#1F1D1A]">{t.name}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Athlete Profile */}
          <section className="slop-surface rounded-3xl p-5 sm:p-6">
            <h2 className="font-display text-lg font-bold text-[#1F1D1A]">Training Profile</h2>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="min-w-0">
                <label className="block text-xs font-bold text-stone-600">Name</label>
                <input
                  type="text"
                  value={athlete.name}
                  onChange={(e) => setAthlete({ ...athlete, name: e.target.value })}
                  className="slop-input mt-1 w-full rounded-2xl px-3 py-2 text-sm font-medium"
                />
              </div>

              <div className="min-w-0 sm:col-span-2">
                <label className="block text-xs font-bold text-stone-600">General Goal</label>
                <input
                  type="text"
                  value={athlete.goalEvent ?? ''}
                  onChange={(e) => setAthlete({ ...athlete, goalEvent: e.target.value })}
                  placeholder="Build aerobic base, stay un-injured..."
                  className="slop-input mt-1 w-full rounded-2xl px-3 py-2 text-sm font-medium"
                />
              </div>

              <div className="min-w-0">
                <label className="block text-xs font-bold text-stone-600">Run Days / Week</label>
                <select
                  value={athlete.runDaysPerWeek ?? ''}
                  onChange={(e) =>
                    setAthlete({
                      ...athlete,
                      runDaysPerWeek: e.target.value === '' ? null : Number(e.target.value),
                    })
                  }
                  className="slop-input appearance-none mt-1 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-[#1F1D1A]"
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
                <label className="block text-xs font-bold text-stone-600">Long Run Day</label>
                <select
                  value={athlete.preferredLongRunDay ?? ''}
                  onChange={(e) =>
                    setAthlete({ ...athlete, preferredLongRunDay: e.target.value })
                  }
                  className="slop-input appearance-none mt-1 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-[#1F1D1A]"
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
                <label className="block text-xs font-bold text-stone-600">Units</label>
                <select
                  value={athlete.units}
                  onChange={(e) =>
                    setAthlete({ ...athlete, units: e.target.value as 'mi' | 'km' })
                  }
                  className="slop-input appearance-none mt-1 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-[#1F1D1A]"
                >
                  <option value="mi">Miles (mi &amp; min/mi)</option>
                  <option value="km">Kilometers (km &amp; min/km)</option>
                </select>
              </div>

              <div className="min-w-0 sm:col-span-2 lg:col-span-3">
                <label className="block text-xs font-bold text-stone-600">
                  Coaching Philosophy
                </label>
                <textarea
                  rows={2}
                  value={athlete.coachingPhilosophy}
                  onChange={(e) => setAthlete({ ...athlete, coachingPhilosophy: e.target.value })}
                  placeholder="Polarized 80/20, aerobic base first..."
                  className="slop-input mt-1 w-full rounded-2xl px-3 py-2 text-sm"
                />
              </div>

              <div className="min-w-0 sm:col-span-2 lg:col-span-3">
                <label className="block text-xs font-bold text-stone-600">
                  Injuries &amp; Constraints
                </label>
                <textarea
                  rows={2}
                  value={athlete.injuriesOrConstraints}
                  onChange={(e) =>
                    setAthlete({ ...athlete, injuriesOrConstraints: e.target.value })
                  }
                  className="slop-input mt-1 w-full rounded-2xl px-3 py-2 text-sm"
                />
              </div>
            </div>

            {/* Strength & Stability */}
            <div className="mt-6 rounded-2xl bg-violet-50/75 p-4 sm:p-5">
              <div className="flex items-center gap-2 font-display text-base font-bold text-violet-950">
                <Dumbbell className="h-4 w-4 shrink-0 text-violet-700" />
                Strength &amp; Stability
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="min-w-0">
                  <label className="block text-xs font-bold text-stone-600">
                    Sessions / Week
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={7}
                    value={athlete.strengthDaysPerWeek}
                    onChange={(e) =>
                      setAthlete({ ...athlete, strengthDaysPerWeek: Number(e.target.value) })
                    }
                    className="mt-1 w-full rounded-2xl border border-black/10 bg-white px-3 py-2 font-mono-num text-sm font-semibold focus:border-slop-accent focus:outline-none"
                  />
                </div>

                <div className="min-w-0 sm:col-span-2">
                  <label className="block text-xs font-bold text-stone-600">Equipment</label>
                  <input
                    type="text"
                    value={athlete.strengthEquipment}
                    onChange={(e) =>
                      setAthlete({ ...athlete, strengthEquipment: e.target.value })
                    }
                    placeholder="Dumbbells, kettlebell, bands..."
                    className="mt-1 w-full rounded-2xl border border-black/10 bg-white px-3 py-2 text-sm focus:border-slop-accent focus:outline-none"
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
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold transition ${
                            already
                              ? 'bg-slop-accent text-white'
                              : 'bg-white text-stone-600 hover:bg-white/80'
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
                  <label className="block text-xs font-bold text-stone-600">Strength Notes</label>
                  <textarea
                    rows={2}
                    value={athlete.strengthNotes}
                    onChange={(e) => setAthlete({ ...athlete, strengthNotes: e.target.value })}
                    placeholder="20 min post-run sessions, glute medius, eccentric calf raises..."
                    className="mt-1 w-full rounded-2xl border border-black/10 bg-white px-3 py-2 text-sm focus:border-slop-accent focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="mt-6 flex justify-end border-t border-black/[0.06] pt-4">
              <button
                type="button"
                onClick={handleSaveAll}
                disabled={saving}
                className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-2xl px-5 py-2.5 text-sm font-bold text-white shadow-xs disabled:opacity-60"
              >
                <Check className="h-4 w-4" />
                {saving ? 'Saving...' : 'Save Profile'}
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
              <h2 className="font-display text-lg font-bold text-[#1F1D1A]">AI Provider</h2>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${
                  aiProvider === 'antigravity_cli'
                    ? settings.agyCliAvailable
                      ? 'bg-emerald-100 text-emerald-900'
                      : 'bg-amber-100 text-amber-900'
                    : settings.hasGeminiKey
                      ? 'bg-emerald-100 text-emerald-900'
                      : 'bg-amber-100 text-amber-900'
                }`}
              >
                {aiProvider === 'antigravity_cli' ? (
                  <>
                    <Terminal className="h-3.5 w-3.5" />
                    {settings.agyCliAvailable
                      ? modelsLive
                        ? 'agy signed in'
                        : 'agy detected'
                      : 'agy not found'}
                  </>
                ) : (
                  <>
                    <KeyRound className="h-3.5 w-3.5" />
                    {settings.hasGeminiKey ? `API key (${settings.geminiKeySource})` : 'No API key'}
                  </>
                )}
              </span>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => handleSelectAiProvider('antigravity_cli')}
                className={`rounded-2xl p-4 text-left transition ${
                  aiProvider === 'antigravity_cli'
                    ? 'bg-slop-soft-tint ring-2 ring-slop-accent'
                    : 'bg-slop-canvas hover:bg-black/[0.04]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <Terminal className="h-5 w-5 text-[#1F1D1A]" />
                  {aiProvider === 'antigravity_cli' && (
                    <span className="bg-slop-accent rounded-full px-2 py-0.5 text-[10px] font-bold text-white">
                      Active
                    </span>
                  )}
                </div>
                <div className="font-display mt-2 text-base font-bold text-[#1F1D1A]">
                  Antigravity CLI (<code>agy</code>)
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleSelectAiProvider('gemini_api')}
                className={`rounded-2xl p-4 text-left transition ${
                  aiProvider === 'gemini_api'
                    ? 'bg-slop-soft-tint ring-2 ring-slop-accent'
                    : 'bg-slop-canvas hover:bg-black/[0.04]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <KeyRound className="h-5 w-5 text-[#1F1D1A]" />
                  {aiProvider === 'gemini_api' && (
                    <span className="bg-slop-accent rounded-full px-2 py-0.5 text-[10px] font-bold text-white">
                      Active
                    </span>
                  )}
                </div>
                <div className="font-display mt-2 text-base font-bold text-[#1F1D1A]">
                  Gemini Developer API
                </div>
              </button>
            </div>

            {aiProvider === 'antigravity_cli' ? (
              <div className="mt-4 grid grid-cols-1 gap-4 rounded-2xl bg-slop-canvas p-4 sm:grid-cols-2">
                <div className="min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-bold text-stone-600">Model</label>
                    <button
                      type="button"
                      onClick={refreshAgyModels}
                      disabled={loadingModels}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-slop-accent hover:underline disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${loadingModels ? 'animate-spin' : ''}`} />
                      Refresh
                    </button>
                  </div>
                  <select
                    value={agyModel}
                    onChange={(e) => handleSelectAgyModel(e.target.value)}
                    className="appearance-none mt-1.5 w-full rounded-2xl border border-black/10 bg-white py-2 pl-3.5 pr-9 text-sm font-medium text-[#1F1D1A] focus:border-slop-accent focus:outline-none"
                  >
                    {agyModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} ({m.id})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-bold text-stone-600">
                    <code>agy</code> Binary Path
                  </label>
                  <input
                    type="text"
                    value={agyCliPath}
                    onChange={(e) => setAgyCliPath(e.target.value)}
                    onBlur={() => void persistInstant({ agyCliPath }, 'CLI path saved')}
                    placeholder="/Users/matt/.local/bin/agy"
                    className="mt-1.5 w-full rounded-2xl border border-black/10 bg-white px-3 py-2 font-mono-num text-sm focus:border-slop-accent focus:outline-none"
                  />
                </div>
              </div>
            ) : (
              <div className="mt-4 grid grid-cols-1 gap-4 rounded-2xl bg-slop-canvas p-4 sm:grid-cols-2">
                <div className="min-w-0">
                  <label className="block text-xs font-bold text-stone-600">Gemini API Key</label>
                  <input
                    type="password"
                    value={geminiApiKey}
                    onChange={(e) => setGeminiApiKey(e.target.value)}
                    placeholder={settings.hasGeminiKey ? '•••••••• (saved)' : 'AIza...'}
                    className="mt-1.5 w-full rounded-2xl border border-black/10 bg-white px-3 py-2 text-sm focus:border-slop-accent focus:outline-none"
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-bold text-stone-600">Model</label>
                  <select
                    value={geminiModel}
                    onChange={(e) => handleSelectGeminiModel(e.target.value)}
                    className="appearance-none mt-1.5 w-full rounded-2xl border border-black/10 bg-white py-2 pl-3.5 pr-9 text-sm font-medium text-[#1F1D1A] focus:border-slop-accent focus:outline-none"
                  >
                    <option value="gemini-2.5-flash">gemini-2.5-flash</option>
                    <option value="gemini-2.5-pro">gemini-2.5-pro</option>
                    <option value="gemini-2.5-flash-lite">gemini-2.5-flash-lite</option>
                  </select>
                </div>

                {geminiApiKey.trim() && (
                  <div className="sm:col-span-2 flex justify-end">
                    <button
                      type="button"
                      onClick={handleSaveAll}
                      disabled={saving}
                      className="slop-btn bg-slop-accent rounded-2xl px-4 py-2 text-xs font-bold text-white"
                    >
                      Save API Key
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Strava Data Source */}
          <section className="slop-surface rounded-3xl p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-[#1F1D1A]">Strava</h2>
              {settings.stravaConnected && (
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-900">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Connected{settings.stravaAthleteName ? ` · ${settings.stravaAthleteName}` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={handleDisconnectStrava}
                    className="slop-btn inline-flex items-center gap-1 rounded-xl bg-slop-canvas px-2.5 py-1 text-xs font-bold text-stone-600 hover:bg-rose-50 hover:text-rose-700"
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
                        : 'bg-slop-canvas hover:bg-black/[0.04]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <Icon className="h-5 w-5 text-[#1F1D1A]" />
                      {selected && (
                        <span className="bg-slop-accent rounded-full px-2 py-0.5 text-[10px] font-bold text-white">
                          Active
                        </span>
                      )}
                    </div>
                    <div className="font-display mt-2 text-base font-bold text-[#1F1D1A]">
                      {opt.title}
                    </div>
                  </button>
                );
              })}
            </div>

            {dataSource === 'strava_api' && (
              <div className="mt-4 space-y-4 rounded-2xl bg-slop-canvas p-4 sm:p-5">
                <p className="text-xs text-stone-600">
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
                  <code className="rounded bg-white px-1.5 py-0.5 font-mono-num font-bold text-[#1F1D1A]">
                    localhost
                  </code>
                </p>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="min-w-0">
                    <label className="block text-xs font-bold text-stone-600">
                      Client ID {settings.stravaClientIdConfigured && '✓'}
                    </label>
                    <input
                      type="text"
                      value={stravaClientId}
                      onChange={(e) => setStravaClientId(e.target.value)}
                      placeholder={settings.stravaClientIdConfigured ? '••••••••' : '123456'}
                      className="mt-1 w-full rounded-2xl border border-black/10 bg-white px-3 py-2 text-sm focus:border-slop-accent focus:outline-none"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-bold text-stone-600">
                      Client Secret {settings.stravaClientIdConfigured && '✓'}
                    </label>
                    <input
                      type="password"
                      value={stravaClientSecret}
                      onChange={(e) => setStravaClientSecret(e.target.value)}
                      placeholder={settings.stravaClientIdConfigured ? '••••••••' : 'Secret'}
                      className="mt-1 w-full rounded-2xl border border-black/10 bg-white px-3 py-2 text-sm focus:border-slop-accent focus:outline-none"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-bold text-stone-600">
                      Refresh Token (optional)
                    </label>
                    <input
                      type="password"
                      value={stravaRefreshToken}
                      onChange={(e) => setStravaRefreshToken(e.target.value)}
                      placeholder={settings.stravaConnected ? '••••••••' : 'Via Authorize'}
                      className="mt-1 w-full rounded-2xl border border-black/10 bg-white px-3 py-2 text-sm focus:border-slop-accent focus:outline-none"
                    />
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
                      className="slop-btn inline-flex items-center gap-1.5 rounded-2xl bg-[#1F1D1A] px-3.5 py-2 text-xs font-bold text-white"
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
                    className="slop-btn inline-flex items-center gap-1.5 rounded-2xl bg-white px-3.5 py-2 text-xs font-bold text-[#1F1D1A] shadow-2xs"
                  >
                    {copiedAuthUrl ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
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
                    className="slop-btn inline-flex items-center gap-1.5 rounded-2xl bg-white px-3.5 py-2 text-xs font-bold text-[#1F1D1A] shadow-2xs disabled:opacity-60"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${testingStrava ? 'animate-spin' : ''}`} />
                    {testingStrava ? 'Testing...' : 'Test Connection'}
                  </button>
                </div>

                {stravaTestResult && (
                  <div
                    className={`rounded-2xl p-3.5 text-xs ${
                      stravaTestResult.ok
                        ? 'bg-emerald-50 text-emerald-950'
                        : 'bg-rose-50 text-rose-950'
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
    </div>
  );
}
