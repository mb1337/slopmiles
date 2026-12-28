import {
  EFFORT_LEVELS,
  isUnsetModel,
  resolveEffort,
  resolveModelChoice,
  type ModelChoice,
} from '../../shared/aiModels.js';
import type { AiModelInfo, AiProviderMode } from '../../shared/types.js';
import { getKnownAgyModels } from './agyCli.js';
import { getKnownClaudeModels } from './claudeCli.js';
import { getKnownCodexModels } from './codexCli.js';
import { getKnownPiModels, readPiDefaultModel } from './piCli.js';

/** Models a provider's CLI was last seen to offer, without spawning it. */
export function getKnownModels(provider: AiProviderMode): AiModelInfo[] {
  switch (provider) {
    case 'codex_cli':
      return getKnownCodexModels();
    case 'antigravity_cli':
      return getKnownAgyModels();
    case 'pi_cli':
      return getKnownPiModels();
    case 'claude_cli':
      return getKnownClaudeModels();
  }
}

/**
 * The model and effort a review or chat really runs with. Settings and runs both go through here, so
 * the pickers never show a placeholder. The model is blank only when pi has none to offer.
 */
export function resolveCoachModel(provider: AiProviderMode, saved: ModelChoice): ModelChoice {
  const model =
    provider === 'pi_cli' && isUnsetModel(saved.model) ? (readPiDefaultModel() ?? '') : saved.model;
  return resolveModelChoice(getKnownModels(provider), { ...saved, model }, EFFORT_LEVELS[provider]);
}

const SMALL_MODEL_RE = /(?:^|[-_/.:\s])(mini|nano|haiku|flash|lite|small|tiny)(?=$|[-_/.:\s\d])/i;

export function isSmallModelId(modelId: string): boolean {
  return SMALL_MODEL_RE.test(modelId);
}

/** The lowest reasoning level a model takes, from the ones that mean "think little or not at all". */
function lowestEffort(model: AiModelInfo | undefined, fallback: string): string {
  const efforts = model?.reasoningEfforts;
  if (!efforts) return fallback;
  return ['none', 'off', 'minimal', 'low'].find((level) => efforts.includes(level)) ?? efforts[0] ?? '';
}

/** The part of a model id two models must share to be from the same family or provider. */
function familyOf(modelId: string, provider: AiProviderMode): string {
  const id = modelId.trim().toLowerCase();
  if (provider === 'pi_cli') return id.split('/')[0] ?? '';
  return id.split(/[-_/.]/)[0] ?? '';
}

/**
 * The model and reasoning level for titles and summaries: the one chosen in Settings, or else a
 * small model the provider is known to offer, from the chat model's family when there is one,
 * else the chat model itself. A level left blank is the model's lowest.
 */
export function pickSummaryModel(
  chat: { generatorMode: AiProviderMode; model: string },
  setting: ModelChoice,
  knownModels: AiModelInfo[]
): ModelChoice {
  const provider = chat.generatorMode;
  const withEffort = (model: string): ModelChoice => {
    const known = knownModels.find((m) => m.id === model);
    return {
      model,
      effort: setting.effort.trim()
        ? resolveEffort(known?.reasoningEfforts ?? EFFORT_LEVELS[provider], setting.effort)
        : lowestEffort(known, provider === 'pi_cli' ? 'off' : 'low'),
    };
  };

  if (!isUnsetModel(setting.model)) return withEffort(setting.model.trim());

  const chatModel = chat.model.trim() || (provider === 'pi_cli' ? (readPiDefaultModel() ?? '') : '');
  if (chatModel && isSmallModelId(chatModel)) return withEffort(chatModel);

  const small = knownModels.filter((m) => isSmallModelId(m.id));
  const family = chatModel ? familyOf(chatModel, provider) : '';
  const sameFamily = family ? small.find((m) => familyOf(m.id, provider) === family) : undefined;
  // pi lists only providers it can sign in to, so any of them works; other CLIs offer a fixed
  // set, but a small model from another family still beats the full-size chat model.
  const picked = sameFamily ?? small[0];
  return withEffort(picked ? picked.id : chatModel);
}
