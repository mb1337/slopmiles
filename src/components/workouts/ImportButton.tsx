import { useRef, type ReactNode } from 'react';
import { FileUp } from 'lucide-react';
import { MAX_WORKOUT_FILE_BYTES, readWorkoutFile, type SharedFile } from '../../../shared/workoutFiles';
import { errorText, QUIET_BUTTON_CLASS } from './WorkoutDialog';

interface ImportHandlers {
  onRead: (file: SharedFile) => void;
  onError: (message: string) => void;
}

/** Picks and reads a workout or a week that was shared as a file. `input` has to be on the page. */
export function useImportFile({ onRead, onError }: ImportHandlers): { pick: () => void; input: ReactNode } {
  const inputRef = useRef<HTMLInputElement | null>(null);
  return {
    pick: () => inputRef.current?.click(),
    input: (
      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0];
          // So that the same file can be picked again.
          e.target.value = '';
          if (!file) return;
          try {
            // Before loading it all.
            if (file.size > MAX_WORKOUT_FILE_BYTES) throw new Error('This file is too large to be a workout.');
            onRead(readWorkoutFile(await file.text()));
          } catch (err) {
            onError(errorText(err));
          }
        }}
      />
    ),
  };
}

export function ImportButton({
  label = 'Import',
  className = QUIET_BUTTON_CLASS,
  ...handlers
}: ImportHandlers & { label?: string; className?: string }) {
  const { pick, input } = useImportFile(handlers);
  return (
    <>
      <button type="button" onClick={pick} className={className}>
        <FileUp aria-hidden="true" className="h-3.5 w-3.5" />
        {label}
      </button>
      {input}
    </>
  );
}
