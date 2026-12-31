import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { CoachMemory, PlannedWorkout, WeeklyReportRecord } from '../shared/types.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-memories-test-'));
process.env.DATA_DIR = tmpDir;

// Mock coach: in chat it drops every "trip" note from notes.json; in a review it tries to retire
// every note it is shown.
const mockAgyPath = path.join(tmpDir, 'mock-agy.mjs');
fs.writeFileSync(
  mockAgyPath,
  `#!${process.execPath}
import fs from 'node:fs';
const notes = JSON.parse(fs.readFileSync('notes.json', 'utf8'));
if (fs.existsSync('output/schedule.json')) {
  fs.writeFileSync('output/retired_notes.json', JSON.stringify(notes.map((n) => ({ id: n.id, reason: 'It is over.' }))));
} else {
  fs.writeFileSync('notes.json', JSON.stringify(notes.filter((n) => !n.content.includes('trip'))));
}
process.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'ok' } }));
`,
  { mode: 0o755 }
);

const db = await import('../server/db.js');
db.saveCoachEnabled(true);
const { applyCoachChatProposal, runCoachChatTurn } = await import('../server/services/coachChat.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function setUp(...memories: CoachMemory[]): void {
  db.deleteAllUserData();
  db.saveDataSource('demo');
  db.saveAiProvider('antigravity_cli');
  db.saveAgyCliPath(mockAgyPath);
  for (const memory of memories) db.saveCoachMemory(memory);
}

const note = (id: string, content: string): CoachMemory => ({
  id,
  content,
  category: 'general',
  source: 'manual',
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
});

const ids = (memories: CoachMemory[]) => memories.map((m) => m.id);

function saveReport(): void {
  const plan = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(
    (dayOfWeek, i) => ({
      id: `w-${i}`,
      dayOfWeek,
      date: `2026-12-${14 + i}`,
      title: 'Easy Run',
      workoutType: 'easy',
      targetDistanceKm: 8,
      targetDurationMinutes: 45,
      targetPaceDescription: '',
      targetHrZone: '',
      details: '',
      rationale: '',
    })
  ) as PlannedWorkout[];
  db.saveWeeklyReport({
    id: 'report',
    createdAt: '2026-12-13T20:00:00Z',
    weekStartDate: '2026-12-07',
    weekEndDate: '2026-12-13',
    planStartDate: '2026-12-14',
    planEndDate: '2026-12-20',
    dataSource: 'demo',
    generatorMode: 'antigravity_cli',
    modelUsed: 'mock',
    triggerType: 'manual',
    runsCount: 0,
    totalDistanceKm: 0,
    totalMovingSeconds: 0,
    totalElevationMeters: 0,
    avgHeartrate: null,
    runsSnapshot: [],
    analysis: { reviewMarkdown: '# Week', nextWeekTargetMinutes: 315, nextWeekTargetDistanceKm: 56, plan },
  } as WeeklyReportRecord);
}

describe('coach memory cleanup', () => {
  it('retires a note the coach drops in chat right away, and restores it', async () => {
    setUp(note('trip', 'Denver trip Oct 12–16'), note('knee', 'Left knee gets sore'));
    const turn = await runCoachChatTurn({ message: 'I am home again', allowDemoFallback: false });

    assert.equal(turn.assistantMessage.actions?.proposal, undefined);
    assert.deepEqual(turn.assistantMessage.actions?.memoriesRemoved, [
      { id: 'trip', content: 'Denver trip Oct 12–16' },
    ]);
    assert.deepEqual(ids(turn.memories), ['knee']);
    assert.deepEqual(ids(db.listRetiredCoachMemories()), ['trip']);

    db.restoreCoachMemory('trip');
    assert.deepEqual(ids(db.listCoachMemories()).sort(), ['knee', 'trip']);
    assert.equal(db.listRetiredCoachMemories().length, 0);
  });

  it('retires notes in a review amended from chat, except ones the athlete restored', async () => {
    setUp(note('trip', 'Denver trip Oct 12–16'), note('kept', 'Harvest 10K on Oct 18'));
    db.retireCoachMemory('kept', 'Race is over');
    db.restoreCoachMemory('kept');
    saveReport();
    const session = db.createCoachChatSession('Amend');
    db.appendCoachChatMessage({
      id: 'proposal',
      sessionId: session.id,
      role: 'assistant',
      content: 'Shall I redo the review?',
      createdAt: '2026-12-14T17:00:00Z',
      actions: {
        proposal: {
          status: 'pending',
          reviewAmendment: { reportId: 'report', reason: 'Use the new runs' },
        } as never,
      },
    });
    const contextBefore = db.getKvUpdatedAt('coach_context_updated_at');

    const applied = await applyCoachChatProposal('proposal', {
      now: new Date('2026-12-14T18:00:00Z'),
      fetchRunsOverride: async () => [],
    });

    assert.equal(applied.message.actions?.proposal?.status, 'applied');
    assert.deepEqual(ids(db.listCoachMemories()), ['kept']);
    assert.equal(db.listRetiredCoachMemories()[0]?.retiredReason, 'It is over.');
    // The review's own cleanup must not look like new data to amend with.
    assert.equal(db.getKvUpdatedAt('coach_context_updated_at'), contextBefore);
  });
});
