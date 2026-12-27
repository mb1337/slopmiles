import { useCallback, useEffect, useRef, useState } from 'react';
import type { CoachChatTurnProgress } from '../../shared/types';
import { api, ApiError } from './api';

const POLL_MS = 700;

/** A sent message whose reply is on its way. */
export interface PendingCoachTurn {
  id: string;
  /** Null for the first message of a new conversation. */
  sessionId: string | null;
  text: string;
  reply: ReturnType<typeof api.sendCoachMessage>;
}

/** Kept outside the chat view, which goes away while another page is open. */
let pendingTurn: PendingCoachTurn | null = null;

export function getPendingCoachTurn(): PendingCoachTurn | null {
  return pendingTurn;
}

export function sendCoachTurn(text: string, sessionId: string | null): PendingCoachTurn {
  const id = createTurnId();
  const reply = api.sendCoachMessage({
    message: text,
    sessionId: sessionId ?? undefined,
    turnId: id,
    tracksUnread: true,
  });
  const turn: PendingCoachTurn = { id, sessionId, text, reply };
  pendingTurn = turn;
  const clear = () => {
    if (pendingTurn === turn) pendingTurn = null;
  };
  reply.then(clear, clear);
  return turn;
}

/** An id for a chat turn. `crypto.randomUUID` is missing on plain-HTTP LAN addresses. */
function createTurnId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The message was stopped before its reply, so the server saved nothing. */
export function isTurnStopped(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'TURN_STOPPED';
}

/**
 * Follows a chat turn while its reply is on its way. `progress` is null until the server has the
 * turn, so there is nothing to stop before then.
 */
export function useCoachTurn(): {
  progress: CoachChatTurnProgress | null;
  stopping: boolean;
  begin: (turnId: string) => void;
  end: () => void;
  stop: () => Promise<void>;
} {
  const [turnId, setTurnId] = useState<string | null>(null);
  const [progress, setProgress] = useState<CoachChatTurnProgress | null>(null);
  const [stopping, setStopping] = useState(false);
  const turnIdRef = useRef(turnId);
  turnIdRef.current = turnId;

  useEffect(() => {
    if (!turnId) return;
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      // A missed poll doesn't matter: the reply comes with the message's own request.
      const res = await api.getCoachTurn(turnId).catch(() => null);
      if (!active) return;
      if (res?.turn) setProgress(res.turn);
      timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    timer = window.setTimeout(() => void poll(), 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [turnId]);

  const begin = useCallback((id: string) => {
    setProgress(null);
    setStopping(false);
    setTurnId(id);
  }, []);

  const end = useCallback(() => {
    setTurnId(null);
    setProgress(null);
    setStopping(false);
  }, []);

  const stop = useCallback(async () => {
    const id = turnIdRef.current;
    if (!id) return;
    setStopping(true);
    try {
      // Too late to stop: the reply is being saved and is about to show.
      await api.stopCoachTurn(id);
    } catch (err) {
      if (turnIdRef.current === id) setStopping(false);
      throw err;
    }
  }, []);

  return { progress, stopping, begin, end, stop };
}
