import type { CoachChatSession } from './types.js';

export const CHAT_SESSION_INACTIVITY_MS = 60 * 60 * 1000; // 1 hour

/** The longest title the chat list shows on one line before it cuts it off. */
export const CHAT_TITLE_MAX_CHARS = 52;

/** The longest preview the chat list shows under a title. */
export const CHAT_PREVIEW_MAX_CHARS = 90;

function cutText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 3).trimEnd()}...` : text;
}

/** A title cut to fit the chat list. */
export function cutChatTitle(text: string): string {
  return cutText(text, CHAT_TITLE_MAX_CHARS);
}

/** A preview cut to fit under a title in the chat list. */
export function cutChatPreview(text: string): string {
  return cutText(text, CHAT_PREVIEW_MAX_CHARS);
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

/** The tag of a chat's reply notification, which clients use to clear it once the chat is read. */
export function chatNotificationTag(sessionId: string): string {
  return `slopmiles-chat-${sessionId}`;
}
