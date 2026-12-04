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
    <div className="space-y-4 sm:space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-12">
        {/* Weekly Cron Configuration */}
        <section className="slop-card min-w-0 rounded-2xl bg-white p-4 sm:rounded-3xl sm:p-6 lg:col-span-7 xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="text-xl font-bold text-[#1E1B18]">Weekly Auto-Review</h2>
              <p className="mt-0.5 text-xs font-medium text-stone-500">
                Runs automatically via built-in{' '}
                <code className="rounded bg-slop-highlight-soft px-1 font-bold text-[#1E1B18]">node-cron</code>{' '}
                while the server is running.
              </p>
            </div>
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-full border-[1.5px] border-[#1E1B18] bg-slop-canvas px-3 py-1">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                className="h-4 w-4 accent-slop-accent"
              />
              <span className="text-xs font-bold text-[#1E1B18]">
                {form.enabled ? 'Enabled' : 'Paused'}
              </span>
            </label>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label className="block text-xs font-bold text-stone-700">Review Day</label>
              <select
                value={form.dayOfWeek}
                onChange={(e) => setForm({ ...form, dayOfWeek: Number(e.target.value) })}
                className="mt-1.5 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 text-sm font-medium text-[#1E1B18] focus:bg-white focus:outline-none"
              >
                {DAYS_OF_WEEK.map((day, idx) => (
                  <option key={day} value={idx}>
                    Every {day}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] font-medium text-stone-500">
                Plans run <strong>{DAYS_OF_WEEK[(form.dayOfWeek + 1) % 7]}</strong> →{' '}
                <strong>{DAYS_OF_WEEK[form.dayOfWeek]}</strong>.
              </p>
            </div>

            <div className="grid min-w-0 grid-cols-2 gap-3">
              <div className="min-w-0">
                <label className="block text-xs font-bold text-stone-700">Hour (24h)</label>
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={form.hour}
                  onChange={(e) => setForm({ ...form, hour: Number(e.target.value) })}
                  className="mt-1.5 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 font-mono-num text-sm font-semibold focus:bg-white focus:outline-none"
                />
              </div>
              <div className="min-w-0">
                <label className="block text-xs font-bold text-stone-700">Minute</label>
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={form.minute}
                  onChange={(e) => setForm({ ...form, minute: Number(e.target.value) })}
                  className="mt-1.5 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 font-mono-num text-sm font-semibold focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-bold text-stone-700">Weekly Lookback Window</label>
              <select
                value={form.lookbackDays}
                onChange={(e) => setForm({ ...form, lookbackDays: Number(e.target.value) })}
                className="mt-1.5 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 text-sm font-medium focus:bg-white focus:outline-none"
              >
                <option value={7}>Last 7 days (standard weekly review)</option>
                <option value={10}>Last 10 days</option>
                <option value={14}>Last 14 days (2-week context)</option>
              </select>
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-bold text-stone-700">
                Initial Review Lookback
              </label>
              <select
                value={form.initialLookbackDays}
                onChange={(e) => setForm({ ...form, initialLookbackDays: Number(e.target.value) })}
                className="mt-1.5 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 text-sm font-medium focus:bg-white focus:outline-none"
              >
                <option value={7}>Last 7 days (1 week)</option>
                <option value={14}>Last 14 days (2 weeks)</option>
                <option value={21}>Last 21 days (3 weeks — default)</option>
                <option value={28}>Last 28 days (4 weeks)</option>
                <option value={35}>Last 35 days (5 weeks)</option>
                <option value={42}>Last 42 days (6 weeks)</option>
                <option value={56}>Last 56 days (8 weeks)</option>
                <option value={84}>Last 84 days (12 weeks)</option>
                {![7, 14, 21, 28, 35, 42, 56, 84].includes(form.initialLookbackDays) && (
                  <option value={form.initialLookbackDays}>
                    Last {form.initialLookbackDays} days (custom)
                  </option>
                )}
              </select>
              <p className="mt-1 text-[11px] font-medium text-stone-500">
                Used automatically when there are no prior reviews yet.
              </p>
            </div>

            <div className="min-w-0 sm:col-span-2">
              <label className="block text-xs font-bold text-stone-700">Timezone (IANA)</label>
              <input
                type="text"
                value={form.timezone}
                onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                placeholder="America/Chicago"
                className="mt-1.5 w-full min-w-0 max-w-full rounded-xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 text-sm font-medium focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t-2 border-dashed border-stone-200 pt-4">
            <button
              onClick={handleSave}
              disabled={saving}
              className="slop-btn bg-slop-accent inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-white disabled:opacity-60"
            >
              {savedNotice ? <Check className="h-4 w-4" /> : <CalendarClock className="h-4 w-4" />}
              {saving ? 'Saving...' : savedNotice ? 'Schedule Saved' : 'Save Schedule'}
            </button>

            <button
              onClick={onRunNow}
              disabled={isGenerating}
              className="slop-btn bg-slop-highlight inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-[#1E1B18] disabled:opacity-60"
            >
              {isGenerating ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              {isGenerating ? 'Generating...' : 'Run Now'}
            </button>
          </div>
        </section>

        {/* Live Scheduler Status + External Webhook */}
        <section className="min-w-0 space-y-4 lg:col-span-5 xl:col-span-4">
          <div className="slop-card min-w-0 rounded-2xl bg-[#D5FCE6] p-4 sm:rounded-3xl sm:p-6">
            <h3 className="font-display text-lg font-bold text-[#1E1B18]">Scheduler Status</h3>
            <dl className="mt-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <dt className="font-semibold text-stone-700">State</dt>
                <dd
                  className={`rounded-full border-[1.5px] border-[#1E1B18] px-2.5 py-0.5 font-bold ${
                    scheduler?.enabled ? 'bg-slop-highlight text-[#1E1B18]' : 'bg-white text-stone-600'
                  }`}
                >
                  {scheduler?.enabled ? 'Active' : 'Paused'}
                </dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <dt className="font-semibold text-stone-700">Cron Expression</dt>
                <dd className="rounded-lg border-[1.5px] border-[#1E1B18] bg-white px-2 py-0.5 font-mono-num font-bold text-[#1E1B18]">
                  {scheduler?.cronExpression ?? '0 19 * * 0'}
                </dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <dt className="font-semibold text-stone-700">Next Run</dt>
                <dd className="font-bold text-[#1E1B18]">
                  {scheduler?.nextRunIso ? formatDateTime(scheduler.nextRunIso) : 'Paused'}
                </dd>
              </div>
            </dl>
          </div>

          <div className="slop-card min-w-0 overflow-hidden rounded-2xl bg-[#1E1B18] p-4 text-slop-canvas sm:rounded-3xl sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-slop-highlight">
                <Terminal className="h-4 w-4 shrink-0" />
                External Cron Webhook
              </div>
              <button
                onClick={copyCurl}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slop-highlight/40 bg-white/10 px-2 py-1 text-[11px] font-bold text-slop-highlight hover:bg-white/20"
              >
                {copiedCurl ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copiedCurl ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="mt-2 text-xs text-stone-300">
              Trigger from macOS <code className="text-slop-canvas">launchd</code> or any external cron:
            </p>
            <pre className="mt-2.5 max-w-full overflow-x-auto rounded-xl border border-stone-700 bg-black/50 p-3 font-mono-num text-[11px] text-[#7CF2B8]">
              {curlSnippet}
            </pre>
          </div>
        </section>
      </div>

      {/* Execution Logs */}
      <section className="slop-card min-w-0 rounded-2xl bg-white p-4 sm:rounded-3xl sm:p-6">
        <h3 className="text-lg font-bold text-[#1E1B18]">Recent Runs</h3>
        <div className="mt-4 divide-y-2 divide-dashed divide-stone-200">
          {!scheduler || scheduler.recentLogs.length === 0 ? (
            <p className="py-6 text-center text-xs font-medium text-stone-400">
              No runs logged yet.
            </p>
          ) : (
            scheduler.recentLogs.map((log) => (
              <div key={log.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-xs sm:flex-nowrap sm:gap-4">
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  {log.status === 'success' ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                  ) : (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="break-words font-semibold text-[#1E1B18]">{log.message}</div>
                    <div className="mt-0.5 text-[11px] font-medium text-stone-500">
                      Trigger: <span className="uppercase">{log.triggerType}</span>
                    </div>
                  </div>
                </div>
                <span className="shrink-0 font-mono-num text-[11px] font-semibold text-stone-500">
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
