import { useId, useState, type FormEvent } from 'react';
import {
  CalendarCheck2,
  Eye,
  EyeOff,
  Loader2,
  LogOut,
  RefreshCw,
  Trash2,
  Watch,
} from 'lucide-react';
import type {
  AppSettings,
  GarminDomain,
  GarminStatus,
  WeeklyReportRecord,
} from '../../shared/types';
import { api, AuthRequiredError } from '../lib/api';
import { formatDateWithYear, formatTimeAgo } from '../lib/format';
import { ConfirmDialog } from './ConfirmDialog';
import { ToggleSwitch } from './ToggleSwitch';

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
  const emailId = useId();
  const passwordId = useId();
  const mfaId = useId();
  const mfaHintId = useId();
  const ticketId = useId();
  const domainId = useId();
  const autoPushId = useId();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [domain, setDomain] = useState<GarminDomain>(status?.domain ?? 'garmin.com');
  const [serviceTicket, setServiceTicket] = useState('');
  const [useTicketMode, setUseTicketMode] = useState(false);

  const [mfaSessionId, setMfaSessionId] = useState<string | null>(null);
  const [mfaMessage, setMfaMessage] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');

  const [busyAction, setBusyAction] = useState<
    null | 'login' | 'mfa' | 'sync' | 'push' | 'clear_workouts' | 'disconnect' | 'delete_data' | 'toggle_push'
  >(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [inlineStatus, setInlineStatus] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [confirmDeleteData, setConfirmDeleteData] = useState(false);
  const [confirmClearWorkouts, setConfirmClearWorkouts] = useState(false);

  const connected = Boolean(status?.connected);
  // Entering a code answers an expired session, so its error is out of date by then.
  const errorText =
    inlineError ||
    (mfaSessionId ? null : status?.lastSyncError || status?.lastWorkoutPushError);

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
    } finally {
      setBusyAction(null);
    }
  };

  const handleLoginSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    setInlineError(null);
    setInlineStatus(null);
    setBusyAction('login');
    try {
      const res = await api.garminLogin(
        useTicketMode
          ? { serviceTicket: serviceTicket.trim(), domain, enable: true }
          : { email: email.trim(), password, domain, enable: true }
      );
      if (res.status === 'mfa_required') {
        setMfaSessionId(res.mfaSessionId);
        setMfaMessage(res.message);
        setMfaCode('');
        setPassword('');
        setBusyAction(null);
        return;
      }
      setPassword('');
      setServiceTicket('');
      onSettingsUpdated(res.settings);
      await runInitialSyncAfterConnect('Connected to Garmin Connect.');
    } catch (err) {
      setBusyAction(null);
      reportErr(err);
    }
  };

  const handleMfaSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyAction || !mfaSessionId) return;
    setInlineError(null);
    setInlineStatus(null);
    setBusyAction('mfa');
    try {
      const res = await api.garminVerifyMfa({
        mfaSessionId,
        code: mfaCode.trim(),
        enable: true,
      });
      setMfaSessionId(null);
      setMfaMessage(null);
      setMfaCode('');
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
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleAutoPush = async (checked: boolean) => {
    if (busyAction) return;
    setInlineError(null);
    setBusyAction('toggle_push');
    try {
      const res = await api.updateGarminSettings({ autoPushWorkouts: checked });
      onSettingsUpdated(res.settings);
      reportOk(
        checked
          ? 'Planned workouts will automatically sync to your Garmin Connect calendar.'
          : 'Automatic pushing is off. Workouts already on your Garmin calendar stay there.'
      );
    } catch (err) {
      reportErr(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePushWorkouts = async () => {
    if (busyAction) return;
    setInlineError(null);
    setBusyAction('push');
    try {
      const res = await api.pushGarminWorkouts();
      onSettingsUpdated(res.settings);
      const { pushed, updated, removed, skipped, errors } = res.result;
      if (errors.length > 0) {
        setInlineError(errors[0]);
      } else {
        const totalChanged = pushed + updated + removed;
        reportOk(
          totalChanged > 0
            ? `Garmin calendar updated (${pushed} added, ${updated} updated, ${removed} removed).`
            : skipped > 0
              ? `All ${skipped} upcoming workouts are already up to date on Garmin.`
              : 'No upcoming workouts to push.'
        );
      }
    } catch (err) {
      reportErr(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearWorkouts = async () => {
    setConfirmClearWorkouts(false);
    if (busyAction) return;
    setInlineError(null);
    setBusyAction('clear_workouts');
    try {
      const res = await api.clearGarminWorkouts();
      onSettingsUpdated(res.settings);
      if (res.errors.length > 0) {
        setInlineError(`Some workouts are still on Garmin. ${res.errors[0]}`);
        return;
      }
      reportOk(
        res.removed > 0
          ? `Removed ${res.removed} SlopMiles ${res.removed === 1 ? 'workout' : 'workouts'} from Garmin Connect.`
          : 'No SlopMiles workouts were scheduled on Garmin Connect.'
      );
    } catch (err) {
      reportErr(err);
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
      setMfaSessionId(null);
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
        ['On Garmin calendar', String(status.pushedWorkoutsCount)],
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
        VO2max and daily recovery straight from Garmin Connect—and push planned runs and strength
        routines directly to your Garmin calendar so they appear on your watch. Your password is
        never stored; SlopMiles keeps only OAuth session tokens on your server.
      </p>

      {/* Sign-in / MFA Form */}
      {!connected && (
        <>
          {mfaSessionId ? (
            <form onSubmit={handleMfaSubmit} className="space-y-3 pt-1">
              <div>
                <label
                  htmlFor={mfaId}
                  className="block text-xs font-bold text-slop-ink"
                >
                  Garmin verification code
                </label>
                <p id={mfaHintId} className="mt-0.5 text-xs text-stone-600 dark:text-stone-400">
                  {mfaMessage || 'Enter the 6-digit verification code sent by Garmin.'}
                </p>
                <input
                  id={mfaId}
                  name="garmin_mfa_code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  enterKeyHint="done"
                  spellCheck={false}
                  autoCapitalize="none"
                  aria-describedby={mfaHintId}
                  required
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="123456"
                  className="mt-1.5 w-full max-w-xs rounded-lg border border-black/[0.12] bg-slop-surface px-3 py-2 font-mono text-base tracking-[0.2em] text-slop-ink dark:border-white/[0.14]"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
                >
                  {busyAction === 'mfa' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Verify code
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => {
                    setMfaSessionId(null);
                    setMfaMessage(null);
                    setMfaCode('');
                  }}
                  className="slop-btn rounded-xl border border-black/[0.1] px-3 py-2 text-xs font-bold text-stone-700 hover:bg-slop-panel dark:border-white/[0.12] dark:text-stone-200"
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleLoginSubmit} className="space-y-3 pt-1">
              {!useTicketMode ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor={emailId} className="block text-xs font-bold text-slop-ink">
                      Garmin email
                    </label>
                    <input
                      id={emailId}
                      name="email"
                      type="email"
                      autoComplete="username"
                      spellCheck={false}
                      enterKeyHint="next"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="runner@example.com"
                      className="mt-1 w-full rounded-lg border border-black/[0.12] bg-slop-surface px-3 py-2 text-sm text-slop-ink dark:border-white/[0.14]"
                    />
                  </div>
                  <div>
                    <label htmlFor={passwordId} className="block text-xs font-bold text-slop-ink">
                      Password
                    </label>
                    <div className="relative mt-1">
                      <input
                        id={passwordId}
                        name="password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        enterKeyHint="done"
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="w-full rounded-lg border border-black/[0.12] bg-slop-surface py-2 pr-10 pl-3 text-sm text-slop-ink dark:border-white/[0.14]"
                      />
                      <button
                        type="button"
                        aria-pressed={showPassword}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute inset-y-0 right-0 flex items-center px-2.5 text-stone-500 hover:text-slop-ink"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div>
                  <label htmlFor={ticketId} className="block text-xs font-bold text-slop-ink">
                    Garmin service ticket
                  </label>
                  <p className="mt-0.5 text-xs text-stone-600 dark:text-stone-400">
                    If Garmin blocks direct server sign-in, paste a short-lived{' '}
                    <code className="rounded bg-slop-surface px-1 py-0.5 font-mono text-[11px]">
                      ST-…
                    </code>{' '}
                    service ticket from your browser&apos;s Garmin SSO sign-in redirect.
                  </p>
                  <input
                    id={ticketId}
                    name="garmin_ticket"
                    type="text"
                    spellCheck={false}
                    autoCapitalize="none"
                    autoCorrect="off"
                    enterKeyHint="done"
                    required
                    value={serviceTicket}
                    onChange={(e) => setServiceTicket(e.target.value)}
                    placeholder="ST-123456-..."
                    className="mt-1.5 w-full rounded-lg border border-black/[0.12] bg-slop-surface px-3 py-2 font-mono text-sm text-slop-ink dark:border-white/[0.14]"
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
                >
                  {(busyAction === 'login' || busyAction === 'sync') && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  {busyAction === 'sync'
                    ? 'Syncing Garmin…'
                    : busyAction === 'login'
                      ? 'Signing in…'
                      : 'Sign In to Garmin'}
                </button>

                <details className="text-xs text-stone-600 dark:text-stone-400">
                  <summary className="cursor-pointer font-semibold hover:text-slop-ink">
                    Advanced options
                  </summary>
                  <div className="mt-2 flex flex-wrap items-center gap-3 rounded-lg border border-black/[0.08] bg-slop-surface/70 p-2.5 dark:border-white/[0.1]">
                    <label htmlFor={domainId} className="flex items-center gap-1.5">
                      <span>Region:</span>
                      <select
                        id={domainId}
                        value={domain}
                        onChange={(e) => setDomain(e.target.value as GarminDomain)}
                        className="rounded border border-black/[0.12] bg-slop-surface px-2 py-1 text-xs text-slop-ink dark:border-white/[0.14]"
                      >
                        <option value="garmin.com">Global (garmin.com)</option>
                        <option value="garmin.cn">China (garmin.cn)</option>
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => setUseTicketMode((v) => !v)}
                      className="font-semibold text-slop-accent underline underline-offset-2"
                    >
                      {useTicketMode ? 'Use email & password' : 'Sign in with a Garmin ticket'}
                    </button>
                  </div>
                </details>
              </div>
            </form>
          )}
        </>
      )}

      {/* Connected / Synced Stats & Controls */}
      {(connected || status?.hasData) && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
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
            {status?.lastWorkoutPushAt && (
              <span>Calendar pushed {formatTimeAgo(status.lastWorkoutPushAt)}</span>
            )}
          </div>

          {connected && (
            <div className="space-y-3 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor={autoPushId} className="min-w-0 flex-1 cursor-pointer">
                  <span className="block text-xs font-bold text-slop-ink">
                    Push planned workouts to Garmin watch
                  </span>
                  <span className="block text-[11px] text-stone-500 dark:text-stone-400">
                    Schedules upcoming runs (with pace/HR targets) and structured strength routines
                    to your Garmin Connect calendar automatically.
                  </span>
                </label>
                <ToggleSwitch
                  id={autoPushId}
                  checked={status?.autoPushWorkouts ?? true}
                  disabled={busyAction !== null}
                  onChange={(checked) => void handleToggleAutoPush(checked)}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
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

                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handlePushWorkouts()}
                  className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.1] bg-slop-surface px-3 py-1.5 text-xs font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-50 dark:border-white/[0.12]"
                >
                  {busyAction === 'push' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CalendarCheck2 className="h-3.5 w-3.5" />
                  )}
                  {busyAction === 'push' ? 'Pushing…' : 'Push Workouts Now'}
                </button>

                {!compact && (status?.pushedWorkoutsCount ?? 0) > 0 && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => setConfirmClearWorkouts(true)}
                    className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.08] px-3 py-1.5 text-xs font-bold text-stone-600 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:border-white/[0.1] dark:text-stone-300 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove Pushed Workouts
                  </button>
                )}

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
          SlopMiles will remove your Garmin session tokens and stop syncing runs and pushing
          workouts. Already synced Garmin history stays on your server unless you delete it.
          {(status?.pushedWorkoutsCount ?? 0) > 0 &&
            ' Workouts on your Garmin calendar stay there too; use Remove Pushed Workouts first to clear them.'}
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmClearWorkouts}
        onClose={() => setConfirmClearWorkouts(false)}
        title="Remove pushed workouts from Garmin?"
        actions={
          <>
            <button
              type="button"
              onClick={() => setConfirmClearWorkouts(false)}
              className="slop-btn rounded-xl border border-black/[0.1] px-4 py-2 text-xs font-bold text-slop-ink dark:border-white/[0.12]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleClearWorkouts()}
              className="slop-btn rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white"
            >
              Remove Workouts
            </button>
          </>
        }
      >
        <p className="text-sm text-stone-600 dark:text-stone-300">
          This takes every workout SlopMiles pushed off your Garmin Connect calendar and turns off
          automatic pushing. Your plans in SlopMiles stay untouched.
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
