import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CoachChatMessage } from '../shared/types.js';
import {
  applyInitialCoachChatLoad,
  COACH_DRAFT_STORAGE_KEY,
  createCoachDraftStore,
  EMPTY_COACH_DRAFT,
  parseCoachDraft,
  resolveInitialCoachSessionRequest,
  serializeCoachDraft,
  type StorageLike,
} from '../src/lib/coachDraft.js';

function createMemoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function sampleMessage(id: string): CoachChatMessage {
  return {
    id,
    sessionId: 'sess-1',
    role: 'assistant',
    content: 'Keep Thursday easy.',
    createdAt: '2026-12-07T18:00:00.000Z',
  };
}

describe('coachDraft persistence', () => {
  it('round-trips exact draft text (including newlines and trailing spaces) with session target', () => {
    const storage = createMemoryStorage();
    const store = createCoachDraftStore(() => storage);

    store.save({
      text: 'Can we swap Thursday tempo?\nChecking the plan ',
      sessionTarget: { kind: 'session', sessionId: 'sess-42' },
    });

    assert.equal(storage.map.has(COACH_DRAFT_STORAGE_KEY), true);
    assert.deepEqual(store.load(), {
      text: 'Can we swap Thursday tempo?\nChecking the plan ',
      sessionTarget: { kind: 'session', sessionId: 'sess-42' },
    });
  });

  it('removes the stored entry when saving an empty draft or calling clear()', () => {
    const storage = createMemoryStorage();
    const store = createCoachDraftStore(() => storage);

    store.save({
      text: 'Unsent draft',
      sessionTarget: { kind: 'new' },
    });
    assert.equal(storage.map.has(COACH_DRAFT_STORAGE_KEY), true);

    store.save({
      text: '',
      sessionTarget: { kind: 'new' },
    });
    assert.equal(storage.map.has(COACH_DRAFT_STORAGE_KEY), false);
    assert.deepEqual(store.load(), EMPTY_COACH_DRAFT);

    store.save({
      text: 'Another draft',
      sessionTarget: { kind: 'session', sessionId: 'sess-1' },
    });
    store.clear();
    assert.equal(storage.map.has(COACH_DRAFT_STORAGE_KEY), false);
    assert.deepEqual(store.load(), EMPTY_COACH_DRAFT);
  });

  it('falls back to in-memory storage when Web Storage is unavailable or throws', () => {
    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };
    const store = createCoachDraftStore(() => throwingStorage);

    store.save({
      text: 'Still here across tabs',
      sessionTarget: { kind: 'session', sessionId: 'sess-9' },
    });
    assert.deepEqual(store.load(), {
      text: 'Still here across tabs',
      sessionTarget: { kind: 'session', sessionId: 'sess-9' },
    });

    store.clear();
    assert.deepEqual(store.load(), EMPTY_COACH_DRAFT);
  });

  it('respects storage cleared in another tab instead of resurrecting stale memory', () => {
    const storage = createMemoryStorage();
    const store = createCoachDraftStore(() => storage);

    store.save({
      text: 'Draft sent in another tab',
      sessionTarget: { kind: 'session', sessionId: 'sess-1' },
    });
    storage.removeItem(COACH_DRAFT_STORAGE_KEY);

    assert.deepEqual(store.load(), EMPTY_COACH_DRAFT);
  });

  it('handles malformed JSON and invalid shapes safely', () => {
    assert.deepEqual(parseCoachDraft(null), EMPTY_COACH_DRAFT);
    assert.deepEqual(parseCoachDraft('not-json'), EMPTY_COACH_DRAFT);
    assert.deepEqual(parseCoachDraft(JSON.stringify({ text: '' })), EMPTY_COACH_DRAFT);
    assert.deepEqual(parseCoachDraft(JSON.stringify({ text: 123 })), EMPTY_COACH_DRAFT);
    assert.deepEqual(
      parseCoachDraft(JSON.stringify({ text: 'Hello', sessionTarget: { kind: 'session', sessionId: '  ' } })),
      { text: 'Hello', sessionTarget: { kind: 'default' } }
    );
    assert.equal(serializeCoachDraft(EMPTY_COACH_DRAFT), null);
  });
});

describe('coachDraft session restoration', () => {
  it('requests the saved sessionId only when a non-whitespace draft targets a specific session', () => {
    assert.equal(
      resolveInitialCoachSessionRequest({
        text: 'Check mileage',
        sessionTarget: { kind: 'session', sessionId: 'sess-7' },
      }),
      'sess-7'
    );
    assert.equal(
      resolveInitialCoachSessionRequest({
        text: '   \n ',
        sessionTarget: { kind: 'session', sessionId: 'sess-7' },
      }),
      undefined
    );
    assert.equal(
      resolveInitialCoachSessionRequest({
        text: 'New topic',
        sessionTarget: { kind: 'new' },
      }),
      undefined
    );
    assert.equal(resolveInitialCoachSessionRequest(EMPTY_COACH_DRAFT), undefined);
  });

  it('keeps an explicit New Chat empty when returning with an active draft', () => {
    const res = applyInitialCoachChatLoad(
      { text: 'Fresh question', sessionTarget: { kind: 'new' } },
      'Fresh question',
      {
        activeSessionId: 'sess-recent',
        messages: [sampleMessage('m-1')],
      },
      1_700_000_000_000
    );

    assert.deepEqual(res, {
      activeSessionId: null,
      messages: [],
      focusTimeMs: null,
    });
  });

  it('restores the saved session and refreshes focus time when server returns that session', () => {
    const msgs = [sampleMessage('m-1')];
    const res = applyInitialCoachChatLoad(
      { text: 'Follow-up on Thursday', sessionTarget: { kind: 'session', sessionId: 'sess-old' } },
      'Follow-up on Thursday',
      {
        activeSessionId: 'sess-old',
        messages: msgs,
      },
      1_700_000_000_000
    );

    assert.deepEqual(res, {
      activeSessionId: 'sess-old',
      messages: msgs,
      focusTimeMs: 1_700_000_000_000,
    });
  });

  it('falls back cleanly when the saved session no longer exists or draft was cleared', () => {
    const msgs = [sampleMessage('m-2')];
    const deletedFallback = applyInitialCoachChatLoad(
      { text: 'Draft text', sessionTarget: { kind: 'session', sessionId: 'sess-deleted' } },
      'Draft text',
      {
        activeSessionId: 'sess-latest',
        messages: msgs,
      },
      1_700_000_000_000
    );

    assert.deepEqual(deletedFallback, {
      activeSessionId: 'sess-latest',
      messages: msgs,
      focusTimeMs: null,
    });

    const clearedDraft = applyInitialCoachChatLoad(
      { text: 'Old draft', sessionTarget: { kind: 'new' } },
      '',
      {
        activeSessionId: 'sess-latest',
        messages: msgs,
      },
      1_700_000_000_000
    );

    assert.deepEqual(clearedDraft, {
      activeSessionId: 'sess-latest',
      messages: msgs,
      focusTimeMs: null,
    });
  });
});
