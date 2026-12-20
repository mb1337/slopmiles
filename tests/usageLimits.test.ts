import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const {
  CoachUsageLimitError,
  formatResetTime,
  isUsageLimitMessage,
  parseUsageLimitResetAt,
  toUsageLimitError,
} = await import('../server/services/usageLimits.js');

const CHICAGO = 'America/Chicago';
// Saturday 19 Dec 2026, 9:00 PM in Chicago.
const NOW = new Date('2026-12-20T03:00:00Z');

describe('usage limit detection', () => {
  it('recognizes how each coach CLI reports a spent allowance', () => {
    for (const message of [
      "Codex CLI turn failed: You've hit your usage limit. Upgrade to Pro or try again at 3:04 AM.",
      'Claude Code turn failed: Claude AI usage limit reached|1797760800',
      "Claude Code turn failed: You've hit your limit · resets 3am (America/Chicago)",
      'pi turn failed (error): 429 Too Many Requests: insufficient_quota',
      'Antigravity CLI returned status ERROR: RESOURCE_EXHAUSTED: Resets in 4m42s.',
      'pi exited (1): Error: status 429',
    ]) {
      assert.ok(isUsageLimitMessage(message), message);
    }
  });

  it('does not mistake other failures for one', () => {
    for (const message of [
      'Codex CLI exited (1): sandbox denied the command',
      // Claude Code prints this event on every run; it is not a refusal by itself.
      'Claude Code exited (1): {"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}',
      'Coach output invalid: plan has 429 minutes on Tuesday',
    ]) {
      assert.equal(isUsageLimitMessage(message), false, message);
    }
    assert.equal(
      toUsageLimitError(new Error('Codex CLI timed out after 330s (partial: rate limit)'), 'codex_cli'),
      null
    );
  });
});

describe('usage limit reset times', () => {
  const resetAt = (message: string) => parseUsageLimitResetAt(message, NOW, CHICAGO)?.toISOString() ?? null;

  it("reads Codex's local time, today, tomorrow, or with a date, one minute past it", () => {
    assert.equal(resetAt('try again at 11:30 PM.'), '2026-12-20T05:31:00.000Z');
    // 3:04 AM has already passed at 9 PM, so a bare time rolls to tomorrow.
    assert.equal(resetAt('try again at 3:04 AM.'), '2026-12-20T09:05:00.000Z');
    assert.equal(resetAt('Try again at Dec 22nd, 2026 3:04 PM.'), '2026-12-22T21:05:00.000Z');
    assert.equal(resetAt('Try again at Dec 18th, 2026 3:04 PM.'), null);
  });

  it("reads Claude Code's reset, in the zone it names, as the next time to come", () => {
    // 3am has passed in Chicago today, so it is tomorrow's.
    assert.equal(resetAt('hit your limit · resets 3am (America/Chicago)'), '2026-12-20T09:00:00.000Z');
    assert.equal(resetAt('hit your limit · resets 10:30pm (America/New_York)'), '2026-12-20T03:30:00.000Z');
    assert.equal(resetAt('Claude AI usage limit reached|1797760800'), '2026-12-20T10:00:00.000Z');
  });

  it('reads relative resets and Gemini retry delays', () => {
    assert.equal(resetAt('RESOURCE_EXHAUSTED. Resets in 4m42s.'), '2026-12-20T03:04:42.000Z');
    assert.equal(resetAt('Rate limited. Try again in 2 hours.'), '2026-12-20T05:00:00.000Z');
    assert.equal(resetAt('{"retryDelay": "30s"}'), '2026-12-20T03:00:30.000Z');
  });

  it('gives none for a time already past or a message without one', () => {
    assert.equal(resetAt('Claude AI usage limit reached|1700000000'), null);
    assert.equal(resetAt("You've hit your usage limit."), null);
  });

  it('says the reset in the athlete zone', () => {
    const err = new CoachUsageLimitError({
      provider: 'codex_cli',
      resetAt: new Date('2026-12-20T09:05:00Z'),
      detail: 'Codex CLI turn failed: usage limit',
      displayTimeZone: CHICAGO,
      now: NOW,
    });
    assert.match(err.message, /^Codex hit its usage limit until tomorrow at 3:05 AM/);
    assert.equal(err.resetAt, '2026-12-20T09:05:00.000Z');
    // Across a spring-forward night (23-hour day), 11:30 PM -> 3:05 AM next morning is still tomorrow.
    assert.equal(
      formatResetTime(new Date('2026-03-08T08:05:00Z'), CHICAGO, new Date('2026-03-08T05:30:00Z')),
      'tomorrow at 3:05 AM'
    );
  });
});
