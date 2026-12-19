import crypto from 'node:crypto';
import type { AiProviderMode } from '../../shared/types.js';
import {
  finishCoachRun,
  getAgyChatModel,
  getAgyChatReasoningEffort,
  getAgyCliPath,
  getAgyModel,
  getAgyReasoningEffort,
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
  startCoachRun,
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
import type { CliRunDetails } from './cliRuntime.js';
import { getPiModelDisplayLabel, isPiCliInstalled, runPiWorkspacePrompt } from './piCli.js';

export type CoachTaskKind = 'weekly_review' | 'coach_chat' | 'chat_summary';

/** Reviews and assessments read weeks of data and can take several minutes. */
const TASK_TIMEOUT_MS: Record<CoachTaskKind, number> = {
  weekly_review: 630_000,
  coach_chat: 330_000,
  /** A chat title or reply summary from a small model; the chat list keeps cut text if this runs out. */
  chat_summary: 90_000,
};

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
      /** The saved record of this run, so the caller can mark it failed if the output is unusable. */
      runId: string;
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
      reasoningEffort: string;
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
      const model = task === 'weekly_review' ? getAgyModel() : getAgyChatModel();
      const reasoningEffort =
        task === 'weekly_review' ? getAgyReasoningEffort() : getAgyChatReasoningEffort();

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
        reasoningEffort,
        modelUsed: getModelDisplayLabel(model, reasoningEffort),
        agyCliPath,
      };
    }

    case 'codex_cli': {
      const codexCliPath = getCodexCliPath();
      const model = task === 'weekly_review' ? getCodexModel() : getCodexChatModel();
      const reasoningEffort =
        task === 'weekly_review' ? getCodexReasoningEffort() : getCodexChatReasoningEffort();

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
      const model = task === 'weekly_review' ? getPiModel() : getPiChatModel();
      const thinkingLevel =
        task === 'weekly_review' ? getPiThinkingLevel() : getPiChatThinkingLevel();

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

  const runId = crypto.randomUUID();
  const details: CliRunDetails = {};
  startCoachRun({
    id: runId,
    label: request.logLabel,
    provider: availability.generatorMode,
    model: availability.modelUsed,
  });
  try {
    const { response, modelUsed } = await runProviderPrompt(request, availability, details);
    finishCoachRun(runId, { status: 'success', ...details });
    return {
      available: true,
      response,
      generatorMode: availability.generatorMode,
      modelUsed: modelUsed ?? availability.modelUsed,
      runId,
    };
  } catch (err) {
    finishCoachRun(runId, {
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
      ...details,
    });
    throw err;
  }
}

async function runProviderPrompt(
  request: WorkspacePromptRequest,
  availability: Extract<WorkspaceCoachAvailability, { available: true }>,
  details: CliRunDetails
): Promise<{ response: string; modelUsed?: string }> {
  const common = {
    cwd: request.cwd,
    prompt: request.prompt,
    model: availability.model,
    timeoutMs: request.timeoutMs ?? TASK_TIMEOUT_MS[request.task],
    logLabel: request.logLabel,
    details,
  };
  switch (availability.generatorMode) {
    case 'antigravity_cli': {
      const { response } = await runAgyWorkspacePrompt({
        ...common,
        reasoningEffort: availability.reasoningEffort,
        agyCliPath: availability.agyCliPath,
      });
      return { response };
    }
    case 'codex_cli': {
      const { response } = await runCodexWorkspacePrompt({
        ...common,
        reasoningEffort: availability.reasoningEffort,
        codexCliPath: availability.codexCliPath,
      });
      return { response };
    }
    case 'pi_cli':
      return runPiWorkspacePrompt({
        ...common,
        thinkingLevel: availability.thinkingLevel,
        piCliPath: availability.piCliPath,
      });
  }
}
