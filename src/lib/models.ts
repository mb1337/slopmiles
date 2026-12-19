import type { AiModelInfo, AiProviderMode, AppSettings } from '../../shared/types';

export const DEFAULT_AGY_MODELS: AiModelInfo[] = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini Neon',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini Carbon',
    reasoningEfforts: ['low', 'medium', 'high'],
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini Hydrogen',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    reasoningEfforts: ['low', 'medium', 'high'],
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    reasoningEfforts: ['low', 'medium', 'high'],
  },
];

export const DEFAULT_AGY_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const;

export const DEFAULT_CODEX_MODELS: AiModelInfo[] = [
  {
    id: 'gpt-5.4',
    label: 'GPT-5.4',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'gpt-5.3-codex',
    label: 'GPT-5.3-Codex',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'gpt-5.2-codex',
    label: 'GPT-5.2-Codex',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'gpt-5.1-codex-mini',
    label: 'GPT-5.1-Codex-Mini',
    reasoningEfforts: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
  },
];

export const DEFAULT_CODEX_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const;

export function formatReasoningEffortLabel(effort?: string | null): string {
  const trimmed = (effort ?? '').trim().toLowerCase();
  if (!trimmed) return 'Default';
  if (trimmed === 'xhigh') return 'XHigh';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

// pi has no fixed catalog: its models depend on which providers the user signed in to.
export const DEFAULT_PI_MODELS: AiModelInfo[] = [];

export const DEFAULT_PI_THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

// Claude Code has no command that lists models; these match the server's list.
export const DEFAULT_CLAUDE_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export const DEFAULT_CLAUDE_MODELS: AiModelInfo[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', reasoningEfforts: [...DEFAULT_CLAUDE_EFFORT_LEVELS] },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', reasoningEfforts: [...DEFAULT_CLAUDE_EFFORT_LEVELS] },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', reasoningEfforts: [...DEFAULT_CLAUDE_EFFORT_LEVELS] },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', reasoningEfforts: [...DEFAULT_CLAUDE_EFFORT_LEVELS] },
];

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
  fallbackLevels: readonly string[];
}

/** The model (and effort) setting the active provider uses for one task. */
export interface ProviderModelSlot {
  provider: AiProviderMode;
  displayName: string;
  cliName: string;
  cliAvailable: boolean;
  /** A blank model means "use the CLI's own default model". */
  allowsDefaultModel: boolean;
  fallbackModels: AiModelInfo[];
  model: string;
  modelKey: ModelSettingKey;
  effort: ProviderEffortSlot | null;
}

/** What the blank model and effort options mean for the small model behind chat titles and summaries. */
export const SUMMARY_MODEL_DEFAULT_LABEL = 'Automatic (small model)';
export const SUMMARY_EFFORT_DEFAULT_LABEL = 'Lowest';

/** The small model the active provider uses for chat titles and reply summaries. */
export function getSummaryModelSlot(settings: AppSettings): ProviderModelSlot {
  const provider = settings.aiProvider;
  const base = {
    provider,
    displayName: getProviderDisplayName(provider),
    cliName: getProviderCliName(provider),
    cliAvailable: isProviderCliAvailable(settings, provider),
    allowsDefaultModel: true,
  };
  switch (provider) {
    case 'codex_cli':
      return {
        ...base,
        fallbackModels: DEFAULT_CODEX_MODELS,
        model: settings.codexSummaryModel ?? '',
        modelKey: 'codexSummaryModel',
        effort: {
          label: 'Reasoning Effort',
          value: settings.codexSummaryReasoningEffort ?? '',
          key: 'codexSummaryReasoningEffort',
          fallbackLevels: DEFAULT_CODEX_REASONING_EFFORTS,
        },
      };
    case 'pi_cli':
      return {
        ...base,
        fallbackModels: DEFAULT_PI_MODELS,
        model: settings.piSummaryModel ?? '',
        modelKey: 'piSummaryModel',
        effort: {
          label: 'Thinking Level',
          value: settings.piSummaryThinkingLevel ?? '',
          key: 'piSummaryThinkingLevel',
          fallbackLevels: DEFAULT_PI_THINKING_LEVELS,
        },
      };
    case 'claude_cli':
      return {
        ...base,
        fallbackModels: DEFAULT_CLAUDE_MODELS,
        model: settings.claudeSummaryModel ?? '',
        modelKey: 'claudeSummaryModel',
        effort: {
          label: 'Effort',
          value: settings.claudeSummaryEffort ?? '',
          key: 'claudeSummaryEffort',
          fallbackLevels: DEFAULT_CLAUDE_EFFORT_LEVELS,
        },
      };
    default:
      return {
        ...base,
        fallbackModels: DEFAULT_AGY_MODELS,
        model: settings.agySummaryModel ?? '',
        modelKey: 'agySummaryModel',
        effort: {
          label: 'Reasoning Effort',
          value: settings.agySummaryReasoningEffort ?? '',
          key: 'agySummaryReasoningEffort',
          fallbackLevels: DEFAULT_AGY_REASONING_EFFORTS,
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
        allowsDefaultModel: true,
        fallbackModels: DEFAULT_CODEX_MODELS,
        model: chat ? settings.codexChatModel : settings.codexModel,
        modelKey: chat ? 'codexChatModel' : 'codexModel',
        effort: {
          label: 'Reasoning Effort',
          value: chat ? settings.codexChatReasoningEffort : settings.codexReasoningEffort,
          key: chat ? 'codexChatReasoningEffort' : 'codexReasoningEffort',
          fallbackLevels: DEFAULT_CODEX_REASONING_EFFORTS,
        },
      };
    case 'pi_cli':
      return {
        ...base,
        allowsDefaultModel: true,
        fallbackModels: DEFAULT_PI_MODELS,
        model: chat ? settings.piChatModel : settings.piModel,
        modelKey: chat ? 'piChatModel' : 'piModel',
        effort: {
          label: 'Thinking Level',
          value: chat ? settings.piChatThinkingLevel : settings.piThinkingLevel,
          key: chat ? 'piChatThinkingLevel' : 'piThinkingLevel',
          fallbackLevels: DEFAULT_PI_THINKING_LEVELS,
        },
      };
    case 'claude_cli':
      return {
        ...base,
        allowsDefaultModel: true,
        fallbackModels: DEFAULT_CLAUDE_MODELS,
        model: (chat ? settings.claudeChatModel : settings.claudeModel) ?? '',
        modelKey: chat ? 'claudeChatModel' : 'claudeModel',
        effort: {
          label: 'Effort',
          value: (chat ? settings.claudeChatEffort : settings.claudeEffort) ?? '',
          key: chat ? 'claudeChatEffort' : 'claudeEffort',
          fallbackLevels: DEFAULT_CLAUDE_EFFORT_LEVELS,
        },
      };
    default:
      return {
        ...base,
        allowsDefaultModel: true,
        fallbackModels: DEFAULT_AGY_MODELS,
        model: chat ? settings.agyChatModel : settings.agyModel,
        modelKey: chat ? 'agyChatModel' : 'agyModel',
        effort: {
          label: 'Reasoning Effort',
          value: chat ? settings.agyChatReasoningEffort : settings.agyReasoningEffort,
          key: chat ? 'agyChatReasoningEffort' : 'agyReasoningEffort',
          fallbackLevels: DEFAULT_AGY_REASONING_EFFORTS,
        },
      };
  }
}

export function getDefaultModelOptionLabel(slot: ProviderModelSlot, models: AiModelInfo[]): string {
  const defaultModel = models.find((m) => m.isDefault);
  return defaultModel ? `Default (${defaultModel.label})` : `Default (${slot.displayName})`;
}

function getSupportedEffortLevels(
  slot: ProviderModelSlot,
  modelId: string,
  models: AiModelInfo[]
): string[] {
  if (!slot.effort) return [];
  const selected = models.find((m) => m.id === modelId) ?? models.find((m) => m.isDefault);
  if (selected?.reasoningEfforts !== undefined) {
    return [...selected.reasoningEfforts];
  }
  return [...slot.effort.fallbackLevels];
}

/** Effort levels offered for the slot's selected model, keeping the saved value selectable. */
export function getAvailableEffortLevels(slot: ProviderModelSlot, models: AiModelInfo[]): string[] {
  if (!slot.effort) return [];
  const levels = getSupportedEffortLevels(slot, slot.model, models);
  if (slot.effort.value && !levels.includes(slot.effort.value)) {
    levels.push(slot.effort.value);
  }
  return levels;
}

/** Settings patch to switch models, resetting an effort the new model does not support. */
export function getModelSelectionSettingsPatch(
  slot: ProviderModelSlot,
  nextModel: string,
  models: AiModelInfo[]
): Record<string, string> {
  const patch: Record<string, string> = { [slot.modelKey]: nextModel };
  if (
    slot.effort &&
    slot.effort.value &&
    !getSupportedEffortLevels(slot, nextModel, models).includes(slot.effort.value)
  ) {
    patch[slot.effort.key] = '';
  }
  return patch;
}

export function getActiveReviewModelLabel(settings: AppSettings | null): string | null {
  if (!settings) return null;
  const slot = getProviderModelSlot(settings, 'review');
  if (!slot.allowsDefaultModel) return slot.model || null;
  const base = slot.model.trim() || `${slot.displayName} (default)`;
  const effort = slot.effort?.value.trim();
  return effort ? `${base} (${formatReasoningEffortLabel(effort)})` : base;
}
