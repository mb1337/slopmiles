import { useEffect, useState } from 'react';
import type { AiModelInfo, AiProviderMode } from '../../shared/types';
import { api } from './api';
import { getFallbackModels } from './models';

/** How long a list from a signed-in CLI is used before asking again. */
const FRESH_MS = 10 * 60 * 1000;
/** How often a visible page checks: a CLI that couldn't answer is asked again each time. */
const CHECK_INTERVAL_MS = 60 * 1000;

/**
 * The models a provider's CLI offers. Refreshes itself while the page is visible and on return to
 * it, so new models, or a sign-in finished in a terminal, show up on their own.
 */
export function useProviderModels(provider: AiProviderMode, options?: { enabled?: boolean }) {
  const enabled = options?.enabled ?? true;
  const [modelsByProvider, setModelsByProvider] = useState<
    Partial<Record<AiProviderMode, AiModelInfo[]>>
  >({});
  const [liveByProvider, setLiveByProvider] = useState<Partial<Record<AiProviderMode, boolean>>>(
    {}
  );
  const [errorByProvider, setErrorByProvider] = useState<
    Partial<Record<AiProviderMode, string | null>>
  >({});

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let loading = false;
    let live = false;
    let loadedAt = 0;

    const load = async () => {
      loading = true;
      let error: string | null = null;
      try {
        const res = await api.listProviderModels(provider);
        live = res.live;
        error = res.error ?? null;
        if (active) {
          setModelsByProvider((prev) => ({
            ...prev,
            [provider]: res.models.length > 0 ? res.models : getFallbackModels(provider),
          }));
        }
      } catch (err) {
        // Keeps the models the server sent before, if any.
        live = false;
        error = err instanceof Error ? err.message : String(err);
      }
      loading = false;
      loadedAt = Date.now();
      if (!active) return;
      setLiveByProvider((prev) => ({ ...prev, [provider]: live }));
      setErrorByProvider((prev) => ({ ...prev, [provider]: error }));
    };
    const refreshIfStale = () => {
      if (loading || document.visibilityState !== 'visible' || !navigator.onLine) return;
      if (live && Date.now() - loadedAt < FRESH_MS) return;
      void load();
    };

    void load();
    const timer = window.setInterval(refreshIfStale, CHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', refreshIfStale);
    window.addEventListener('focus', refreshIfStale);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshIfStale);
      window.removeEventListener('focus', refreshIfStale);
    };
  }, [provider, enabled]);

  return {
    models: modelsByProvider[provider] ?? getFallbackModels(provider),
    live: liveByProvider[provider] ?? null,
    error: errorByProvider[provider] ?? null,
  };
}
