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
  getPiChatModel,
  getPiChatThinkingLevel,
  getPiCliPath,
  getPiModel,
  getPiThinkingLevel,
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
import { getPiModelDisplayLabel, isPiCliInstalled, runPiWorkspacePrompt } from './piCli.js';

export type CoachTaskKind = 'weekly_review' | 'coach_chat';

export interface WorkspacePromptRequest {
  task: CoachTaskKind;
  cwd: string;
  prompt: string;
  logLabel: string;
  timeoutMs?: number;
  availability?: Extract<WorkspaceCoachAvailability, { available: true }>;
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
      available: true;
      generatorMode: 'pi_cli';
      model: string;
      thinkingLevel: string;
      modelUsed: string;
      piCliPath: string;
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
    case 'pi_cli':
      return 'Pi Agent (`pi`)';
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

    case 'pi_cli': {
      const piCliPath = getPiCliPath();
      const model = task === 'coach_chat' ? getPiChatModel() : getPiModel();
      const thinkingLevel =
        task === 'coach_chat' ? getPiChatThinkingLevel() : getPiThinkingLevel();

      if (!isPiCliInstalled(piCliPath)) {
        return {
          available: false,
          previewModelLabel: 'local-preview (pi not found)',
          unavailableError: `Pi Agent not found at "${piCliPath}". Install @earendil-works/pi-coding-agent or update its path in Settings.`,
        };
      }

      return {
        available: true,
        generatorMode: 'pi_cli',
        model,
        thinkingLevel,
        modelUsed: getPiModelDisplayLabel(model, thinkingLevel),
        piCliPath,
      };
    }
  }
}

export async function runWorkspaceCoachPrompt(
  request: WorkspacePromptRequest
): Promise<WorkspacePromptOutcome> {
  const availability = request.availability ?? checkWorkspaceCoachAvailability(request.task);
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

    case 'pi_cli': {
      const { response, modelUsed } = await runPiWorkspacePrompt({
        cwd: request.cwd,
        prompt: request.prompt,
        model: availability.model,
        thinkingLevel: availability.thinkingLevel,
        piCliPath: availability.piCliPath,
        timeoutMs: request.timeoutMs,
        logLabel: request.logLabel,
      });

      return {
        available: true,
        response,
        generatorMode: availability.generatorMode,
        modelUsed: modelUsed ?? availability.modelUsed,
      };
    }
  }
}
