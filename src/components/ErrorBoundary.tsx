import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ui] Uncaught render error:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    const message = this.state.error.message || 'An unexpected error occurred.';
    return (
      <main className="flex min-h-dvh items-center justify-center bg-slop-ground px-4 py-10 text-slop-ink">
        <div className="w-full max-w-md rounded-2xl border border-black/[0.08] bg-slop-panel p-6 shadow-sm dark:border-white/[0.1]">
          <h1 className="font-display text-xl font-bold text-slop-ink">Something went wrong</h1>
          <p className="mt-2 text-sm leading-relaxed text-stone-600 dark:text-stone-400">
            SlopMiles hit an unexpected error while rendering this screen. Reloading usually fixes
            it (especially right after a server update).
          </p>
          <details className="mt-4 rounded-xl border border-black/[0.06] bg-black/[0.02] px-3 py-2 text-xs text-stone-600 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-stone-400">
            <summary className="cursor-pointer font-semibold text-slop-ink">Error details</summary>
            <pre className="mt-2 whitespace-pre-wrap break-words font-mono-num text-[11px]">
              {message}
            </pre>
          </details>
          <div className="mt-5 flex items-center gap-3">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-xl bg-slop-accent px-4 py-2 text-sm font-bold text-white transition hover:opacity-90"
            >
              Reload SlopMiles
            </button>
          </div>
        </div>
      </main>
    );
  }
}
