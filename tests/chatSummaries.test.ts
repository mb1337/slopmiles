import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AiModelInfo } from '../shared/types.js';
import { CHAT_PREVIEW_MAX_CHARS, CHAT_TITLE_MAX_CHARS } from '../shared/chatSessions.js';
import {
  appendCoachChatMessage,
  createCoachChatSession,
  getCoachChatSessionById,
  markChatSummaryPending,
  saveCoachChatMessageSummary,
} from '../server/db.js';
import {
  buildRefinedTitlePrompt,
  buildReplySummaryPrompt,
  buildTitlePrompt,
  cleanGeneratedSummary,
  cleanGeneratedTitle,
  deriveSessionTitle,
  getSummaryModelSetting,
  isRetryableTitleFailure,
  needsReplySummary,
  settleTitleWithin,
} from '../server/services/chatSummaries.js';
import { isSmallModelId, pickSummaryModel } from '../server/services/modelChoice.js';

const AUTO = { model: '', effort: '' };

const LONG_QUESTION =
  'I have a half marathon in three weeks and my left calf has been tight since Sunday, should I skip the tempo?';

describe('chat titles and summaries', () => {
  it('cuts the first message to fit until a title arrives', () => {
    assert.equal(deriveSessionTitle('How was my long run?'), 'How was my long run?');
    assert.equal(deriveSessionTitle(LONG_QUESTION).length, CHAT_TITLE_MAX_CHARS);
  });

  it('reads the title and refinement flag from a JSON reply', () => {
    assert.deepEqual(
      cleanGeneratedTitle('{"title": "Calf tightness before half.", "needsRefinement": false}'),
      { title: 'Calf tightness before half', needsRefinement: false }
    );
    assert.deepEqual(
      cleanGeneratedTitle('```json\n{"title":"Tomorrow\'s run","needsRefinement":true}\n```'),
      { title: "Tomorrow's run", needsRefinement: true }
    );
    assert.equal(cleanGeneratedTitle('{"needsRefinement": true}'), null);
    assert.equal(cleanGeneratedTitle('{"title": "   "}'), null);
  });

  it('falls back to the first line from a CLI that ignored the JSON request', () => {
    const plain = (text: string) => cleanGeneratedTitle(text)?.title ?? null;
    assert.equal(plain('Calf tightness before half'), 'Calf tightness before half');
    assert.equal(plain('\n"Calf tightness before half."\n'), 'Calf tightness before half');
    assert.equal(plain('Title: **Taper week plan**'), 'Taper week plan');
    assert.equal(plain('## Skip the tempo?\nExtra text'), 'Skip the tempo');
    assert.equal(plain('  \n '), null);
    assert.equal(plain('word '.repeat(30))!.length, CHAT_TITLE_MAX_CHARS);
    assert.equal(cleanGeneratedTitle('Taper week plan')!.needsRefinement, false);
  });

  it('puts the athlete message in the prompt and asks for JSON', () => {
    const prompt = buildTitlePrompt(LONG_QUESTION);
    assert.match(prompt, /calf has been tight/);
    assert.match(prompt, /needsRefinement/);
  });

  it('retitles from the message, the reply and the title shown', () => {
    const prompt = buildRefinedTitlePrompt('thoughts?', 'Your Tuesday tempo looks too hard.', 'Thoughts');
    assert.match(prompt, /"Thoughts"/);
    assert.match(prompt, /<message>\nthoughts\?\n<\/message>/);
    assert.match(prompt, /<reply>\nYour Tuesday tempo looks too hard\.\n<\/reply>/);
  });

  it('retries a title only after a failure that may pass', () => {
    assert.equal(isRetryableTitleFailure(new Error('Codex CLI exited (1): stream disconnected')), true);
    assert.equal(isRetryableTitleFailure(new Error('Codex CLI turn failed: usage limit reached')), false);
    assert.equal(isRetryableTitleFailure(new Error('Request failed with 401 Unauthorized')), false);
    assert.equal(isRetryableTitleFailure(new Error('Codex CLI timed out after 90s')), false);
  });

  it('recognizes small model ids', () => {
    assert.equal(isSmallModelId('gpt-5.1-codex-mini'), true);
    assert.equal(isSmallModelId('anthropic/claude-haiku-5-5'), true);
    assert.equal(isSmallModelId('gemini-3-flash-lite'), true);
    assert.equal(isSmallModelId('gpt-5.4'), false);
    assert.equal(isSmallModelId('claude-opus-5-5'), false);
    assert.equal(isSmallModelId('minimax-m2'), false);
  });

  it('picks a small codex model at its lowest effort', () => {
    const models: AiModelInfo[] = [
      { id: 'gpt-5.4', label: 'GPT-5.4', reasoningEfforts: ['low', 'medium', 'high'] },
      { id: 'gpt-5.1-codex-mini', label: 'Mini', reasoningEfforts: ['minimal', 'low', 'medium'] },
    ];
    const picked = pickSummaryModel(
      {
        available: true,
        generatorMode: 'codex_cli',
        model: 'gpt-5.4',
        reasoningEffort: 'high',
        modelUsed: 'GPT-5.4',
        codexCliPath: 'codex',
      },
      AUTO,
      models
    );
    assert.deepEqual(picked, { model: 'gpt-5.1-codex-mini', effort: 'minimal' });
  });

  it('prefers a small model from the chat model’s own pi provider', () => {
    const models: AiModelInfo[] = [
      { id: 'google/gemini-3-flash', label: 'x', reasoningEfforts: ['off', 'low'] },
      { id: 'anthropic/claude-opus-5-5', label: 'x', reasoningEfforts: ['off', 'low'] },
      { id: 'anthropic/claude-haiku-5-5', label: 'x', reasoningEfforts: ['off', 'low'] },
    ];
    const picked = pickSummaryModel(
      {
        available: true,
        generatorMode: 'pi_cli',
        model: 'anthropic/claude-opus-5-5',
        thinkingLevel: 'high',
        modelUsed: 'x',
        piCliPath: 'pi',
      },
      AUTO,
      models
    );
    assert.deepEqual(picked, { model: 'anthropic/claude-haiku-5-5', effort: 'off' });
  });

  it('falls back to the chat model at low effort when no small model is known', () => {
    const picked = pickSummaryModel(
      {
        available: true,
        generatorMode: 'antigravity_cli',
        model: 'gemini-4-neon',
        reasoningEffort: 'high',
        modelUsed: 'x',
        agyCliPath: 'agy',
      },
      AUTO,
      [{ id: 'gemini-4-neon', label: 'Neon', reasoningEfforts: ['low', 'medium', 'high'] }]
    );
    assert.deepEqual(picked, { model: 'gemini-4-neon', effort: 'low' });
  });

  it('uses the model chosen in Settings, at its lowest level unless one is chosen', () => {
    const availability = {
      available: true as const,
      generatorMode: 'codex_cli' as const,
      model: 'gpt-6-astra',
      reasoningEffort: 'high',
      modelUsed: 'x',
      codexCliPath: 'codex',
    };
    const models: AiModelInfo[] = [
      { id: 'gpt-6-luna', label: 'Luna', reasoningEfforts: ['low', 'medium'] },
      { id: 'gpt-5.1-codex-mini', label: 'Mini', reasoningEfforts: ['minimal', 'low'] },
    ];
    assert.deepEqual(pickSummaryModel(availability, { model: 'gpt-6-luna', effort: 'medium' }, models), {
      model: 'gpt-6-luna',
      effort: 'medium',
    });
    assert.deepEqual(pickSummaryModel(availability, { model: 'gpt-6-luna', effort: '' }, models), {
      model: 'gpt-6-luna',
      effort: 'low',
    });
  });

  it('defaults to Gemini Helium and GPT-6 Luna at low effort', () => {
    assert.deepEqual(getSummaryModelSetting('antigravity_cli'), { model: 'gemini-helium', effort: 'low' });
    assert.deepEqual(getSummaryModelSetting('codex_cli'), { model: 'gpt-6-luna', effort: 'low' });
    assert.deepEqual(getSummaryModelSetting('pi_cli'), { model: '', effort: '' });
  });

  it('summarizes only replies too long for the list', () => {
    assert.equal(needsReplySummary('Nice work today — rest up.'), false);
    assert.equal(needsReplySummary(`**Short**\n\n${'Easy miles this week. '.repeat(8)}`), true);
    assert.match(buildReplySummaryPrompt('Skip the tempo.'), /<reply>\nSkip the tempo\.\n<\/reply>/);
    assert.equal(
      cleanGeneratedSummary('Summary: **Skip** Thursday’s tempo and run easy.\nmore'),
      'Skip Thursday’s tempo and run easy.'
    );
    assert.equal(
      cleanGeneratedSummary('{"summary": "Run easy until the calf settles."}'),
      'Run easy until the calf settles.'
    );
    // Recorded from Claude Code: the object again, inside its own field.
    assert.equal(
      cleanGeneratedSummary('{"summary":"{\\"summary\\": \\"Easy runs look good, but watch the calf.\\"}"}'),
      'Easy runs look good, but watch the calf.'
    );
    assert.equal(cleanGeneratedSummary('word '.repeat(40))!.length, CHAT_PREVIEW_MAX_CHARS);
    assert.equal(cleanGeneratedSummary(''), null);
  });

  it('shows a saved summary as the preview and flags chats still being summarized', () => {
    const session = createCoachChatSession('Calf question');
    const reply = `Here is the plan. ${'Run easy and keep the calf loose. '.repeat(6)}`;
    appendCoachChatMessage({
      id: 'summary-reply-1',
      sessionId: session.id,
      role: 'assistant',
      content: reply,
      createdAt: new Date().toISOString(),
    });
    markChatSummaryPending(session.id, true);
    let listed = getCoachChatSessionById(session.id)!;
    assert.equal(listed.summaryPending, true);
    assert.ok(listed.lastMessagePreview!.startsWith('Here is the plan.'));

    saveCoachChatMessageSummary('summary-reply-1', 'Run easy until the calf settles.');
    markChatSummaryPending(session.id, false);
    listed = getCoachChatSessionById(session.id)!;
    assert.equal(listed.summaryPending, undefined);
    assert.equal(listed.lastMessagePreview, 'Run easy until the calf settles.');
  });

  it('tells a slow title apart from a failed one', async () => {
    assert.equal(await settleTitleWithin(Promise.resolve('Done'), 50), 'Done');
    assert.equal(await settleTitleWithin(Promise.resolve(null), 50), null);
    assert.equal(await settleTitleWithin(new Promise(() => {}), 10), undefined);
  });
});
