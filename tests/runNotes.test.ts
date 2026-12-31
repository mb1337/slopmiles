import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { AthleteProfile, RunNote, SyncedRun } from '../shared/types.js';
import { createChatWorkspace, createWeeklyReviewWorkspace } from '../server/services/coachWorkspace.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-run-notes-test-'));
const mockAgyPath = path.join(tmpDir, 'mock-agy.mjs');
const mockModePath = path.join(tmpDir, 'mock-mode.txt');

fs.writeFileSync(
  mockAgyPath,
  `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';

const mode = fs.existsSync(${JSON.stringify(mockModePath)})
  ? fs.readFileSync(${JSON.stringify(mockModePath)}, 'utf8').trim()
  : 'add';
const runNotesPath = path.join(process.cwd(), 'run_notes.json');
const existing = fs.existsSync(runNotesPath)
  ? JSON.parse(fs.readFileSync(runNotesPath, 'utf8'))
  : [];

if (mode === 'add') {
  existing.push({
    runId: 'run-chat-1',
    content: 'Felt sluggish in miles 1-2 after poor sleep; wore Pegasus 41.',
  });
  fs.writeFileSync(runNotesPath, JSON.stringify(existing, null, 2), 'utf8');
  console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Attached your note to Saturday Park Run.', duration_seconds: 0.1 } }));
} else if (mode === 'update') {
  const updated = existing.map((n) =>
    n.runId === 'run-chat-1'
      ? { ...n, content: 'Felt sluggish in miles 1-2 after poor sleep, then opened up nicely.' }
      : n
  );
  fs.writeFileSync(runNotesPath, JSON.stringify(updated, null, 2), 'utf8');
  console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Updated your note on Saturday Park Run.', duration_seconds: 0.1 } }));
} else if (mode === 'remove') {
  const remaining = existing.filter((n) => n.runId !== 'run-chat-1');
  fs.writeFileSync(runNotesPath, JSON.stringify(remaining, null, 2), 'utf8');
  console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Staged removing the note from Saturday Park Run.', duration_seconds: 0.1 } }));
} else {
  console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'No changes.', duration_seconds: 0.1 } }));
}
`,
  { mode: 0o755 }
);

process.env.DATA_DIR = tmpDir;
process.env.AGY_CLI_PATH = mockAgyPath;

const db = await import('../server/db.js');
db.saveCoachEnabled(true);
const coachChat = await import('../server/services/coachChat.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const SAMPLE_ATHLETE: AthleteProfile = {
  name: 'Matt',
  goalEvent: 'Half Marathon',
  runDaysPerWeek: 5,
  preferredLongRunDay: 'Sunday',
  units: 'mi',
  injuriesOrConstraints: '',
  coachingPhilosophy: '80/20 polarized',
  strengthDaysPerWeek: 2,
  strengthEquipment: 'Dumbbells, Bands',
  strengthNotes: 'Single-leg stability',
};

function makeRun(overrides: Partial<SyncedRun> = {}): SyncedRun {
  return {
    id: overrides.id ?? 'run-100',
    name: overrides.name ?? 'Tuesday Tempo',
    sportType: overrides.sportType ?? 'Run',
    startDate: overrides.startDate ?? '2026-12-04T13:30:00Z',
    startDateLocal: overrides.startDateLocal ?? '2026-12-04T07:30:00Z',
    distanceMeters: overrides.distanceMeters ?? 9656,
    movingTimeSeconds: overrides.movingTimeSeconds ?? 2700,
    elapsedTimeSeconds: overrides.elapsedTimeSeconds ?? 2760,
    totalElevationGainMeters: overrides.totalElevationGainMeters ?? 55,
    averageSpeedMps: overrides.averageSpeedMps ?? 9656 / 2700,
    averageHeartrate: overrides.averageHeartrate ?? 162,
    source: overrides.source ?? 'apple_health',
    ...overrides,
  };
}

describe('run_notes SQLite persistence and overlays', () => {
  it('persists, overlays onto synced runs, survives re-sync, and decouples on chat session delete', () => {
    const run = makeRun({ id: 'run-db-1', name: 'Morning Easy Run' });
    db.upsertSyncedRuns([run], { timezone: 'America/Chicago', sourceOverride: 'apple_health' });

    const session = db.createCoachChatSession('Post-run debrief');
    const saved = db.saveRunNote({
      id: 'rn-1',
      runId: run.id,
      content: 'Wore Pegasus 41 on wet trails; left calf felt slightly tight in mile 4.',
      source: 'coach_chat',
      sessionId: session.id,
      createdAt: '2026-12-04T15:00:00Z',
      updatedAt: '2026-12-04T15:00:00Z',
    });

    assert.equal(saved.runId, run.id);
    assert.equal(saved.sessionId, session.id);

    const fetched = db.getSyncedRunById(run.id, 'apple_health');
    assert.ok(fetched);
    assert.equal(fetched.notes?.length, 1);
    assert.equal(fetched.notes?.[0].id, 'rn-1');

    // Re-syncing the run without notes preserves attached run_notes overlay
    db.upsertSyncedRuns([{ ...run, name: 'Morning Easy Run (Updated)' }], {
      timezone: 'America/Chicago',
      sourceOverride: 'apple_health',
    });
    const afterResync = db.getSyncedRunById(run.id, 'apple_health');
    assert.equal(afterResync?.name, 'Morning Easy Run (Updated)');
    assert.equal(afterResync?.notes?.length, 1);

    // Deleting the chat session keeps the note attached to the run with sessionId cleared
    db.deleteCoachChatSession(session.id);
    const noteAfterDelete = db.getRunNoteById('rn-1');
    assert.ok(noteAfterDelete);
    assert.equal(noteAfterDelete.sessionId, undefined);

    // Deleting the note removes it from run overlays
    assert.equal(db.deleteRunNote('rn-1'), true);
    const afterNoteDelete = db.getSyncedRunById(run.id, 'apple_health');
    assert.equal(afterNoteDelete?.notes, undefined);
  });
});

describe('coachWorkspace run_notes.json diffing and validation', () => {
  it('exposes run notes in runs.mjs, validates edits, and diffs add/update/reconcile/remove cleanly', () => {
    const runA = makeRun({ id: 'run-ws-1', name: 'Tempo Intervals', startDateLocal: '2026-12-04T07:00:00Z' });
    const runB = makeRun({
      id: 'run-ws-2',
      name: 'Sunday Long Run',
      startDate: '2026-12-06T14:00:00Z',
      startDateLocal: '2026-12-06T08:00:00Z',
    });
    const existingNotes: RunNote[] = [
      {
        id: 'note-keep-update',
        runId: runA.id,
        content: 'Windy out-and-back',
        source: 'coach_chat',
        createdAt: '2026-12-04T16:00:00Z',
        updatedAt: '2026-12-04T16:00:00Z',
      },
      {
        id: 'note-drop-id',
        runId: runA.id,
        content: 'Wore Vaporflys',
        source: 'coach_chat',
        createdAt: '2026-12-04T16:05:00Z',
        updatedAt: '2026-12-04T16:05:00Z',
      },
      {
        id: 'note-to-remove',
        runId: runB.id,
        content: 'Old outdated note',
        source: 'coach_chat',
        createdAt: '2026-12-06T16:00:00Z',
        updatedAt: '2026-12-06T16:00:00Z',
      },
    ];

    const ws = createChatWorkspace({
      todayIso: '2026-12-06',
      timezone: 'America/Chicago',
      athlete: SAMPLE_ATHLETE,
      activeReport: null,
      allReports: [],
      liveRuns: [runB, runA],
      races: [],
      memories: [],
      runNotes: existingNotes,
    });

    try {
      // runs.mjs displays attached run notes and supports searching note text
      const runsOut = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'runs.mjs'), '--search', 'vaporflys'], {
        encoding: 'utf8',
      });
      assert.match(runsOut, /Tempo Intervals/);
      assert.match(runsOut, /Run Note \(id=note-drop-id, 2026-12-04\): Wore Vaporflys/);

      // Edit run_notes.json: update note-keep-update, drop id on note-drop-id (should reconcile!),
      // remove note-to-remove, and add a new note on runB.
      fs.writeFileSync(
        path.join(ws.dir, 'run_notes.json'),
        JSON.stringify(
          [
            {
              id: 'note-keep-update',
              runId: runA.id,
              content: 'Very windy out-and-back; headwind on reps 2-3',
            },
            {
              runId: runA.id,
              content: 'Wore Vaporflys',
            },
            {
              runId: runB.id,
              content: 'Took 3 gels (30/60/90 min), stomach felt solid',
            },
          ],
          null,
          2
        ),
        'utf8'
      );

      const valOut = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], {
        encoding: 'utf8',
      });
      assert.match(valOut, /VALIDATION OK/);

      const changes = ws.readChanges();
      assert.equal(changes.runNotesUpdated.length, 1);
      assert.equal(changes.runNotesUpdated[0].id, 'note-keep-update');
      assert.equal(changes.runNotesUpdated[0].runName, 'Tempo Intervals');
      assert.equal(changes.runNotesUpdated[0].runDate, '2026-12-04');
      assert.equal(changes.runNotesUpdated[0].previousContent, 'Windy out-and-back');

      assert.equal(changes.runNotesAdded.length, 1);
      assert.equal(changes.runNotesAdded[0].runId, runB.id);
      assert.equal(changes.runNotesAdded[0].runName, 'Sunday Long Run');
      assert.equal(changes.runNotesAdded[0].runDate, '2026-12-06');
      assert.match(changes.runNotesAdded[0].content, /Took 3 gels/);

      assert.equal(changes.runNotesRemoved.length, 1);
      assert.equal(changes.runNotesRemoved[0].id, 'note-to-remove');
      assert.equal(changes.runNotesRemoved[0].runId, runB.id);

      // Invalid runId fails validate.mjs
      fs.writeFileSync(
        path.join(ws.dir, 'run_notes.json'),
        JSON.stringify([{ runId: 'nonexistent-run', content: 'Bad id' }], null, 2),
        'utf8'
      );
      assert.throws(
        () => execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], { stdio: 'pipe' }),
        /unknown runId/
      );
    } finally {
      ws.cleanup();
    }
  });

  it('surfaces attached run notes in weekly review workspaces via runs.mjs', () => {
    const run = makeRun({ id: 'run-rev-1', name: 'Friday Shakeout' });
    const ws = createWeeklyReviewWorkspace({
      todayIso: '2026-12-06',
      lookbackDays: 7,
      isInitialReview: false,
      athlete: SAMPLE_ATHLETE,
      runs: [run],
      previousReports: [],
      races: [],
      memories: [],
      runNotes: [
        {
          id: 'rn-rev-1',
          runId: run.id,
          content: 'Ran easy on soft grass after travel day',
          source: 'coach_chat',
          createdAt: '2026-12-05T10:00:00Z',
          updatedAt: '2026-12-05T10:00:00Z',
        },
      ],
      planDates: [
        { dayOfWeek: 'Monday', date: '2026-12-07' },
        { dayOfWeek: 'Tuesday', date: '2026-12-08' },
        { dayOfWeek: 'Wednesday', date: '2026-12-09' },
        { dayOfWeek: 'Thursday', date: '2026-12-10' },
        { dayOfWeek: 'Friday', date: '2026-12-11' },
        { dayOfWeek: 'Saturday', date: '2026-12-12' },
        { dayOfWeek: 'Sunday', date: '2026-12-13' },
      ],
    });
    try {
      const runsOut = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'runs.mjs'), '--window'], {
        encoding: 'utf8',
      });
      assert.match(runsOut, /Run Note \(id=rn-rev-1, 2026-12-05\): Ran easy on soft grass after travel day/);
    } finally {
      ws.cleanup();
    }
  });
});

describe('coachChat run note turn & staged removal proposal', () => {
  it('auto-applies attached/updated run notes during a chat session and stages removals for approval', async () => {
    const run = makeRun({ id: 'run-chat-1', name: 'Saturday Park Run', startDateLocal: '2026-12-05T08:00:00Z' });
    db.saveDataSource('apple_health');
    db.saveAgyCliPath(mockAgyPath);
    db.upsertSyncedRuns([run], { timezone: 'America/Chicago', sourceOverride: 'apple_health' });
    db.saveLiveRunsCache({
      source: 'apple_health',
      lookbackDays: 7,
      fetchedAt: new Date().toISOString(),
      runs: [run],
    });

    // Turn 1: Coach attaches a note to Saturday Park Run via run_notes.json
    fs.writeFileSync(mockModePath, 'add', 'utf8');
    const turn1 = await coachChat.runCoachChatTurn({
      message: 'Attach a note to my Saturday Park Run: felt sluggish in miles 1-2 after poor sleep',
      allowDemoFallback: false,
    });

    const added = turn1.assistantMessage.actions?.runNotesAdded ?? [];
    assert.equal(added.length, 1);
    assert.equal(added[0].runId, run.id);
    assert.equal(added[0].runName, 'Saturday Park Run');
    assert.equal(added[0].runDate, '2026-12-05');
    assert.equal(added[0].content, 'Felt sluggish in miles 1-2 after poor sleep; wore Pegasus 41.');
    assert.equal(turn1.assistantMessage.actions?.proposal, undefined);

    // Persisted in SQLite with sessionId and overlaid on liveSync + getSyncedRunById
    const storedAfterAdd = db.listRunNotes(run.id);
    assert.equal(storedAfterAdd.length, 1);
    assert.equal(storedAfterAdd[0].sessionId, turn1.session.id);
    assert.equal(turn1.liveSync?.runs.find((r) => r.id === run.id)?.notes?.length, 1);

    // Turn 2: Coach updates that note in the same chat session (auto-applied)
    fs.writeFileSync(mockModePath, 'update', 'utf8');
    const turn2 = await coachChat.runCoachChatTurn({
      message: 'Actually update that note to say I opened up nicely after mile 2',
      sessionId: turn1.session.id,
      allowDemoFallback: false,
    });

    const updated = turn2.assistantMessage.actions?.runNotesUpdated ?? [];
    assert.equal(updated.length, 1);
    assert.equal(updated[0].id, storedAfterAdd[0].id);
    assert.equal(updated[0].content, 'Felt sluggish in miles 1-2 after poor sleep, then opened up nicely.');
    assert.equal(updated[0].previousContent, 'Felt sluggish in miles 1-2 after poor sleep; wore Pegasus 41.');
    assert.equal(db.listRunNotes(run.id)[0].content, updated[0].content);

    // Turn 3: Coach removes that note -> staged for approval until user clicks Apply
    fs.writeFileSync(mockModePath, 'remove', 'utf8');
    const turn3 = await coachChat.runCoachChatTurn({
      message: 'Remove the note on Saturday Park Run',
      sessionId: turn1.session.id,
      allowDemoFallback: false,
    });

    assert.equal(turn3.assistantMessage.actions?.proposal?.status, 'pending');
    assert.equal(turn3.assistantMessage.actions?.proposal?.runNotesRemoved?.length, 1);
    assert.equal(turn3.assistantMessage.actions?.proposal?.runNotesRemoved?.[0].id, storedAfterAdd[0].id);
    // Still exists in DB until Apply is clicked
    assert.equal(db.listRunNotes(run.id).length, 1);

    const applied = await coachChat.applyCoachChatProposal(turn3.assistantMessage.id);
    assert.equal(applied.message.actions?.proposal?.status, 'applied');
    assert.equal(applied.message.actions?.runNotesRemoved?.length, 1);
    assert.equal(db.listRunNotes(run.id).length, 0);
    assert.equal(applied.liveSync?.runs.find((r) => r.id === run.id)?.notes, undefined);
  });
});
