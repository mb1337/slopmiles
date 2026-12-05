import { useEffect, useState } from 'react';
import {
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  Play,
  RefreshCw,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { AppSettings, ScheduleConfig, SchedulerStatus } from '../../shared/types';
import { DAYS_OF_WEEK, formatDateTime } from '../lib/format';

interface ScheduleViewProps {
  settings: AppSettings;
  scheduler: SchedulerStatus | null;
  isGenerating: boolean;
  onSaveSchedule: (schedule: ScheduleConfig) => Promise<void>;
  onRunNow: () => void;
}

export function ScheduleView({
  settings,
  scheduler,
  isGenerating,
  onSaveSchedule,
  onRunNow,
}: ScheduleViewProps) {
  const [form, setForm] = useState<ScheduleConfig>({
    ...settings.schedule,
    initialLookbackDays: settings.schedule.initialLookbackDays ?? 21,
  });
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);

  useEffect(() => {
    setForm({
      ...settings.schedule,
      initialLookbackDays: settings.schedule.initialLookbackDays ?? 21,
    });
  }, [settings.schedule]);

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

  const curlSnippet = `curl -X POST http://localhost:3001/api/cron/weekly-review \\\n  -H "Authorization: Bearer $CRON_SECRET"`;

  const copyCurl = async () => {
    await navigator.clipboard.writeText(curlSnippet);
    setCopiedCurl(true);
    setTimeout(() => setCopiedCurl(false), 2000);
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Weekly Auto-Review Config */}
        <section className="slop-surface min-w-0 rounded-3xl p-5 sm:p-6 lg:col-span-7 xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-lg font-bold text-[#1F1D1A]">Weekly Auto-Review</h2>
            <button
              type="button"
              role="switch"
              aria-checked={form.enabled}
              onClick={() => setForm({ ...form, enabled: !form.enabled })}
              className="inline-flex shrink-0 items-center gap-2.5 rounded-full bg-slop-canvas py-1.5 pl-3 pr-2 transition hover:bg-black/[0.05]"
            >
              <span className="text-xs font-bold text-[#1F1D1A]">
                {form.enabled ? 'Enabled' : 'Paused'}
              </span>
              <span
                className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                  form.enabled ? 'bg-slop-accent' : 'bg-stone-300'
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
            <div className="min-w-0">
              <label className="block text-xs font-bold text-stone-600">Review Day</label>
              <select
                value={form.dayOfWeek}
                onChange={(e) => setForm({ ...form, dayOfWeek: Number(e.target.value) })}
                className="slop-input appearance-none mt-1.5 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-[#1F1D1A]"
              >
                {DAYS_OF_WEEK.map((day, idx) => (
                  <option key={day} value={idx}>
                    Every {day}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-stone-500">
                Plans run <strong>{DAYS_OF_WEEK[(form.dayOfWeek + 1) % 7]}</strong> →{' '}
                <strong>{DAYS_OF_WEEK[form.dayOfWeek]}</strong>
              </p>
            </div>

            <div className="grid min-w-0 grid-cols-2 gap-3">
              <div className="min-w-0">
                <label className="block text-xs font-bold text-stone-600">Hour (24h)</label>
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
                <label className="block text-xs font-bold text-stone-600">Minute</label>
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
              <label className="block text-xs font-bold text-stone-600">Weekly Lookback</label>
              <select
                value={form.lookbackDays}
                onChange={(e) => setForm({ ...form, lookbackDays: Number(e.target.value) })}
                className="slop-input appearance-none mt-1.5 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-[#1F1D1A]"
              >
                <option value={7}>Last 7 days</option>
                <option value={10}>Last 10 days</option>
                <option value={14}>Last 14 days</option>
              </select>
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-bold text-stone-600">Initial Lookback</label>
              <select
                value={form.initialLookbackDays}
                onChange={(e) => setForm({ ...form, initialLookbackDays: Number(e.target.value) })}
                className="slop-input appearance-none mt-1.5 w-full rounded-2xl py-2 pl-3.5 pr-9 text-sm font-medium text-[#1F1D1A]"
              >
                <option value={7}>Last 7 days (1w)</option>
                <option value={14}>Last 14 days (2w)</option>
                <option value={21}>Last 21 days (3w)</option>
                <option value={28}>Last 28 days (4w)</option>
                <option value={35}>Last 35 days (5w)</option>
                <option value={42}>Last 42 days (6w)</option>
                <option value={56}>Last 56 days (8w)</option>
                <option value={84}>Last 84 days (12w)</option>
                {![7, 14, 21, 28, 35, 42, 56, 84].includes(form.initialLookbackDays) && (
                  <option value={form.initialLookbackDays}>
                    Last {form.initialLookbackDays} days
                  </option>
                )}
              </select>
            </div>

            <div className="min-w-0 sm:col-span-2">
              <label className="block text-xs font-bold text-stone-600">Timezone (IANA)</label>
              <input
                type="text"
                value={form.timezone}
                onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                placeholder="America/Chicago"
                className="slop-input mt-1.5 w-full rounded-2xl px-3 py-2 text-sm font-medium"
              />
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.06] pt-4">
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
              className="slop-btn inline-flex items-center gap-2 rounded-2xl bg-slop-canvas px-4 py-2.5 text-xs font-bold text-[#1F1D1A] hover:bg-black/[0.06] disabled:opacity-60"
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

        {/* Status + Webhook */}
        <section className="min-w-0 space-y-4 lg:col-span-5 xl:col-span-4">
          <div className="slop-surface min-w-0 rounded-3xl p-5">
            <h3 className="font-display text-base font-bold text-[#1F1D1A]">Status</h3>
            <dl className="mt-3.5 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-stone-500">State</dt>
                <dd
                  className={`rounded-full px-2.5 py-0.5 font-bold ${
                    scheduler?.enabled
                      ? 'bg-emerald-100 text-emerald-900'
                      : 'bg-stone-100 text-stone-600'
                  }`}
                >
                  {scheduler?.enabled ? 'Active' : 'Paused'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-stone-500">Cron</dt>
                <dd className="rounded-lg bg-slop-canvas px-2 py-0.5 font-mono-num font-bold text-[#1F1D1A]">
                  {scheduler?.cronExpression ?? '0 19 * * 0'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-stone-500">Next Run</dt>
                <dd className="font-bold text-[#1F1D1A]">
                  {scheduler?.nextRunIso ? formatDateTime(scheduler.nextRunIso) : 'Paused'}
                </dd>
              </div>
            </dl>
          </div>

          <div className="min-w-0 overflow-hidden rounded-3xl border border-black/10 bg-[#1F1D1A] p-5 text-stone-100 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-amber-300">
                <Terminal className="h-4 w-4 shrink-0" />
                Webhook
              </div>
              <button
                type="button"
                onClick={copyCurl}
                className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-white/12 px-2.5 py-1 text-[11px] font-bold text-white transition hover:bg-white/20"
              >
                {copiedCurl ? <Check className="h-3 w-3 text-emerald-300" /> : <Copy className="h-3 w-3" />}
                {copiedCurl ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="mt-3 max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-2xl bg-black/45 p-3.5 font-mono-num text-[11px] leading-relaxed text-emerald-300">
              {curlSnippet}
            </pre>
          </div>
        </section>
      </div>

      {/* Recent Execution Logs */}
      <section className="slop-surface min-w-0 rounded-3xl p-5 sm:p-6">
        <h3 className="font-display text-base font-bold text-[#1F1D1A]">Recent Runs</h3>
        <div className="mt-3 divide-y divide-black/[0.06]">
          {!scheduler || scheduler.recentLogs.length === 0 ? (
            <p className="py-6 text-center text-xs text-stone-400">No runs logged yet.</p>
          ) : (
            scheduler.recentLogs.map((log) => (
              <div
                key={log.id}
                className="flex flex-wrap items-start justify-between gap-2 py-3 text-xs sm:flex-nowrap sm:gap-4"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  {log.status === 'success' ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                  ) : (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="break-words font-semibold text-[#1F1D1A]">{log.message}</div>
                    <div className="mt-0.5 text-[11px] uppercase text-stone-400">
                      {log.triggerType}
                    </div>
                  </div>
                </div>
                <span className="shrink-0 font-mono-num text-[11px] text-stone-400">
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
