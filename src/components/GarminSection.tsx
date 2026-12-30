import { useId, useState, type FormEvent } from 'react';
import {
  ExternalLink,
  Loader2,
  LogOut,
  RefreshCw,
  Trash2,
  Watch,
} from 'lucide-react';
import type {
  AppSettings,
  GarminStatus,
  WeeklyReportRecord,
} from '../../shared/types';
import { api, AuthRequiredError } from '../lib/api';
import { formatDateWithYear, formatTimeAgo } from '../lib/format';
import { ConfirmDialog } from './ConfirmDialog';

interface GarminSectionProps {
  status: GarminStatus | undefined;
  active: boolean;
  /** Compact mode for first-run onboarding (hides destructive cleanup controls). */
  compact?: boolean;
  onSettingsUpdated: (settings: AppSettings, updatedReports?: WeeklyReportRecord[]) => void;
  onNotice?: (kind: 'ok' | 'err', message: string) => void;
}

export function GarminSection({
  status,
  active,
  compact = false,
  onSettingsUpdated,
  onNotice,
}: GarminSectionProps) {
  const apiKeyId = useId();

  const [apiKey, setApiKey] = useState('');
  const [busyAction, setBusyAction] = useState<
    null | 'connect' | 'sync' | 'disconnect' | 'delete_data'
  >(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [inlineStatus, setInlineStatus] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [confirmDeleteData, setConfirmDeleteData] = useState(false);

  const connected = Boolean(status?.connected);
  const errorText = inlineError || status?.lastSyncError;

  const reportOk = (message: string) => {
    setInlineError(null);
    setInlineStatus(message);
    onNotice?.('ok', message);
  };

  const reportErr = (err: unknown) => {
    if (err instanceof AuthRequiredError) return;
    const msg = err instanceof Error ? err.message : String(err);
    setInlineStatus(null);
    setInlineError(msg);
    onNotice?.('err', msg);
  };

  /** The server drops a key Garmin no longer accepts, so a failed sync can bring the form back. */
  const refreshStatus = () => api.getSettings().then(onSettingsUpdated, () => undefined);

  const runInitialSyncAfterConnect = async (fallbackMsg: string) => {
    setBusyAction('sync');
    setInlineStatus('Connected! Syncing your Garmin runs and health metrics…');
    try {
      const syncRes = await api.garminSync();
      onSettingsUpdated(syncRes.settings, syncRes.updatedReports);
      reportOk(
        `Synced ${syncRes.synced.runsUpserted} runs and ${syncRes.synced.dailyMetricsUpserted} days of metrics from Garmin.`
      );
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      reportOk(fallbackMsg);
      setInlineError(
        `Connected, but initial sync hit an error: ${err instanceof Error ? err.message : String(err)}`
      );
      await refreshStatus();
    } finally {
      setBusyAction(null);
    }
  };

  const handleConnect = async (e: FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    setInlineError(null);
    setInlineStatus(null);
    setBusyAction('connect');
    try {
      const res = await api.garminConnect({ apiKey: apiKey.trim(), enable: true });
      setApiKey('');
      onSettingsUpdated(res.settings);
      await runInitialSyncAfterConnect('Connected to Garmin Connect.');
    } catch (err) {
      setBusyAction(null);
      reportErr(err);
    }
  };

  const handleSyncNow = async () => {
    if (busyAction) return;
    setInlineError(null);
    setBusyAction('sync');
    try {
      const res = await api.garminSync();
      onSettingsUpdated(res.settings, res.updatedReports);
      reportOk(
        `Synced ${res.synced.runsUpserted} runs and ${res.synced.dailyMetricsUpserted} days of metrics from Garmin.`
      );
    } catch (err) {
      reportErr(err);
      await refreshStatus();
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async () => {
    setConfirmDisconnect(false);
    if (busyAction) return;
    setInlineError(null);
    setBusyAction('disconnect');
    try {
      const res = await api.garminDisconnect();
      onSettingsUpdated(res.settings);
      reportOk('Disconnected from Garmin Connect. Synced Garmin data was kept.');
    } catch (err) {
      reportErr(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteData = async () => {
    setConfirmDeleteData(false);
    if (busyAction) return;
    setInlineError(null);
    setBusyAction('delete_data');
    try {
      const res = await api.deleteGarminData();
      onSettingsUpdated(res.settings);
      reportOk(
        `Deleted ${res.deleted.runs} synced Garmin runs and ${res.deleted.dailyMetrics} days of metrics from SlopMiles.`
      );
    } catch (err) {
      reportErr(err);
    } finally {
      setBusyAction(null);
    }
  };

  const stats: Array<[string, string]> = status
    ? [
        ['Workouts', String(status.workoutsCount)],
        ['Runs', String(status.runsCount)],
        ['Days of metrics', String(status.dailyMetricsCount)],
      ]
    : [];

  return (
    <div className="mt-4 space-y-3.5 rounded-xl border border-black/[0.08] bg-slop-panel/60 p-4 dark:border-white/[0.1]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Watch aria-hidden="true" className="h-4 w-4 text-sky-600 dark:text-sky-400" />
          <span className="font-display text-sm font-bold text-slop-ink">Garmin Connect</span>
          {active && connected && (
            <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300">
              Active
            </span>
          )}
          {!active && connected && (
            <span className="rounded-md bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-900 dark:bg-sky-500/20 dark:text-sky-300">
              Connected
            </span>
          )}
        </div>
        {connected && status?.accountName && (
          <span className="text-xs font-medium text-stone-600 dark:text-stone-400">
            {status.accountName}
          </span>
        )}
      </div>

      <p className="text-xs leading-relaxed text-stone-600 dark:text-stone-400">
        Sync runs, running dynamics, watch laps, strength workouts, sleep stages, HRV, Body Battery,
        VO2max and daily recovery with Garmin&apos;s official Personal API. It is read-only, so
        planned workouts can&apos;t be sent to a Garmin watch.
      </p>

      {!connected && (
        <form onSubmit={handleConnect} className="space-y-3 pt-1">
          <ol className="list-decimal space-y-1 pl-4 text-xs leading-relaxed text-stone-600 dark:text-stone-400">
            <li>
              <a
                href="https://connect.garmin.com/app/settings/personalApiToken"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-slop-accent underline underline-offset-2"
              >
                Open Personal API Key on Garmin Connect
                <ExternalLink aria-hidden="true" className="h-3 w-3" />
              </a>{' '}
              and sign in there.
            </li>
            <li>
              Choose <strong>Create Key</strong> and how long it should last, up to a year.
            </li>
            <li>Copy the key, which Garmin shows only once, and paste it here.</li>
          </ol>
          <div>
            <label htmlFor={apiKeyId} className="block text-xs font-bold text-slop-ink">
              Garmin API key
            </label>
            <input
              id={apiKeyId}
              name="garmin_api_key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              enterKeyHint="done"
              data-1p-ignore
              required
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              className="mt-1 w-full rounded-lg border border-black/[0.12] bg-slop-surface px-3 py-2 font-mono text-sm text-slop-ink dark:border-white/[0.14]"
            />
            <p className="mt-1 text-[11px] text-stone-500 dark:text-stone-400">
              The key stays on your server. You can delete it on Garmin Connect at any time.
            </p>
          </div>
          <button
            type="submit"
            disabled={busyAction !== null}
            className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
          >
            {(busyAction === 'connect' || busyAction === 'sync') && (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            )}
            {busyAction === 'sync'
              ? 'Syncing Garmin…'
              : busyAction === 'connect'
                ? 'Connecting…'
                : 'Connect Garmin'}
          </button>
        </form>
      )}

      {/* Connected / Synced Stats & Controls */}
      {(connected || status?.hasData) && (
        <>
          <div className="grid grid-cols-3 gap-2">
            {stats.map(([label, value]) => (
              <div key={label} className="rounded-lg bg-slop-panel px-3 py-2">
                <div className="text-[10px] font-bold tracking-wide text-stone-500 uppercase">
                  {label}
                </div>
                <div className="font-mono-num text-base font-bold text-slop-ink">{value}</div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-stone-400">
            {status?.lastSyncAt && <span>Last sync {formatTimeAgo(status.lastSyncAt)}</span>}
            {status?.earliestWorkoutDate && status?.latestWorkoutDate && (
              <span>
                Workouts {formatDateWithYear(status.earliestWorkoutDate)} –{' '}
                {formatDateWithYear(status.latestWorkoutDate)}
              </span>
            )}
          </div>

          {connected && (
            <div className="flex flex-wrap items-center gap-2 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleSyncNow()}
                className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.1] bg-slop-surface px-3 py-1.5 text-xs font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-50 dark:border-white/[0.12]"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${busyAction === 'sync' ? 'animate-spin' : ''}`}
                />
                {busyAction === 'sync' ? 'Syncing…' : 'Sync Now'}
              </button>

              {!compact && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => setConfirmDisconnect(true)}
                  className="slop-btn inline-flex items-center gap-1.5 rounded-xl bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-800 hover:bg-rose-100 disabled:opacity-50 dark:bg-rose-500/15 dark:text-rose-300 dark:hover:bg-rose-500/25"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Disconnect
                </button>
              )}
            </div>
          )}

          {!compact && status?.hasData && (
            <div className="flex justify-end border-t border-black/[0.06] pt-2.5 dark:border-white/[0.08]">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => setConfirmDeleteData(true)}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-stone-500 hover:text-rose-700 disabled:opacity-50 dark:text-stone-400 dark:hover:text-rose-300"
              >
                <Trash2 className="h-3 w-3" />
                Delete Synced Garmin Data
              </button>
            </div>
          )}
        </>
      )}

      {/* Status & error feedback */}
      <div role="status" aria-live="polite" className="space-y-1">
        {inlineStatus && (
          <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
            {inlineStatus}
          </p>
        )}
        {errorText && (
          <p className="text-xs font-medium text-rose-700 dark:text-rose-300">{errorText}</p>
        )}
      </div>

      {/* Confirm dialogs */}
      <ConfirmDialog
        open={confirmDisconnect}
        onClose={() => setConfirmDisconnect(false)}
        title="Disconnect Garmin Connect?"
        actions={
          <>
            <button
              type="button"
              onClick={() => setConfirmDisconnect(false)}
              className="slop-btn rounded-xl border border-black/[0.1] px-4 py-2 text-xs font-bold text-slop-ink dark:border-white/[0.12]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleDisconnect()}
              className="slop-btn rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white"
            >
              Disconnect
            </button>
          </>
        }
      >
        <p className="text-sm text-stone-600 dark:text-stone-300">
          SlopMiles forgets your API key and stops syncing. Already synced Garmin history stays on your
          server unless you delete it. To revoke the key itself, delete it on Garmin Connect.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmDeleteData}
        onClose={() => setConfirmDeleteData(false)}
        title="Delete synced Garmin data?"
        actions={
          <>
            <button
              type="button"
              onClick={() => setConfirmDeleteData(false)}
              className="slop-btn rounded-xl border border-black/[0.1] px-4 py-2 text-xs font-bold text-slop-ink dark:border-white/[0.12]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteData()}
              className="slop-btn rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white"
            >
              Delete Garmin Data
            </button>
          </>
        }
      >
        <p className="text-sm text-stone-600 dark:text-stone-300">
          This deletes all Garmin workouts, runs, and daily health metrics stored in SlopMiles
          {active && ' and stops using Garmin for your runs'}.
          Nothing is deleted from your Garmin Connect account, and any Apple Health data stays
          untouched.
        </p>
      </ConfirmDialog>
    </div>
  );
}
