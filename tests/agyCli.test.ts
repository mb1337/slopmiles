import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import type { AppSettings } from '../shared/types.js';
import {
  getActiveReviewModelLabel,
  getEffortLevels,
  getModelSelectionSettingsPatch,
  getProviderModelSlot,
} from '../src/lib/models.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-agy-test-'));
const capturedArgsPath = path.join(tmpDir, 'captured-args.json');
const mockModePath = path.join(tmpDir, 'mock-mode.json');
const mockAgyPath = path.join(tmpDir, 'mock-agy.mjs');

fs.writeFileSync(
  mockAgyPath,
  `#!${process.execPath}
import fs from 'node:fs';
const args = process.argv.slice(2);
const mode = JSON.parse(fs.readFileSync(${JSON.stringify(mockModePath)}, 'utf8'));
if (args[0] === 'models') {
  process.stdout.write(mode.modelsOutput ?? '');
  process.exit(0);
}
fs.writeFileSync(${JSON.stringify(capturedArgsPath)}, JSON.stringify(args), 'utf8');
if (mode.stderr) process.stderr.write(mode.stderr);
process.stdout.write(JSON.stringify({ event: 'result', result: mode.envelope }) + '\\n');
`,
  { mode: 0o755 }
);

function setMockMode(mode: {
  stderr?: string;
  envelope?: Record<string, unknown>;
  modelsOutput?: string;
}): void {
  fs.writeFileSync(mockModePath, JSON.stringify(mode), 'utf8');
}

process.env.DATA_DIR = tmpDir;
process.env.AGY_CLI_PATH = mockAgyPath;

const db = await import('../server/db.js');
db.saveCoachEnabled(true);
const agyCli = await import('../server/services/agyCli.js');
const aiProvider = await import('../server/services/aiProvider.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('agy models parsing and effort support', () => {
  it('groups effort variants into base models and marks effort-less models explicitly empty', () => {
    const sampleOutput = [
      '\r⠋ Fetching available models...\r⠙ Fetching available models...\rgemini-4-neon-high            Gemini Neon (High)',
      'gemini-4-neon-xhigh           Gemini Neon (XHigh)',
      'gemini-4-neon-medium          Gemini Neon (Medium)',
      'gemini-4-neon-low             Gemini Neon (Low)',
      'gemini-4-carbon-medium        Gemini Carbon (Medium)',
      'gemini-4-carbon-high          Gemini Carbon (High)',
      'gemini-pro-orchestrator-neon  Orchestrator (Neon)',
      'claude-opus-5-5-low           Claude Opus 5.5 (Low)',
      'claude-opus-5-5-high          Claude Opus 5.5 (High)',
    ].join('\n');

    const models = agyCli.parseAgyModelList(sampleOutput);
    assert.deepEqual(models, [
      {
        id: 'gemini-4-neon',
        label: 'Gemini Neon',
        reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'gemini-4-carbon',
        label: 'Gemini Carbon',
        reasoningEfforts: ['medium', 'high'],
      },
      {
        id: 'gemini-pro-orchestrator-neon',
        label: 'Orchestrator (Neon)',
        reasoningEfforts: [],
      },
      {
        id: 'claude-opus-5-5',
        label: 'Claude Opus 5.5',
        reasoningEfforts: ['low', 'high'],
      },
    ]);
  });

  it('leaves reasoningEfforts unset when agy models prints only base models', () => {
    const models = agyCli.parseAgyModelList(
      'gemini-4-neon\tGemini Neon\nclaude-opus-5-5\tClaude Opus 5.5\n'
    );
    assert.deepEqual(models, [
      { id: 'gemini-4-neon', label: 'Gemini Neon' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    ]);
  });

  it('splits legacy suffixed model IDs and formats display labels', () => {
    assert.deepEqual(agyCli.splitLegacyAgyModelId('gemini-4-neon-high'), {
      model: 'gemini-4-neon',
      effort: 'high',
    });
    assert.deepEqual(agyCli.splitLegacyAgyModelId('gemini-pro-orchestrator-neon'), {
      model: 'gemini-pro-orchestrator-neon',
      effort: '',
    });
    assert.equal(agyCli.getModelDisplayLabel('gemini-4-neon', 'xhigh'), 'Gemini Neon (XHigh)');
    assert.equal(agyCli.getModelDisplayLabel('gemini-4-neon', ''), 'Gemini Neon');
    assert.equal(agyCli.getModelDisplayLabel('', 'low'), 'Antigravity CLI (Low)');
    assert.equal(agyCli.getModelDisplayLabel('', ''), 'Antigravity CLI');
    assert.equal(agyCli.getModelDisplayLabel('gemini-4-neon-high'), 'Gemini Neon (High)');
  });
});

describe('runAgyWorkspacePrompt', () => {
  it('passes separate --model and --effort flags and returns the response', async () => {
    setMockMode({
      envelope: { conversation_id: 'c1', status: 'SUCCESS', response: ' Done. ', duration_seconds: 1.5 },
    });
    const out = await agyCli.runAgyWorkspacePrompt({
      cwd: tmpDir,
      prompt: 'Write the plan',
      model: 'gemini-4-neon',
      reasoningEffort: 'xhigh',
      agyCliPath: mockAgyPath,
    });
    assert.equal(out.response, 'Done.');
    assert.equal(out.conversationId, 'c1');

    const args = JSON.parse(fs.readFileSync(capturedArgsPath, 'utf8')) as string[];
    assert.equal(args[args.indexOf('--model') + 1], 'gemini-4-neon');
    assert.equal(args[args.indexOf('--effort') + 1], 'xhigh');
  });

  it('omits --model and --effort when using CLI defaults', async () => {
    setMockMode({
      envelope: { conversation_id: 'c-default', status: 'SUCCESS', response: 'OK', duration_seconds: 1 },
    });
    await agyCli.runAgyWorkspacePrompt({
      cwd: tmpDir,
      prompt: 'Default turn',
      model: '',
      reasoningEffort: '',
      agyCliPath: mockAgyPath,
    });

    const args = JSON.parse(fs.readFileSync(capturedArgsPath, 'utf8')) as string[];
    assert.equal(args.includes('--model'), false);
    assert.equal(args.includes('--effort'), false);
  });

  it('normalizes legacy suffixed model IDs and lets explicit reasoningEffort win', async () => {
    setMockMode({
      envelope: { conversation_id: 'c-legacy', status: 'SUCCESS', response: 'OK', duration_seconds: 1 },
    });
    await agyCli.runAgyWorkspacePrompt({
      cwd: tmpDir,
      prompt: 'Legacy turn',
      model: 'gemini-4-neon-high',
      reasoningEffort: 'low',
      agyCliPath: mockAgyPath,
    });

    const args = JSON.parse(fs.readFileSync(capturedArgsPath, 'utf8')) as string[];
    assert.equal(args[args.indexOf('--model') + 1], 'gemini-4-neon');
    assert.equal(args[args.indexOf('--effort') + 1], 'low');
  });

  it('omits --effort for live models known not to support effort', async () => {
    setMockMode({
      modelsOutput: [
        'gemini-4-neon-high            Gemini Neon (High)',
        'gemini-pro-orchestrator-neon  Orchestrator (Neon)',
      ].join('\n'),
      envelope: { conversation_id: 'c-orch', status: 'SUCCESS', response: 'OK', duration_seconds: 1 },
    });

    const listed = await agyCli.listAgyModels(mockAgyPath);
    assert.equal(listed.live, true);

    await agyCli.runAgyWorkspacePrompt({
      cwd: tmpDir,
      prompt: 'Orchestrator turn',
      model: 'gemini-pro-orchestrator-neon',
      reasoningEffort: 'high',
      agyCliPath: mockAgyPath,
    });

    const args = JSON.parse(fs.readFileSync(capturedArgsPath, 'utf8')) as string[];
    assert.equal(args[args.indexOf('--model') + 1], 'gemini-pro-orchestrator-neon');
    assert.equal(args.includes('--effort'), false);
  });

  it('logs usage with cached tokens counted as part of the input', async () => {
    setMockMode({
      envelope: {
        conversation_id: 'c1',
        status: 'SUCCESS',
        response: 'Done.',
        duration_seconds: 28.13,
        usage: { input_tokens: 19844, output_tokens: 3440, cache_read_tokens: 24106, total_tokens: 23284 },
      },
    });
    const log = mock.method(console, 'log', () => {});
    try {
      await agyCli.runAgyWorkspacePrompt({
        cwd: tmpDir,
        prompt: 'Write the plan',
        model: 'gemini-4-neon-medium',
        agyCliPath: mockAgyPath,
      });
      assert.match(
        String(log.mock.calls.at(-1)?.arguments[0]),
        /completed in 28\.1s, 0 tool calls, 43950 tokens in \(55% cached\), 3440 tokens out/
      );
    } finally {
      log.mock.restore();
    }
  });

  it('fails with the denied tool and sandbox warning when headless mode denies an action', async () => {
    setMockMode({
      stderr:
        "warning: --mode auto is not available: mount / private: permission denied; continuing in the default mode.\n",
      envelope: {
        conversation_id: 'c2',
        status: 'SUCCESS',
        response: '',
        duration_seconds: 2.7,
        denied_actions: [{ action: 'command', display_name: 'Bash' }],
      },
    });
    await assert.rejects(
      agyCli.runAgyWorkspacePrompt({
        cwd: tmpDir,
        prompt: 'Write the plan',
        model: 'gemini-4-neon-medium',
        agyCliPath: mockAgyPath,
      }),
      (err: Error) => {
        assert.match(err.message, /denied Bash/);
        assert.match(err.message, /--mode auto is not available: mount \/ private/);
        assert.match(err.message, /AGY_SANDBOX=false and AGY_DANGEROUSLY_SKIP_PERMISSIONS=true/);
        return true;
      }
    );
  });
});

describe('agy settings and frontend model slot helpers', () => {
  it('defaults to blank CLI defaults and splits legacy AGY_MODEL env vars', () => {
    const prevModel = process.env.AGY_MODEL;
    const prevChatModel = process.env.AGY_CHAT_MODEL;
    const prevEffort = process.env.AGY_REASONING_EFFORT;
    const prevChatEffort = process.env.AGY_CHAT_REASONING_EFFORT;
    delete process.env.AGY_MODEL;
    delete process.env.AGY_CHAT_MODEL;
    delete process.env.AGY_REASONING_EFFORT;
    delete process.env.AGY_CHAT_REASONING_EFFORT;
    try {
      assert.equal(db.getAgyModel(), '');
      assert.equal(db.getAgyChatModel(), '');
      assert.equal(db.getAgyReasoningEffort(), '');
      assert.equal(db.getAgyChatReasoningEffort(), '');

      process.env.AGY_MODEL = 'gemini-helium-high';
      process.env.AGY_CHAT_MODEL = 'gemini-helium-medium';
      assert.equal(db.getAgyModel(), 'gemini-helium');
      assert.equal(db.getAgyReasoningEffort(), 'high');
      assert.equal(db.getAgyChatModel(), 'gemini-helium');
      assert.equal(db.getAgyChatReasoningEffort(), 'medium');

      process.env.AGY_REASONING_EFFORT = 'xhigh';
      assert.equal(db.getAgyReasoningEffort(), 'xhigh');
    } finally {
      if (prevModel === undefined) delete process.env.AGY_MODEL;
      else process.env.AGY_MODEL = prevModel;
      if (prevChatModel === undefined) delete process.env.AGY_CHAT_MODEL;
      else process.env.AGY_CHAT_MODEL = prevChatModel;
      if (prevEffort === undefined) delete process.env.AGY_REASONING_EFFORT;
      else process.env.AGY_REASONING_EFFORT = prevEffort;
      if (prevChatEffort === undefined) delete process.env.AGY_CHAT_REASONING_EFFORT;
      else process.env.AGY_CHAT_REASONING_EFFORT = prevChatEffort;
    }
  });

  it('persists separate agy model and reasoning effort settings and resolves availability', () => {
    db.saveAiProvider('antigravity_cli');
    db.saveAgyCliPath(mockAgyPath);
    db.saveAgyModel('gemini-4-neon');
    db.saveAgyChatModel('claude-opus-5-5');
    db.saveAgyReasoningEffort('high');
    db.saveAgyChatReasoningEffort('medium');

    const settings = db.getAppSettings();
    assert.equal(settings.agyModel, 'gemini-4-neon');
    assert.equal(settings.agyChatModel, 'claude-opus-5-5');
    assert.equal(settings.agyReasoningEffort, 'high');
    assert.equal(settings.agyChatReasoningEffort, 'medium');

    const reviewAvail = aiProvider.checkWorkspaceCoachAvailability('weekly_review');
    assert.equal(reviewAvail.available, true);
    assert.equal(reviewAvail.generatorMode, 'antigravity_cli');
    assert.equal(reviewAvail.model, 'gemini-4-neon');
    assert.equal(reviewAvail.reasoningEffort, 'high');
    assert.equal(reviewAvail.modelUsed, 'Gemini Neon (High)');

    const chatAvail = aiProvider.checkWorkspaceCoachAvailability('coach_chat');
    assert.equal(chatAvail.available, true);
    assert.equal(chatAvail.generatorMode, 'antigravity_cli');
    assert.equal(chatAvail.modelUsed, 'Claude Opus 5.5 (Medium)');
  });

  it('turns blank, "default" and "max" settings into the model and effort a run uses', () => {
    db.saveAiProvider('antigravity_cli');
    db.saveAgyCliPath(mockAgyPath);
    db.saveAgyModel('Default');
    db.saveAgyChatModel('');
    db.saveAgyReasoningEffort('max');
    db.saveAgyChatReasoningEffort('');
    db.saveClaudeModel('claude-sonnet-5-6');
    db.saveClaudeEffort('max');
    db.saveCodexReasoningEffort('ultra');
    db.saveCodexChatReasoningEffort('persistent');

    const settings = db.getAppSettings();
    const review = aiProvider.checkWorkspaceCoachAvailability('weekly_review');
    const chat = aiProvider.checkWorkspaceCoachAvailability('coach_chat');
    assert.ok(review.available && review.generatorMode === 'antigravity_cli');
    assert.ok(chat.available && chat.generatorMode === 'antigravity_cli');
    assert.deepEqual([review.model, review.reasoningEffort], ['gemini-4-neon', settings.agyReasoningEffort]);
    assert.deepEqual([chat.model, chat.reasoningEffort], ['gemini-4-neon', settings.agyChatReasoningEffort]);
    assert.equal(settings.agyModel, 'gemini-4-neon');
    assert.equal(settings.claudeEffort, 'xhigh');
    assert.deepEqual([settings.codexReasoningEffort, settings.codexChatReasoningEffort], ['xhigh', 'xhigh']);
    for (const [key, value] of Object.entries(settings)) {
      if (!/(Model|Effort)$/.test(key) || key.startsWith('pi')) continue;
      assert.ok(value && value !== 'max', `${key} is ${JSON.stringify(value)}`);
    }
  });

  it('builds agy provider slots with effort and clears unsupported efforts on model switch', () => {
    const settings = {
      ...db.getAppSettings(),
      aiProvider: 'antigravity_cli',
      agyModel: 'gemini-4-neon',
      agyChatModel: '',
      agyReasoningEffort: 'xhigh',
      agyChatReasoningEffort: 'low',
    } as AppSettings;

    const models = [
      {
        id: 'gemini-4-neon',
        label: 'Gemini Neon',
        reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'claude-opus-5-5',
        label: 'Claude Opus 5.5',
        reasoningEfforts: ['low', 'medium', 'high'],
      },
      {
        id: 'gemini-pro-orchestrator-neon',
        label: 'Orchestrator (Neon)',
        reasoningEfforts: [],
      },
    ];

    const reviewSlot = getProviderModelSlot(settings, 'review');
    assert.equal(reviewSlot.effort?.key, 'agyReasoningEffort');
    assert.deepEqual(getEffortLevels(reviewSlot, reviewSlot.model, models), [
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    assert.deepEqual(getModelSelectionSettingsPatch(reviewSlot, 'claude-opus-5-5', models), {
      agyModel: 'claude-opus-5-5',
      agyReasoningEffort: 'high',
    });
    assert.deepEqual(
      getModelSelectionSettingsPatch(reviewSlot, 'gemini-pro-orchestrator-neon', models),
      {
        agyModel: 'gemini-pro-orchestrator-neon',
        agyReasoningEffort: '',
      }
    );
    assert.equal(getActiveReviewModelLabel(settings), 'gemini-4-neon (XHigh)');

    const orchSlot = getProviderModelSlot(
      { ...settings, agyModel: 'gemini-pro-orchestrator-neon', agyReasoningEffort: '' },
      'review'
    );
    assert.deepEqual(getEffortLevels(orchSlot, orchSlot.model, models), []);

    const chatSlot = getProviderModelSlot(settings, 'chat');
    assert.equal(chatSlot.effort?.key, 'agyChatReasoningEffort');
    assert.equal(chatSlot.effort?.value, 'low');
  });
});
