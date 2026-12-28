import type { AiModelInfo, AiProviderMode } from './types.js';

const EFFORTS = ['low', 'medium', 'high', 'xhigh'];

/** Efforts offered for a model whose CLI doesn't say which it takes. */
export const EFFORT_LEVELS: Record<AiProviderMode, string[]> = {
  antigravity_cli: EFFORTS,
  codex_cli: EFFORTS,
  claude_cli: EFFORTS,
  // pi clamps its thinking levels to what each model supports.
  pi_cli: ['off', 'minimal', ...EFFORTS],
};

/**
 * Stand-ins for a coach CLI that hasn't listed its own models yet: not installed, signed out, or not
 * answering. Every CLI is asked for its real list, so these don't have to keep up with new models.
 * pi has none: its models depend on which providers the user signed in to.
 * `AIProvider.fallbackModels` in the iOS app has the same lists.
 */
export const FALLBACK_AGY_MODELS: AiModelInfo[] = [
  { id: 'gemini-4-neon', label: 'Gemini Neon', reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-carbon', label: 'Gemini Carbon', reasoningEfforts: ['low', 'medium', 'high'] },
  { id: 'gemini-helium', label: 'Gemini Helium', reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-hydrogen', label: 'Gemini Hydrogen', reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', reasoningEfforts: ['low', 'medium', 'high'] },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', reasoningEfforts: ['low', 'medium', 'high'] },
];

export const FALLBACK_CODEX_MODELS: AiModelInfo[] = [
  { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', reasoningEfforts: EFFORTS, defaultReasoningEffort: 'low' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', reasoningEfforts: EFFORTS, defaultReasoningEffort: 'low' },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', reasoningEfforts: EFFORTS, defaultReasoningEffort: 'low' },
  { id: 'gpt-6-luna', label: 'GPT-6-Luna', reasoningEfforts: EFFORTS, defaultReasoningEffort: 'medium' },
];

export const FALLBACK_CLAUDE_MODELS: AiModelInfo[] = [
  { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', reasoningEfforts: EFFORTS },
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', reasoningEfforts: EFFORTS },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', reasoningEfforts: EFFORTS },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', reasoningEfforts: EFFORTS },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', reasoningEfforts: EFFORTS },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', reasoningEfforts: EFFORTS },
];

/** Efforts deliberately not offered for any CLI: more than coaching needs. Codex has the last two. */
const HIDDEN_EFFORTS = ['max', 'ultra', 'persistent'];

export function withoutHiddenEfforts(models: AiModelInfo[]): AiModelInfo[] {
  return models.map((model) =>
    model.reasoningEfforts
      ? { ...model, reasoningEfforts: model.reasoningEfforts.filter((level) => !HIDDEN_EFFORTS.includes(level)) }
      : model
  );
}

export interface ModelChoice {
  model: string;
  effort: string;
}

/** Whether a saved model names no real one. "default" was once a way to say "let the CLI pick". */
export function isUnsetModel(model: string): boolean {
  return /^(default)?$/i.test(model.trim());
}

const EFFORT_ORDER = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/**
 * The effort a model runs with, out of the levels it takes. A saved level it doesn't take becomes
 * the highest one below it; with none saved it is the preferred one, else medium.
 */
export function resolveEffort(levels: string[], saved: string, preferred?: string): string {
  const wanted = saved.trim().toLowerCase();
  if (levels.includes(wanted)) return wanted;
  if (wanted) {
    const rank = EFFORT_ORDER.includes(wanted) ? EFFORT_ORDER.indexOf(wanted) : EFFORT_ORDER.length;
    const below = EFFORT_ORDER.slice(0, rank).filter((level) => levels.includes(level));
    return below.at(-1) ?? levels[0] ?? '';
  }
  if (preferred && levels.includes(preferred)) return preferred;
  return levels.includes('medium') ? 'medium' : (levels[0] ?? '');
}

/**
 * The real model and effort behind a saved choice. With no model saved it is the CLI's default, else
 * the first it lists. The iOS app does the same in `ProviderModelSlot.resolved`.
 */
export function resolveModelChoice(
  models: AiModelInfo[],
  saved: ModelChoice,
  fallbackLevels: string[]
): ModelChoice {
  const model = isUnsetModel(saved.model)
    ? (models.find((m) => m.isDefault) ?? models[0])?.id ?? ''
    : saved.model.trim();
  const known = models.find((m) => m.id === model);
  return {
    model,
    effort: resolveEffort(
      known?.reasoningEfforts ?? fallbackLevels,
      saved.effort,
      known?.defaultReasoningEffort
    ),
  };
}
