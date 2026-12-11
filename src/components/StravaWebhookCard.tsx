import { useEffect, useId, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, Zap, ZapOff } from 'lucide-react';
import type { StravaWebhookStatus } from '../../shared/types';
import { ApiError, api } from '../lib/api';
import { formatTimeAgo } from '../lib/format';

interface StravaWebhookCardProps {
  stravaConnected: boolean;
  onMessage: (type: 'ok' | 'err', text: string) => void;
}

/**
 * Instant sync: subscribes this Strava API app to push events delivered to the public relay
 * (relay/strava-relay.mjs), which forwards them to SlopMiles. Polling stays as a fallback.
 */
export function StravaWebhookCard({ stravaConnected, onMessage }: StravaWebhookCardProps) {
  const urlInputId = useId();
  const [status, setStatus] = useState<StravaWebhookStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [callbackUrl, setCallbackUrl] = useState('');
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);

  const applyStatus = (next: StravaWebhookStatus) => {
    setStatus(next);
    setCallbackUrl((current) => current || next.callbackUrl || next.defaultCallbackUrl || '');
  };

  const refresh = async () => {
    setLoading(true);
    try {
      applyStatus((await api.getStravaWebhook()).webhook);
    } catch (err) {
      onMessage('err', err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleEnable = async (replace = false) => {
    setBusy(true);
    setConflictMessage(null);
    try {
      const res = await api.enableStravaWebhook(callbackUrl.trim(), replace);
      applyStatus(res.webhook);
      onMessage('ok', 'Instant sync is on. New Strava runs will arrive within a minute.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflictMessage(err.message);
      } else {
        onMessage('err', err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    setBusy(true);
    try {
      applyStatus((await api.disableStravaWebhook()).webhook);
      onMessage('ok', 'Instant sync is off. New runs will sync when you tap Sync or before a review.');
    } catch (err) {
      onMessage('err', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const blockedReason = !status
    ? null
    : !status.relaySecretConfigured
      ? 'Set STRAVA_RELAY_SECRET in .env (shared with the relay container), then restart SlopMiles.'
      : !status.stravaClientConfigured
        ? 'Save your Strava Client ID and Client Secret first.'
        : !stravaConnected
          ? 'Authorize Strava first.'
          : null;

  return (
    <div className="border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-base font-bold text-slop-ink">Instant sync</h3>
        {status?.active ? (
          <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5" />
            On
          </span>
        ) : (
          <span className="rounded-md bg-slop-panel px-2.5 py-1 text-xs font-bold text-stone-600 dark:text-stone-300">
            {loading ? 'Checking…' : 'Off'}
          </span>
        )}
      </div>
      <p className="mt-1 text-xs text-stone-600 dark:text-stone-400">
        Strava notifies your public relay when you save, edit, or delete an activity, and the relay
        passes it to SlopMiles. Only the relay needs to be reachable from the internet. See
        DEPLOY.md for setup. Without it, runs sync only when you tap Sync and before each review.
      </p>

      {status && (
        <div className="mt-3 space-y-3">
          {status.active ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="font-bold text-stone-600 dark:text-stone-400">Relay</dt>
              <dd className="min-w-0 truncate font-mono-num text-slop-ink">{status.callbackUrl}</dd>
              <dt className="font-bold text-stone-600 dark:text-stone-400">Last event</dt>
              <dd className="text-slop-ink">
                {status.lastEventAt
                  ? `${formatTimeAgo(status.lastEventAt)} · ${status.lastEventSummary ?? ''}`
                  : 'None yet'}
              </dd>
              {status.lastSyncAt && (
                <>
                  <dt className="font-bold text-stone-600 dark:text-stone-400">Last sync</dt>
                  <dd className={status.lastSyncError ? 'text-rose-700 dark:text-rose-300' : 'text-slop-ink'}>
                    {formatTimeAgo(status.lastSyncAt)}
                    {status.lastSyncError ? ` · failed: ${status.lastSyncError}` : ''}
                  </dd>
                </>
              )}
            </dl>
          ) : (
            <div className="min-w-0">
              <label
                htmlFor={urlInputId}
                className="block text-xs font-bold text-stone-700 dark:text-stone-300"
              >
                Public relay URL
              </label>
              <input
                id={urlInputId}
                name="stravaWebhookCallbackUrl"
                type="url"
                inputMode="url"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={callbackUrl}
                onChange={(e) => {
                  setCallbackUrl(e.target.value);
                  setConflictMessage(null);
                }}
                placeholder="https://strava.example.com/strava/webhook"
                className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base text-slop-ink sm:text-sm"
              />
            </div>
          )}

          {blockedReason && !status.active && (
            <p className="flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {blockedReason}
            </p>
          )}

          {status.remoteError && (
            <p className="flex items-start gap-1.5 text-xs text-rose-700 dark:text-rose-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Couldn't check the subscription with Strava: {status.remoteError}
            </p>
          )}

          {!status.active && status.subscriptionId && !status.remoteError && (
            <p className="flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Strava no longer has the saved subscription. Turn instant sync on again.
            </p>
          )}

          {conflictMessage && (
            <div className="rounded-xl border border-l-3 border-amber-200 border-l-amber-500 bg-amber-50/75 p-3 text-xs text-amber-950 dark:border-amber-500/25 dark:border-l-amber-400 dark:bg-amber-950/40 dark:text-amber-200">
              <p>{conflictMessage} A Strava app can only have one subscription.</p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => void handleEnable(true)}
                  disabled={busy}
                  className="slop-btn rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-60"
                >
                  Replace it
                </button>
                <button
                  type="button"
                  onClick={() => setConflictMessage(null)}
                  className="slop-btn rounded-lg px-3 py-1.5 text-xs font-bold text-amber-900 dark:text-amber-200"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {status.active ? (
              <button
                type="button"
                onClick={() => void handleDisable()}
                disabled={busy}
                className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.09] bg-slop-ground px-3.5 py-2 text-xs font-bold text-slop-ink hover:bg-rose-50 hover:text-rose-700 disabled:opacity-60 dark:border-white/[0.12] dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
              >
                <ZapOff className="h-3.5 w-3.5" />
                {busy ? 'Turning off…' : 'Turn off'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleEnable(false)}
                disabled={busy || Boolean(blockedReason) || !callbackUrl.trim()}
                className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
              >
                <Zap className="h-3.5 w-3.5" />
                {busy ? 'Asking Strava…' : 'Turn on instant sync'}
              </button>
            )}
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={loading}
              aria-label="Refresh instant sync status"
              className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.09] bg-slop-ground px-3 py-2 text-xs font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
