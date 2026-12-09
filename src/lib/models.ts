import type { AgyModelInfo, AiProviderMode, AppSettings } from '../../shared/types';

export const DEFAULT_AGY_MODELS: AgyModelInfo[] = [
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
  { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
  { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
];

export const DEFAULT_CODEX_MODELS: AgyModelInfo[] = [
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

export function getProviderDisplayName(provider?: AiProviderMode | null): string {
  return provider === 'codex_cli' ? 'Codex CLI' : 'Antigravity CLI';
}

export function getActiveReviewModelLabel(settings: AppSettings | null): string | null {
  if (!settings) return null;
  if (settings.aiProvider === 'codex_cli') {
    const base = settings.codexModel?.trim() || 'Codex CLI (default)';
    const effort = settings.codexReasoningEffort?.trim();
    return effort ? `${base} (${formatReasoningEffortLabel(effort)})` : base;
  }
  return settings.agyModel ?? null;
}
