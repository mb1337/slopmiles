import type { CoachChatTurnProgress } from '../../shared/types.js';
import { describeCoachActivity } from './coachActivity.js';
import { type CliProgressEvent, CoachRunStoppedError } from './cliRuntime.js';

/**
 * A chat turn the coach is working on: what it is doing now, and a way to stop it. The client picks
 * the id and sends it with the message, so it can follow the turn before the reply arrives.
 */
export class ChatTurn {
  readonly startedAt = new Date().toISOString();
  private readonly controller = new AbortController();
  private committed = false;
  private activity: string | null = null;
  private text = '';
  private replaceText = false;

  constructor(readonly id: string) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get progress(): CoachChatTurnProgress {
    return { id: this.id, startedAt: this.startedAt, activity: this.activity, text: this.text };
  }

  onProgress = (event: CliProgressEvent): void => {
    if (event.type === 'step') {
      this.activity = describeCoachActivity(event.tool, event.detail);
      return;
    }
    // Text before a tool call is a remark, not the reply: it stays up until the next message has words.
    if (event.start) this.replaceText = true;
    if (!event.text) return;
    this.text = this.replaceText ? event.text : this.text + event.text;
    this.replaceText = false;
    this.activity = 'Writing a reply';
  };

  throwIfStopped(): void {
    if (this.signal.aborted) throw new CoachRunStoppedError();
  }

  /** Call right before saving the turn: from here on it can't be stopped, only finished. */
  commit(): void {
    this.throwIfStopped();
    this.committed = true;
  }

  /** Returns false when the reply is already being saved. */
  stop(): boolean {
    if (this.committed) return false;
    this.controller.abort();
    return true;
  }

  /** Settles with `work`, or fails as soon as the turn is stopped, even while it waits in line. */
  untilStopped<T>(work: Promise<T>): Promise<T> {
    const stopped = new Promise<never>((_, reject) => {
      const fail = () => reject(new CoachRunStoppedError());
      if (this.signal.aborted) fail();
      else this.signal.addEventListener('abort', fail, { once: true });
    });
    return Promise.race([work, stopped]);
  }
}

const activeTurns = new Map<string, ChatTurn>();

const TURN_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

export function isValidChatTurnId(id: unknown): id is string {
  return typeof id === 'string' && TURN_ID_RE.test(id);
}

/** Returns null when a turn with this id is already running. */
export function beginChatTurn(id: string): ChatTurn | null {
  if (activeTurns.has(id)) return null;
  const turn = new ChatTurn(id);
  activeTurns.set(id, turn);
  return turn;
}

export function endChatTurn(turn: ChatTurn): void {
  if (activeTurns.get(turn.id) === turn) activeTurns.delete(turn.id);
}

export function hasActiveChatTurn(): boolean {
  return activeTurns.size > 0;
}

export function getChatTurn(id: string): ChatTurn | null {
  return activeTurns.get(id) ?? null;
}
