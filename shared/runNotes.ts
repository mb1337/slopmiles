import type { RunNote, StravaRun } from './types.js';

export function stripRunNotes(run: StravaRun): StravaRun {
  if (!run.notes) return run;
  const { notes: _removed, ...rest } = run;
  return rest;
}

export function applyRunNotes(runs: StravaRun[], runNotes: RunNote[]): StravaRun[] {
  if (runs.length === 0) return [];
  const byRunId = new Map<string, RunNote[]>();
  for (const note of runNotes) {
    const list = byRunId.get(note.runId);
    if (list) {
      list.push(note);
    } else {
      byRunId.set(note.runId, [note]);
    }
  }

  return runs.map((run) => {
    const matched = byRunId.get(run.id);
    if (!matched || matched.length === 0) {
      return stripRunNotes(run);
    }
    const sorted = matched.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
    return {
      ...run,
      notes: sorted,
    };
  });
}
