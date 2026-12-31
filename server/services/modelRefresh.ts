import type { AiModelInfo, AiProviderMode } from '../../shared/types.js';
import {
  getAgyCliPath,
  getAiProvider,
  getClaudeCliPath,
  getCodexCliPath,
  getPiCliPath,
  isCoachEnabled,
} from '../db.js';
import { isAgyCliInstalled, listAgyModels } from './agyCli.js';
import { isClaudeCliInstalled, listClaudeModels } from './claudeCli.js';
import { isCodexCliInstalled, listCodexModels } from './codexCli.js';
import { isPiCliInstalled, listPiModels } from './piCli.js';

const REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;

export interface ProviderModelList {
  models: AiModelInfo[];
  /** The CLI is signed in, so its models can be used. */
  live: boolean;
  error?: string;
}

/** Asks a provider's CLI which models it offers. The answer is remembered for coach runs too. */
export function listProviderModels(provider: AiProviderMode): Promise<ProviderModelList> {
  switch (provider) {
    case 'antigravity_cli':
      return listAgyModels(getAgyCliPath());
    case 'codex_cli':
      return listCodexModels(getCodexCliPath());
    case 'pi_cli':
      return listPiModels(getPiCliPath());
    case 'claude_cli':
      return listClaudeModels(getClaudeCliPath());
  }
}

function isProviderInstalled(provider: AiProviderMode): boolean {
  switch (provider) {
    case 'antigravity_cli':
      return isAgyCliInstalled(getAgyCliPath());
    case 'codex_cli':
      return isCodexCliInstalled(getCodexCliPath());
    case 'pi_cli':
      return isPiCliInstalled(getPiCliPath());
    case 'claude_cli':
      return isClaudeCliInstalled(getClaudeCliPath());
  }
}

let refreshTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Keeps the selected CLI's models current without anyone opening a model picker: a scheduled review
 * or a chat title needs them to pick a small model and to know which efforts a model takes.
 */
export function startModelRefresh(): void {
  const refresh = async () => {
    // Without a coach, the CLIs are only asked when the athlete sets one up.
    if (!isCoachEnabled()) return;
    try {
      const provider = getAiProvider();
      if (!isProviderInstalled(provider)) return;
      const { error } = await listProviderModels(provider);
      if (error) console.warn(`[models] Could not refresh ${provider} models: ${error}`);
    } catch (err) {
      console.warn('[models] Could not refresh models:', err instanceof Error ? err.message : err);
    }
  };
  void refresh();
  refreshTimer ??= setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
  refreshTimer.unref();
}

export function stopModelRefresh(): void {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
}
