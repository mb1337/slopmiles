import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AiProviderMode,
  AppSettings,
  HarnessInfo,
} from '../../shared/types';
import { api, AuthRequiredError } from './api';

export function getHarnessSignInCommand(provider: AiProviderMode, inDocker: boolean): string {
  switch (provider) {
    case 'antigravity_cli':
      return inDocker ? 'docker compose exec -it slopmiles agy' : 'agy login';
    case 'codex_cli':
      return inDocker
        ? 'docker compose exec -it slopmiles codex login --device-auth'
        : 'codex login --device-auth';
    case 'pi_cli':
      return inDocker
        ? 'docker compose exec -it slopmiles pi auth login <provider> --no-browser'
        : 'pi auth login <provider>';
    case 'claude_cli':
      return inDocker ? 'docker compose exec -it slopmiles claude auth login' : 'claude auth login';
  }
}

export function getHarnessSignInHint(provider: AiProviderMode): string {
  switch (provider) {
    case 'antigravity_cli':
      return 'Sign in with your Google AI Pro account in the server terminal.';
    case 'codex_cli':
      return 'Sign in with ChatGPT in the server terminal (or set OPENAI_API_KEY in .env).';
    case 'pi_cli':
      return 'Sign in to any provider pi supports (e.g. openrouter, openai-codex) or set its API key in .env.';
    case 'claude_cli':
      return 'Sign in with your Claude plan in the server terminal (or `claude auth login --console` for API billing).';
  }
}

export interface UseHarnessesOptions {
  enabled: boolean;
  onSettingsUpdated?: (next: AppSettings) => void;
  onJobFinished?: (harness: HarnessInfo) => void;
}

export function useHarnesses({
  enabled,
  onSettingsUpdated,
  onJobFinished,
}: UseHarnessesOptions) {
  const [harnesses, setHarnesses] = useState<HarnessInfo[]>([]);
  const [inDocker, setInDocker] = useState(false);
  const [loading, setLoading] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSettingsUpdatedRef = useRef(onSettingsUpdated);
  onSettingsUpdatedRef.current = onSettingsUpdated;
  const onJobFinishedRef = useRef(onJobFinished);
  onJobFinishedRef.current = onJobFinished;

  const prevRunningRef = useRef<Set<AiProviderMode>>(new Set());
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const applyHarnesses = useCallback(async (nextList: HarnessInfo[]) => {
    const prevRunning = prevRunningRef.current;
    const nextRunning = new Set<AiProviderMode>();
    const newlyFinished: HarnessInfo[] = [];

    for (const item of nextList) {
      if (item.job?.status === 'running') {
        nextRunning.add(item.provider);
      } else if (prevRunning.has(item.provider)) {
        newlyFinished.push(item);
      }
    }
    prevRunningRef.current = nextRunning;
    setHarnesses(nextList);

    if (newlyFinished.length > 0) {
      try {
        const refreshedSettings = await api.getSettings();
        if (isMountedRef.current) {
          onSettingsUpdatedRef.current?.(refreshedSettings);
        }
      } catch {
        // ignore transient errors; caller can still refresh
      }
      if (isMountedRef.current) {
        for (const item of newlyFinished) {
          onJobFinishedRef.current?.(item);
        }
      }
    }
  }, []);

  const refresh = useCallback(
    async (options?: { checkUpdates?: boolean; silent?: boolean }) => {
      if (!options?.silent) {
        if (options?.checkUpdates) setCheckingUpdates(true);
        else setLoading(true);
      }
      try {
        const res = await api.getHarnesses({ checkUpdates: options?.checkUpdates });
        if (!isMountedRef.current) return;
        setInDocker(res.inDocker);
        setError(null);
        await applyHarnesses(res.harnesses);
      } catch (err) {
        if (err instanceof AuthRequiredError) return;
        if (isMountedRef.current && !options?.silent) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (isMountedRef.current && !options?.silent) {
          setLoading(false);
          setCheckingUpdates(false);
        }
      }
    },
    [applyHarnesses]
  );

  useEffect(() => {
    if (!enabled) return;
    void refresh();
  }, [enabled, refresh]);

  const anyRunning = harnesses.some((h) => h.job?.status === 'running');

  useEffect(() => {
    if (!enabled || !anyRunning) return;
    const timer = window.setInterval(() => {
      void refresh({ silent: true });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [enabled, anyRunning, refresh]);

  const install = useCallback(
    async (provider: AiProviderMode, options?: { select?: boolean }) => {
      setError(null);
      const res = await api.installHarness(provider, options);
      if (!isMountedRef.current) return res;
      onSettingsUpdatedRef.current?.(res.settings);
      await applyHarnesses(res.harnesses);
      return res;
    },
    [applyHarnesses]
  );

  const update = useCallback(
    async (provider: AiProviderMode) => {
      setError(null);
      const res = await api.updateHarness(provider);
      if (!isMountedRef.current) return res;
      onSettingsUpdatedRef.current?.(res.settings);
      await applyHarnesses(res.harnesses);
      return res;
    },
    [applyHarnesses]
  );

  const uninstall = useCallback(
    async (provider: AiProviderMode) => {
      setError(null);
      const res = await api.uninstallHarness(provider);
      if (!isMountedRef.current) return res;
      onSettingsUpdatedRef.current?.(res.settings);
      await applyHarnesses(res.harnesses);
      return res;
    },
    [applyHarnesses]
  );

  const getHarness = useCallback(
    (provider: AiProviderMode) => harnesses.find((h) => h.provider === provider),
    [harnesses]
  );

  return {
    harnesses,
    inDocker,
    loading,
    checkingUpdates,
    anyRunning,
    error,
    refresh,
    install,
    update,
    uninstall,
    getHarness,
  };
}
