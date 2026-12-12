import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Play,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import type {
  AgyModelInfo,
  AiProviderMode,
  AppSettings,
  ScheduleConfig,
  SchedulerStatus,
} from '../../shared/types';
import { api } from '../lib/api';
import { DAYS_OF_WEEK, formatDateTime, listTimeZones } from '../lib/format';
import {
  formatReasoningEffortLabel,
  getAvailableEffortLevels,
  getDefaultModelOptionLabel,
  getProviderModelSlot,
} from '../lib/models';

interface ScheduleViewProps {
  settings: AppSettings;
  scheduler: SchedulerStatus | null;
  isGenerating: boolean;
  onUpdated: (next: AppSettings) => void;
  onSaveSchedule: (schedule: ScheduleConfig) => Promise<void>;
  onRunNow: () => void;
}

const SUPPORTS_NATIVE_SWITCH =
  typeof HTMLInputElement !== 'undefined' && 'switch' in HTMLInputElement.prototype;

export function ScheduleView({
  settings,
  scheduler,
  isGenerating,
  onUpdated,
  onSaveSchedule,
  onRunNow,
}: ScheduleViewProps) {
  const enabledId = useId();
  const modelId = useId();
  const effortId = useId();
  const dayId = useId();
  const dayHintId = useId();
  const timeId = useId();
  const lookbackId = useId();
  const assessmentWindowId = useId();
  const assessmentWindowHintId = useId();
  const timezoneId = useId();

  const [form, setForm] = useState<ScheduleConfig>({
    ...settings.schedule,
    assessmentLookbackDays: settings.schedule.assessmentLookbackDays ?? 84,
  });
  const [modelsByProvider, setModelsByProvider] = useState<
    Partial<Record<AiProviderMode, AgyModelInfo[]>>
  >({});
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelSavedNotice, setModelSavedNotice] = useState(false);
  const [effortSavedNotice, setEffortSavedNotice] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [scheduleSaveStatus, setScheduleSaveStatus] = useState<
    'idle' | 'saving' | 'saved' | 'error'
  >('idle');
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasPendingEditRef = useRef(false);
  const formRef = useRef(form);
  formRef.current = form;
  const timeZones = useMemo(() => listTimeZones(form.timezone), [form.timezone]);

  useEffect(() => {
    // Don't clobber an edit that is still waiting to be saved.
    if (hasPendingEditRef.current) return;
    setForm({
      ...settings.schedule,
      assessmentLookbackDays: settings.schedule.assessmentLookbackDays ?? 84,
    });
  }, [settings.schedule]);

  useEffect(
    () => () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
    },
    []
  );

  // The schedule saves itself like the rest of Settings: each change is applied after a
  // short pause, so a burst of edits becomes one request.
  const updateSchedule = useCallback(
    (patch: Partial<ScheduleConfig>) => {
      const next = { ...formRef.current, ...patch };
      formRef.current = next;
      setForm(next);
      hasPendingEditRef.current = true;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        setScheduleSaveStatus('saving');
        setScheduleError(null);
        onSaveSchedule(formRef.current)
          .then(() => {
            setScheduleSaveStatus('saved');
            if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
            savedBadgeTimerRef.current = setTimeout(() => setScheduleSaveStatus('idle'), 2000);
          })
          .catch((err: unknown) => {
            setScheduleSaveStatus('error');
            setScheduleError(err instanceof Error ? err.message : String(err));
          })
          .finally(() => {
            if (!saveTimerRef.current) hasPendingEditRef.current = false;
          });
      }, 500);
    },
    [onSaveSchedule]
  );

  const reviewSlot = getProviderModelSlot(settings, 'review');
  const { provider, cliAvailable } = reviewSlot;

  useEffect(() => {
    setModelError(null);
    if (!cliAvailable) return;
    void api
      .listProviderModels(provider)
      .then((res) => {
        if (res.models.length > 0) {
          setModelsByProvider((prev) => ({ ...prev, [provider]: res.models }));
        }
      })
      .catch(() => undefined);
  }, [provider, cliAvailable]);

  const activeReviewModel = reviewSlot.model;
  const availableModels = modelsByProvider[provider] ?? reviewSlot.fallbackModels;
  const reviewEffort = reviewSlot.effort;
  const availableEfforts = getAvailableEffortLevels(reviewSlot, availableModels);

  const handleSelectReviewModel = async (nextModel: string) => {
    setModelError(null);
    try {
      const res = await api.updateSettings({ [reviewSlot.modelKey]: nextModel });
      onUpdated(res.settings);
      setModelSavedNotice(true);
      setTimeout(() => setModelSavedNotice(false), 2000);
    } catch (err) {
      setModelError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSelectReviewEffort = async (nextEffort: string) => {
    if (!reviewEffort) return;
    setModelError(null);
    try {
      const res = await api.updateSettings({ [reviewEffort.key]: nextEffort });
      onUpdated(res.settings);
      setEffortSavedNotice(true);
      setTimeout(() => setEffortSavedNotice(false), 2000);
    } catch (err) {
      setModelError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRefreshModels = async () => {
    setLoadingModels(true);
    setModelError(null);
    try {
      const res = await api.listProviderModels(provider);
      if (res.models.length > 0) {
        setModelsByProvider((prev) => ({ ...prev, [provider]: res.models }));
      }
      if (!res.live && res.error) {
        setModelError(`Could not fetch live ${reviewSlot.cliName} models: ${res.error}`);
      }
    } catch (err) {
      setModelError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingModels(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Weekly Auto-Review Config */}
        <section className="min-w-0 lg:col-span-7 xl:col-span-8">
          <form onSubmit={(e) => e.preventDefault()}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h2 className="font-display text-lg font-bold text-slop-ink">Weekly Auto-Review</h2>
                <span role="status" aria-live="polite" className="text-xs font-bold">
                  {scheduleSaveStatus === 'saving' && (
                    <span className="inline-flex items-center gap-1.5 text-stone-600 dark:text-stone-400">
                      <RefreshCw aria-hidden="true" className="h-3 w-3 animate-spin" />
                      Saving...
                    </span>
                  )}
                  {scheduleSaveStatus === 'saved' && (
                    <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                      <Check aria-hidden="true" className="h-3 w-3" />
                      Saved
                    </span>
                  )}
                </span>
              </div>
              <label
                htmlFor={enabledId}
                className="inline-flex shrink-0 cursor-pointer items-center gap-2.5 rounded-lg border border-black/[0.08] bg-slop-panel py-1.5 pl-3 pr-2.5 transition hover:bg-black/[0.04] dark:border-white/[0.09] dark:hover:bg-white/[0.06]"
              >
                <span className="text-xs font-bold text-slop-ink">
                  {form.enabled ? 'Enabled' : 'Paused'}
                </span>
                <input
                  id={enabledId}
                  name="scheduleEnabled"
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) => updateSchedule({ enabled: e.target.checked })}
                  {...(SUPPORTS_NATIVE_SWITCH
                    ? ({ switch: '' } as Record<string, string>)
                    : { role: 'switch' })}
                  className={
                    SUPPORTS_NATIVE_SWITCH
                      ? 'cursor-pointer'
                      : 'slop-switch-fallback'
                  }
                />
              </label>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
              {/* Weekly Review Model */}
              <div className={reviewEffort ? 'min-w-0' : 'min-w-0 sm:col-span-2'}>
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor={modelId}
                    className="text-xs font-bold text-stone-700 dark:text-stone-300"
                  >
                    Weekly Review Model
                    {modelSavedNotice && (
                      <span
                        role="status"
                        aria-live="polite"
                        className="ml-2 inline-flex items-center gap-0.5 text-[0.6875rem] font-bold text-emerald-700 dark:text-emerald-400"
                      >
                        <Check aria-hidden="true" className="h-3 w-3" />
                        Saved
                      </span>
                    )}
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleRefreshModels()}
                    disabled={loadingModels}
                    className="inline-flex items-center gap-1 text-[0.6875rem] font-bold text-slop-accent hover:underline disabled:opacity-50"
                  >
                    <RefreshCw
                      aria-hidden="true"
                      className={`h-3 w-3 ${loadingModels ? 'animate-spin' : ''}`}
                    />
                    Refresh
                  </button>
                </div>
                <select
                  id={modelId}
                  name={reviewSlot.modelKey}
                  value={activeReviewModel}
                  onChange={(e) => void handleSelectReviewModel(e.target.value)}
                  className="slop-input mt-1.5 w-full rounded-xl py-2 pl-3.5 pr-9 text-base font-medium text-slop-ink sm:text-sm"
                >
                  {reviewSlot.allowsDefaultModel && (
                    <option value="">
                      {getDefaultModelOptionLabel(reviewSlot, availableModels)}
                    </option>
                  )}
                  {!availableModels.some((m) => m.id === activeReviewModel) && activeReviewModel && (
                    <option value={activeReviewModel}>{activeReviewModel}</option>
                  )}
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id.includes(m.label) ? m.id : `${m.label} (${m.id})`}
                    </option>
                  ))}
                </select>
                {modelError && (
                  <p
                    role="alert"
                    className="mt-1 text-[0.6875rem] font-semibold text-rose-700 dark:text-rose-400"
                  >
                    {modelError}
                  </p>
                )}
              </div>

              {reviewEffort && (
                <div className="min-w-0">
                  <label
                    htmlFor={effortId}
                    className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                  >
                    {reviewEffort.label}
                    {effortSavedNotice && (
                      <span
                        role="status"
                        aria-live="polite"
                        className="ml-2 inline-flex items-center gap-0.5 text-[0.6875rem] font-bold text-emerald-700 dark:text-emerald-400"
                      >
                        <Check aria-hidden="true" className="h-3 w-3" />
                        Saved
                      </span>
                    )}
                  </label>
                  <select
                    id={effortId}
                    name={reviewEffort.key}
                    value={reviewEffort.value}
                    onChange={(e) => void handleSelectReviewEffort(e.target.value)}
                    className="slop-input mt-1.5 w-full rounded-xl py-2 pl-3.5 pr-9 text-base font-medium text-slop-ink sm:text-sm"
                  >
                    <option value="">Default (CLI)</option>
                    {availableEfforts.map((effort) => (
                      <option key={effort} value={effort}>
                        {formatReasoningEffortLabel(effort)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="min-w-0">
                <label
                  htmlFor={dayId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  Review Day
                </label>
                <select
                  id={dayId}
                  name="dayOfWeek"
                  aria-describedby={dayHintId}
                  value={form.dayOfWeek}
                  onChange={(e) => updateSchedule({ dayOfWeek: Number(e.target.value) })}
                  className="slop-input mt-1.5 w-full rounded-xl py-2 pl-3.5 pr-9 text-base font-medium text-slop-ink sm:text-sm"
                >
                  {DAYS_OF_WEEK.map((day, idx) => (
                    <option key={day} value={idx}>
                      Every {day}
                    </option>
                  ))}
                </select>
                <p id={dayHintId} className="mt-1 text-[0.6875rem] text-stone-500 dark:text-stone-400">
                  Plans run <strong>{DAYS_OF_WEEK[(form.dayOfWeek + 1) % 7]}</strong> →{' '}
                  <strong>{DAYS_OF_WEEK[form.dayOfWeek]}</strong>
                </p>
              </div>

              <div className="min-w-0">
                <label
                  htmlFor={timeId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  Review Time
                </label>
                <input
                  id={timeId}
                  name="reviewTime"
                  type="time"
                  required
                  value={`${String(form.hour).padStart(2, '0')}:${String(form.minute).padStart(2, '0')}`}
                  onChange={(e) => {
                    const match = /^(\d{2}):(\d{2})/.exec(e.target.value);
                    // Ignore the transient empty value some browsers emit mid-edit.
                    if (!match) return;
                    updateSchedule({ hour: Number(match[1]), minute: Number(match[2]) });
                  }}
                  className="slop-input mt-1.5 w-full rounded-xl px-3 py-2 font-mono-num text-base font-semibold sm:text-sm"
                />
              </div>

              <div className="min-w-0">
                <label
                  htmlFor={lookbackId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  Weekly Lookback
                </label>
                <select
                  id={lookbackId}
                  name="lookbackDays"
                  value={form.lookbackDays}
                  onChange={(e) => updateSchedule({ lookbackDays: Number(e.target.value) })}
                  className="slop-input mt-1.5 w-full rounded-xl py-2 pl-3.5 pr-9 text-base font-medium text-slop-ink sm:text-sm"
                >
                  <option value={7}>Last 7 days</option>
                  <option value={10}>Last 10 days</option>
                  <option value={14}>Last 14 days</option>
                </select>
              </div>

              <div className="min-w-0">
                <label
                  htmlFor={assessmentWindowId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  Default Cycle Window
                </label>
                <select
                  id={assessmentWindowId}
                  name="assessmentLookbackDays"
                  aria-describedby={assessmentWindowHintId}
                  value={form.assessmentLookbackDays}
                  onChange={(e) =>
                    updateSchedule({ assessmentLookbackDays: Number(e.target.value) })
                  }
                  className="slop-input mt-1.5 w-full rounded-xl py-2 pl-3.5 pr-9 text-base font-medium text-slop-ink sm:text-sm"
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
                <p
                  id={assessmentWindowHintId}
                  className="mt-1 text-[0.6875rem] text-stone-500 dark:text-stone-400"
                >
                  Default lookback for initial assessment and macrocycle length
                </p>
              </div>

              <div className="min-w-0 sm:col-span-2">
                <label
                  htmlFor={timezoneId}
                  className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                >
                  Time Zone
                </label>
                <select
                  id={timezoneId}
                  name="timezone"
                  value={form.timezone}
                  onChange={(e) => updateSchedule({ timezone: e.target.value })}
                  className="slop-input mt-1.5 w-full rounded-xl py-2 pl-3.5 pr-9 text-base font-medium text-slop-ink sm:text-sm"
                >
                  {timeZones.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.07] pt-4 dark:border-white/[0.08]">
              <p className="text-[0.6875rem] text-stone-500 dark:text-stone-400">
                Changes save automatically.
              </p>

              <button
                type="button"
                onClick={onRunNow}
                disabled={isGenerating}
                className="slop-btn inline-flex min-h-10 items-center gap-2 rounded-xl border border-black/[0.09] bg-slop-ground px-4 py-2 text-xs font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12]"
              >
                {isGenerating ? (
                  <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin text-slop-accent" />
                ) : (
                  <Play aria-hidden="true" className="h-3.5 w-3.5 text-slop-accent" />
                )}
                {isGenerating ? 'Generating...' : 'Run Now'}
              </button>
            </div>
            {scheduleError && (
              <p role="alert" className="mt-3 text-xs text-rose-700 dark:text-rose-300">
                {scheduleError}
              </p>
            )}
          </form>
        </section>

        {/* Status */}
        <section className="min-w-0 border-t border-black/[0.08] pt-6 dark:border-white/[0.08] lg:col-span-5 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0 xl:col-span-4">
          <h3 className="font-display text-base font-bold text-slop-ink">Status</h3>
          <dl className="mt-3 divide-y divide-black/[0.06] text-xs dark:divide-white/[0.08]">
            <div className="flex items-center justify-between gap-2 py-2.5 first:pt-0">
              <dt className="text-stone-500 dark:text-stone-400">State</dt>
              <dd
                className={`rounded-md px-2 py-0.5 font-bold ${
                  scheduler?.enabled
                    ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300'
                    : 'bg-slop-panel text-stone-700 dark:text-stone-300'
                }`}
              >
                {scheduler?.enabled ? 'Active' : 'Paused'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 py-2.5">
              <dt className="text-stone-500 dark:text-stone-400">Cron</dt>
              <dd className="rounded bg-slop-panel px-2 py-0.5 font-mono-num font-bold text-slop-ink">
                {scheduler?.cronExpression ?? '0 19 * * 0'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 py-2.5">
              <dt className="text-stone-500 dark:text-stone-400">Next Run</dt>
              <dd className="font-bold text-slop-ink">
                {scheduler?.nextRunIso
                  ? formatDateTime(scheduler.nextRunIso, {
                      timeZone: form.timezone,
                      showZone: true,
                    })
                  : 'Paused'}
              </dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Recent Execution Logs */}
      <section className="min-w-0 border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
        <h3 className="font-display text-base font-bold text-slop-ink">Recent Runs</h3>
        <div className="mt-3 divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {!scheduler || scheduler.recentLogs.length === 0 ? (
            <p className="py-5 text-xs text-stone-500 dark:text-stone-400">
              No runs logged yet.
            </p>
          ) : (
            scheduler.recentLogs.map((log) => (
              <div
                key={log.id}
                className="flex flex-wrap items-start justify-between gap-2 py-3 text-xs sm:flex-nowrap sm:gap-4"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  {log.status === 'success' ? (
                    <CheckCircle2
                      aria-hidden="true"
                      className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                    />
                  ) : (
                    <XCircle
                      aria-hidden="true"
                      className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="break-words font-semibold text-slop-ink">{log.message}</div>
                    <div className="mt-0.5 text-[0.6875rem] uppercase text-stone-500 dark:text-stone-400">
                      {log.triggerType}
                    </div>
                  </div>
                </div>
                <span className="shrink-0 font-mono-num text-[0.6875rem] text-stone-500 dark:text-stone-400">
                  {formatDateTime(log.timestamp, { timeZone: form.timezone })}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
