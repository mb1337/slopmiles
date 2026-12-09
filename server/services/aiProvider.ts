import type { AiProviderMode } from '../../shared/types.js';
import {
  getAgyChatModel,
  getAgyCliPath,
  getAgyModel,
  getAiProvider,
  getCodexChatModel,
  getCodexChatReasoningEffort,
  getCodexCliPath,
  getCodexModel,
  getCodexReasoningEffort,
} from '../db.js';
import {
  getModelDisplayLabel,
  isAgyCliInstalled,
  runAgyWorkspacePrompt,
} from './agyCli.js';
import {
  getCodexModelDisplayLabel,
  isCodexCliInstalled,
  runCodexWorkspacePrompt,
} from './codexCli.js';

export type CoachTaskKind = 'weekly_review' | 'coach_chat';

export interface WorkspacePromptRequest {
  task: CoachTaskKind;
  cwd: string;
  prompt: string;
  logLabel: string;
  timeoutMs?: number;
}

export type WorkspacePromptOutcome =
  | {
      available: true;
      response: string;
      generatorMode: AiProviderMode;
      modelUsed: string;
    }
  | {
      available: false;
      previewModelLabel: string;
      unavailableError: string;
    };

export type WorkspaceCoachAvailability =
  | {
      available: true;
      generatorMode: 'antigravity_cli';
      model: string;
      modelUsed: string;
      agyCliPath: string;
    }
  | {
      available: true;
      generatorMode: 'codex_cli';
      model: string;
      reasoningEffort: string;
      modelUsed: string;
      codexCliPath: string;
    }
  | {
      available: false;
      previewModelLabel: string;
      unavailableError: string;
    };

export function getActiveAiProviderLabel(provider: AiProviderMode = getAiProvider()): string {
  switch (provider) {
    case 'codex_cli':
      return 'Codex CLI (`codex`)';
    case 'antigravity_cli':
      return 'Antigravity CLI (`agy`)';
  }
}

export function checkWorkspaceCoachAvailability(
  task: CoachTaskKind
): WorkspaceCoachAvailability {
  const provider = getAiProvider();

  switch (provider) {
    case 'antigravity_cli': {
      const agyCliPath = getAgyCliPath();
      const model = task === 'coach_chat' ? getAgyChatModel() : getAgyModel();

      if (!isAgyCliInstalled(agyCliPath)) {
        return {
          available: false,
          previewModelLabel: 'local-preview (agy CLI not found)',
          unavailableError: `Antigravity CLI not found at "${agyCliPath}". Install agy or update its path in Settings.`,
        };
      }

      return {
        available: true,
        generatorMode: 'antigravity_cli',
        model,
        modelUsed: getModelDisplayLabel(model),
        agyCliPath,
      };
    }

    case 'codex_cli': {
      const codexCliPath = getCodexCliPath();
      const model = task === 'coach_chat' ? getCodexChatModel() : getCodexModel();
      const reasoningEffort =
        task === 'coach_chat' ? getCodexChatReasoningEffort() : getCodexReasoningEffort();

      if (!isCodexCliInstalled(codexCliPath)) {
        return {
          available: false,
          previewModelLabel: 'local-preview (codex CLI not found)',
          unavailableError: `Codex CLI not found at "${codexCliPath}". Install @openai/codex or update its path in Settings.`,
        };
      }

      return {
        available: true,
        generatorMode: 'codex_cli',
        model,
        reasoningEffort,
        modelUsed: getCodexModelDisplayLabel(model, reasoningEffort),
        codexCliPath,
      };
    }
  }
}

export async function runWorkspaceCoachPrompt(
  request: WorkspacePromptRequest
): Promise<WorkspacePromptOutcome> {
  const availability = checkWorkspaceCoachAvailability(request.task);
  if (!availability.available) {
    return availability;
  }

  switch (availability.generatorMode) {
    case 'antigravity_cli': {
      const { response } = await runAgyWorkspacePrompt({
        cwd: request.cwd,
        prompt: request.prompt,
        model: availability.model,
        agyCliPath: availability.agyCliPath,
        timeoutMs: request.timeoutMs,
        logLabel: request.logLabel,
      });

      return {
        available: true,
        response,
        generatorMode: availability.generatorMode,
        modelUsed: availability.modelUsed,
      };
    }

    case 'codex_cli': {
      const { response } = await runCodexWorkspacePrompt({
        cwd: request.cwd,
        prompt: request.prompt,
        model: availability.model,
        reasoningEffort: availability.reasoningEffort,
        codexCliPath: availability.codexCliPath,
        timeoutMs: request.timeoutMs,
        logLabel: request.logLabel,
      });

      return {
        available: true,
        response,
        generatorMode: availability.generatorMode,
        modelUsed: availability.modelUsed,
      };
    }
  }
}
