import { useId } from 'react';
import type { AppSettings } from '../../shared/types';
import {
  SUMMARY_EFFORT_DEFAULT_LABEL,
  SUMMARY_MODEL_DEFAULT_LABEL,
  formatReasoningEffortLabel,
  getAvailableEffortLevels,
  getModelSelectionSettingsPatch,
  getSummaryModelSlot,
} from '../lib/models';
import { useProviderModels } from '../lib/useProviderModels';

/** The small model (and its effort) that writes chat titles and the summaries under them. */
export function SummaryModelPicker({
  settings,
  onSave,
}: {
  settings: AppSettings;
  onSave: (patch: Record<string, string>) => Promise<void> | void;
}) {
  const modelId = useId();
  const effortId = useId();
  const slot = getSummaryModelSlot(settings);
  const { models } = useProviderModels(slot.provider, { enabled: slot.cliAvailable });
  const efforts = getAvailableEffortLevels(slot, models);
  const effort = slot.effort;

  return (
    <div className="max-w-xl">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className={effort && efforts.length > 0 ? 'min-w-0' : 'min-w-0 sm:col-span-2'}>
          <label
            htmlFor={modelId}
            className="block text-xs font-bold text-stone-700 dark:text-stone-300"
          >
            Titles &amp; Summaries Model
          </label>
          <select
            id={modelId}
            name={slot.modelKey}
            value={slot.model}
            onChange={(e) =>
              void onSave(getModelSelectionSettingsPatch(slot, e.target.value, models))
            }
            className="slop-input mt-1.5 w-full rounded-xl py-2 pl-3.5 pr-9 text-base font-medium text-slop-ink sm:text-sm"
          >
            <option value="">{SUMMARY_MODEL_DEFAULT_LABEL}</option>
            {slot.model && !models.some((m) => m.id === slot.model) && (
              <option value={slot.model}>{slot.model}</option>
            )}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id.includes(m.label) ? m.id : `${m.label} (${m.id})`}
              </option>
            ))}
          </select>
        </div>
        {effort && efforts.length > 0 && (
          <div className="min-w-0">
            <label
              htmlFor={effortId}
              className="block text-xs font-bold text-stone-700 dark:text-stone-300"
            >
              {effort.label}
            </label>
            <select
              id={effortId}
              name={effort.key}
              value={effort.value}
              onChange={(e) => void onSave({ [effort.key]: e.target.value })}
              className="slop-input mt-1.5 w-full rounded-xl py-2 pl-3.5 pr-9 text-base font-medium text-slop-ink sm:text-sm"
            >
              <option value="">{SUMMARY_EFFORT_DEFAULT_LABEL}</option>
              {efforts.map((level) => (
                <option key={level} value={level}>
                  {formatReasoningEffortLabel(level)}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
        Names chats whose first message is too long for the list, and sums up long replies under
        each title. A small, fast model is enough.
      </p>
    </div>
  );
}
