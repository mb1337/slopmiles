import type { CoachFollowUpQuestion } from './types.js';

/** Most questions the coach may ask in one review run. */
export const MAX_FOLLOW_UP_QUESTIONS = 3;
export const MAX_FOLLOW_UP_QUESTION_LENGTH = 300;
export const MAX_FOLLOW_UP_ANSWER_LENGTH = 2000;

export function isFollowUpAnswered(q: CoachFollowUpQuestion): boolean {
  return Boolean(q.answer?.trim());
}

export function getUnansweredFollowUps(
  questions: CoachFollowUpQuestion[] | undefined
): CoachFollowUpQuestion[] {
  return (questions ?? []).filter((q) => !isFollowUpAnswered(q));
}

/**
 * Cleans the coach's `output/questions.json` content: a list of question strings
 * (or `{ "question": "..." }` objects). Blank and duplicate entries are dropped.
 */
export function parseFollowUpQuestionList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    const text =
      typeof item === 'string'
        ? item
        : item && typeof item === 'object' && typeof (item as { question?: unknown }).question === 'string'
          ? (item as { question: string }).question
          : '';
    const normalized = text.replace(/\s+/g, ' ').trim().slice(0, MAX_FOLLOW_UP_QUESTION_LENGTH);
    const key = normalized.toLowerCase();
    if (!normalized || seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
    if (result.length >= MAX_FOLLOW_UP_QUESTIONS) break;
  }
  return result;
}

/**
 * Combines the questions already on a report with the questions the coach wrote in
 * a new run. Answered questions are kept as they are. Unanswered questions are replaced
 * by the coach's current list, keeping the id (and askedAt) of any question it repeats.
 */
export function mergeFollowUpQuestions(params: {
  existing: CoachFollowUpQuestion[] | undefined;
  coachQuestions: string[];
  nowIso: string;
  createId: () => string;
}): CoachFollowUpQuestion[] {
  const existing = params.existing ?? [];
  const answered = existing.filter(isFollowUpAnswered);
  const answeredKeys = new Set(answered.map((q) => q.question.trim().toLowerCase()));
  const pendingByKey = new Map(
    existing.filter((q) => !isFollowUpAnswered(q)).map((q) => [q.question.trim().toLowerCase(), q])
  );

  const next: CoachFollowUpQuestion[] = [...answered];
  for (const question of params.coachQuestions) {
    const key = question.trim().toLowerCase();
    if (answeredKeys.has(key)) continue;
    const prior = pendingByKey.get(key);
    next.push(
      prior
        ? { id: prior.id, question, askedAt: prior.askedAt }
        : { id: params.createId(), question, askedAt: params.nowIso }
    );
  }
  return next;
}

/**
 * Applies the athlete's answers. Returns null if an id is unknown. A blank answer
 * clears an existing one.
 */
export function applyFollowUpAnswers(params: {
  questions: CoachFollowUpQuestion[] | undefined;
  answers: Array<{ questionId: string; answer: string }>;
  nowIso: string;
}): CoachFollowUpQuestion[] | null {
  const questions = params.questions ?? [];
  const byId = new Map(params.answers.map((a) => [a.questionId, a.answer]));
  for (const id of byId.keys()) {
    if (!questions.some((q) => q.id === id)) return null;
  }
  return questions.map((q) => {
    if (!byId.has(q.id)) return q;
    const answer = (byId.get(q.id) ?? '').trim().slice(0, MAX_FOLLOW_UP_ANSWER_LENGTH);
    if (!answer) {
      const { answer: _a, answeredAt: _t, ...rest } = q;
      return rest;
    }
    if (answer === q.answer) return q;
    return { ...q, answer, answeredAt: params.nowIso };
  });
}
