import type { CoachChatMessage } from '../../shared/types.js';

export const COACH_DRAFT_STORAGE_KEY = 'slopmiles_coach_draft';

export type CoachDraftSessionTarget =
  | { kind: 'default' }
  | { kind: 'new' }
  | { kind: 'session'; sessionId: string };

export interface CoachDraftState {
  text: string;
  sessionTarget: CoachDraftSessionTarget;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const EMPTY_COACH_DRAFT: CoachDraftState = {
  text: '',
  sessionTarget: { kind: 'default' },
};

function normalizeSessionTarget(value: unknown): CoachDraftSessionTarget {
  if (!value || typeof value !== 'object') {
    return { kind: 'default' };
  }
  const candidate = value as { kind?: unknown; sessionId?: unknown };
  if (candidate.kind === 'new') {
    return { kind: 'new' };
  }
  if (
    candidate.kind === 'session' &&
    typeof candidate.sessionId === 'string' &&
    candidate.sessionId.trim().length > 0
  ) {
    return { kind: 'session', sessionId: candidate.sessionId.trim() };
  }
  return { kind: 'default' };
}

export function parseCoachDraft(raw: string | null): CoachDraftState {
  if (!raw) return EMPTY_COACH_DRAFT;
  try {
    const parsed = JSON.parse(raw) as { text?: unknown; sessionTarget?: unknown };
    if (!parsed || typeof parsed !== 'object' || typeof parsed.text !== 'string') {
      return EMPTY_COACH_DRAFT;
    }
    if (parsed.text.length === 0) {
      return EMPTY_COACH_DRAFT;
    }
    return {
      text: parsed.text,
      sessionTarget: normalizeSessionTarget(parsed.sessionTarget),
    };
  } catch {
    return EMPTY_COACH_DRAFT;
  }
}

export function serializeCoachDraft(state: CoachDraftState): string | null {
  if (state.text.length === 0) return null;
  return JSON.stringify({
    text: state.text,
    sessionTarget: normalizeSessionTarget(state.sessionTarget),
  });
}

export interface CoachDraftStore {
  load(): CoachDraftState;
  save(state: CoachDraftState): void;
  clear(): void;
}

export function createCoachDraftStore(
  getStorage: () => StorageLike | null,
  storageKey = COACH_DRAFT_STORAGE_KEY
): CoachDraftStore {
  let memoryFallback: CoachDraftState | null = null;

  return {
    load(): CoachDraftState {
      const storage = getStorage();
      if (storage) {
        try {
          return parseCoachDraft(storage.getItem(storageKey));
        } catch {
          // Fall back to in-memory copy when Web Storage is blocked
        }
      }
      return memoryFallback ?? EMPTY_COACH_DRAFT;
    },

    save(state: CoachDraftState): void {
      const serialized = serializeCoachDraft(state);
      if (!serialized) {
        this.clear();
        return;
      }
      memoryFallback = {
        text: state.text,
        sessionTarget: normalizeSessionTarget(state.sessionTarget),
      };
      const storage = getStorage();
      if (!storage) return;
      try {
        storage.setItem(storageKey, serialized);
      } catch {
        // Keep in-memory fallback when Web Storage is unavailable or full
      }
    },

    clear(): void {
      memoryFallback = null;
      const storage = getStorage();
      if (!storage) return;
      try {
        storage.removeItem(storageKey);
      } catch {
        // Ignore storage errors
      }
    },
  };
}

function getBrowserLocalStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted storage access
  }
  return null;
}

const defaultStore = createCoachDraftStore(getBrowserLocalStorage);

export function loadCoachDraft(): CoachDraftState {
  return defaultStore.load();
}

export function saveCoachDraft(state: CoachDraftState): void {
  defaultStore.save(state);
}

export function clearCoachDraft(): void {
  defaultStore.clear();
}

export function resolveInitialCoachSessionRequest(draftState: CoachDraftState): string | undefined {
  if (draftState.text.trim().length === 0) return undefined;
  if (draftState.sessionTarget.kind === 'session') {
    return draftState.sessionTarget.sessionId;
  }
  return undefined;
}

export function applyInitialCoachChatLoad(
  initialDraft: CoachDraftState,
  currentDraftText: string,
  response: {
    activeSessionId: string | null;
    messages: CoachChatMessage[];
  },
  nowMs = Date.now()
): {
  activeSessionId: string | null;
  messages: CoachChatMessage[];
  focusTimeMs: number | null;
} {
  const hasActiveDraft = currentDraftText.trim().length > 0;
  if (hasActiveDraft && initialDraft.sessionTarget.kind === 'new') {
    return {
      activeSessionId: null,
      messages: [],
      focusTimeMs: null,
    };
  }

  const matchedSavedSession =
    hasActiveDraft &&
    initialDraft.sessionTarget.kind === 'session' &&
    response.activeSessionId === initialDraft.sessionTarget.sessionId;

  return {
    activeSessionId: response.activeSessionId,
    messages: response.messages,
    focusTimeMs: matchedSavedSession ? nowMs : null,
  };
}
