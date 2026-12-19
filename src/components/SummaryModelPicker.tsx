import type { AppSettings } from '../../shared/types';
import {
  SUMMARY_EFFORT_DEFAULT_LABEL,
  SUMMARY_MODEL_DEFAULT_LABEL,
  getModelSelectionSettingsPatch,
  getSummaryModelSlot,
} from '../lib/models';
import { useProviderModels } from '../lib/useProviderModels';
import { ModelPicker } from './ModelPicker';

/** The small model (and its effort) that writes chat titles and the summaries under them. */
export function SummaryModelPicker({
  settings,
  onSave,
}: {
  settings: AppSettings;
  onSave: (patch: Record<string, string>) => Promise<void> | void;
}) {
  const slot = getSummaryModelSlot(settings);
  const { models } = useProviderModels(slot.provider, { enabled: slot.cliAvailable });

  return (
    <div className="max-w-xl">
      <span className="block text-xs font-bold text-stone-700 dark:text-stone-300">
        Titles &amp; Summaries Model
      </span>
      <div className="mt-1.5">
        <ModelPicker
          slot={slot}
          models={models}
          label="Titles and summaries model"
          defaultModelLabel={SUMMARY_MODEL_DEFAULT_LABEL}
          defaultEffortLabel={SUMMARY_EFFORT_DEFAULT_LABEL}
          onSelectModel={(model) => onSave(getModelSelectionSettingsPatch(slot, model, models))}
          onSelectEffort={(effort) => {
            if (slot.effort) return onSave({ [slot.effort.key]: effort });
          }}
        />
      </div>
      <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
        Names chats whose first message is too long for the list, and sums up long replies under
        each title. A small, fast model is enough.
      </p>
    </div>
  );
}
