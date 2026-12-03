import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  Check,
  Flag,
  History,
  LayoutDashboard,
  Palette,
  RefreshCw,
  Settings,
  Sparkles,
} from 'lucide-react';
import type {
  AppSettings,
  LiveRunsSyncState,
  RaceEvent,
  ScheduleConfig,
  SchedulerStatus,
  ThemeColorId,
  WeeklyReportRecord,
} from '../shared/types';
import { api } from './lib/api';
import { applyThemeColor, THEME_LIST } from './lib/themes';
import { DashboardView } from './components/DashboardView';
import { HistoryView } from './components/HistoryView';
import { RacesView } from './components/RacesView';
import { ScheduleView } from './components/ScheduleView';
import { SettingsView } from './components/SettingsView';

type TabKey = 'dashboard' | 'races' | 'history' | 'schedule' | 'settings';

function SlopMascotLogo() {
  return (
    <div className="slop-card-sm h-12 w-12 shrink-0 -rotate-3 overflow-hidden rounded-2xl bg-[#FFD84D] transition-transform duration-150 hover:rotate-3 hover:scale-105">
      <img
        src="/slopmiles-mascot.png?v=3"
        alt="SlopMiles winged sneaker mascot"
        className="h-full w-full scale-105 object-cover"
      />
    </div>
  );
}

export default function App() {
  const [tab, setTab] = useState<TabKey>('dashboard');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [reports, setReports] = useState<WeeklyReportRecord[]>([]);
  const [races, setRaces] = useState<RaceEvent[]>([]);
  const [activeReportId, setActiveReportId] = useState<string | null>(null);
  const [scheduler, setScheduler] = useState<SchedulerStatus | null>(null);
  const [liveSync, setLiveSync] = useState<LiveRunsSyncState | null>(null);
  const [isSyncingRuns, setIsSyncingRuns] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [isGenerating, setIsGenerating] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);

  const handleSelectTheme = useCallback(async (themeColor: ThemeColorId) => {
    applyThemeColor(themeColor);
    setThemeMenuOpen(false);
    setSettings((prev) => (prev ? { ...prev, themeColor } : prev));
    try {
      const res = await api.updateSettings({ themeColor });
      setSettings(res.settings);
    } catch {
      // keep optimistic theme applied locally
    }
  }, []);

  const syncLiveRuns = useCallback(async (force = false) => {
    setIsSyncingRuns(true);
    setSyncError(null);
    try {
      const state = await api.getLiveRuns(force);
      setLiveSync(state);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSyncingRuns(false);
    }
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [s, r, sched, racesRes] = await Promise.all([
        api.getSettings(),
        api.getReports(),
        api.getSchedulerStatus(),
        api.getRaces(),
      ]);
      setSettings(s);
      applyThemeColor(s.themeColor);
      setReports(r.reports);
      setScheduler(sched);
      setRaces(racesRes.races);
      setActiveReportId((prev) => prev ?? r.reports[0]?.id ?? null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    const params = new URLSearchParams(window.location.search);
    const stravaStatus = params.get('strava');
    if (stravaStatus === 'connected') {
      setInfoBanner('Strava connected! Syncing your latest runs...');
      window.history.replaceState({}, '', '/');
      void syncLiveRuns(true);
    } else if (stravaStatus === 'error') {
      setErrorBanner(`Strava OAuth error: ${params.get('reason') || 'unknown error'}`);
      window.history.replaceState({}, '', '/');
    }
  }, [loadAll, syncLiveRuns]);

  // Auto-pull latest Strava data when navigating to Dashboard if >15 min stale
  useEffect(() => {
    if (tab === 'dashboard' && !loading) {
      void syncLiveRuns(false);
    }
  }, [tab, loading, syncLiveRuns]);

  const activeReport = useMemo(() => {
    if (reports.length === 0) return null;
    return reports.find((r) => r.id === activeReportId) ?? reports[0];
  }, [reports, activeReportId]);

  const isViewingLatest = useMemo(() => {
    if (!activeReport || reports.length === 0) return true;
    return activeReport.id === reports[0].id;
  }, [activeReport, reports]);

  const switchTab = (next: TabKey) => {
    setTab(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleGenerateReview = async () => {
    setErrorBanner(null);
    setInfoBanner(null);
    setIsGenerating(true);
    try {
      const res = await api.generateReview({ allowDemoFallback: true });
      setReports((prev) => [res.report, ...prev.filter((r) => r.id !== res.report.id)]);
      setActiveReportId(res.report.id);
      setScheduler(res.scheduler);
      void syncLiveRuns(false);
      setTab('dashboard');
      setInfoBanner(
        res.report.generatorMode === 'antigravity_cli'
          ? `New weekly plan generated by ${res.report.modelUsed}.`
          : res.report.generatorMode === 'gemini'
            ? `New weekly plan generated by ${res.report.modelUsed}.`
            : 'Generated preview plan (check Settings to verify Antigravity CLI).'
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setIsGenerating(false);
    }
  };

  const handleToggleWorkout = async (
    reportId: string,
    workoutId: string,
    completed: boolean
  ) => {
    try {
      const res = await api.toggleWorkout(reportId, workoutId, completed);
      setReports((prev) => prev.map((r) => (r.id === reportId ? res.report : r)));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteReport = async (id: string) => {
    try {
      await api.deleteReport(id);
      setReports((prev) => {
        const next = prev.filter((r) => r.id !== id);
        if (activeReportId === id) {
          setActiveReportId(next[0]?.id ?? null);
        }
        return next;
      });
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveSchedule = async (schedule: ScheduleConfig) => {
    const res = await api.updateSettings({ schedule });
    setSettings(res.settings);
    setScheduler(res.scheduler);
  };

  const sourceBadge = useMemo(() => {
    if (!settings) return null;
    if (settings.dataSource === 'strava_api') {
      return settings.stravaConnected ? 'Strava Connected' : 'Strava Setup';
    }
    if (settings.dataSource === 'strava_mcp') {
      return 'Strava MCP';
    }
    return 'Demo Runs';
  }, [settings]);

  return (
    <div className="min-h-screen text-[#1E1B18]">
      {/* Sticky Top Navigation */}
      <header
        className="sticky top-0 z-30 border-b-2 border-[#1E1B18] backdrop-blur-md"
        style={{ backgroundColor: 'color-mix(in srgb, var(--slop-canvas) 94%, transparent)' }}
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <button
            type="button"
            onClick={() => switchTab('dashboard')}
            className="flex items-center gap-3 text-left"
          >
            <SlopMascotLogo />
            <div>
              <div className="flex items-center gap-2">
                <span className="font-display text-2xl font-bold tracking-tight text-[#1E1B18]">
                  Slop<span className="text-slop-accent">Miles</span>
                </span>
                {sourceBadge && (
                  <span className="hidden rounded-full border-[1.5px] border-[#1E1B18] bg-[#C9F9DF] px-2.5 py-0.5 text-[11px] font-bold text-[#1E1B18] lg:inline-block">
                    {sourceBadge}
                  </span>
                )}
              </div>
              <p className="text-[11px] font-medium text-stone-600">
                Weekly Strava review &amp; AI running plans
              </p>
            </div>
          </button>

          <nav className="slop-card-sm flex items-center gap-1 rounded-2xl bg-white p-1">
            {(
              [
                { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
                { id: 'races', label: 'Races', icon: Flag },
                { id: 'history', label: 'History', icon: History },
                { id: 'schedule', label: 'Schedule', icon: CalendarClock },
                { id: 'settings', label: 'Settings', icon: Settings },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => switchTab(item.id)}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                    active
                      ? 'bg-slop-highlight border-[1.5px] border-[#1E1B18] text-[#1E1B18]'
                      : 'text-stone-600 hover:bg-stone-100 hover:text-[#1E1B18]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2">
            <div className="relative">
              <button
                type="button"
                onClick={() => setThemeMenuOpen((o) => !o)}
                aria-label="Change theme color"
                title="Change theme color"
                className="slop-btn flex h-9 w-9 items-center justify-center rounded-2xl bg-white text-[#1E1B18]"
              >
                <Palette className="h-4 w-4 text-slop-accent" />
              </button>

              {themeMenuOpen && (
                <div className="slop-card-sm absolute right-0 mt-2 w-48 rounded-2xl bg-white p-2.5 z-40">
                  <div className="mb-2 px-1 text-[10px] font-bold uppercase tracking-wider text-stone-500">
                    Theme Color
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {THEME_LIST.map((t) => {
                      const active = (settings?.themeColor ?? 'tangerine') === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => void handleSelectTheme(t.id)}
                          className={`flex items-center gap-1.5 rounded-xl border-[1.5px] px-2 py-1.5 text-left text-[11px] font-bold transition ${
                            active
                              ? 'border-[#1E1B18] bg-stone-100'
                              : 'border-transparent hover:border-stone-300 hover:bg-stone-50'
                          }`}
                        >
                          <span
                            className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[#1E1B18]"
                            style={{ backgroundColor: t.accent }}
                          >
                            {active && <Check className="h-2.5 w-2.5 text-white" />}
                          </span>
                          <span className="truncate text-[#1E1B18]">{t.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <button
              onClick={handleGenerateReview}
              disabled={isGenerating || loading}
              className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-2xl px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
            >
              {isGenerating ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {isGenerating ? 'Generating...' : 'Run Weekly Review'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-6xl px-4 py-7 sm:px-6">
        {errorBanner && (
          <div className="slop-card-sm mb-5 flex items-center justify-between gap-3 rounded-2xl bg-[#FFC2E2] px-4 py-3 text-sm font-semibold text-[#1E1B18]">
            <span>{errorBanner}</span>
            <button
              onClick={() => setErrorBanner(null)}
              className="text-xs font-bold underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {infoBanner && (
          <div className="slop-card-sm mb-5 flex items-center justify-between gap-3 rounded-2xl bg-[#C9F9DF] px-4 py-3 text-sm font-semibold text-[#1E1B18]">
            <span>{infoBanner}</span>
            <button
              onClick={() => setInfoBanner(null)}
              className="text-xs font-bold underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {loading || !settings ? (
          <div className="flex items-center justify-center py-24 text-sm font-semibold text-stone-600">
            <RefreshCw className="mr-2 h-4 w-4 animate-spin text-[#FF5D1F]" />
            Loading SlopMiles...
          </div>
        ) : (
          <>
            {tab === 'dashboard' && (
              <DashboardView
                report={activeReport}
                settings={settings}
                races={races}
                liveSync={liveSync}
                isSyncingRuns={isSyncingRuns}
                syncError={syncError}
                isViewingLatest={isViewingLatest}
                isGenerating={isGenerating}
                onSyncRunsNow={() => void syncLiveRuns(true)}
                onReturnToLatest={() => setActiveReportId(reports[0]?.id ?? null)}
                onOpenRaces={() => switchTab('races')}
                onGenerateReview={handleGenerateReview}
                onToggleWorkout={handleToggleWorkout}
                onOpenSettings={() => switchTab('settings')}
              />
            )}

            {tab === 'races' && (
              <RacesView races={races} onRacesChange={(next) => setRaces(next)} />
            )}

            {tab === 'history' && (
              <HistoryView
                reports={reports}
                activeReportId={activeReport?.id ?? null}
                settings={settings}
                onSelectReport={(id) => {
                  setActiveReportId(id);
                  switchTab('dashboard');
                }}
                onDeleteReport={handleDeleteReport}
              />
            )}

            {tab === 'schedule' && (
              <ScheduleView
                settings={settings}
                scheduler={scheduler}
                isGenerating={isGenerating}
                onSaveSchedule={handleSaveSchedule}
                onRunNow={handleGenerateReview}
              />
            )}

            {tab === 'settings' && (
              <SettingsView
                settings={settings}
                onUpdated={(next) => setSettings(next)}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}
