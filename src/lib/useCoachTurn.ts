import { useCallback, useEffect, useRef, useState } from 'react';
import type { CoachChatTurnProgress } from '../../shared/types';
import { api, ApiError } from './api';

const POLL_MS = 700;

/** An id for a chat turn. `crypto.randomUUID` is missing on plain-HTTP LAN addresses. */
export function createTurnId(): string {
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
  begin: () => string;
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

  const begin = useCallback(() => {
    const id = createTurnId();
    setProgress(null);
    setStopping(false);
    setTurnId(id);
    return id;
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
