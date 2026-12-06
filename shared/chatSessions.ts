import type { CoachChatSession } from './types.js';

export const CHAT_SESSION_INACTIVITY_MS = 60 * 60 * 1000; // 1 hour

export function isChatSessionActive(
  session: Pick<CoachChatSession, 'updatedAt' | 'archivedAt'>,
  nowMs = Date.now()
): boolean {
  if (session.archivedAt) return false;
  const updatedMs = new Date(session.updatedAt).getTime();
  if (!Number.isFinite(updatedMs)) return false;
  return nowMs - updatedMs < CHAT_SESSION_INACTIVITY_MS;
}

export function resolveDefaultChatSession(
  sessions: CoachChatSession[],
  nowMs = Date.now()
): CoachChatSession | null {
  let latestActive: CoachChatSession | null = null;
  let latestMs = -Infinity;

  for (const session of sessions) {
    if (session.archivedAt) continue;
    const updatedMs = new Date(session.updatedAt).getTime();
    if (!Number.isFinite(updatedMs)) continue;
    if (updatedMs > latestMs) {
      latestMs = updatedMs;
      latestActive = session;
    }
  }

  if (!latestActive) return null;
  return nowMs - latestMs < CHAT_SESSION_INACTIVITY_MS ? latestActive : null;
}
