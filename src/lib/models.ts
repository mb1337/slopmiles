import {
  EFFORT_LEVELS,
  FALLBACK_AGY_MODELS,
  FALLBACK_CLAUDE_MODELS,
  FALLBACK_CODEX_MODELS,
  resolveEffort,
  resolveModelChoice,
} from '../../shared/aiModels';
import type { AiModelInfo, AiProviderMode, AppSettings } from '../../shared/types';

export function formatReasoningEffortLabel(effort?: string | null): string {
  const trimmed = (effort ?? '').trim().toLowerCase();
  if (trimmed === 'xhigh') return 'XHigh';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function getFallbackModels(provider: AiProviderMode): AiModelInfo[] {
  switch (provider) {
    case 'codex_cli':
      return FALLBACK_CODEX_MODELS;
    case 'pi_cli':
      return [];
    case 'claude_cli':
      return FALLBACK_CLAUDE_MODELS;
    default:
      return FALLBACK_AGY_MODELS;
  }
}

export function getProviderDisplayName(provider?: AiProviderMode | null): string {
  switch (provider) {
    case 'codex_cli':
      return 'Codex CLI';
    case 'pi_cli':
      return 'Pi Agent';
    case 'claude_cli':
      return 'Claude Code';
    default:
      return 'Antigravity CLI';
  }
}

export function getProviderCliName(provider?: AiProviderMode | null): string {
  switch (provider) {
    case 'codex_cli':
      return 'codex';
    case 'pi_cli':
      return 'pi';
    case 'claude_cli':
      return 'claude';
    default:
      return 'agy';
  }
}

export function isProviderCliAvailable(settings: AppSettings, provider: AiProviderMode): boolean {
  switch (provider) {
    case 'codex_cli':
      return settings.codexCliAvailable;
    case 'pi_cli':
      return settings.piCliAvailable;
    case 'claude_cli':
      return settings.claudeCliAvailable ?? false;
    default:
      return settings.agyCliAvailable;
  }
}

type ModelSettingKey =
  | 'agyModel'
  | 'agyChatModel'
  | 'codexModel'
  | 'codexChatModel'
  | 'piModel'
  | 'piChatModel'
  | 'agySummaryModel'
  | 'codexSummaryModel'
  | 'piSummaryModel'
  | 'claudeModel'
  | 'claudeChatModel'
  | 'claudeSummaryModel';
type EffortSettingKey =
  | 'agyReasoningEffort'
  | 'agyChatReasoningEffort'
  | 'codexReasoningEffort'
  | 'codexChatReasoningEffort'
  | 'piThinkingLevel'
  | 'piChatThinkingLevel'
  | 'agySummaryReasoningEffort'
  | 'codexSummaryReasoningEffort'
  | 'piSummaryThinkingLevel'
  | 'claudeEffort'
  | 'claudeChatEffort'
  | 'claudeSummaryEffort';

export interface ProviderEffortSlot {
  /** UI label: Codex calls it reasoning effort, pi calls it thinking level. */
  label: string;
  value: string;
  key: EffortSettingKey;
  fallbackLevels: string[];
}

/** The model (and effort) setting the active provider uses for one task. */
export interface ProviderModelSlot {
  provider: AiProviderMode;
  displayName: string;
  cliName: string;
  cliAvailable: boolean;
  model: string;
  modelKey: ModelSettingKey;
  effort: ProviderEffortSlot;
}

/** The small model the active provider uses for chat titles and reply summaries. */
export function getSummaryModelSlot(settings: AppSettings): ProviderModelSlot {
  const provider = settings.aiProvider;
  const base = {
    provider,
    displayName: getProviderDisplayName(provider),
    cliName: getProviderCliName(provider),
    cliAvailable: isProviderCliAvailable(settings, provider),
  };
  switch (provider) {
    case 'codex_cli':
      return {
        ...base,
        model: settings.codexSummaryModel ?? '',
        modelKey: 'codexSummaryModel',
        effort: {
          label: 'Reasoning Effort',
          value: settings.codexSummaryReasoningEffort ?? '',
          key: 'codexSummaryReasoningEffort',
          fallbackLevels: EFFORT_LEVELS[provider],
        },
      };
    case 'pi_cli':
      return {
        ...base,
        model: settings.piSummaryModel ?? '',
        modelKey: 'piSummaryModel',
        effort: {
          label: 'Thinking Level',
          value: settings.piSummaryThinkingLevel ?? '',
          key: 'piSummaryThinkingLevel',
          fallbackLevels: EFFORT_LEVELS[provider],
        },
      };
    case 'claude_cli':
      return {
        ...base,
        model: settings.claudeSummaryModel ?? '',
        modelKey: 'claudeSummaryModel',
        effort: {
          label: 'Effort',
          value: settings.claudeSummaryEffort ?? '',
          key: 'claudeSummaryEffort',
          fallbackLevels: EFFORT_LEVELS[provider],
        },
      };
    default:
      return {
        ...base,
        model: settings.agySummaryModel ?? '',
        modelKey: 'agySummaryModel',
        effort: {
          label: 'Reasoning Effort',
          value: settings.agySummaryReasoningEffort ?? '',
          key: 'agySummaryReasoningEffort',
          fallbackLevels: EFFORT_LEVELS[provider],
        },
      };
  }
}

export function getProviderModelSlot(
  settings: AppSettings,
  task: 'review' | 'chat'
): ProviderModelSlot {
  const provider = settings.aiProvider;
  const chat = task === 'chat';
  const base = {
    provider,
    displayName: getProviderDisplayName(provider),
    cliName: getProviderCliName(provider),
    cliAvailable: isProviderCliAvailable(settings, provider),
  };

  switch (provider) {
    case 'codex_cli':
      return {
        ...base,
        model: chat ? settings.codexChatModel : settings.codexModel,
        modelKey: chat ? 'codexChatModel' : 'codexModel',
        effort: {
          label: 'Reasoning Effort',
          value: chat ? settings.codexChatReasoningEffort : settings.codexReasoningEffort,
          key: chat ? 'codexChatReasoningEffort' : 'codexReasoningEffort',
          fallbackLevels: EFFORT_LEVELS[provider],
        },
      };
    case 'pi_cli':
      return {
        ...base,
        model: chat ? settings.piChatModel : settings.piModel,
        modelKey: chat ? 'piChatModel' : 'piModel',
        effort: {
          label: 'Thinking Level',
          value: chat ? settings.piChatThinkingLevel : settings.piThinkingLevel,
          key: chat ? 'piChatThinkingLevel' : 'piThinkingLevel',
          fallbackLevels: EFFORT_LEVELS[provider],
        },
      };
    case 'claude_cli':
      return {
        ...base,
        model: (chat ? settings.claudeChatModel : settings.claudeModel) ?? '',
        modelKey: chat ? 'claudeChatModel' : 'claudeModel',
        effort: {
          label: 'Effort',
          value: (chat ? settings.claudeChatEffort : settings.claudeEffort) ?? '',
          key: chat ? 'claudeChatEffort' : 'claudeEffort',
          fallbackLevels: EFFORT_LEVELS[provider],
        },
      };
    default:
      return {
        ...base,
        model: chat ? settings.agyChatModel : settings.agyModel,
        modelKey: chat ? 'agyChatModel' : 'agyModel',
        effort: {
          label: 'Reasoning Effort',
          value: chat ? settings.agyChatReasoningEffort : settings.agyReasoningEffort,
          key: chat ? 'agyChatReasoningEffort' : 'agyReasoningEffort',
          fallbackLevels: EFFORT_LEVELS[provider],
        },
      };
  }
}

/**
 * The slot with a real model and effort. The server already sends both, except for pi before its
 * models are known.
 */
export function resolveSlot(slot: ProviderModelSlot, models: AiModelInfo[]): ProviderModelSlot {
  const { model, effort } = resolveModelChoice(
    models,
    { model: slot.model, effort: slot.effort.value },
    slot.effort.fallbackLevels
  );
  return { ...slot, model, effort: { ...slot.effort, value: effort } };
}

/** Effort levels a model takes; none means it has no effort to choose. */
export function getEffortLevels(
  slot: ProviderModelSlot,
  modelId: string,
  models: AiModelInfo[]
): string[] {
  return models.find((m) => m.id === modelId)?.reasoningEfforts ?? slot.effort.fallbackLevels;
}

/** Settings patch to switch models, moving an effort the new model does not take to one it does. */
export function getModelSelectionSettingsPatch(
  slot: ProviderModelSlot,
  nextModel: string,
  models: AiModelInfo[]
): Record<string, string> {
  const patch: Record<string, string> = { [slot.modelKey]: nextModel };
  const levels = getEffortLevels(slot, nextModel, models);
  if (slot.effort.value && !levels.includes(slot.effort.value)) {
    patch[slot.effort.key] = resolveEffort(levels, slot.effort.value);
  }
  return patch;
}

export function getActiveReviewModelLabel(settings: AppSettings | null): string | null {
  if (!settings) return null;
  const slot = getProviderModelSlot(settings, 'review');
  const base = slot.model.trim() || slot.displayName;
  const effort = slot.effort.value.trim();
  return effort ? `${base} (${formatReasoningEffortLabel(effort)})` : base;
}
