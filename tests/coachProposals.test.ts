import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { CoachChatProposal, ProposedWorkoutChange } from '../shared/types.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-proposals-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');
const { supersedeOverlappingProposals } = await import('../server/services/coachChat.js');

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
