import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { CoachChatProposal, ProposedWorkoutChange } from '../shared/types.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-proposals-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');
const { createChatWorkspace } = await import('../server/services/coachWorkspace.js');
const { applyCoachChatProposal, supersedeOverlappingProposals } = await import('../server/services/coachChat.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function workoutChange(date: string): ProposedWorkoutChange {
  return { date, dayOfWeek: 'Thursday', patch: {} } as unknown as ProposedWorkoutChange;
}

function appendProposal(sessionId: string, id: string, proposal: CoachChatProposal) {
  db.appendCoachChatMessage({
    id,
    sessionId,
    role: 'assistant',
    content: 'Staged a change.',
    createdAt: new Date().toISOString(),
    actions: { proposal },
  });
}

describe('supersedeOverlappingProposals', () => {
  it('retires only earlier pending proposals that touch the same things', () => {
    const session = db.createCoachChatSession('Calf');
    appendProposal(session.id, 'same-day', {
      status: 'pending',
      workouts: [workoutChange('2026-12-10')],
    });
    appendProposal(session.id, 'other-day', {
      status: 'pending',
      workouts: [workoutChange('2026-12-12')],
    });
    appendProposal(session.id, 'already-applied', {
      status: 'applied',
      workouts: [workoutChange('2026-12-10')],
    });

    const superseded = supersedeOverlappingProposals(session.id, {
      status: 'pending',
      workouts: [workoutChange('2026-12-10')],
    });

    assert.deepEqual(
      superseded.map((m) => m.id),
      ['same-day']
    );
    const byId = new Map(db.listCoachChatMessages(session.id).map((m) => [m.id, m]));
    assert.equal(byId.get('same-day')?.actions?.proposal?.status, 'superseded');
    assert.equal(byId.get('other-day')?.actions?.proposal?.status, 'pending');
    assert.equal(byId.get('already-applied')?.actions?.proposal?.status, 'applied');
  });
});

describe('race results from chat', () => {
  it('stages a reported finish time and saves it when applied', async () => {
    const race = db.saveRace({
      id: 'race-1',
      name: 'Lakefront Half',
      date: '2026-11-01',
      distance: 'Half Marathon',
      goalTime: '1:45:00',
      createdAt: '2026-09-01T00:00:00Z',
    });
    const ws = createChatWorkspace({
      todayIso: '2026-11-02',
      timezone: 'America/Chicago',
      athlete: db.getAppSettings().athlete,
      activeReport: null,
      allReports: [],
      liveRuns: [],
      races: [race],
      memories: [],
    });
    try {
      const file = path.join(ws.dir, 'races.json');
      const [entry] = JSON.parse(fs.readFileSync(file, 'utf8'));
      const edit = (finishTime: string) => {
        fs.writeFileSync(file, JSON.stringify([{ ...entry, finishTime }]));
        return ws.readChanges().racesUpdated;
      };
      assert.deepEqual(edit('about 1:43'), [], 'an unusable time changes nothing');

      const racesUpdated = edit('1:43:12');
      assert.equal(racesUpdated[0].changeSummary, 'Finish time set to 1:43:12');
      const session = db.createCoachChatSession('Result');
      appendProposal(session.id, 'result', { status: 'pending', racesUpdated });
      await applyCoachChatProposal('result');
      assert.equal(db.getRaceById('race-1')?.finishTime, '1:43:12');
      assert.equal(db.getRaceById('race-1')?.goalTime, '1:45:00');
    } finally {
      ws.cleanup();
    }
  });
});
