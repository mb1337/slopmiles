import { useCallback, useEffect, useId, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  BellRing,
  Check,
  CheckCircle2,
  RefreshCw,
  Send,
  Share,
  Smartphone,
  Trash2,
} from 'lucide-react';
import type {
  AppSettings,
  DefaultWorkoutTimes,
  PushNotificationConfig,
  PushSubscriptionSummary,
  WeeklyReportRecord,
} from '../../shared/types';
import { api, AuthRequiredError } from '../lib/api';
import { formatDateTime, formatShortDate } from '../lib/format';
import {
  getCurrentPushSubscription,
  getPushEnvironmentStatus,
  serializePushSubscription,
  subscribeCurrentDeviceToPush,
  unsubscribeCurrentDeviceFromPush,
  type PushEnvironmentStatus,
} from '../lib/pwa';
import { DefaultWorkoutTimesEditor } from './DefaultWorkoutTimesEditor';

interface NotificationsViewProps {
  settings: AppSettings;
  onUpdated: (next: AppSettings, updatedReports?: WeeklyReportRecord[]) => void;
  onOpenScheduleTab: () => void;
}

const SUPPORTS_NATIVE_SWITCH =
  typeof HTMLInputElement !== 'undefined' && 'switch' in HTMLInputElement.prototype;

const DEFAULT_CONFIG: PushNotificationConfig = {
  workoutsEnabled: true,
  workoutLeadMinutes: 30,
  weeklyReviewsEnabled: true,
  assessmentsEnabled: true,
};

const WORKOUT_LEAD_TIME_OPTIONS: ReadonlyArray<{ minutes: number; label: string }> = [
  { minutes: 0, label: 'At scheduled time' },
  { minutes: 15, label: '15 minutes before' },
  { minutes: 30, label: '30 minutes before' },
  { minutes: 45, label: '45 minutes before' },
  { minutes: 60, label: '1 hour before' },
  { minutes: 90, label: '1.5 hours before' },
  { minutes: 120, label: '2 hours before' },
  { minutes: 180, label: '3 hours before' },
  { minutes: 720, label: '12 hours before' },
  { minutes: 1440, label: '1 day before' },
];

export function NotificationsView({
  settings,
  onUpdated,
  onOpenScheduleTab,
}: NotificationsViewProps) {
  const workoutsSwitchId = useId();
  const workoutLeadTimeId = useId();
  const weeklyReviewsSwitchId = useId();
  const assessmentsSwitchId = useId();

  const [envStatus, setEnvStatus] = useState<PushEnvironmentStatus>(() =>
    getPushEnvironmentStatus()
  );
  const [vapidPublicKey, setVapidPublicKey] = useState<string | null>(null);
  const [config, setConfig] = useState<PushNotificationConfig>(
    settings.notifications ?? DEFAULT_CONFIG
  );
  const [subscriptions, setSubscriptions] = useState<PushSubscriptionSummary[]>([]);
  const [localEndpoint, setLocalEndpoint] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [enabling, setEnabling] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const showFeedback = useCallback((type: 'ok' | 'err', text: string) => {
    setFeedback({ type, text });
  }, []);

  const refreshStatus = useCallback(async () => {
    setEnvStatus(getPushEnvironmentStatus());
    try {
      const [serverStatus, browserSub] = await Promise.all([
        api.getPushStatus(),
        getCurrentPushSubscription(),
      ]);
      setVapidPublicKey(serverStatus.vapidPublicKey);
      setConfig(serverStatus.config);
      setSubscriptions(serverStatus.subscriptions);

      const endpoint = browserSub?.endpoint ?? null;
      setLocalEndpoint(endpoint);

      // If this device already granted permission and has a PushSubscription not yet
      // registered on the server (e.g. after DB restore), sync it silently.
      if (
        browserSub &&
        endpoint &&
        !serverStatus.subscriptions.some((s) => s.endpoint === endpoint)
      ) {
        const serialized = serializePushSubscription(browserSub);
        if (serialized) {
          try {
            const synced = await api.subscribePush(serialized);
            setSubscriptions(synced.subscriptions);
          } catch {
            // Keep manual Enable button available if silent sync fails
          }
        }
      }
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      showFeedback('err', err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [showFeedback]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (settings.notifications) {
      setConfig(settings.notifications);
    }
  }, [settings.notifications]);

  const isThisDeviceSubscribed = Boolean(
    localEndpoint && subscriptions.some((s) => s.endpoint === localEndpoint)
  );

  const handleEnableOnThisDevice = async () => {
    setFeedback(null);
    if (!vapidPublicKey) {
      showFeedback('err', 'Push key is still loading. Please try again in a moment.');
      return;
    }

    setEnabling(true);
    try {
      // IMPORTANT for iOS Safari: subscribeCurrentDeviceToPush requests permission
      // synchronously before any network await so the tap gesture is preserved.
      const serialized = await subscribeCurrentDeviceToPush(vapidPublicKey);
      const res = await api.subscribePush(serialized);
      setLocalEndpoint(serialized.endpoint);
      setSubscriptions(res.subscriptions);
      setEnvStatus(getPushEnvironmentStatus());
      showFeedback('ok', 'Push notifications enabled on this device.');
    } catch (err) {
      setEnvStatus(getPushEnvironmentStatus());
      if (err instanceof AuthRequiredError) return;
      showFeedback('err', err instanceof Error ? err.message : String(err));
    } finally {
      setEnabling(false);
    }
  };

  const handleDisableOnThisDevice = async () => {
    setFeedback(null);
    setDisabling(true);
    try {
      const removedEndpoint = (await unsubscribeCurrentDeviceFromPush()) || localEndpoint;
      if (removedEndpoint) {
        const res = await api.unsubscribePush({ endpoint: removedEndpoint });
        setSubscriptions(res.subscriptions);
      }
      setLocalEndpoint(null);
      setEnvStatus(getPushEnvironmentStatus());
      showFeedback('ok', 'Push notifications disabled on this device.');
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      showFeedback('err', err instanceof Error ? err.message : String(err));
    } finally {
      setDisabling(false);
    }
  };

  const handleSendTest = async () => {
    setFeedback(null);
    setTesting(true);
    try {
      const res = await api.sendTestPush(
        isThisDeviceSubscribed ? (localEndpoint ?? undefined) : undefined
      );
      if (res.subscriptions) {
        setSubscriptions(res.subscriptions);
      }
      if (res.ok) {
        showFeedback(
          'ok',
          res.sent === 1
            ? 'Test notification sent! Check your notifications banner.'
            : `Test notification sent to ${res.sent} devices.`
        );
      } else {
        showFeedback('err', res.error || 'Could not deliver test notification.');
      }
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      showFeedback('err', err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleRemoveDevice = async (sub: PushSubscriptionSummary) => {
    setFeedback(null);
    setRemovingId(sub.id);
    try {
      const isCurrent = Boolean(localEndpoint && sub.endpoint === localEndpoint);
      if (isCurrent) {
        await unsubscribeCurrentDeviceFromPush();
        setLocalEndpoint(null);
      }
      const res = await api.deletePushSubscription(sub.id);
      setSubscriptions(res.subscriptions);
      showFeedback('ok', `Removed ${sub.label}.`);
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      showFeedback('err', err instanceof Error ? err.message : String(err));
    } finally {
      setRemovingId(null);
    }
  };

  const saveConfigPatch = async (patch: Partial<PushNotificationConfig>) => {
    const previous = config;
    const optimistic = { ...config, ...patch };
    setConfig(optimistic);
    setSavingConfig(true);
    try {
      const res = await api.updatePushConfig(patch);
      setConfig(res.config);
      onUpdated(res.settings);
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setConfig(previous);
      if (err instanceof AuthRequiredError) return;
      showFeedback('err', err instanceof Error ? err.message : String(err));
    } finally {
      setSavingConfig(false);
    }
  };

  const saveDefaultTimesPatch = async (patch: Partial<DefaultWorkoutTimes>) => {
    setSavingConfig(true);
    try {
      const res = await api.updateSettings({ defaultWorkoutTimes: patch });
      onUpdated(res.settings, res.updatedReports);
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      showFeedback('err', err instanceof Error ? err.message : String(err));
    } finally {
      setSavingConfig(false);
    }
  };

  const switchProps = SUPPORTS_NATIVE_SWITCH
    ? ({ switch: '' } as Record<string, string>)
    : { role: 'switch' as const };
  const switchClass = SUPPORTS_NATIVE_SWITCH ? 'cursor-pointer' : 'slop-switch-fallback';

  return (
    <div className="space-y-8">
      {feedback && (
        <div
          role={feedback.type === 'err' ? 'alert' : 'status'}
          aria-live={feedback.type === 'err' ? 'assertive' : 'polite'}
          className={`break-words rounded-xl border border-l-3 px-4 py-2.5 text-xs font-bold sm:text-sm ${
            feedback.type === 'ok'
              ? 'border-emerald-200 border-l-emerald-500 bg-emerald-50/75 text-emerald-950 dark:border-emerald-500/25 dark:border-l-emerald-400 dark:bg-emerald-950/50 dark:text-emerald-200'
              : 'border-rose-200 border-l-rose-500 bg-rose-50/75 text-rose-950 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/50 dark:text-rose-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* ==================== THIS DEVICE (PWA PUSH SETUP) ==================== */}
      <section>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Bell aria-hidden="true" className="h-5 w-5 text-slop-accent" />
            <h2 className="font-display text-lg font-bold text-slop-ink">Push Notifications</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {envStatus.isStandalone && (
              <span className="rounded-md bg-slop-panel px-2 py-0.5 text-[11px] font-bold text-stone-700 ring-1 ring-black/[0.06] dark:text-stone-300 dark:ring-white/[0.09]">
                Installed PWA
              </span>
            )}
            {isThisDeviceSubscribed ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300">
                <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                Active on this device
              </span>
            ) : envStatus.reason === 'denied' ? (
              <span className="rounded-md bg-rose-100 px-2.5 py-0.5 text-xs font-bold text-rose-900 dark:bg-rose-500/20 dark:text-rose-300">
                Blocked
              </span>
            ) : envStatus.reason === 'ios_install_required' ? (
              <span className="rounded-md bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-900 dark:bg-amber-500/20 dark:text-amber-300">
                Add to Home Screen
              </span>
            ) : envStatus.reason === 'insecure_context' ? (
              <span className="rounded-md bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-900 dark:bg-amber-500/20 dark:text-amber-300">
                HTTPS Required
              </span>
            ) : (
              <span className="rounded-md bg-slop-panel px-2.5 py-0.5 text-xs font-bold text-stone-600 dark:text-stone-300">
                Not enabled
              </span>
            )}
          </div>
        </div>

        <p className="mt-2 max-w-2xl text-xs leading-relaxed text-stone-600 dark:text-stone-400 sm:text-sm">
          Receive iOS &amp; browser push notifications for scheduled workouts, weekly coaching
          reviews, and end-of-cycle assessments.
        </p>

        {/* Contextual setup guidance or enable/disable controls */}
        <div className="mt-4">
          {envStatus.reason === 'insecure_context' && (
            <div className="rounded-xl border border-amber-200/90 border-l-3 border-l-amber-500 bg-amber-50/75 p-4 text-xs leading-relaxed text-amber-950 dark:border-amber-500/25 dark:border-l-amber-400 dark:bg-amber-950/40 dark:text-amber-100">
              <div className="flex items-start gap-2.5">
                <AlertTriangle
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
                />
                <div className="space-y-1.5">
                  <div className="font-bold">
                    Open SlopMiles over HTTPS to enable push notifications
                  </div>
                  <p>
                    Browsers and iOS Safari only allow Web Push on HTTPS origins. Expose your
                    server with Tailscale HTTPS (
                    <code className="rounded bg-black/[0.06] px-1.5 py-0.5 font-mono text-[11px] font-semibold dark:bg-white/[0.1]">
                      tailscale serve --bg 3001
                    </code>
                    ), then open your{' '}
                    <code className="rounded bg-black/[0.06] px-1.5 py-0.5 font-mono text-[11px] font-semibold dark:bg-white/[0.1]">
                      https://…ts.net
                    </code>{' '}
                    URL.
                  </p>
                </div>
              </div>
            </div>
          )}

          {envStatus.reason === 'ios_install_required' && (
            <div className="rounded-xl border border-black/[0.08] bg-slop-panel/80 p-4 text-xs leading-relaxed text-slop-ink dark:border-white/[0.1]">
              <div className="flex items-center gap-2 font-display text-sm font-bold text-slop-ink">
                <Smartphone aria-hidden="true" className="h-4 w-4 text-slop-accent" />
                Install to iPhone / iPad Home Screen for Push
              </div>
              <p className="mt-1.5 text-stone-600 dark:text-stone-400">
                iOS Safari only delivers web push notifications after SlopMiles is installed as a
                Home Screen app:
              </p>
              <ol className="mt-2.5 list-decimal space-y-1.5 pl-5 text-stone-700 dark:text-stone-300">
                <li>
                  Tap the{' '}
                  <strong className="inline-flex items-center gap-0.5 text-slop-ink">
                    <Share aria-hidden="true" className="h-3 w-3" /> Share
                  </strong>{' '}
                  button in Safari.
                </li>
                <li>
                  Scroll down and tap <strong className="text-slop-ink">Add to Home Screen</strong>.
                </li>
                <li>
                  Open <strong className="text-slop-ink">SlopMiles</strong> from your Home Screen
                  and return to <strong className="text-slop-ink">Settings → Notifications</strong>{' '}
                  to turn alerts on.
                </li>
              </ol>
            </div>
          )}

          {envStatus.reason === 'denied' && (
            <div className="rounded-xl border border-rose-200/90 border-l-3 border-l-rose-500 bg-rose-50/75 p-4 text-xs leading-relaxed text-rose-950 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/40 dark:text-rose-100">
              <div className="font-bold">Notifications are blocked on this device</div>
              <p className="mt-1">
                {envStatus.isIos
                  ? 'Open iOS Settings → Notifications → SlopMiles and turn on Allow Notifications, then reopen SlopMiles.'
                  : 'Allow notifications for this site in your browser settings, then reload the page.'}
              </p>
            </div>
          )}

          {envStatus.reason === 'unsupported' && (
            <div className="rounded-xl border border-black/[0.08] bg-slop-panel/80 p-4 text-xs leading-relaxed text-stone-600 dark:border-white/[0.1] dark:text-stone-400">
              This browser doesn&apos;t support Web Push notifications. On iOS, use Safari 16.4+
              installed to your Home Screen; on desktop, use Safari, Chrome, Edge, or Firefox.
            </div>
          )}

          {envStatus.reason === 'ready' && (
            <div className="flex flex-wrap items-center gap-2.5">
              {!isThisDeviceSubscribed ? (
                <button
                  type="button"
                  onClick={() => void handleEnableOnThisDevice()}
                  disabled={loading || enabling || !vapidPublicKey}
                  className="slop-btn bg-slop-accent inline-flex min-h-10 items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
                >
                  {enabling ? (
                    <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <BellRing aria-hidden="true" className="h-3.5 w-3.5" />
                  )}
                  {enabling ? 'Enabling...' : 'Enable Push on This Device'}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void handleSendTest()}
                    disabled={testing}
                    className="slop-btn bg-slop-accent inline-flex min-h-10 items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
                  >
                    {testing ? (
                      <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send aria-hidden="true" className="h-3.5 w-3.5" />
                    )}
                    {testing ? 'Sending...' : 'Send Test Notification'}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleDisableOnThisDevice()}
                    disabled={disabling}
                    className="slop-btn inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-black/[0.09] bg-slop-ground px-3.5 py-2 text-xs font-bold text-stone-700 hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12] dark:text-stone-200"
                  >
                    <BellOff aria-hidden="true" className="h-3.5 w-3.5" />
                    {disabling ? 'Disabling...' : 'Disable on This Device'}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </section>

      {/* ==================== NOTIFICATION CATEGORIES ==================== */}
      <section className="border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
        <div className="flex min-h-[28px] flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-lg font-bold text-slop-ink">Alert Preferences</h2>
          <div role="status" aria-live="polite">
            {savingConfig && (
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-stone-600 dark:text-stone-400">
                <RefreshCw aria-hidden="true" className="h-3 w-3 animate-spin" />
                Saving...
              </span>
            )}
            {!savingConfig && savedNotice && (
              <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 dark:text-emerald-400">
                <Check aria-hidden="true" className="h-3 w-3" />
                Saved
              </span>
            )}
          </div>
        </div>

        <div className="mt-4 divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {/* Workouts */}
          <div className="py-4 first:pt-1">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <label
                  htmlFor={workoutsSwitchId}
                  className="block cursor-pointer text-sm font-bold text-slop-ink"
                >
                  Workouts
                </label>
                <p className="mt-0.5 text-xs leading-relaxed text-stone-600 dark:text-stone-400">
                  Sent relative to each workout&apos;s scheduled time. Automatically skipped on rest
                  days and completed workouts.
                </p>
              </div>
              <input
                id={workoutsSwitchId}
                name="workoutsEnabled"
                type="checkbox"
                checked={config.workoutsEnabled}
                onChange={(e) => void saveConfigPatch({ workoutsEnabled: e.target.checked })}
                {...switchProps}
                className={`mt-0.5 ${switchClass}`}
              />
            </div>

            {config.workoutsEnabled && (
              <div className="mt-4 space-y-5 pl-0.5">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="w-56 min-w-0">
                    <label
                      htmlFor={workoutLeadTimeId}
                      className="block text-xs font-bold text-stone-700 dark:text-stone-300"
                    >
                      Notify Before Workout
                    </label>
                    <select
                      id={workoutLeadTimeId}
                      name="workoutLeadMinutes"
                      value={config.workoutLeadMinutes}
                      onChange={(e) =>
                        void saveConfigPatch({ workoutLeadMinutes: Number(e.target.value) })
                      }
                      className="slop-input mt-1 w-full rounded-xl py-2 pl-3.5 pr-9 text-base font-medium text-slop-ink sm:text-sm"
                    >
                      {!WORKOUT_LEAD_TIME_OPTIONS.some(
                        (opt) => opt.minutes === config.workoutLeadMinutes
                      ) && (
                        <option value={config.workoutLeadMinutes}>
                          {config.workoutLeadMinutes} minutes before
                        </option>
                      )}
                      {WORKOUT_LEAD_TIME_OPTIONS.map((opt) => (
                        <option key={opt.minutes} value={opt.minutes}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <p className="pb-2 text-xs text-stone-500 dark:text-stone-400">
                    Timezone:{' '}
                    <strong className="font-semibold text-slop-ink">
                      {settings.schedule.timezone || 'System'}
                    </strong>{' '}
                    ·{' '}
                    <button
                      type="button"
                      onClick={onOpenScheduleTab}
                      className="font-bold text-slop-accent hover:underline"
                    >
                      Change
                    </button>
                  </p>
                </div>

                <div className="rounded-xl border border-black/[0.07] bg-slop-panel/60 p-4 dark:border-white/[0.08]">
                  <DefaultWorkoutTimesEditor
                    value={settings.defaultWorkoutTimes}
                    onChange={(patch) => void saveDefaultTimesPatch(patch)}
                    heading="Default Times by Weekday"
                    description="Workouts inherit these scheduled times by weekday. You can override any individual workout's time on the Training tab."
                    compact
                  />
                </div>
              </div>
            )}
          </div>

          {/* Weekly Reviews */}
          <div className="flex items-start justify-between gap-4 py-4">
            <div className="min-w-0 flex-1">
              <label
                htmlFor={weeklyReviewsSwitchId}
                className="block cursor-pointer text-sm font-bold text-slop-ink"
              >
                Weekly Reviews
              </label>
              <p className="mt-0.5 text-xs leading-relaxed text-stone-600 dark:text-stone-400">
                Sent when your weekly coaching review and next week&apos;s training plan finish
                generating, or when a review is auto-amended.
              </p>
            </div>
            <input
              id={weeklyReviewsSwitchId}
              name="weeklyReviewsEnabled"
              type="checkbox"
              checked={config.weeklyReviewsEnabled}
              onChange={(e) => void saveConfigPatch({ weeklyReviewsEnabled: e.target.checked })}
              {...switchProps}
              className={`mt-0.5 ${switchClass}`}
            />
          </div>

          {/* Assessments */}
          <div className="flex items-start justify-between gap-4 py-4">
            <div className="min-w-0 flex-1">
              <label
                htmlFor={assessmentsSwitchId}
                className="block cursor-pointer text-sm font-bold text-slop-ink"
              >
                Assessments
              </label>
              <p className="mt-0.5 text-xs leading-relaxed text-stone-600 dark:text-stone-400">
                Sent when your initial baseline or end-of-cycle assessment and new macrocycle
                roadmap are ready to view.
              </p>
            </div>
            <input
              id={assessmentsSwitchId}
              name="assessmentsEnabled"
              type="checkbox"
              checked={config.assessmentsEnabled}
              onChange={(e) => void saveConfigPatch({ assessmentsEnabled: e.target.checked })}
              {...switchProps}
              className={`mt-0.5 ${switchClass}`}
            />
          </div>
        </div>
      </section>

      {/* ==================== SUBSCRIBED DEVICES ==================== */}
      <section className="border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-lg font-bold text-slop-ink">Subscribed Devices</h2>
          {subscriptions.length > 0 && !isThisDeviceSubscribed && (
            <button
              type="button"
              onClick={() => void handleSendTest()}
              disabled={testing}
              className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.09] bg-slop-ground px-3 py-1.5 text-xs font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12]"
            >
              <Send aria-hidden="true" className="h-3 w-3 text-slop-accent" />
              {testing ? 'Sending...' : 'Test All Devices'}
            </button>
          )}
        </div>

        <div className="mt-3 divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {loading ? (
            <div className="py-3 text-xs font-medium text-stone-500 dark:text-stone-400">
              Loading subscribed devices...
            </div>
          ) : subscriptions.length === 0 ? (
            <div className="py-3 text-xs text-stone-500 dark:text-stone-400">
              No devices subscribed yet. Enable push notifications on your installed iOS PWA (or
              browser) above.
            </div>
          ) : (
            subscriptions.map((sub) => {
              const isCurrent = Boolean(localEndpoint && sub.endpoint === localEndpoint);
              return (
                <div
                  key={sub.id}
                  className="flex items-start justify-between gap-3 py-3 text-xs first:pt-1"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 font-bold text-slop-ink">
                      <span className="truncate">{sub.label}</span>
                      {isCurrent && (
                        <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                          This device
                        </span>
                      )}
                    </div>
                    <div className="font-mono-num mt-0.5 text-[11px] text-stone-500 dark:text-stone-400">
                      {sub.endpointHost} · Added {formatShortDate(sub.createdAt)}
                      {sub.lastSentAt ? ` · Last sent ${formatDateTime(sub.lastSentAt)}` : ''}
                    </div>
                    {sub.lastError && (
                      <div className="mt-1 text-[11px] font-semibold text-rose-700 dark:text-rose-400">
                        Last error: {sub.lastError}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRemoveDevice(sub)}
                    disabled={removingId === sub.id}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-stone-600 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:text-stone-300 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                  >
                    <Trash2 aria-hidden="true" className="h-3 w-3" />
                    Remove
                  </button>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
