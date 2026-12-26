import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CHAT_PREVIEW_MAX_CHARS,
  CHAT_TITLE_MAX_CHARS,
  cutChatPreview,
  cutChatTitle,
} from '../../shared/chatSessions.js';
import type { AiModelInfo } from '../../shared/types.js';
import {
  getAgySummaryModel,
  getClaudeSummaryEffort,
  getClaudeSummaryModel,
  getAgySummaryReasoningEffort,
  getCodexSummaryModel,
  getCodexSummaryReasoningEffort,
  getPiSummaryModel,
  getPiSummaryThinkingLevel,
  stripMarkdownForPreview,
} from '../db.js';
import { getKnownAgyModels, getModelDisplayLabel } from './agyCli.js';
import { getClaudeModelDisplayLabel, getKnownClaudeModels } from './claudeCli.js';
import { runWorkspaceCoachPrompt, type WorkspaceCoachAvailability } from './aiProvider.js';
import { CoachUsageLimitError } from './usageLimits.js';
import { CoachRunStoppedError } from './cliRuntime.js';
import { getCodexModelDisplayLabel, getKnownCodexModels } from './codexCli.js';
import { getKnownPiModels, getPiModelDisplayLabel, readPiDefaultModel } from './piCli.js';

/** How long a finished reply waits for its chat's title; a later title is saved when it arrives. */
export const SESSION_TITLE_GRACE_MS = 3_000;

const MAX_PROMPT_TEXT_CHARS = 4_000;

type AvailableCoach = Extract<WorkspaceCoachAvailability, { available: true }>;
type Provider = AvailableCoach['generatorMode'];

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** The first message as the title, cut to fit the chat list. */
export function deriveSessionTitle(firstMessage: string): string {
  const cleaned = collapseWhitespace(firstMessage);
  return cleaned ? cutChatTitle(cleaned) : 'New Chat';
}

/** Whether a reply is too long to show whole under the chat's title. */
export function needsReplySummary(reply: string): boolean {
  return stripMarkdownForPreview(reply).length > CHAT_PREVIEW_MAX_CHARS;
}

const SMALL_MODEL_RE = /(?:^|[-_/.:\s])(mini|nano|haiku|flash|lite|small|tiny)(?=$|[-_/.:\s\d])/i;

export function isSmallModelId(modelId: string): boolean {
  return SMALL_MODEL_RE.test(modelId);
}

/** The lowest reasoning level a model takes, from the ones that mean "think little or not at all". */
function lowestEffort(model: AiModelInfo | undefined, fallback: string): string {
  const efforts = model?.reasoningEfforts;
  if (!efforts || efforts.length === 0) return fallback;
  for (const level of ['none', 'off', 'minimal', 'low']) {
    if (efforts.includes(level)) return level;
  }
  return fallback;
}

/** The part of a model id two models must share to be from the same family or provider. */
function familyOf(modelId: string, provider: Provider): string {
  const id = modelId.trim().toLowerCase();
  if (provider === 'pi_cli') return id.split('/')[0] ?? '';
  return id.split(/[-_/.]/)[0] ?? '';
}

export interface SummaryModelSetting {
  /** Blank picks a small model automatically. */
  model: string;
  /** Blank uses the model's lowest level. */
  effort: string;
}

export function getSummaryModelSetting(provider: Provider): SummaryModelSetting {
  switch (provider) {
    case 'codex_cli':
      return { model: getCodexSummaryModel(), effort: getCodexSummaryReasoningEffort() };
    case 'antigravity_cli':
      return { model: getAgySummaryModel(), effort: getAgySummaryReasoningEffort() };
    case 'pi_cli':
      return { model: getPiSummaryModel(), effort: getPiSummaryThinkingLevel() };
    case 'claude_cli':
      return { model: getClaudeSummaryModel(), effort: getClaudeSummaryEffort() };
  }
}

/**
 * The model and reasoning level for titles and summaries: the one chosen in Settings, or else a
 * small model the provider is known to offer, from the chat model's family when there is one,
 * else the chat model itself. A level left blank is the model's lowest.
 */
export function pickSummaryModel(
  availability: AvailableCoach,
  setting: SummaryModelSetting,
  knownModels: AiModelInfo[]
): { model: string; effort: string } {
  const provider = availability.generatorMode;
  const fallbackEffort = provider === 'pi_cli' ? 'off' : 'low';
  const withEffort = (model: string) => ({
    model,
    effort:
      setting.effort.trim() ||
      lowestEffort(
        knownModels.find((m) => m.id === model),
        fallbackEffort
      ),
  });

  if (setting.model.trim()) return withEffort(setting.model.trim());

  const chatModel =
    availability.model.trim() || (provider === 'pi_cli' ? (readPiDefaultModel() ?? '') : '');
  if (chatModel && isSmallModelId(chatModel)) return withEffort(chatModel);

  const small = knownModels.filter((m) => isSmallModelId(m.id));
  const family = chatModel ? familyOf(chatModel, provider) : '';
  const sameFamily = family ? small.find((m) => familyOf(m.id, provider) === family) : undefined;
  // pi lists only providers it can sign in to, so any of them works; other CLIs offer a fixed
  // set, but a small model from another family still beats the full-size chat model.
  const picked = sameFamily ?? small[0];
  return withEffort(picked ? picked.id : availability.model);
}

function knownModelsFor(provider: Provider): AiModelInfo[] {
  switch (provider) {
    case 'codex_cli':
      return getKnownCodexModels();
    case 'antigravity_cli':
      return getKnownAgyModels();
    case 'pi_cli':
      return getKnownPiModels();
    case 'claude_cli':
      return getKnownClaudeModels();
  }
}

function withSummaryModel(availability: AvailableCoach): AvailableCoach {
  const provider = availability.generatorMode;
  const { model, effort } = pickSummaryModel(
    availability,
    getSummaryModelSetting(provider),
    knownModelsFor(provider)
  );
  switch (availability.generatorMode) {
    case 'codex_cli':
      return {
        ...availability,
        model,
        reasoningEffort: effort,
        modelUsed: getCodexModelDisplayLabel(model, effort),
      };
    case 'antigravity_cli':
      return {
        ...availability,
        model,
        reasoningEffort: effort,
        modelUsed: getModelDisplayLabel(model, effort),
      };
    case 'pi_cli':
      return {
        ...availability,
        model,
        thinkingLevel: effort,
        modelUsed: getPiModelDisplayLabel(model, effort),
      };
    case 'claude_cli':
      return {
        ...availability,
        model,
        reasoningEffort: effort,
        modelUsed: getClaudeModelDisplayLabel(model, effort),
      };
  }
}

/** A generated title, and whether the message alone left its subject unclear. */
export interface GeneratedTitle {
  title: string;
  needsRefinement: boolean;
}

/** The reply shape for titles; Codex enforces it, the other CLIs are asked for it. */
export const TITLE_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    needsRefinement: { type: 'boolean' },
  },
  required: ['title', 'needsRefinement'],
  additionalProperties: false,
} as const;

export const SUMMARY_OUTPUT_SCHEMA = {
  type: 'object',
  properties: { summary: { type: 'string' } },
  required: ['summary'],
  additionalProperties: false,
} as const;

const TITLE_RULES = [
  `It is shown in a list of past chats, so it must be at most ${CHAT_TITLE_MAX_CHARS} characters.`,
  'Use 2 to 6 words in sentence case. Name the topic, not the request: "Marathon taper plan", not "Can you help me with my taper".',
  'Keep the detail that tells this chat apart from similar ones: which race, workout, day or body part.',
  'Do not copy and cut the message, and do not say the matter is settled.',
  'No quotes, no ending punctuation, no emoji.',
];

export function buildTitlePrompt(firstMessage: string): string {
  return [
    "Write a short title for a running coach chat that starts with the athlete's message below.",
    ...TITLE_RULES,
    'Set needsRefinement to true only when the message does not say what it is about, such as "thoughts?" or "what do you make of this"; otherwise false.',
    'Reply with only a JSON object: {"title": "...", "needsRefinement": false}. Do not read, run or change anything.',
    '',
    '<message>',
    firstMessage.trim().slice(0, MAX_PROMPT_TEXT_CHARS),
    '</message>',
  ].join('\n');
}

/** Asks again once the coach has answered, for a chat whose first message left the subject unclear. */
export function buildRefinedTitlePrompt(
  firstMessage: string,
  reply: string,
  previousTitle: string
): string {
  return [
    "Retitle a running coach chat now that the coach has answered the athlete's first message.",
    `Its title is now ${JSON.stringify(previousTitle)}. Keep it if it already names the topic; otherwise name what the athlete turned out to be asking about.`,
    ...TITLE_RULES,
    'Reply with only a JSON object: {"title": "...", "needsRefinement": false}. Do not read, run or change anything.',
    '',
    '<message>',
    firstMessage.trim().slice(0, MAX_PROMPT_TEXT_CHARS),
    '</message>',
    '',
    '<reply>',
    reply.trim().slice(0, MAX_PROMPT_TEXT_CHARS),
    '</reply>',
  ].join('\n');
}

export function buildReplySummaryPrompt(reply: string): string {
  return [
    "Summarize the running coach's reply below in one plain sentence.",
    // Models overshoot a character limit, so ask for less than the list shows.
    `It is shown under the chat's title in a list of past chats, so keep it under ${CHAT_PREVIEW_MAX_CHARS - 20} characters.`,
    'Give the gist of what the coach said or decided, like "Skip Thursday\'s tempo and run easy until the calf settles."',
    'No Markdown, no quotes, no emoji, and do not start with "The coach".',
    'Reply with only a JSON object: {"summary": "..."}. Do not read, run or change anything.',
    '',
    '<reply>',
    reply.trim().slice(0, MAX_PROMPT_TEXT_CHARS),
    '</reply>',
  ].join('\n');
}

/** The JSON object in a model's reply, or null when it has none. */
export function parseJsonObject(response: string): Record<string, unknown> | null {
  const start = response.indexOf('{');
  const end = response.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(response.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** The first line of a model's reply as plain text, or null when it has none. */
function firstPlainLine(response: string): string | null {
  const line = response
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return null;
  const text = stripMarkdownForPreview(line.replace(/^(title|summary)\s*:\s*/i, ''))
    .replace(/^(title|summary)\s*:\s*/i, '')
    .replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '')
    .trim();
  return text || null;
}

/**
 * The text of one JSON field, or, from a CLI that ignored the JSON request, the reply's first
 * line. A reply that is JSON without the field has nothing to use. Claude, held to a schema and
 * asked for JSON as well, often puts the whole object inside the field, so the field is read again.
 */
function readGeneratedField(response: string, field: string): string | null {
  const json = parseJsonObject(response);
  if (json) {
    const value = json[field];
    return typeof value === 'string' ? readGeneratedField(value, field) : null;
  }
  return firstPlainLine(response);
}

/** The title from a model's reply, or null when the reply has none. */
export function cleanGeneratedTitle(response: string): GeneratedTitle | null {
  const title = readGeneratedField(response, 'title')?.replace(/[.!?:;,]+$/, '').trim();
  if (!title) return null;
  return {
    title: cutChatTitle(title),
    needsRefinement: parseJsonObject(response)?.needsRefinement === true,
  };
}

/** The summary from a model's reply, or null when the reply has none. */
export function cleanGeneratedSummary(response: string): string | null {
  const summary = readGeneratedField(response, 'summary');
  return summary ? cutChatPreview(summary) : null;
}

/** Failures that come back the same on every try: sign-in, permission and quota refusals. */
const PROVIDER_REFUSAL_RE =
  /\b(?:401|403|forbidden|unauthori[sz]ed|not signed in|not logged in|quota|usage limit|rate limit)\b/i;

export function isProviderRefusal(err: unknown): boolean {
  if (err instanceof CoachUsageLimitError) return true;
  return PROVIDER_REFUSAL_RE.test(err instanceof Error ? err.message : String(err));
}

/** Whether a failed title is worth another try: not a refusal, and not a timeout either. */
export function isRetryableTitleFailure(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return !isProviderRefusal(err) && !/timed out/i.test(message);
}

const TITLE_RETRY_DELAYS_MS = [2_000, 4_000];

/** Runs one small-model prompt in a folder with nothing but its photos, if any; throws when it fails. */
export async function runSmallPrompt(
  availability: AvailableCoach,
  prompt: string,
  logLabel: string,
  outputSchema: object,
  options: { task?: 'chat_summary' | 'shoe_photo'; photos?: Array<{ name: string; source: string }>; signal?: AbortSignal } = {}
): Promise<string | null> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-summary-'));
  try {
    // Copies, so a CLI that opens the files itself needs nothing outside this folder.
    const imagePaths = (options.photos ?? []).map(({ name, source }) => {
      const target = path.join(cwd, name);
      fs.copyFileSync(source, target);
      return target;
    });
    const outcome = await runWorkspaceCoachPrompt({
      task: options.task ?? 'chat_summary',
      cwd,
      prompt,
      logLabel,
      availability: withSummaryModel(availability),
      outputSchema,
      imagePaths,
      signal: options.signal,
    });
    return outcome.available ? outcome.response : null;
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

function warnFailed(logLabel: string, err: unknown): void {
  console.warn(
    `[chat] Couldn't write a ${logLabel}: ${err instanceof Error ? err.message : String(err)}`
  );
}

/** Runs a title prompt, trying again after a failure that may pass. Never throws: null on failure. */
async function runTitlePrompt(
  availability: AvailableCoach,
  prompt: string,
  logLabel: string,
  retryDelaysMs: readonly number[],
  signal?: AbortSignal
): Promise<GeneratedTitle | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await runSmallPrompt(availability, prompt, logLabel, TITLE_OUTPUT_SCHEMA, { signal });
      return response === null ? null : cleanGeneratedTitle(response);
    } catch (err) {
      if (err instanceof CoachRunStoppedError) return null;
      const delay = retryDelaysMs[attempt];
      if (delay === undefined || !isRetryableTitleFailure(err)) {
        warnFailed(logLabel, err);
        return null;
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/** A title that fits the chat list, or null; the chat then keeps the title cut from its message. */
export async function generateSessionTitle(
  firstMessage: string,
  availability: AvailableCoach,
  options?: { retryDelaysMs?: readonly number[]; signal?: AbortSignal }
): Promise<GeneratedTitle | null> {
  return runTitlePrompt(
    availability,
    buildTitlePrompt(firstMessage),
    'chat title',
    options?.retryDelaysMs ?? TITLE_RETRY_DELAYS_MS,
    options?.signal
  );
}

/** A title written from the first message and the coach's reply, or null on failure. */
export async function generateRefinedSessionTitle(
  firstMessage: string,
  reply: string,
  previousTitle: string,
  availability: AvailableCoach
): Promise<string | null> {
  const refined = await runTitlePrompt(
    availability,
    buildRefinedTitlePrompt(firstMessage, reply, previousTitle),
    'refined chat title',
    []
  );
  return refined?.title ?? null;
}

/** A one-line summary of a reply for the chat list, or null; the list then shows the reply cut. */
export async function generateReplySummary(
  reply: string,
  availability: AvailableCoach
): Promise<string | null> {
  try {
    const response = await runSmallPrompt(
      availability,
      buildReplySummaryPrompt(reply),
      'chat reply summary',
      SUMMARY_OUTPUT_SCHEMA
    );
    return response === null ? null : cleanGeneratedSummary(response);
  } catch (err) {
    warnFailed('chat reply summary', err);
    return null;
  }
}

/** The title if it is ready within `ms`: null when generation failed, undefined while it runs on. */
export async function settleTitleWithin<T>(
  pending: Promise<T | null>,
  ms: number
): Promise<T | null | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
