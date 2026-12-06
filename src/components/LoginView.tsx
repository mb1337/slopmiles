import { useState } from 'react';
import { Check, Copy, KeyRound, Lock, RefreshCw, Terminal } from 'lucide-react';
import { api } from '../lib/api';
import { getStoredThemeColor, getThemePalette, useResolvedThemeMode } from '../lib/themes';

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
  const [codeInput, setCodeInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  const resolvedMode = useResolvedThemeMode();
  const palette = getThemePalette(getStoredThemeColor(), resolvedMode);

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(cmd);
      setTimeout(() => setCopiedCmd((curr) => (curr === cmd ? null : curr)), 2000);
    } catch {
      // ignore clipboard errors on non-HTTPS LAN origins
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = extractCodeFromInput(codeInput);
    if (!code || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.redeemAuthCode(code);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const cliLocal = 'npm run auth:link';
  const cliDocker = 'docker compose exec slopmiles npm run auth:link';

  return (
    <div className="flex min-h-screen items-center justify-center bg-slop-canvas px-4 py-10 text-slop-ink">
      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <div
            className="mb-3 h-16 w-16 overflow-hidden rounded-3xl shadow-sm"
            style={{ backgroundColor: palette.highlight }}
          >
            <img
              src={palette.mascotSrc}
              alt="SlopMiles mascot"
              className="h-full w-full scale-105 object-cover"
            />
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slop-ink">
            Slop<span className="text-slop-accent">Miles</span>
          </h1>
          <p className="mt-1 text-sm text-stone-500 dark:text-stone-400">
            Sign in with a one-time magic link from your server terminal.
          </p>
        </div>

        <div className="slop-surface space-y-5 rounded-3xl p-6 shadow-sm">
          {error && (
            <div className="rounded-2xl bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-900 dark:bg-rose-950/60 dark:text-rose-200">
              {error}
            </div>
          )}

          <div className="space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
              <Terminal className="h-3.5 w-3.5 text-slop-accent" />
              Generate a One-Time Login Link
            </div>
            <p className="text-xs leading-relaxed text-stone-600 dark:text-stone-400">
              Run this on your SlopMiles host and open the printed link to sign in automatically:
            </p>

            <div className="space-y-2">
              {[
                { label: 'Docker', cmd: cliDocker },
                { label: 'Local', cmd: cliLocal },
              ].map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-2 rounded-2xl bg-slop-surface-subtle px-3 py-2 ring-1 ring-black/[0.06] dark:ring-white/[0.08]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400 dark:text-stone-500">
                      {item.label}
                    </div>
                    <code className="block truncate font-mono text-xs font-semibold text-slop-ink">
                      {item.cmd}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyCommand(item.cmd)}
                    title={`Copy ${item.label} command`}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slop-surface text-stone-500 shadow-2xs transition hover:text-slop-ink dark:text-stone-400"
                  >
                    {copiedCmd === item.cmd ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="relative flex items-center py-0.5">
            <div className="flex-grow border-t border-black/[0.07] dark:border-white/[0.08]" />
            <span className="mx-3 shrink-0 text-[11px] font-bold uppercase tracking-wider text-stone-400 dark:text-stone-500">
              or paste code
            </span>
            <div className="flex-grow border-t border-black/[0.07] dark:border-white/[0.08]" />
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
            <div>
              <label
                htmlFor="slopmiles-login-code"
                className="mb-1 flex items-center gap-1.5 text-xs font-bold text-stone-700 dark:text-stone-300"
              >
                <KeyRound className="h-3.5 w-3.5 text-slop-accent" />
                One-Time Code or Login URL
              </label>
              <input
                id="slopmiles-login-code"
                type="text"
                autoComplete="one-time-code"
                spellCheck={false}
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                placeholder="Paste code or full magic link..."
                className="slop-input w-full rounded-2xl px-3.5 py-2.5 font-mono text-sm text-slop-ink placeholder:font-sans placeholder:text-stone-400 dark:placeholder:text-stone-500"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || !codeInput.trim()}
              className="slop-btn bg-slop-accent flex w-full items-center justify-center gap-2 rounded-2xl py-2.5 text-sm font-bold text-white shadow-2xs disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin" />
                  Signing in...
                </>
              ) : (
                <>
                  <Lock className="h-4 w-4" />
                  Sign In
                </>
              )}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
