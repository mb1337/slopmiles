import type { AiProviderMode } from '../../shared/types.js';
import {
  getAgyChatModel,
  getAgyCliPath,
  getAgyModel,
  getAiProvider,
} from '../db.js';
import {
  getModelDisplayLabel,
  isAgyCliInstalled,
  runAgyWorkspacePrompt,
} from './agyCli.js';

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

export async function runWorkspaceCoachPrompt(
  request: WorkspacePromptRequest
): Promise<WorkspacePromptOutcome> {
  const provider = getAiProvider();

  switch (provider) {
    case 'antigravity_cli': {
      const agyCliPath = getAgyCliPath();
      const model =
        request.task === 'coach_chat' ? getAgyChatModel() : getAgyModel();

      if (!isAgyCliInstalled(agyCliPath)) {
        return {
          available: false,
          previewModelLabel: 'local-preview (agy CLI not found)',
          unavailableError: `Antigravity CLI not found at "${agyCliPath}". Install agy or update its path in Settings.`,
        };
      }

      const { response } = await runAgyWorkspacePrompt({
        cwd: request.cwd,
        prompt: request.prompt,
        model,
        agyCliPath,
        timeoutMs: request.timeoutMs,
        logLabel: request.logLabel,
      });

      return {
        available: true,
        response,
        generatorMode: 'antigravity_cli',
        modelUsed: getModelDisplayLabel(model),
      };
    }
  }
}
