import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

const db = await import('../server/db.js');
const { isValidIsoDate } = await import('../server/services/coachWorkspace.js');

after(() => {
  db.closeDb();
});

describe('athlete profile validation', () => {
  it('keeps only known fields with valid values', () => {
    const patch = db.sanitizeAthleteProfilePatch({
      name: 'Runner',
      units: 'furlongs',
      runDaysPerWeek: 99,
      strengthDaysPerWeek: '2',
      injuriesOrConstraints: 42,
      extra: 'dropped',
    });
    assert.deepEqual(patch, { name: 'Runner' });
  });

  it('accepts null run days (Flexible) and in-range numbers', () => {
    assert.deepEqual(db.sanitizeAthleteProfilePatch({ runDaysPerWeek: null }), { runDaysPerWeek: null });
    assert.deepEqual(
      db.sanitizeAthleteProfilePatch({ runDaysPerWeek: 5, strengthDaysPerWeek: 0, units: 'km' }),
      { runDaysPerWeek: 5, strengthDaysPerWeek: 0, units: 'km' }
    );
  });

  it('caps text lengths', () => {
    const patch = db.sanitizeAthleteProfilePatch({ name: 'x'.repeat(500) });
    assert.equal(patch.name?.length, 120);
    assert.equal(db.sanitizeAthleteProfilePatch({ location: 'x'.repeat(500) }).location?.length, 200);
  });

  it('leaves stored values alone when the patch is invalid', () => {
    db.saveAthleteProfile({ units: 'km', runDaysPerWeek: 4 });
    const saved = db.saveAthleteProfile({ units: 'yards', runDaysPerWeek: 'four' } as never);
    assert.equal(saved.units, 'km');
    assert.equal(saved.runDaysPerWeek, 4);
    assert.equal('yards' in saved, false);
  });
});

describe('race date validation', () => {
  it('rejects dates that are not on the calendar', () => {
    assert.equal(isValidIsoDate('2027-02-21'), true);
    assert.equal(isValidIsoDate('2027-13-45'), false);
    assert.equal(isValidIsoDate('2027-02-30'), false);
    assert.equal(isValidIsoDate('2027-2-3'), false);
  });
});

describe('chat session previews', () => {
  it('strips Markdown markers', () => {
    assert.equal(
      db.stripMarkdownForPreview('## Plan\n\nI propose swapping **Saturday hills** for an _easy_ run. See [the plan](/x) and `tools/runs.mjs`.\n\n- Keep it easy'),
      'Plan I propose swapping Saturday hills for an easy run. See the plan and tools/runs.mjs. Keep it easy'
    );
  });

  it('keeps underscores and asterisks inside words', () => {
    assert.equal(db.stripMarkdownForPreview('run_notes.json has 5*3 reps'), 'run_notes.json has 5*3 reps');
  });

  it('shows the stripped preview on the session list', () => {
    const session = db.createCoachChatSession('Preview test');
    db.appendCoachChatMessage({
      id: 'preview-msg',
      sessionId: session.id,
      role: 'assistant',
      content: 'Good call. I propose swapping **Saturday hills** for an easy run.',
      createdAt: new Date().toISOString(),
    });
    const listed = db.listCoachChatSessions().find((s) => s.id === session.id);
    assert.equal(listed?.lastMessagePreview, 'Good call. I propose swapping Saturday hills for an easy run.');
  });
});
