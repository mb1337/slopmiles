import { useEffect, useState } from 'react';
import {
  CalendarClock,
  Check,
  CheckCircle2,
  Play,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import type {
  AgyModelInfo,
  AppSettings,
  ScheduleConfig,
  SchedulerStatus,
} from '../../shared/types';
import { api } from '../lib/api';
import { DAYS_OF_WEEK, formatDateTime } from '../lib/format';
import { DEFAULT_AGY_MODELS } from '../lib/models';

interface ScheduleViewProps {
  settings: AppSettings;
  scheduler: SchedulerStatus | null;
  isGenerating: boolean;
  onUpdated: (next: AppSettings) => void;
  onSaveSchedule: (schedule: ScheduleConfig) => Promise<void>;
  onRunNow: () => void;
}

export function ScheduleView({
  settings,
  scheduler,
  isGenerating,
  onUpdated,
  onSaveSchedule,
  onRunNow,
}: ScheduleViewProps) {
  const [form, setForm] = useState<ScheduleConfig>({
    ...settings.schedule,
    assessmentLookbackDays: settings.schedule.assessmentLookbackDays ?? 84,
  });
  const [agyModels, setAgyModels] = useState<AgyModelInfo[]>(DEFAULT_AGY_MODELS);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelSavedNotice, setModelSavedNotice] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setForm({
      ...settings.schedule,
      assessmentLookbackDays: settings.schedule.assessmentLookbackDays ?? 84,
    });
  }, [settings.schedule]);

  useEffect(() => {
    if (settings.agyCliAvailable) {
      void api
        .listAgyModels()
        .then((res) => {
          if (res.models.length > 0) setAgyModels(res.models);
        })
        .catch(() => undefined);
    }
  }, [settings.agyCliAvailable]);

  const activeReviewModel = settings.agyModel;
  const availableModels = agyModels;

  const handleSelectReviewModel = async (nextModel: string) => {
    setModelError(null);
    try {
      const res = await api.updateSettings({ agyModel: nextModel });
      onUpdated(res.settings);
      setModelSavedNotice(true);
      setTimeout(() => setModelSavedNotice(false), 2000);
    } catch (err) {
      setModelError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRefreshAgyModels = async () => {
    setLoadingModels(true);
    setModelError(null);
    try {
      const res = await api.listAgyModels();
      if (res.models.length > 0) {
        setAgyModels(res.models);
      }
      if (!res.live && res.error) {
        setModelError(`Could not fetch live agy models: ${res.error}`);
      }
    } catch (err) {
      setModelError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingModels(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveSchedule(form);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Weekly Auto-Review Config */}
        <section className="slop-surface min-w-0 rounded-3xl p-5 sm:p-6 lg:col-span-7 xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-lg font-bold text-slop-ink">Weekly Auto-Review</h2>
            <button
              type="button"
              role="switch"
              aria-checked={form.enabled}
              onClick={() => setForm({ ...form, enabled: !form.enabled })}
              className="inline-flex shrink-0 items-center gap-2.5 rounded-full bg-slop-canvas py-1.5 pl-3 pr-2 transition hover:bg-black/[0.05] dark:hover:bg-white/[0.06]"
            >
              <span className="text-xs font-bold text-slop-ink">
                {form.enabled ? 'Enabled' : 'Paused'}
              </span>
              <span
                className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                  form.enabled ? 'bg-slop-accent' : 'bg-stone-300 dark:bg-stone-600'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform ${
                    form.enabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                  }`}
                />
              </span>
            </button>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
            {/* Weekly Review Model */}
            <div className="min-w-0 sm:col-span-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold text-stone-600 dark:text-stone-400">
                  Weekly Review Model
                  {modelSavedNotice && (
                    <span className="ml-2 inline-flex items-center gap-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                      <Check className="h-3 w-3" />
                      Saved
                    </span>
                  )}
                </label>
                <button
                  type="button"
                  onClick={() => void handleRefreshAgyModels()}
                  disabled={loadingModels}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-slop-accent hover:underline disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingModels ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>
              <select
                value={activeReviewModel}
                onChange={(e) => void handleSelectReviewModel(e.target.value)}
                className="slop-input appearance-none mt-1.5 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-slop-ink"
              >
                {!availableModels.some((m) => m.id === activeReviewModel) && activeReviewModel && (
                  <option value={activeReviewModel}>{activeReviewModel}</option>
                )}
                {availableModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {`${m.label} (${m.id})`}
                  </option>
                ))}
              </select>
              {modelError && (
                <p className="mt-1 text-[11px] font-semibold text-rose-700 dark:text-rose-400">{modelError}</p>
              )}
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-bold text-stone-600 dark:text-stone-400">Review Day</label>
              <select
                value={form.dayOfWeek}
                onChange={(e) => setForm({ ...form, dayOfWeek: Number(e.target.value) })}
                className="slop-input appearance-none mt-1.5 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-slop-ink"
              >
                {DAYS_OF_WEEK.map((day, idx) => (
                  <option key={day} value={idx}>
                    Every {day}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-stone-500 dark:text-stone-400">
                Plans run <strong>{DAYS_OF_WEEK[(form.dayOfWeek + 1) % 7]}</strong> →{' '}
                <strong>{DAYS_OF_WEEK[form.dayOfWeek]}</strong>
              </p>
            </div>

            <div className="grid min-w-0 grid-cols-2 gap-3">
              <div className="min-w-0">
                <label className="block text-xs font-bold text-stone-600 dark:text-stone-400">Hour (24h)</label>
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={form.hour}
                  onChange={(e) => setForm({ ...form, hour: Number(e.target.value) })}
                  className="slop-input mt-1.5 w-full rounded-2xl px-3 py-2 font-mono-num text-sm font-semibold"
                />
              </div>
              <div className="min-w-0">
                <label className="block text-xs font-bold text-stone-600 dark:text-stone-400">Minute</label>
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={form.minute}
                  onChange={(e) => setForm({ ...form, minute: Number(e.target.value) })}
                  className="slop-input mt-1.5 w-full rounded-2xl px-3 py-2 font-mono-num text-sm font-semibold"
                />
              </div>
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-bold text-stone-600 dark:text-stone-400">Weekly Lookback</label>
              <select
                value={form.lookbackDays}
                onChange={(e) => setForm({ ...form, lookbackDays: Number(e.target.value) })}
                className="slop-input appearance-none mt-1.5 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-slop-ink"
              >
                <option value={7}>Last 7 days</option>
                <option value={10}>Last 10 days</option>
                <option value={14}>Last 14 days</option>
              </select>
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-bold text-stone-600 dark:text-stone-400">
                Assessment Window
              </label>
              <select
                value={form.assessmentLookbackDays}
                onChange={(e) =>
                  setForm({ ...form, assessmentLookbackDays: Number(e.target.value) })
                }
                className="slop-input appearance-none mt-1.5 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-slop-ink"
              >
                <option value={28}>Last 4 weeks (28d)</option>
                <option value={42}>Last 6 weeks (42d)</option>
                <option value={56}>Last 8 weeks (56d)</option>
                <option value={84}>Last 12 weeks (84d)</option>
                <option value={112}>Last 16 weeks (112d)</option>
                <option value={168}>Last 24 weeks (168d)</option>
                {![28, 42, 56, 84, 112, 168].includes(form.assessmentLookbackDays) && (
                  <option value={form.assessmentLookbackDays}>
                    Last {form.assessmentLookbackDays} days
                  </option>
                )}
              </select>
              <p className="mt-1 text-[11px] text-stone-500 dark:text-stone-400">
                Used for initial, post-race, and end-of-cycle assessments
              </p>
            </div>

            <div className="min-w-0 sm:col-span-2">
              <label className="block text-xs font-bold text-stone-600 dark:text-stone-400">Timezone (IANA)</label>
              <input
                type="text"
                value={form.timezone}
                onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                placeholder="America/Chicago"
                className="slop-input mt-1.5 w-full rounded-2xl px-3 py-2 text-sm font-medium"
              />
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-bold text-white shadow-xs disabled:opacity-60"
            >
              {savedNotice ? <Check className="h-4 w-4" /> : <CalendarClock className="h-4 w-4" />}
              {saving ? 'Saving...' : savedNotice ? 'Saved' : 'Save Schedule'}
            </button>

            <button
              type="button"
              onClick={onRunNow}
              disabled={isGenerating}
              className="slop-btn inline-flex items-center gap-2 rounded-2xl bg-slop-canvas px-4 py-2.5 text-xs font-bold text-slop-ink hover:bg-black/[0.06] disabled:opacity-60 dark:hover:bg-white/[0.07]"
            >
              {isGenerating ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-slop-accent" />
              ) : (
                <Play className="h-3.5 w-3.5 text-slop-accent" />
              )}
              {isGenerating ? 'Generating...' : 'Run Now'}
            </button>
          </div>
        </section>

        {/* Status */}
        <section className="min-w-0 space-y-4 lg:col-span-5 xl:col-span-4">
          <div className="slop-surface min-w-0 rounded-3xl p-5">
            <h3 className="font-display text-base font-bold text-slop-ink">Status</h3>
            <dl className="mt-3.5 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-stone-500 dark:text-stone-400">State</dt>
                <dd
                  className={`rounded-full px-2.5 py-0.5 font-bold ${
                    scheduler?.enabled
                      ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300'
                      : 'bg-stone-100 text-stone-600 dark:bg-white/[0.08] dark:text-stone-400'
                  }`}
                >
                  {scheduler?.enabled ? 'Active' : 'Paused'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-stone-500 dark:text-stone-400">Cron</dt>
                <dd className="rounded-lg bg-slop-canvas px-2 py-0.5 font-mono-num font-bold text-slop-ink">
                  {scheduler?.cronExpression ?? '0 19 * * 0'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-stone-500 dark:text-stone-400">Next Run</dt>
                <dd className="font-bold text-slop-ink">
                  {scheduler?.nextRunIso ? formatDateTime(scheduler.nextRunIso) : 'Paused'}
                </dd>
              </div>
            </dl>
          </div>
        </section>
      </div>

      {/* Recent Execution Logs */}
      <section className="slop-surface min-w-0 rounded-3xl p-5 sm:p-6">
        <h3 className="font-display text-base font-bold text-slop-ink">Recent Runs</h3>
        <div className="mt-3 divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {!scheduler || scheduler.recentLogs.length === 0 ? (
            <p className="py-6 text-center text-xs text-stone-400 dark:text-stone-500">No runs logged yet.</p>
          ) : (
            scheduler.recentLogs.map((log) => (
              <div
                key={log.id}
                className="flex flex-wrap items-start justify-between gap-2 py-3 text-xs sm:flex-nowrap sm:gap-4"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  {log.status === 'success' ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="break-words font-semibold text-slop-ink">{log.message}</div>
                    <div className="mt-0.5 text-[11px] uppercase text-stone-400 dark:text-stone-500">
                      {log.triggerType}
                    </div>
                  </div>
                </div>
                <span className="shrink-0 font-mono-num text-[11px] text-stone-400 dark:text-stone-500">
                  {formatDateTime(log.timestamp)}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
