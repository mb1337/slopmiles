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
  getClaudeChatEffort,
  getClaudeChatModel,
  getClaudeCliPath,
  getClaudeEffort,
  getClaudeModel,
  getPiChatModel,
  getPiChatThinkingLevel,
  getPiCliPath,
  getPiModel,
  getPiThinkingLevel,
  getScheduleConfig,
  isCoachEnabled,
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
import {
  getClaudeModelDisplayLabel,
  isClaudeCliInstalled,
  runClaudeWorkspacePrompt,
} from './claudeCli.js';
import {
  type CliRunControls,
  type CliRunDetails,
  CoachRunStoppedError,
  redactSecrets,
} from './cliRuntime.js';
import { assertCoachEnabled, CoachOffError } from './coachSwitch.js';
import { resolveCoachModel } from './modelChoice.js';
import { getPiModelDisplayLabel, isPiCliInstalled, runPiWorkspacePrompt } from './piCli.js';
import { clearUsageLimit, recordUsageLimit, toUsageLimitError } from './usageLimits.js';

export type CoachTaskKind = 'weekly_review' | 'coach_chat' | 'chat_summary' | 'shoe_photo';

/** Small jobs that need no tools: Claude Code gets none, and Codex runs read-only. */
const SIDE_TASKS: ReadonlySet<CoachTaskKind> = new Set(['chat_summary', 'shoe_photo']);

/** Reviews and assessments read weeks of data and can take several minutes. */
const TASK_TIMEOUT_MS: Record<CoachTaskKind, number> = {
  weekly_review: 630_000,
  coach_chat: 330_000,
  /** A chat title or reply summary from a small model; the chat list keeps cut text if this runs out. */
  chat_summary: 90_000,
  /** Shoe details from a photo, in the background. Antigravity opens the file itself, so it takes longest. */
  shoe_photo: 180_000,
};

export interface WorkspacePromptRequest extends CliRunControls {
  task: CoachTaskKind;
  cwd: string;
  prompt: string;
  logLabel: string;
  timeoutMs?: number;
  availability?: Extract<WorkspaceCoachAvailability, { available: true }>;
  /** JSON Schema for the reply. Codex enforces it; other CLIs rely on the prompt asking for JSON. */
  outputSchema?: object;
  /** Photos in `cwd` (JPEG, PNG, GIF or WebP) for the model to look at along with the prompt, in order. */
  imagePaths?: string[];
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
      available: true;
      generatorMode: 'claude_cli';
      model: string;
      reasoningEffort: string;
      modelUsed: string;
      claudeCliPath: string;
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
    case 'claude_cli':
      return 'Claude Code (`claude`)';
  }
}

export function checkWorkspaceCoachAvailability(
  task: CoachTaskKind
): WorkspaceCoachAvailability {
  if (!isCoachEnabled()) {
    return {
      available: false,
      previewModelLabel: 'local-preview (coach off)',
      unavailableError: new CoachOffError().message,
    };
  }
  const provider = getAiProvider();

  switch (provider) {
    case 'antigravity_cli': {
      const agyCliPath = getAgyCliPath();
      const { model, effort: reasoningEffort } = resolveCoachModel(
        provider,
        task === 'weekly_review'
          ? { model: getAgyModel(), effort: getAgyReasoningEffort() }
          : { model: getAgyChatModel(), effort: getAgyChatReasoningEffort() }
      );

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
      const { model, effort: reasoningEffort } = resolveCoachModel(
        provider,
        task === 'weekly_review'
          ? { model: getCodexModel(), effort: getCodexReasoningEffort() }
          : { model: getCodexChatModel(), effort: getCodexChatReasoningEffort() }
      );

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
      const { model, effort: thinkingLevel } = resolveCoachModel(
        provider,
        task === 'weekly_review'
          ? { model: getPiModel(), effort: getPiThinkingLevel() }
          : { model: getPiChatModel(), effort: getPiChatThinkingLevel() }
      );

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

    case 'claude_cli': {
      const claudeCliPath = getClaudeCliPath();
      const { model, effort: reasoningEffort } = resolveCoachModel(
        provider,
        task === 'weekly_review'
          ? { model: getClaudeModel(), effort: getClaudeEffort() }
          : { model: getClaudeChatModel(), effort: getClaudeChatEffort() }
      );

      if (!isClaudeCliInstalled(claudeCliPath)) {
        return {
          available: false,
          previewModelLabel: 'local-preview (claude not found)',
          unavailableError: `Claude Code not found at "${claudeCliPath}". Install it or update its path in Settings.`,
        };
      }

      return {
        available: true,
        generatorMode: 'claude_cli',
        model,
        reasoningEffort,
        modelUsed: getClaudeModelDisplayLabel(model, reasoningEffort),
        claudeCliPath,
      };
    }
  }
}

export async function runWorkspaceCoachPrompt(
  request: WorkspacePromptRequest
): Promise<WorkspacePromptOutcome> {
  assertCoachEnabled();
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
    clearUsageLimit(availability.generatorMode);
    return {
      available: true,
      response,
      generatorMode: availability.generatorMode,
      modelUsed: modelUsed ?? availability.modelUsed,
      runId,
    };
  } catch (err) {
    if (err instanceof CoachRunStoppedError) {
      finishCoachRun(runId, { status: 'stopped', ...details });
      throw err;
    }
    // A spent allowance fails every retry until it resets, so it gets an error that says so.
    const limited = toUsageLimitError(err, availability.generatorMode, {
      displayTimeZone: getScheduleConfig().timezone,
    });
    if (limited) recordUsageLimit(limited);
    const failure = limited ?? err;
    if (failure instanceof Error) failure.message = redactSecrets(failure.message);
    finishCoachRun(runId, {
      status: 'error',
      error: failure instanceof Error ? failure.message : String(failure),
      ...details,
    });
    throw failure;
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
    signal: request.signal,
    onProgress: request.onProgress,
    imagePaths: request.imagePaths,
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
        sideTask: SIDE_TASKS.has(request.task),
        outputSchema: request.outputSchema,
      });
      return { response };
    }
    case 'pi_cli':
      return runPiWorkspacePrompt({
        ...common,
        thinkingLevel: availability.thinkingLevel,
        piCliPath: availability.piCliPath,
      });
    case 'claude_cli':
      return runClaudeWorkspacePrompt({
        ...common,
        effort: availability.reasoningEffort,
        claudeCliPath: availability.claudeCliPath,
        sideTask: SIDE_TASKS.has(request.task),
        outputSchema: request.outputSchema,
      });
  }
}
