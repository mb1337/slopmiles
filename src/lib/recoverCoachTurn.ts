import { api, ApiError } from './api';

const CHECK_MS = 1_500;
/** Failed checks in a row before giving up. A suspended app runs none, so time away doesn't count. */
const MAX_FAILED_CHECKS = 5;

export type CoachReply = Awaited<ReturnType<typeof api.sendCoachMessage>>;
type CoachChat = Awaited<ReturnType<typeof api.getCoachChat>>;

/** What was known before sending, so an older message with the same text isn't taken for this one. */
export interface TurnBaseline {
  /** Null for the first message of a new conversation. */
  sessionId: string | null;
  messageCount: number;
  /** Null when the list never loaded, so a new conversation can't be told apart. */
  knownSessionIds: string[] | null;
}

export interface RecoveredTurn {
  chat: CoachChat;
  reply: Pick<CoachReply, 'session' | 'sessions' | 'userMessage' | 'assistantMessage' | 'races'>;
}

type RecoveryApi = Pick<typeof api, 'getCoachTurn' | 'getCoachChat'>;

/**
 * Picks up a reply whose connection dropped, such as when the phone suspended the app: the server
 * finishes and saves it regardless. Null when the server has no such reply. The iOS app does the
 * same in `CoachStore.recoverTurn`.
 */
export async function recoverCoachTurn(
  turnId: string,
  text: string,
  baseline: TurnBaseline,
  client: RecoveryApi = api,
  checkMs = CHECK_MS
): Promise<RecoveredTurn | null> {
  let failedChecks = 0;
  while (true) {
    try {
      const { turn } = await client.getCoachTurn(turnId);
      if (!turn) return await findFinishedTurn(text, baseline, client);
      failedChecks = 0;
    } catch (err) {
      // The server answered, and won't say anything else next time.
      if (err instanceof ApiError) return null;
      failedChecks += 1;
      if (failedChecks === MAX_FAILED_CHECKS) return null;
    }
    await new Promise((resolve) => setTimeout(resolve, checkMs));
  }
}

async function findFinishedTurn(
  text: string,
  { sessionId, messageCount, knownSessionIds }: TurnBaseline,
  client: RecoveryApi
): Promise<RecoveredTurn | null> {
  if (sessionId) return readTurn(await client.getCoachChat(sessionId), sessionId, text, messageCount);
  if (!knownSessionIds) return null;
  // The server created the conversation with this message, so look for one that wasn't there.
  const { sessions } = await client.getCoachChat();
  for (const { id } of sessions.filter((s) => !knownSessionIds.includes(s.id))) {
    const found = readTurn(await client.getCoachChat(id), id, text, 0);
    if (found) return found;
  }
  return null;
}

function readTurn(
  chat: CoachChat,
  sessionId: string,
  text: string,
  messageCount: number
): RecoveredTurn | null {
  // The server answers with its default conversation if this one is gone.
  const session = chat.sessions.find((s) => s.id === sessionId);
  if (!session || chat.activeSessionId !== sessionId) return null;
  const added = chat.messages.slice(messageCount);
  const sentIndex = added.findLastIndex((m) => m.role === 'user' && m.content === text);
  if (sentIndex < 0) return null;
  const assistantMessage = added.slice(sentIndex).find((m) => m.role === 'assistant');
  if (!assistantMessage) return null;
  return {
    chat,
    reply: {
      session,
      sessions: chat.sessions,
      userMessage: added[sentIndex],
      assistantMessage,
      races: chat.races,
    },
  };
}
