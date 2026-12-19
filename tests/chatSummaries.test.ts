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
  buildReplySummaryPrompt,
  buildTitlePrompt,
  cleanGeneratedSummary,
  cleanGeneratedTitle,
  deriveSessionTitle,
  getSummaryModelSetting,
  isSmallModelId,
  needsGeneratedTitle,
  needsReplySummary,
  pickSummaryModel,
  settleTitleWithin,
} from '../server/services/chatSummaries.js';

const AUTO = { model: '', effort: '' };

const LONG_QUESTION =
  'I have a half marathon in three weeks and my left calf has been tight since Sunday, should I skip the tempo?';

describe('chat titles and summaries', () => {
  it('only asks for a title when the first message would be cut off', () => {
    assert.equal(needsGeneratedTitle('How was my long run?'), false);
    assert.equal(needsGeneratedTitle('x'.repeat(CHAT_TITLE_MAX_CHARS)), false);
    assert.equal(needsGeneratedTitle(LONG_QUESTION), true);
    assert.equal(deriveSessionTitle(LONG_QUESTION).length, CHAT_TITLE_MAX_CHARS);
  });

  it('cleans a model reply down to a title that fits', () => {
    assert.equal(cleanGeneratedTitle('Calf tightness before half'), 'Calf tightness before half');
    assert.equal(cleanGeneratedTitle('\n"Calf tightness before half."\n'), 'Calf tightness before half');
    assert.equal(cleanGeneratedTitle('Title: **Taper week plan**'), 'Taper week plan');
    assert.equal(cleanGeneratedTitle('## Skip the tempo?\nExtra text'), 'Skip the tempo');
    assert.equal(cleanGeneratedTitle('  \n '), null);
    assert.equal(cleanGeneratedTitle('word '.repeat(30))!.length, CHAT_TITLE_MAX_CHARS);
  });

  it('puts the athlete message in the prompt', () => {
    assert.match(buildTitlePrompt(LONG_QUESTION), /calf has been tight/);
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
