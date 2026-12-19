import { useEffect, useState } from 'react';
import type { AiModelInfo, AiProviderMode } from '../../shared/types';
import { api } from './api';
import {
  DEFAULT_AGY_MODELS,
  DEFAULT_CLAUDE_MODELS,
  DEFAULT_CODEX_MODELS,
  DEFAULT_PI_MODELS,
} from './models';

function getDefaultModelsForProvider(provider: AiProviderMode): AiModelInfo[] {
  if (provider === 'codex_cli') return DEFAULT_CODEX_MODELS;
  if (provider === 'pi_cli') return DEFAULT_PI_MODELS;
  if (provider === 'claude_cli') return DEFAULT_CLAUDE_MODELS;
  return DEFAULT_AGY_MODELS;
}

export function useProviderModels(
  provider: AiProviderMode,
  options?: { enabled?: boolean; refreshKey?: string | number }
) {
  const enabled = options?.enabled ?? true;
  const refreshKey = options?.refreshKey;
  const [modelsByProvider, setModelsByProvider] = useState<
    Partial<Record<AiProviderMode, AiModelInfo[]>>
  >({});
  const [liveByProvider, setLiveByProvider] = useState<Partial<Record<AiProviderMode, boolean>>>(
    {}
  );
  const [errorByProvider, setErrorByProvider] = useState<
    Partial<Record<AiProviderMode, string | null>>
  >({});
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setLoading(true);
    api
      .listProviderModels(provider)
      .then((res) => {
        if (!active) return;
        setModelsByProvider((prev) => ({
          ...prev,
          [provider]: res.models.length > 0 ? res.models : getDefaultModelsForProvider(provider),
        }));
        setLiveByProvider((prev) => ({ ...prev, [provider]: res.live }));
        setErrorByProvider((prev) => ({ ...prev, [provider]: res.error ?? null }));
      })
      .catch((err) => {
        if (!active) return;
        setModelsByProvider((prev) => ({
          ...prev,
          [provider]: getDefaultModelsForProvider(provider),
        }));
        setLiveByProvider((prev) => ({ ...prev, [provider]: false }));
        setErrorByProvider((prev) => ({
          ...prev,
          [provider]: err instanceof Error ? err.message : String(err),
        }));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [provider, enabled, refreshKey]);

  return {
    models: modelsByProvider[provider] ?? getDefaultModelsForProvider(provider),
    live: liveByProvider[provider] ?? null,
    error: errorByProvider[provider] ?? null,
    loading,
  };
}
