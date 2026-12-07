import { useEffect, useId, useRef, useState } from 'react';
import { Check, Copy, KeyRound, Lock, RefreshCw, Terminal } from 'lucide-react';
import { api } from '../lib/api';
import { copyTextToClipboard } from '../lib/browser';
import { getStoredThemeColor, getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { MascotImage } from './MascotImage';

interface LoginViewProps {
  initialError?: string | null;
  onAuthenticated: () => void;
}

function extractCodeFromInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('code=')) {
    try {
      const url = new URL(trimmed, window.location.origin);
      const param = url.searchParams.get('code');
      if (param) return param.trim();
    } catch {
      // fall through to raw input
    }
  }
  return trimmed;
}

export function LoginView({ initialError, onAuthenticated }: LoginViewProps) {
  const codeInputId = useId();
  const errorId = useId();
  const codeInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [codeInput, setCodeInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [copyStatusMessage, setCopyStatusMessage] = useState('');

  const resolvedMode = useResolvedThemeMode();
  const palette = getThemePalette(getStoredThemeColor(), resolvedMode);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copyCommand = async (cmd: string, label: string) => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    const ok = await copyTextToClipboard(cmd);
    if (ok) {
      setCopiedCmd(cmd);
      setCopyStatusMessage(`Copied ${label} command`);
    } else {
      setCopiedCmd(null);
      setCopyStatusMessage(`Copy failed for ${label} command`);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopiedCmd((curr) => (curr === cmd ? null : curr));
      setCopyStatusMessage('');
    }, 2000);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const code = extractCodeFromInput(codeInput);
    if (!code) {
      setError('Enter a one-time login code or paste a full magic link.');
      codeInputRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.redeemAuthCode(code);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      codeInputRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  const cliLocal = 'npm run auth:link';
  const cliDocker = 'docker compose exec slopmiles npm run auth:link';

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slop-ground px-4 py-10 text-slop-ink">
      <div className="w-full max-w-md space-y-8">
        <div className="flex flex-col items-center text-center">
          <div
            className="mb-3 h-16 w-16 overflow-hidden rounded-2xl"
            style={{ backgroundColor: palette.highlight }}
          >
            <MascotImage
              src={palette.mascotSrc}
              avifSrc={palette.mascotAvifSrc}
              alt=""
              ariaHidden={true}
            />
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slop-ink">
            Slop<span className="text-slop-accent">Miles</span>
          </h1>
          <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
            Sign in with a one-time magic link from your server terminal.
          </p>
        </div>

        <div className="space-y-6 border-t border-black/[0.08] pt-6 dark:border-white/[0.1]">
          {error && (
            <div
              id={errorId}
              role="alert"
              className="rounded-xl border border-rose-200 border-l-3 border-l-rose-500 bg-rose-50/80 px-3.5 py-2.5 text-xs font-semibold text-rose-900 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/50 dark:text-rose-200"
            >
              {error}
            </div>
          )}

          <div className="space-y-2.5">
            <h2 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-stone-600 dark:text-stone-400">
              <Terminal aria-hidden="true" className="h-3.5 w-3.5 text-slop-accent" />
              Generate a One-Time Login Link
            </h2>
            <p className="text-xs leading-relaxed text-stone-600 dark:text-stone-400">
              Run this on your SlopMiles host and open the printed link to sign in automatically:
            </p>

            <span role="status" aria-live="polite" className="sr-only">
              {copyStatusMessage}
            </span>

            <div className="divide-y divide-black/[0.07] rounded-xl border border-black/[0.08] bg-slop-panel dark:divide-white/[0.08] dark:border-white/[0.1]">
              {[
                { label: 'Docker', cmd: cliDocker },
                { label: 'Local', cmd: cliLocal },
              ].map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-2 px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[0.6875rem] font-bold uppercase tracking-wider text-stone-600 dark:text-stone-400">
                      {item.label}
                    </div>
                    <code className="block truncate font-mono text-xs font-semibold text-slop-ink">
                      {item.cmd}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyCommand(item.cmd, item.label)}
                    aria-label={`Copy ${item.label} command`}
                    title={`Copy ${item.label} command`}
                    className="flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-lg text-stone-600 transition hover:bg-black/[0.05] hover:text-slop-ink dark:text-stone-300 dark:hover:bg-white/[0.08]"
                  >
                    {copiedCmd === item.cmd ? (
                      <Check aria-hidden="true" className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="relative flex items-center py-0.5">
            <div className="flex-grow border-t border-black/[0.08] dark:border-white/[0.1]" />
            <span className="mx-3 shrink-0 text-[0.6875rem] font-bold uppercase tracking-wider text-stone-600 dark:text-stone-400">
              or paste code
            </span>
            <div className="flex-grow border-t border-black/[0.08] dark:border-white/[0.1]" />
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-3">
            <div>
              <label
                htmlFor={codeInputId}
                className="mb-1 flex items-center gap-1.5 text-xs font-bold text-stone-700 dark:text-stone-300"
              >
                <KeyRound aria-hidden="true" className="h-3.5 w-3.5 text-slop-accent" />
                One-Time Code or Login URL
              </label>
              <input
                ref={codeInputRef}
                id={codeInputId}
                name="code"
                type="text"
                required
                autoComplete="one-time-code"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="go"
                aria-invalid={Boolean(error)}
                aria-describedby={error ? errorId : undefined}
                value={codeInput}
                onChange={(e) => {
                  setCodeInput(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Paste code or full magic link..."
                className="slop-input w-full rounded-xl px-3.5 py-2.5 font-mono text-base text-slop-ink placeholder:font-sans placeholder:text-stone-500 dark:placeholder:text-stone-400 sm:text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="slop-btn bg-slop-accent flex min-h-11 w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-bold text-white disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <RefreshCw aria-hidden="true" className="h-4 w-4 animate-spin" />
                  Signing in...
                </>
              ) : (
                <>
                  <Lock aria-hidden="true" className="h-4 w-4" />
                  Sign In
                </>
              )}
            </button>
          </form>
        </div>
      </div>
    </main>
  );
}
