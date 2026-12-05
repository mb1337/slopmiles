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
  runAgyStructuredPrompt,
} from './agyCli.js';

export type CoachTaskKind = 'weekly_review' | 'coach_chat';

export interface StructuredPromptRequest {
  task: CoachTaskKind;
  prompt: string;
  jsonSchema: Record<string, unknown>;
  schemaFilename: string;
  logLabel: string;
}

export type StructuredPromptOutcome<T> =
  | {
      available: true;
      data: T;
      generatorMode: AiProviderMode;
      modelUsed: string;
    }
  | {
      available: false;
      previewModelLabel: string;
      unavailableError: string;
    };

export async function runStructuredCoachPrompt<T>(
  request: StructuredPromptRequest
): Promise<StructuredPromptOutcome<T>> {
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

      const { data } = await runAgyStructuredPrompt<T>({
        prompt: request.prompt,
        jsonSchema: request.jsonSchema,
        model,
        agyCliPath,
        schemaFilename: request.schemaFilename,
        logLabel: request.logLabel,
      });

      return {
        available: true,
        data,
        generatorMode: 'antigravity_cli',
        modelUsed: getModelDisplayLabel(model),
      };
    }
  }
}
