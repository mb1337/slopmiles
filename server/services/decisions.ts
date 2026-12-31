import crypto from 'node:crypto';
import { getCachedDecision, isCoachEnabled, saveCachedDecision } from '../db.js';
import { assertCoachEnabled } from './coachSwitch.js';

/**
 * Google's Decisions API: scores fixed answers instead of writing text. Optional, and only used
 * when GEMINI_DECISIONS_API_KEY is set. The name is deliberately not GEMINI_API_KEY, which pi would
 * pick up and bill coaching turns to.
 * https://aistudio.google.com/docs/decisions-api
 */
const DECISIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/decisions';
const DEFAULT_DECISION_MODEL = 'gemini-decision-2';
const DECISION_TIMEOUT_MS = 5_000;

export type DecisionQuestion =
  | {
      type: 'noul';
      instructions: string;
      criteria?: { true_description: string; false_description: string };
    }
  | { type: 'score'; instructions: string; criteria: readonly string[] };

export interface DecisionAnswer {
  /** Probability of yes (0–1) for `noul`, or the probability-weighted level index for `score`. */
  value: number;
  confidence: number;
}

function getDecisionsApiKey(): string | null {
  return process.env.GEMINI_DECISIONS_API_KEY?.trim() || null;
}

export function isDecisionsConfigured(): boolean {
  return isCoachEnabled() && getDecisionsApiKey() !== null;
}

/** Answers one question about `input`. The same question about the same input is only sent once. */
export async function askDecision(
  input: string,
  question: DecisionQuestion
): Promise<DecisionAnswer & { cached: boolean }> {
  assertCoachEnabled();
  const apiKey = getDecisionsApiKey();
  if (!apiKey) throw new Error('GEMINI_DECISIONS_API_KEY is not set.');

  const body = JSON.stringify({
    model: process.env.GEMINI_DECISIONS_MODEL?.trim() || DEFAULT_DECISION_MODEL,
    input,
    questions: { answer: question },
  });
  const cacheKey = crypto.createHash('sha256').update(body).digest('hex');
  const cached = getCachedDecision<DecisionAnswer>(cacheKey);
  if (cached) return { ...cached, cached: true };

  const res = await fetch(DECISIONS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body,
    signal: AbortSignal.timeout(DECISION_TIMEOUT_MS),
  });
  const data = (await res.json().catch(() => null)) as {
    answers?: { answer?: { noul?: unknown; score?: unknown; confidence?: unknown } };
    error?: { message?: string };
  } | null;
  if (!res.ok) {
    throw new Error(`Decisions API error (${res.status}): ${data?.error?.message ?? 'no details'}`);
  }

  const raw = data?.answers?.answer;
  const value = question.type === 'noul' ? raw?.noul : raw?.score;
  const max = question.type === 'noul' ? 1 : question.criteria.length - 1;
  const confidence = raw?.confidence;
  if (typeof value !== 'number' || !(value >= 0 && value <= max) || typeof confidence !== 'number') {
    throw new Error('Decisions API returned an unexpected answer.');
  }
  const answer: DecisionAnswer = { value, confidence };
  saveCachedDecision(cacheKey, answer);
  return { ...answer, cached: false };
}
