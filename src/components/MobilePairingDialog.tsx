import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Pencil,
  QrCode,
  RefreshCw,
  Smartphone,
  X,
} from 'lucide-react';
import {
  buildMobilePairingUri,
  isLoopbackServerUrl,
  normalizeServerBaseUrl,
} from '../../shared/pairing';
import { buildQrSvgPath, encodeQrCode } from '../../shared/qrCode';
import type { AuthSessionSummary, MobilePairingCodeResponse } from '../../shared/types';
import { api } from '../lib/api';
import { copyTextToClipboard } from '../lib/browser';

interface MobilePairingDialogProps {
  open: boolean;
  onClose: () => void;
  onPaired?: (session: AuthSessionSummary | null) => void;
}

function formatCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

let lastCopyAnnouncement = '';

export function MobilePairingDialog({ open, onClose, onPaired }: MobilePairingDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const activePairingIdRef = useRef<string | null>(null);
  const isPendingRef = useRef(false);
  // Bumped on every new request and on close/unmount, so a code that arrives after the dialog
  // moved on is revoked at once instead of staying redeemable until it expires.
  const requestSeqRef = useRef(0);
  const onPairedRef = useRef(onPaired);
  onPairedRef.current = onPaired;

  const titleId = useId();
  const serverUrlInputId = useId();
  const copyTimerRef = useRef<number | null>(null);

  const [pairing, setPairing] = useState<MobilePairingCodeResponse | null>(null);
  const [status, setStatus] = useState<'loading' | 'pending' | 'paired' | 'expired' | 'error'>(
    'loading'
  );
  const [pairedSession, setPairedSession] = useState<AuthSessionSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remainingMs, setRemainingMs] = useState<number>(0);

  const [serverUrlDraft, setServerUrlDraft] = useState('');
  const [editingServerUrl, setEditingServerUrl] = useState(false);

  const [copiedTarget, setCopiedTarget] = useState<'code' | 'uri' | null>(null);
  const [copyStatusText, setCopyStatusText] = useState('');

  const revokeIfPending = useCallback(() => {
    const id = activePairingIdRef.current;
    if (id && isPendingRef.current) {
      activePairingIdRef.current = null;
      isPendingRef.current = false;
      void api.revokeMobilePairingCode(id).catch(() => undefined);
    }
  }, []);

  const discardPairing = useCallback(() => {
    requestSeqRef.current += 1;
    revokeIfPending();
  }, [revokeIfPending]);

  const generateCode = useCallback(
    async (customServerUrl?: string) => {
      revokeIfPending();
      const seq = ++requestSeqRef.current;
      setStatus('loading');
      setError(null);
      setPairedSession(null);
      try {
        const res = await api.createMobilePairingCode(
          customServerUrl ? { serverUrl: customServerUrl } : undefined
        );
        if (seq !== requestSeqRef.current) {
          // Superseded by a newer request, or the dialog closed while this one was in flight.
          if (res.id && res.authRequired) {
            void api.revokeMobilePairingCode(res.id).catch(() => undefined);
          }
          return;
        }
        setPairing(res);
        setServerUrlDraft(res.serverUrl);
        setEditingServerUrl(res.serverUrlIsLoopback);
        activePairingIdRef.current = res.id;
        isPendingRef.current = Boolean(res.id && res.authRequired);
        if (res.expiresAt) {
          setRemainingMs(Math.max(0, new Date(res.expiresAt).getTime() - Date.now()));
        } else {
          setRemainingMs(0);
        }
        setStatus('pending');
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setStatus('error');
      }
    },
    [revokeIfPending]
  );

  // Open/close the native top-layer <dialog>
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
      void generateCode();
    } else {
      discardPairing();
      if (dialog.open) dialog.close();
    }
  }, [open, generateCode, discardPairing]);

  // Fallback light-dismiss for browsers without native <dialog closedby="any"> (e.g. Safari)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  // Cleanup copy timer & pending code on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      discardPairing();
    };
  }, [discardPairing]);

  // Countdown timer
  useEffect(() => {
    if (!open || status !== 'pending' || !pairing?.expiresAt) return;
    const expiryMs = new Date(pairing.expiresAt).getTime();
    const tick = () => {
      const left = expiryMs - Date.now();
      if (left <= 0) {
        setRemainingMs(0);
        isPendingRef.current = false;
        setStatus('expired');
      } else {
        setRemainingMs(left);
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [open, status, pairing?.expiresAt]);

  // Poll server while waiting for the mobile app to redeem the code
  useEffect(() => {
    if (!open || status !== 'pending' || !pairing?.id || !pairing.authRequired) return;
    const pairingId = pairing.id;
    let active = true;

    const check = async () => {
      try {
        const res = await api.getMobilePairingStatus(pairingId);
        if (!active) return;
        if (res.status === 'paired') {
          isPendingRef.current = false;
          setPairedSession(res.session);
          setStatus('paired');
          onPairedRef.current?.(res.session);
        } else if (res.status === 'expired') {
          isPendingRef.current = false;
          setStatus('expired');
        }
      } catch {
        // Ignore transient poll failures; user can still scan or refresh
      }
    };

    const intervalId = window.setInterval(() => {
      void check();
    }, 2000);

    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [open, status, pairing?.id, pairing?.authRequired]);

  const normalizedDraftUrl = useMemo(
    () => normalizeServerBaseUrl(serverUrlDraft),
    [serverUrlDraft]
  );
  const effectiveServerUrl = normalizedDraftUrl ?? pairing?.serverUrl ?? '';
  const serverUrlIsLoopback = effectiveServerUrl ? isLoopbackServerUrl(effectiveServerUrl) : false;

  const effectivePairingUrl = useMemo(() => {
    if (!pairing || !effectiveServerUrl) return null;
    try {
      return buildMobilePairingUri({
        serverUrl: effectiveServerUrl,
        code: pairing.code,
      });
    } catch {
      return pairing.pairingUrl;
    }
  }, [pairing, effectiveServerUrl]);

  const qrSvg = useMemo(() => {
    if (!effectivePairingUrl) return null;
    try {
      return buildQrSvgPath(encodeQrCode(effectivePairingUrl), 4);
    } catch {
      return null;
    }
  }, [effectivePairingUrl]);

  const handleCopy = async (text: string, target: 'code' | 'uri', label: string) => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    const ok = await copyTextToClipboard(text);
    setCopiedTarget(ok ? target : null);
    let message = ok ? `Copied ${label}` : `Copy failed for ${label}`;
    if (message === lastCopyAnnouncement) message += '\u00A0';
    lastCopyAnnouncement = message;
    setCopyStatusText(message);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedTarget(null);
      setCopyStatusText('');
      copyTimerRef.current = null;
    }, 2000);
  };

  const handleDialogClose = () => {
    discardPairing();
    onClose();
  };

  const dialogClosedByProps = { closedby: 'any' } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      {...dialogClosedByProps}
      aria-labelledby={titleId}
      onClose={handleDialogClose}
      className="slop-confirm-dialog slop-pairing-dialog rounded-2xl border border-black/[0.08] bg-slop-surface p-0 text-slop-ink shadow-2xl dark:border-white/[0.1]"
    >
      <div className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slop-soft-tint text-slop-accent"
            >
              <QrCode className="h-4.5 w-4.5" />
            </span>
            <div>
              <h1 id={titleId} className="font-display text-lg font-bold leading-tight text-slop-ink">
                Pair Mobile App
              </h1>
              <p className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">
                Scan with the SlopMiles iOS app or your phone camera.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="Close pairing dialog"
            className="flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-lg text-stone-500 transition hover:bg-black/[0.05] hover:text-slop-ink dark:text-stone-400 dark:hover:bg-white/[0.08]"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        <span role="status" aria-live="polite" className="sr-only">
          {copyStatusText}
        </span>

        <div className="mt-5">
          {status === 'loading' && (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-black/[0.07] bg-slop-panel/60 px-6 py-12 dark:border-white/[0.08]">
              <RefreshCw aria-hidden="true" className="h-6 w-6 animate-spin text-slop-accent" />
              <span className="text-xs font-semibold text-stone-600 dark:text-stone-400">
                Generating one-time pairing code...
              </span>
            </div>
          )}

          {status === 'error' && (
            <div
              role="alert"
              className="space-y-3 rounded-2xl border border-rose-200 bg-rose-50/80 p-4 text-xs text-rose-900 dark:border-rose-500/25 dark:bg-rose-950/50 dark:text-rose-200"
            >
              <p className="font-semibold">{error || 'Could not generate a pairing code.'}</p>
              <button
                type="button"
                onClick={() => void generateCode()}
                className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white"
              >
                <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                Try Again
              </button>
            </div>
          )}

          {status === 'paired' && (
            <div className="flex flex-col items-center rounded-2xl border border-emerald-200 bg-emerald-50/70 px-5 py-8 text-center dark:border-emerald-500/25 dark:bg-emerald-950/35">
              <span
                aria-hidden="true"
                className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
              >
                <CheckCircle2 className="h-7 w-7" />
              </span>
              <h2 className="mt-3 font-display text-base font-bold text-slop-ink">Device Paired</h2>
              <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-stone-600 dark:text-stone-300">
                <Smartphone aria-hidden="true" className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{pairedSession?.label || 'Mobile device connected'}</span>
              </p>
              <p className="mt-2 text-[11px] text-stone-500 dark:text-stone-400">
                You can revoke access any time from Signed-In Devices.
              </p>
            </div>
          )}

          {status === 'expired' && (
            <div className="flex flex-col items-center rounded-2xl border border-black/[0.08] bg-slop-panel/60 px-5 py-8 text-center dark:border-white/[0.1]">
              <p className="font-display text-sm font-bold text-slop-ink">Pairing Code Expired</p>
              <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
                Codes expire after a few minutes for security. Generate a fresh one to pair.
              </p>
              <button
                type="button"
                onClick={() => void generateCode(normalizedDraftUrl ?? undefined)}
                className="slop-btn bg-slop-accent mt-4 inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white"
              >
                <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                Generate New Code
              </button>
            </div>
          )}

          {status === 'pending' && pairing && (
            <div className="space-y-4">
              {serverUrlIsLoopback && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-amber-300/80 bg-amber-50/90 px-3 py-2.5 text-xs text-amber-950 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-200"
                >
                  <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <p className="leading-relaxed">
                    Your phone cannot reach <code className="font-mono font-semibold">localhost</code>.
                    Enter your server&apos;s LAN IP or Tailscale address below to update the QR code.
                  </p>
                </div>
              )}

              {/* Crisp dark-on-white QR code regardless of theme mode */}
              <div className="flex flex-col items-center">
                <div className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-black/[0.08]">
                  {qrSvg ? (
                    <svg
                      role="img"
                      aria-label="QR code to pair the SlopMiles mobile app"
                      viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
                      className="block h-52 w-52 sm:h-56 sm:w-56"
                      shapeRendering="crispEdges"
                    >
                      <rect
                        width={qrSvg.viewBoxSize}
                        height={qrSvg.viewBoxSize}
                        fill="#ffffff"
                      />
                      <path d={qrSvg.path} fill="#09090b" />
                    </svg>
                  ) : (
                    <div className="flex h-52 w-52 items-center justify-center text-xs text-stone-500">
                      Enter a valid server URL
                    </div>
                  )}
                </div>

                {pairing.authRequired ? (
                  <div className="mt-2.5 flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 animate-pulse rounded-full bg-slop-accent"
                    />
                    <span>
                      Waiting for scan · expires in{' '}
                      <span className="font-mono-num font-semibold text-slop-ink">
                        {formatCountdown(remainingMs)}
                      </span>
                    </span>
                  </div>
                ) : (
                  <p className="mt-2.5 text-xs text-stone-500 dark:text-stone-400">
                    Sign-in is turned off — scanning fills in your server address automatically.
                  </p>
                )}
              </div>

              {/* Server URL (display or inline editor) */}
              <div className="rounded-xl border border-black/[0.08] bg-slop-panel/60 px-3 py-2.5 dark:border-white/[0.1]">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor={serverUrlInputId}
                    className="text-[0.6875rem] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400"
                  >
                    Server Address
                  </label>
                  {!editingServerUrl && (
                    <button
                      type="button"
                      onClick={() => setEditingServerUrl(true)}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-bold text-slop-accent transition hover:bg-slop-soft-tint"
                    >
                      <Pencil aria-hidden="true" className="h-3 w-3" />
                      Edit
                    </button>
                  )}
                </div>

                {editingServerUrl ? (
                  <div className="mt-1.5 space-y-1">
                    <input
                      id={serverUrlInputId}
                      type="url"
                      value={serverUrlDraft}
                      onChange={(e) => setServerUrlDraft(e.target.value)}
                      placeholder="http://192.168.1.50:3001"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      className="slop-input w-full rounded-lg px-2.5 py-1.5 font-mono text-xs text-slop-ink"
                    />
                    {serverUrlDraft.trim() && !normalizedDraftUrl && (
                      <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                        Enter a valid http:// or https:// address.
                      </p>
                    )}
                  </div>
                ) : (
                  <code className="mt-0.5 block truncate font-mono text-xs font-semibold text-slop-ink">
                    {effectiveServerUrl}
                  </code>
                )}
              </div>

              {/* Manual code fallback */}
              {pairing.code && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-black/[0.08] bg-slop-panel/60 px-3 py-2 dark:border-white/[0.1]">
                  <div className="min-w-0 flex-1">
                    <div className="text-[0.6875rem] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                      Manual Code
                    </div>
                    <code className="block truncate font-mono text-xs font-semibold text-slop-ink">
                      {pairing.code}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy(pairing.code!, 'code', 'manual code')}
                    aria-label="Copy manual code"
                    title="Copy manual code"
                    className="flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-lg text-stone-600 transition hover:bg-black/[0.05] hover:text-slop-ink dark:text-stone-300 dark:hover:bg-white/[0.08]"
                  >
                    {copiedTarget === 'code' ? (
                      <Check
                        aria-hidden="true"
                        className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400"
                      />
                    ) : (
                      <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
          {status === 'pending' && pairing?.authRequired ? (
            <button
              type="button"
              onClick={() => void generateCode(normalizedDraftUrl ?? undefined)}
              className="slop-btn inline-flex items-center gap-1.5 rounded-xl border border-black/[0.09] px-3 py-2 text-xs font-bold text-stone-700 transition hover:bg-slop-panel dark:border-white/[0.12] dark:text-stone-200"
            >
              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
              New Code
            </button>
          ) : (
            <span />
          )}

          <button
            type="button"
            autoFocus={status === 'paired'}
            onClick={() => dialogRef.current?.close()}
            className={`slop-btn rounded-xl px-4 py-2 text-xs font-bold transition ${
              status === 'paired'
                ? 'bg-slop-accent text-white'
                : 'border border-black/[0.09] text-stone-700 hover:bg-slop-panel dark:border-white/[0.12] dark:text-stone-200'
            }`}
          >
            {status === 'paired' ? 'Done' : 'Close'}
          </button>
        </div>
      </div>
    </dialog>
  );
}
