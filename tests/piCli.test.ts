import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-pi-test-'));
const piAgentDir = path.join(tmpDir, 'pi-agent');
fs.mkdirSync(piAgentDir, { recursive: true });
fs.writeFileSync(
  path.join(piAgentDir, 'settings.json'),
  JSON.stringify({ defaultProvider: 'openrouter', defaultModel: 'moonshotai/kimi-k3' }),
  'utf8'
);

const capturedPath = path.join(tmpDir, 'captured.json');
const mockModePath = path.join(tmpDir, 'mock-mode.json');
const mockPiPath = path.join(tmpDir, 'mock-pi.mjs');

// Mirrors the event shapes printed by `pi --print --mode json` and the `pi --list-models` table.
fs.writeFileSync(
  mockPiPath,
  `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const mode = fs.existsSync(${JSON.stringify(mockModePath)})
  ? JSON.parse(fs.readFileSync(${JSON.stringify(mockModePath)}, 'utf8'))
  : {};
const emit = (event) => process.stdout.write(JSON.stringify(event) + '\\n');

if (args.includes('--list-models')) {
  if (mode.noModels) {
    process.stderr.write('Warning: No models available. Use /login to log into a provider via OAuth or API key. See:\\n');
    process.stdout.write('No models available. Use /login to log into a provider via OAuth or API key. See:\\n  /docs/providers.md\\n');
    process.exit(0);
  }
  process.stdout.write([
    'provider    model                      context  max-out  thinking  images',
    'openrouter  moonshotai/kimi-k3         1.0M     943.7K   yes       yes   ',
    'openrouter  ~anthropic/claude-opus     1M       128K     yes       yes   ',
    'openrouter  amazon/nova-micro-v1       128K     5.1K     no        no    ',
    '',
  ].join('\\n'));
  process.exit(0);
}

if (args.includes('--print')) {
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', () => {
    fs.writeFileSync(${JSON.stringify(capturedPath)}, JSON.stringify({
      args,
      cwd: process.cwd(),
      prompt: Buffer.concat(chunks).toString('utf8'),
      env: {
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY ?? null,
        PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR ?? null,
        CRON_SECRET: process.env.CRON_SECRET ?? null,
      },
    }), 'utf8');

    if (mode.badModel) {
      process.stderr.write('Error: Model "nope/missing" not found. Use --list-models to see available models.\\n');
      process.exit(1);
    }

    const modelIdx = args.indexOf('--model');
    const [provider, ...rest] = (modelIdx >= 0 ? args[modelIdx + 1] : 'openrouter/moonshotai/kimi-k3').split('/');
    const model = rest.join('/');
    const thinkingIdx = args.indexOf('--thinking');
    const thinkingLevel = thinkingIdx >= 0 ? args[thinkingIdx + 1] : 'medium';
    const assistant = (content, extra = {}) => ({
      type: 'message_end',
      message: { role: 'assistant', content, api: 'openai-completions', provider, model, stopReason: 'stop', thinkingLevel, ...extra },
    });

    emit({ type: 'session', version: 3, id: 'sess_123', cwd: process.cwd() });
    emit({ type: 'agent_start' });

    if (mode.failTurn) {
      // pi exits 0 even when every retry of the model call fails.
      emit(assistant([], { stopReason: 'error', errorMessage: '429: rate limited' }));
      emit({ type: 'agent_end', messages: [] });
      process.exit(0);
    }

    if (mode.editNoteContent) {
      const notesPath = path.join(process.cwd(), 'notes.json');
      if (fs.existsSync(notesPath)) {
        const existing = JSON.parse(fs.readFileSync(notesPath, 'utf8'));
        existing.push({ category: 'preference', content: mode.editNoteContent });
        fs.writeFileSync(notesPath, JSON.stringify(existing, null, 2), 'utf8');
      }
    }

    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Let me look' } });
    emit(assistant([
      { type: 'text', text: 'Let me look at your runs first.' },
      { type: 'toolCall', id: 'call_1', name: 'bash', arguments: { command: 'node tools/runs.mjs' } },
    ], { stopReason: 'toolUse' }));
    emit({ type: 'message_end', message: { role: 'toolResult', toolCallId: 'call_1', content: [{ type: 'text', text: 'runs' }] } });
    emit(assistant([
      { type: 'thinking', thinking: '' },
      { type: 'text', text: mode.replyText || 'pi coach reply ready.' },
    ]));
    emit({ type: 'agent_end', messages: [] });
    emit({ type: 'agent_settled', aborted: false });
    process.exit(0);
  });
} else {
  process.exit(2);
}
`,
  { mode: 0o755 }
);

function setMockMode(mode: Record<string, unknown>): void {
  fs.writeFileSync(mockModePath, JSON.stringify(mode), 'utf8');
}

function readCaptured(): {
  args: string[];
  cwd: string;
  prompt: string;
  env: Record<string, string | null>;
} {
  return JSON.parse(fs.readFileSync(capturedPath, 'utf8'));
}

process.env.DATA_DIR = tmpDir;
process.env.PI_CLI_PATH = mockPiPath;
process.env.PI_CODING_AGENT_DIR = piAgentDir;

const db = await import('../server/db.js');
db.saveCoachEnabled(true);
const piCli = await import('../server/services/piCli.js');
const aiProvider = await import('../server/services/aiProvider.js');
const coachChat = await import('../server/services/coachChat.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Pi Agent integration', () => {
  it('parses the pi --list-models table and marks the default model', () => {
    const models = piCli.parsePiModelList(
      [
        'Warning: something odd happened',
        'provider    model               context  max-out  thinking  images',
        'anthropic   claude-opus-5       1M       128K     yes       yes',
        'openrouter  amazon/nova-micro   128K     5.1K     no        no',
        'No models available. Use /login to log into a provider via OAuth or API key. See:',
      ].join('\n'),
      'anthropic/claude-opus-5'
    );

    assert.deepEqual(
      models.map((m) => m.id),
      ['anthropic/claude-opus-5', 'openrouter/amazon/nova-micro']
    );
    // Labels keep the provider when more than one provider is signed in.
    assert.equal(models[0].label, 'anthropic/claude-opus-5');
    assert.equal(models[0].isDefault, true);
    assert.deepEqual(models[0].reasoningEfforts, [...piCli.PI_THINKING_LEVELS]);
    assert.deepEqual(models[1].reasoningEfforts, ['off']);
    assert.equal(models[1].isDefault, undefined);
  });

  it('lists live models from the pi CLI using its configured default', async () => {
    setMockMode({});
    const res = await piCli.listPiModels(mockPiPath);
    assert.equal(res.live, true);
    assert.deepEqual(
      res.models.map((m) => m.id),
      [
        'openrouter/moonshotai/kimi-k3',
        'openrouter/~anthropic/claude-opus',
        'openrouter/amazon/nova-micro-v1',
      ]
    );
    assert.equal(res.models[0].label, 'moonshotai/kimi-k3');
    assert.equal(res.models[0].isDefault, true);
  });

  it('reports not signed in when pi has no provider credentials', async () => {
    setMockMode({ noModels: true });
    const res = await piCli.listPiModels(mockPiPath);
    assert.equal(res.live, false);
    assert.deepEqual(res.models, []);
    assert.match(res.error ?? '', /pi auth login/);
  });

  it('runs pi headless in the workspace with model, thinking level, and a stdin prompt', async () => {
    setMockMode({ replyText: 'Keep Tuesday aerobic.' });
    const prevKey = process.env.OPENROUTER_API_KEY;
    const prevSecret = process.env.CRON_SECRET;
    process.env.OPENROUTER_API_KEY = 'or-test-key';
    process.env.CRON_SECRET = 'cron-secret';
    try {
      const wsDir = fs.mkdtempSync(path.join(tmpDir, 'ws-'));
      const out = await piCli.runPiWorkspacePrompt({
        cwd: wsDir,
        prompt: '- Review my week and plan Tuesday.',
        model: 'openrouter/~anthropic/claude-opus',
        thinkingLevel: 'high',
        piCliPath: mockPiPath,
        logLabel: 'unit test',
      });

      // The final assistant message wins over earlier commentary before tool calls.
      assert.equal(out.response, 'Keep Tuesday aerobic.');
      assert.equal(out.sessionId, 'sess_123');
      assert.equal(out.modelUsed, 'openrouter/~anthropic/claude-opus (High)');

      const captured = readCaptured();
      assert.equal(captured.prompt, '- Review my week and plan Tuesday.');
      assert.equal(fs.realpathSync(captured.cwd), fs.realpathSync(wsDir));
      const { args } = captured;
      for (const flag of [
        '--print',
        '--no-session',
        '--no-context-files',
        '--no-skills',
        '--no-prompt-templates',
        '--no-mcp',
        '--no-approve',
      ]) {
        assert.ok(args.includes(flag), `expected ${flag}`);
      }
      assert.equal(args[args.indexOf('--mode') + 1], 'json');
      assert.equal(args[args.indexOf('--tools') + 1], 'read,bash,edit,write,grep,find,ls');
      assert.equal(args[args.indexOf('--model') + 1], 'openrouter/~anthropic/claude-opus');
      assert.equal(args[args.indexOf('--thinking') + 1], 'high');
      // The prompt must never be passed as an argument.
      assert.equal(args.includes('- Review my week and plan Tuesday.'), false);

      assert.equal(captured.env.OPENROUTER_API_KEY, 'or-test-key');
      assert.equal(captured.env.PI_CODING_AGENT_DIR, piAgentDir);
      assert.equal(captured.env.CRON_SECRET, null);
    } finally {
      if (prevKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = prevKey;
      if (prevSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevSecret;
    }
  });

  it("omits --model and --thinking to use pi's own defaults", async () => {
    setMockMode({});
    const wsDir = fs.mkdtempSync(path.join(tmpDir, 'ws-default-'));
    const out = await piCli.runPiWorkspacePrompt({
      cwd: wsDir,
      prompt: 'Default model test',
      model: '',
      thinkingLevel: '',
      piCliPath: mockPiPath,
    });

    const { args } = readCaptured();
    assert.equal(args.includes('--model'), false);
    assert.equal(args.includes('--thinking'), false);
    // pi reports the model it fell back to, so reviews show what actually ran.
    assert.equal(out.modelUsed, 'openrouter/moonshotai/kimi-k3 (Medium)');
    assert.equal(piCli.getPiModelDisplayLabel(''), 'openrouter/moonshotai/kimi-k3');
  });

  it('fails the turn when pi reports a model error despite exiting 0', async () => {
    setMockMode({ failTurn: true });
    const wsDir = fs.mkdtempSync(path.join(tmpDir, 'ws-fail-'));
    await assert.rejects(
      () => piCli.runPiWorkspacePrompt({ cwd: wsDir, prompt: 'x', piCliPath: mockPiPath }),
      /pi turn failed \(error\): 429: rate limited/
    );
  });

  it('surfaces stderr when pi exits non-zero', async () => {
    setMockMode({ badModel: true });
    const wsDir = fs.mkdtempSync(path.join(tmpDir, 'ws-bad-'));
    await assert.rejects(
      () =>
        piCli.runPiWorkspacePrompt({
          cwd: wsDir,
          prompt: 'x',
          model: 'nope/missing',
          piCliPath: mockPiPath,
        }),
      /pi exited \(1\): Error: Model "nope\/missing" not found/
    );
  });

  it('powers Coach Chat turns and persists settings when aiProvider is pi_cli', async () => {
    setMockMode({
      replyText: 'Got it — noted your trail preference!',
      editNoteContent: 'Prefers soft trail loops for easy recovery runs',
    });

    db.saveAiProvider('pi_cli');
    db.savePiCliPath(mockPiPath);
    db.savePiModel('openrouter/moonshotai/kimi-k3');
    db.savePiChatModel('openrouter/~anthropic/claude-opus');
    db.savePiThinkingLevel('HIGH');
    db.savePiChatThinkingLevel('low');

    const settings = db.getAppSettings();
    assert.equal(settings.aiProvider, 'pi_cli');
    assert.equal(settings.piCliAvailable, true);
    assert.equal(settings.piModel, 'openrouter/moonshotai/kimi-k3');
    assert.equal(settings.piChatModel, 'openrouter/~anthropic/claude-opus');
    assert.equal(settings.piThinkingLevel, 'high');
    assert.equal(settings.piChatThinkingLevel, 'low');

    const reviewAvail = aiProvider.checkWorkspaceCoachAvailability('weekly_review');
    assert.equal(reviewAvail.available, true);
    assert.equal(reviewAvail.available && reviewAvail.modelUsed, 'openrouter/moonshotai/kimi-k3 (High)');

    const avail = aiProvider.checkWorkspaceCoachAvailability('coach_chat');
    assert.equal(avail.available, true);
    assert.equal(avail.available && avail.generatorMode, 'pi_cli');
    assert.equal(aiProvider.getActiveAiProviderLabel(), 'Pi Agent (`pi`)');

    const result = await coachChat.runCoachChatTurn({
      message: 'Remember I prefer soft trail loops for easy runs.',
      allowDemoFallback: false,
    });

    assert.equal(result.assistantMessage.generatorMode, 'pi_cli');
    assert.equal(result.assistantMessage.modelUsed, 'openrouter/~anthropic/claude-opus (Low)');
    assert.equal(result.assistantMessage.content, 'Got it — noted your trail preference!');
    assert.ok(
      result.memories.some((m) =>
        m.content.includes('Prefers soft trail loops for easy recovery runs')
      )
    );

    const { args } = readCaptured();
    assert.equal(args[args.indexOf('--model') + 1], 'openrouter/~anthropic/claude-opus');
    assert.equal(args[args.indexOf('--thinking') + 1], 'low');
  });

  it('attaches images with @path and disables tools when imagePaths are given', () => {
    const args = piCli.buildPiWorkspaceArgs({
      model: 'openrouter/google/gemini-flash',
      imagePaths: ['/tmp/ws/photo.jpg', '/tmp/ws/other-1.png'],
    });
    assert.ok(args.includes('--no-tools'));
    assert.equal(args.includes('--tools'), false);
    assert.ok(args.includes('@/tmp/ws/photo.jpg'));
    assert.ok(args.includes('@/tmp/ws/other-1.png'));
  });
});
