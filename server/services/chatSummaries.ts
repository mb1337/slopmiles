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
  getAgySummaryReasoningEffort,
  getCodexSummaryModel,
  getCodexSummaryReasoningEffort,
  getPiSummaryModel,
  getPiSummaryThinkingLevel,
  stripMarkdownForPreview,
} from '../db.js';
import { getKnownAgyModels, getModelDisplayLabel } from './agyCli.js';
import { runWorkspaceCoachPrompt, type WorkspaceCoachAvailability } from './aiProvider.js';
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

/** Whether the first message is too long to be the chat's title as it is. */
export function needsGeneratedTitle(firstMessage: string): boolean {
  return collapseWhitespace(firstMessage).length > CHAT_TITLE_MAX_CHARS;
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
  }
}

export function buildTitlePrompt(firstMessage: string): string {
  return [
    "Write a short title for a running coach chat that starts with the athlete's message below.",
    `It is shown in a list of past chats, so it must be at most ${CHAT_TITLE_MAX_CHARS} characters.`,
    'Use 2 to 6 words in sentence case. Name the topic, not the request: "Marathon taper plan", not "Can you help me with my taper".',
    'No quotes, no ending punctuation, no emoji.',
    'Reply with only the title. Do not read, run or change anything.',
    '',
    '<message>',
    firstMessage.trim().slice(0, MAX_PROMPT_TEXT_CHARS),
    '</message>',
  ].join('\n');
}

export function buildReplySummaryPrompt(reply: string): string {
  return [
    "Summarize the running coach's reply below in one plain sentence.",
    // Models overshoot a character limit, so ask for less than the list shows.
    `It is shown under the chat's title in a list of past chats, so keep it under ${CHAT_PREVIEW_MAX_CHARS - 20} characters.`,
    'Give the gist of what the coach said or decided, like "Skip Thursday\'s tempo and run easy until the calf settles."',
    'No Markdown, no quotes, no emoji, and do not start with "The coach".',
    'Reply with only the summary. Do not read, run or change anything.',
    '',
    '<reply>',
    reply.trim().slice(0, MAX_PROMPT_TEXT_CHARS),
    '</reply>',
  ].join('\n');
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

/** The title from a model's reply, or null when the reply has none. */
export function cleanGeneratedTitle(response: string): string | null {
  const line = firstPlainLine(response);
  const title = line?.replace(/[.!?:;,]+$/, '').trim();
  return title ? cutChatTitle(title) : null;
}

/** The summary from a model's reply, or null when the reply has none. */
export function cleanGeneratedSummary(response: string): string | null {
  const line = firstPlainLine(response);
  return line ? cutChatPreview(line) : null;
}

/** Runs one small-model prompt in an empty folder. Never throws: null on any failure. */
async function runSmallPrompt(
  availability: AvailableCoach,
  prompt: string,
  logLabel: string
): Promise<string | null> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-summary-'));
  try {
    const outcome = await runWorkspaceCoachPrompt({
      task: 'chat_summary',
      cwd,
      prompt,
      logLabel,
      availability: withSummaryModel(availability),
    });
    return outcome.available ? outcome.response : null;
  } catch (err) {
    console.warn(
      `[chat] Couldn't write a ${logLabel}: ${err instanceof Error ? err.message : String(err)}`
    );
    return null;
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

/** A title that fits the chat list, or null; the chat then keeps the title cut from its message. */
export async function generateSessionTitle(
  firstMessage: string,
  availability: AvailableCoach
): Promise<string | null> {
  const response = await runSmallPrompt(availability, buildTitlePrompt(firstMessage), 'chat title');
  return response === null ? null : cleanGeneratedTitle(response);
}

/** A one-line summary of a reply for the chat list, or null; the list then shows the reply cut. */
export async function generateReplySummary(
  reply: string,
  availability: AvailableCoach
): Promise<string | null> {
  const response = await runSmallPrompt(
    availability,
    buildReplySummaryPrompt(reply),
    'chat reply summary'
  );
  return response === null ? null : cleanGeneratedSummary(response);
}

/** The title if it is ready within `ms`: null when generation failed, undefined while it runs on. */
export async function settleTitleWithin(
  pending: Promise<string | null>,
  ms: number
): Promise<string | null | undefined> {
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
