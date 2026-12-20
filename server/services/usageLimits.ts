import type { AiProviderMode } from '../../shared/types.js';

/**
 * Coach CLIs report a spent subscription allowance or API quota as an ordinary failure. Retrying
 * fails the same way until the limit resets, so these failures get their own error with the reset
 * time when the CLI gives one, and callers can say so instead of reporting a generic failure.
 */

const PROVIDER_NAMES: Record<AiProviderMode, string> = {
  codex_cli: 'Codex',
  claude_cli: 'Claude Code',
  pi_cli: 'Pi',
  antigravity_cli: 'Antigravity',
};

const USAGE_LIMIT_PATTERNS: readonly RegExp[] = [
  // Codex: "You've hit your usage limit." Claude Code: "Claude AI usage limit reached|1734567890".
  /usage limit/i,
  // Claude Code: "You've hit your limit · resets 3pm (America/Chicago)", "hit your weekly limit".
  /hit your (?:5-hour |session |weekly |opus |sonnet )?limit/i,
  /out of extra usage/i,
  // OpenAI "insufficient_quota", Gemini "QUOTA_EXHAUSTED", "Quota exceeded for ...".
  /quota/i,
  /RESOURCE_EXHAUSTED/,
  // Not Claude Code's routine `rate_limit_event` / `rate_limit_info` stream fields.
  /rate[ _-]?limit(?:ed|s)?\b/i,
  /too many requests/i,
  // A bare 429 only next to a word that marks it as a status, so a pace or distance never matches.
  /\b(?:status|HTTP|error|code)\b[^0-9\n]{0,3}429\b/i,
];

export function isUsageLimitMessage(message: string): boolean {
  return USAGE_LIMIT_PATTERNS.some((pattern) => pattern.test(message));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The zone a CLI prints wall-clock times in: its `TZ` (passed through to it), else the server's. */
export function cliTimeZone(): string {
  const fromEnv = process.env.TZ?.replace(/^:/, '').trim();
  if (fromEnv && isValidTimeZone(fromEnv)) return fromEnv;
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

interface WallTime {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
}

function wallTimeIn(date: Date, zone: string): WallTime {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value])
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

/** The instant a wall-clock time in a zone names. At a DST fall-back it takes the later one. */
function instantOf(wall: WallTime, zone: string): Date {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  const offsetAt = (ms: number) => {
    const seen = wallTimeIn(new Date(ms), zone);
    return Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute) - ms;
  };
  let ms = asUtc - offsetAt(asUtc);
  const corrected = asUtc - offsetAt(ms);
  if (corrected > ms) ms = corrected;
  return new Date(ms);
}

function addDays(wall: WallTime, days: number): WallTime {
  const d = new Date(Date.UTC(wall.year, wall.month - 1, wall.day + days));
  return { ...wall, year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function to24Hour(hour: number, meridiem: string): number {
  return (hour % 12) + (meridiem.toLowerCase() === 'pm' ? 12 : 0);
}

const DURATION_UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  sec: 1_000,
  secs: 1_000,
  second: 1_000,
  seconds: 1_000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  days: 86_400_000,
};

/** "4m42s", "1h", "2 hours 5 minutes", "1.5s". */
function parseDurationMs(text: string): number | null {
  let total = 0;
  let matched = false;
  for (const [, value, unit] of text.matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/gi)) {
    const ms = DURATION_UNIT_MS[unit.toLowerCase()];
    if (ms === undefined) return null;
    total += Number(value) * ms;
    matched = true;
  }
  return matched && total > 0 ? total : null;
}

const DURATION_TEXT = String.raw`((?:\d+(?:\.\d+)?\s*(?:ms|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)(?![a-z])\s*(?:and\s+|,\s*)?)+)`;

/**
 * When the limit in a CLI's error text lifts, or null when the text does not say. `now` is when the
 * CLI reported it, which fixes the date of a time without one.
 */
export function parseUsageLimitResetAt(
  message: string,
  now: Date = new Date(),
  zone: string = cliTimeZone()
): Date | null {
  const future = (date: Date | null) =>
    date && Number.isFinite(date.getTime()) && date.getTime() > now.getTime() ? date : null;

  // Claude Code (older): "Claude AI usage limit reached|1734567890".
  const epoch = /usage limit reached\|(\d{10})\b/i.exec(message);
  if (epoch) return future(new Date(Number(epoch[1]) * 1000));

  // Gemini: quotaResetTimeStamp "2026-12-20T09:00:00Z".
  const stamp = /quotaResetTimeStamp"?\s*:\s*"?([0-9T:.+-]+Z?)/.exec(message);
  if (stamp) {
    const parsed = future(new Date(stamp[1]));
    if (parsed) return parsed;
  }

  // Codex: "try again at 3:37 PM." today, else "try again at Nov 11th, 2026 3:37 PM.", in its zone.
  const codex =
    /[Tt]ry again at (?:([A-Z][a-z]{2}) (\d{1,2})(?:st|nd|rd|th)?,? (\d{4}) )?(\d{1,2}):(\d{2}) ?([AP]M)/.exec(
      message
    );
  if (codex) {
    const [, month, day, year, hour, minute, meridiem] = codex;
    const today = wallTimeIn(now, zone);
    const monthIndex = month ? MONTHS.indexOf(month) : -1;
    const hasExplicitDate = Boolean(month && monthIndex >= 0);
    let wall: WallTime = {
      year: hasExplicitDate ? Number(year) : today.year,
      month: hasExplicitDate ? monthIndex + 1 : today.month,
      day: hasExplicitDate ? Number(day) : today.day,
      hour: to24Hour(Number(hour), meridiem),
      minute: Number(minute),
    };
    // Codex drops the seconds, so the next minute is the first one past the reset.
    let reset = new Date(instantOf(wall, zone).getTime() + 60_000);
    if (!hasExplicitDate && reset.getTime() <= now.getTime()) {
      // A bare time that already passed today is the next one to come (tomorrow).
      wall = addDays(wall, 1);
      reset = new Date(instantOf(wall, zone).getTime() + 60_000);
    }
    return future(reset);
  }

  // Claude Code: "resets 3pm (America/Chicago)", "resets 3:30am", "resets Dec 21, 3pm (UTC)".
  const claude =
    /resets (?:([A-Z][a-z]{2}) (\d{1,2}),? (?:at )?)?(\d{1,2})(?::(\d{2}))?\s?(am|pm)(?: \(([A-Za-z0-9_+\-/]+)\))?/i.exec(
      message
    );
  if (claude) {
    const [, month, day, hour, minute, meridiem, namedZone] = claude;
    const resetZone = namedZone && isValidTimeZone(namedZone) ? namedZone : zone;
    const today = wallTimeIn(now, resetZone);
    const monthIndex = month ? MONTHS.indexOf(month) : -1;
    let wall: WallTime = {
      year: today.year,
      month: monthIndex >= 0 ? monthIndex + 1 : today.month,
      day: monthIndex >= 0 ? Number(day) : today.day,
      hour: to24Hour(Number(hour), meridiem),
      minute: minute ? Number(minute) : 0,
    };
    let reset = instantOf(wall, resetZone);
    if (reset.getTime() <= now.getTime()) {
      // A time alone is the next one to come; a date without a year that has passed is next year's.
      wall = monthIndex >= 0 ? { ...wall, year: wall.year + 1 } : addDays(wall, 1);
      reset = instantOf(wall, resetZone);
    }
    return future(reset);
  }

  // "Resets in 4m42s", "try again in 2 hours", "retry in 30s", Gemini quotaResetDelay / retryDelay.
  const relative =
    new RegExp(String.raw`(?:resets?|try again|retry(?:ing)?)(?: after| in)\s+${DURATION_TEXT}`, 'i').exec(
      message
    ) ?? /(?:quotaResetDelay|retryDelay)"?\s*:\s*"?((?:\d+(?:\.\d+)?(?:ms|h|m|s))+)/.exec(message);
  if (relative) {
    const ms = parseDurationMs(relative[1]);
    if (ms !== null) return future(new Date(now.getTime() + ms));
  }

  return null;
}

/**
 * "3:05 PM", "tomorrow at 3:05 PM", or "Sat, Dec 20 at 3:05 PM", in the athlete's zone. With
 * `preposition`, ready to follow a verb: "at 3:05 PM", "tomorrow at 3:05 PM", "on Sat, Dec 20 at…".
 */
export function formatResetTime(
  resetAt: Date,
  zone: string,
  now: Date = new Date(),
  options?: { preposition?: boolean }
): string {
  const lead = (word: string) => (options?.preposition ? `${word} ` : '');
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hour: 'numeric',
    minute: '2-digit',
  }).format(resetAt);
  const wallKey = (wall: Pick<WallTime, 'year' | 'month' | 'day'>) =>
    `${wall.year}-${wall.month}-${wall.day}`;
  const nowWall = wallTimeIn(now, zone);
  const resetKey = wallKey(wallTimeIn(resetAt, zone));
  if (resetKey === wallKey(nowWall)) return `${lead('at')}${time}`;
  if (resetKey === wallKey(addDays(nowWall, 1))) return `tomorrow at ${time}`;
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(resetAt);
  return `${lead('on')}${date} at ${time}`;
}

/** A coach run refused because the provider's usage allowance or quota is spent. */
export class CoachUsageLimitError extends Error {
  override readonly name = 'CoachUsageLimitError';
  readonly provider: AiProviderMode;
  /** When the limit lifts, as an ISO time, or null when the provider did not say. */
  readonly resetAt: string | null;
  /** The provider's own error text. */
  readonly detail: string;

  constructor(options: {
    provider: AiProviderMode;
    resetAt: Date | null;
    detail: string;
    displayTimeZone?: string;
    now?: Date;
    cause?: unknown;
  }) {
    const name = PROVIDER_NAMES[options.provider];
    const resetText = options.resetAt
      ? ` until ${formatResetTime(options.resetAt, options.displayTimeZone ?? cliTimeZone(), options.now)}`
      : '';
    super(`${name} hit its usage limit${resetText}, so the coach can't run now. ${options.detail}`.trim(), {
      cause: options.cause,
    });
    this.provider = options.provider;
    this.resetAt = options.resetAt ? options.resetAt.toISOString() : null;
    this.detail = options.detail;
  }
}

/**
 * The usage-limit error a failed run amounts to, or null when it failed for another reason. A
 * `CoachUsageLimitError` the CLI wrapper already raised (with a reset time from structured output)
 * keeps its reset time.
 */
export function toUsageLimitError(
  err: unknown,
  provider: AiProviderMode,
  options?: { now?: Date; displayTimeZone?: string }
): CoachUsageLimitError | null {
  if (err instanceof CoachUsageLimitError) {
    // Raised where the athlete's zone is unknown: say the reset time in theirs.
    if (!options?.displayTimeZone) return err;
    return new CoachUsageLimitError({
      provider: err.provider,
      resetAt: err.resetAt ? new Date(err.resetAt) : null,
      detail: err.detail,
      displayTimeZone: options.displayTimeZone,
      now: options.now,
      cause: err.cause,
    });
  }
  const message = err instanceof Error ? err.message : String(err);
  // A timeout says nothing about quota, whatever the partial output it quotes.
  if (/timed out after/i.test(message) || !isUsageLimitMessage(message)) return null;
  const now = options?.now ?? new Date();
  return new CoachUsageLimitError({
    provider,
    resetAt: parseUsageLimitResetAt(message, now),
    detail: message,
    displayTimeZone: options?.displayTimeZone,
    now,
    cause: err,
  });
}

/** How long a limit without a reset time is assumed to hold. */
const UNKNOWN_RESET_HOLD_MS = 60 * 60 * 1000;

const activeLimits = new Map<AiProviderMode, { resetAt: string | null; seenAt: number }>();

export function recordUsageLimit(err: CoachUsageLimitError, now: Date = new Date()): void {
  activeLimits.set(err.provider, { resetAt: err.resetAt, seenAt: now.getTime() });
}

export function clearUsageLimit(provider: AiProviderMode): void {
  activeLimits.delete(provider);
}

/** The provider's last usage limit while it still holds, or null. */
export function getActiveUsageLimit(
  provider: AiProviderMode,
  now: Date = new Date()
): { resetAt: string | null } | null {
  const limit = activeLimits.get(provider);
  if (!limit) return null;
  const until = limit.resetAt ? Date.parse(limit.resetAt) : limit.seenAt + UNKNOWN_RESET_HOLD_MS;
  if (now.getTime() >= until) {
    activeLimits.delete(provider);
    return null;
  }
  return { resetAt: limit.resetAt };
}

export function resetUsageLimitsForTests(): void {
  activeLimits.clear();
}
