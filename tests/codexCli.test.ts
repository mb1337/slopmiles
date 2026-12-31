import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-codex-test-'));
const codexHomeDir = path.join(tmpDir, 'codex-home');
fs.mkdirSync(codexHomeDir, { recursive: true });

const capturedArgsPath = path.join(tmpDir, 'captured-args.json');
const capturedPromptPath = path.join(tmpDir, 'captured-prompt.txt');
const mockModePath = path.join(tmpDir, 'mock-mode.json');
const mockCodexPath = path.join(tmpDir, 'mock-codex.mjs');

fs.writeFileSync(
  mockCodexPath,
  `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const args = process.argv.slice(2);
const mode = fs.existsSync(${JSON.stringify(mockModePath)})
  ? JSON.parse(fs.readFileSync(${JSON.stringify(mockModePath)}, 'utf8'))
  : {};

const mcpIdx = args.indexOf('mcp');
if (mcpIdx >= 0 && args[mcpIdx + 1] === 'list') {
  if (mode.failMcpList) {
    process.stderr.write('mcp list failed\\n');
    process.exit(1);
  }
  process.stdout.write(
    JSON.stringify([
      { name: 'node_repl', enabled: true },
      { name: 'docs.server', enabled: true },
      { name: 'old_server', enabled: false },
    ])
  );
  process.exit(0);
}

if (args[0] === 'login' && args[1] === 'status') {
  if (mode.loggedIn === false) {
    process.stderr.write('Not logged in\\n');
    process.exit(1);
  }
  process.stdout.write('Logged in using ChatGPT\\n');
  process.exit(0);
}

if (args.includes('app-server')) {
  if (mode.disableAppServer) {
    process.stderr.write('unknown subcommand app-server\\n');
    process.exit(2);
  }
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'mock-codex' } }) + '\\n');
    } else if (msg.method === 'model/list') {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            data: [
              {
                id: 'gpt-6.2-sol',
                model: 'gpt-6.2-sol',
                displayName: 'GPT-6.2-Sol',
                hidden: false,
                isDefault: true,
                defaultReasoningEffort: 'low',
                supportedReasoningEfforts: [
                  { reasoningEffort: 'low' },
                  { reasoningEffort: 'medium' },
                  { reasoningEffort: 'high' },
                  { reasoningEffort: 'xhigh' },
                  { reasoningEffort: 'max' },
                  { reasoningEffort: 'ultra' },
                  { reasoningEffort: 'persistent' },
                ],
              },
              {
                id: 'gpt-hidden',
                model: 'gpt-hidden',
                displayName: 'Hidden Model',
                hidden: true,
              },
              {
                id: 'gpt-6.1-terra',
                model: 'gpt-6.1-terra',
                displayName: 'GPT-6.1 Terra',
                hidden: false,
                isDefault: false,
                defaultReasoningEffort: 'medium',
                supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }],
              },
            ],
          },
        }) + '\\n'
      );
      setTimeout(() => process.exit(0), 20);
    }
  });
} else if (args[0] === 'exec') {
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', () => {
    const stdinPrompt = Buffer.concat(chunks).toString('utf8');
    fs.writeFileSync(${JSON.stringify(capturedArgsPath)}, JSON.stringify(args), 'utf8');
    fs.writeFileSync(${JSON.stringify(capturedPromptPath)}, stdinPrompt, 'utf8');

    const schemaIdx = args.indexOf('--output-schema');
    if (schemaIdx >= 0) {
      fs.writeFileSync(
        ${JSON.stringify(path.join(tmpDir, 'captured-schema.json'))},
        fs.readFileSync(args[schemaIdx + 1], 'utf8'),
        'utf8'
      );
    }
    const outIdx = args.indexOf('--output-last-message');
    const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
    const cdIdx = args.indexOf('--cd');
    const workspaceDir = cdIdx >= 0 ? args[cdIdx + 1] : process.cwd();

    if (mode.failTurn) {
      process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'thr_fail' }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'turn.failed', error: { message: 'Quota exceeded' } }) + '\\n');
      process.exit(1);
    }

    if (mode.editNoteContent) {
      const notesPath = path.join(workspaceDir, 'notes.json');
      if (fs.existsSync(notesPath)) {
        const existing = JSON.parse(fs.readFileSync(notesPath, 'utf8'));
        existing.push({ category: 'preference', content: mode.editNoteContent });
        fs.writeFileSync(notesPath, JSON.stringify(existing, null, 2), 'utf8');
      }
    }

    const replyText = mode.replyText || 'Codex coach reply ready.';
    if (outFile && !mode.skipOutputFile) {
      fs.writeFileSync(outFile, replyText, 'utf8');
    }

    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'thr_123' }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'turn.started' }) + '\\n');
    process.stdout.write(
      JSON.stringify({
        type: 'item.completed',
        item: { id: 'item_1', type: 'agent_message', text: mode.jsonlText || replyText },
      }) + '\\n'
    );
    process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 20 } }) + '\\n');
    process.exit(0);
  });
} else {
  process.exit(1);
}
`,
  { mode: 0o755 }
);

function setMockMode(mode: Record<string, unknown>): void {
  fs.writeFileSync(mockModePath, JSON.stringify(mode), 'utf8');
}

process.env.DATA_DIR = tmpDir;
process.env.CODEX_CLI_PATH = mockCodexPath;
process.env.CODEX_HOME = codexHomeDir;

const db = await import('../server/db.js');
db.saveCoachEnabled(true);
const codexCli = await import('../server/services/codexCli.js');
const aiProvider = await import('../server/services/aiProvider.js');
const coachChat = await import('../server/services/coachChat.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Codex CLI integration', () => {
  it('parses Codex JSONL output streams cleanly', () => {
    const sample = [
      'non-json banner line',
      JSON.stringify({ type: 'thread.started', thread_id: 'thr_abc' }),
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: 'First draft' },
      }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          type: 'agent_message',
          content: [{ type: 'output_text', text: 'Final structured answer' }],
        },
      }),
      JSON.stringify({ type: 'turn.completed' }),
    ].join('\n');

    const parsed = codexCli.parseCodexJsonlOutput(sample);
    assert.equal(parsed.threadId, 'thr_abc');
    assert.equal(parsed.lastAgentMessage, 'Final structured answer');
    assert.equal(parsed.turnError, undefined);
    assert.equal(parsed.parsedEventCount, 4);
  });

  it('lists live models via codex app-server and filters hidden models', async () => {
    setMockMode({ loggedIn: true });
    const res = await codexCli.listCodexModels(mockCodexPath);
    assert.equal(res.live, true);
    assert.equal(res.models.length, 2);
    assert.equal(res.models[0].id, 'gpt-6.2-sol');
    assert.equal(res.models[0].label, 'GPT-6.2-Sol');
    assert.equal(res.models[0].isDefault, true);
    assert.deepEqual(res.models[0].reasoningEfforts, ['low', 'medium', 'high', 'xhigh']);
    assert.equal(res.models[1].id, 'gpt-6.1-terra');
    assert.equal(
      codexCli.getCodexModelDisplayLabel('gpt-6.2-sol', 'xhigh'),
      'GPT-6.2-Sol (XHigh)'
    );
    assert.equal(codexCli.getCodexModelDisplayLabel('', 'high'), 'GPT-6.2-Sol (High)');
  });

  it('falls back to models_cache.json when app-server is unavailable and flags signed-out state', async () => {
    fs.writeFileSync(
      path.join(codexHomeDir, 'models_cache.json'),
      JSON.stringify({
        models: [
          {
            slug: 'gpt-cache-b',
            display_name: 'GPT Cache B',
            visibility: 'list',
            priority: 2,
            supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }],
          },
          {
            slug: 'gpt-cache-hidden',
            display_name: 'Hidden',
            visibility: 'hide',
            priority: 0,
          },
          {
            slug: 'gpt-cache-a',
            display_name: 'GPT Cache A',
            visibility: 'list',
            priority: 1,
            default_reasoning_level: 'low',
            supported_reasoning_levels: ['low', 'medium'],
          },
        ],
      }),
      'utf8'
    );

    setMockMode({ loggedIn: false, disableAppServer: true });
    const res = await codexCli.listCodexModels(mockCodexPath);
    assert.equal(res.live, false);
    assert.ok(res.error);
    assert.deepEqual(
      res.models.map((m) => m.id),
      ['gpt-cache-a', 'gpt-cache-b']
    );
    assert.deepEqual(res.models[0].reasoningEfforts, ['low', 'medium']);
  });

  it('runs codex exec with workspace-write sandbox, model, reasoning effort, and stdin prompt', async () => {
    setMockMode({ loggedIn: true, replyText: 'Keep Tuesday aerobic.' });
    const wsDir = fs.mkdtempSync(path.join(tmpDir, 'ws-'));
    const out = await codexCli.runCodexWorkspacePrompt({
      cwd: wsDir,
      prompt: 'Review my week and plan Tuesday.',
      model: 'gpt-6.2-sol',
      reasoningEffort: 'high',
      codexCliPath: mockCodexPath,
      logLabel: 'unit test',
    });

    assert.equal(out.response, 'Keep Tuesday aerobic.');
    assert.equal(out.threadId, 'thr_123');

    const args = JSON.parse(fs.readFileSync(capturedArgsPath, 'utf8')) as string[];
    const prompt = fs.readFileSync(capturedPromptPath, 'utf8');
    assert.equal(prompt, 'Review my week and plan Tuesday.');
    assert.equal(args[0], 'exec');
    assert.ok(args.includes('--json'));
    assert.ok(args.includes('--skip-git-repo-check'));
    assert.ok(args.includes('--ephemeral'));
    assert.ok(args.includes('--sandbox'));
    assert.equal(args[args.indexOf('--sandbox') + 1], 'workspace-write');
    assert.ok(args.includes('approval_policy="never"'));
    assert.equal(args[args.indexOf('--model') + 1], 'gpt-6.2-sol');
    assert.ok(args.includes('model_reasoning_effort="high"'));
    assert.equal(args[args.indexOf('--cd') + 1], wsDir);
    assert.equal(args[args.length - 1], '-');
    assert.ok(args.includes('mcp_servers={"node_repl"={enabled=false},"docs.server"={enabled=false}}'));
    for (const flag of ['features.plugins=false', 'features.apps=false', 'features.hooks=false']) {
      assert.ok(args.includes(flag), flag);
    }
    assert.equal(args.includes('--output-schema'), false);

    // Output temp dir should be cleaned up automatically
    const outFile = args[args.indexOf('--output-last-message') + 1];
    assert.equal(fs.existsSync(path.dirname(outFile)), false);
  });

  it('omits --model and reasoning effort when using CLI defaults and respects CODEX_SANDBOX=false', async () => {
    setMockMode({
      loggedIn: true,
      skipOutputFile: true,
      jsonlText: 'Fallback JSONL agent message',
    });
    const prevSandbox = process.env.CODEX_SANDBOX;
    process.env.CODEX_SANDBOX = 'false';
    try {
      const wsDir = fs.mkdtempSync(path.join(tmpDir, 'ws-default-'));
      const out = await codexCli.runCodexWorkspacePrompt({
        cwd: wsDir,
        prompt: 'Default model test',
        model: '',
        reasoningEffort: '',
        codexCliPath: mockCodexPath,
      });

      assert.equal(out.response, 'Fallback JSONL agent message');
      const args = JSON.parse(fs.readFileSync(capturedArgsPath, 'utf8')) as string[];
      assert.equal(args.includes('--model'), false);
      assert.equal(args.some((a) => a.startsWith('model_reasoning_effort=')), false);
      assert.ok(args.includes('--dangerously-bypass-approvals-and-sandbox'));
      assert.equal(args.includes('--sandbox'), false);
    } finally {
      if (prevSandbox === undefined) delete process.env.CODEX_SANDBOX;
      else process.env.CODEX_SANDBOX = prevSandbox;
    }
  });

  it('runs side tasks read-only with an enforced output schema', async () => {
    setMockMode({ loggedIn: true, replyText: '{"title":"Taper plan","needsRefinement":false}' });
    const prevSandbox = process.env.CODEX_SANDBOX;
    process.env.CODEX_SANDBOX = 'false';
    try {
      const wsDir = fs.mkdtempSync(path.join(tmpDir, 'ws-side-'));
      const schema = { type: 'object', properties: { title: { type: 'string' } } };
      const out = await codexCli.runCodexWorkspacePrompt({
        cwd: wsDir,
        prompt: 'Title this chat',
        codexCliPath: mockCodexPath,
        sideTask: true,
        outputSchema: schema,
      });
      assert.equal(out.response, '{"title":"Taper plan","needsRefinement":false}');
      const args = JSON.parse(fs.readFileSync(capturedArgsPath, 'utf8')) as string[];
      assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
      assert.equal(args.includes('--dangerously-bypass-approvals-and-sandbox'), false);
      assert.deepEqual(
        JSON.parse(fs.readFileSync(path.join(tmpDir, 'captured-schema.json'), 'utf8')),
        schema
      );
    } finally {
      if (prevSandbox === undefined) delete process.env.CODEX_SANDBOX;
      else process.env.CODEX_SANDBOX = prevSandbox;
    }
  });

  it('refuses a side task whose MCP servers it cannot turn off, but still runs a coach turn', async () => {
    setMockMode({ loggedIn: true, failMcpList: true, replyText: 'Easy day.' });
    const wsDir = fs.mkdtempSync(path.join(tmpDir, 'ws-mcp-'));
    await assert.rejects(
      () =>
        codexCli.runCodexWorkspacePrompt({
          cwd: wsDir,
          prompt: 'Title this chat',
          codexCliPath: mockCodexPath,
          sideTask: true,
        }),
      /could not list its MCP servers/
    );
    const out = await codexCli.runCodexWorkspacePrompt({
      cwd: wsDir,
      prompt: 'Plan tomorrow',
      codexCliPath: mockCodexPath,
    });
    assert.equal(out.response, 'Easy day.');
  });

  it('passes --image flags before stdin "-" when imagePaths are given', async () => {
    setMockMode({ loggedIn: true, replyText: '{"brand":"Nike","name":"Pegasus 41","notes":"","accentColor":""}' });
    const wsDir = fs.mkdtempSync(path.join(tmpDir, 'ws-img-'));
    const imgA = path.join(wsDir, 'photo.png');
    const imgB = path.join(wsDir, 'other-1.png');
    fs.writeFileSync(imgA, 'x');
    fs.writeFileSync(imgB, 'y');

    await codexCli.runCodexWorkspacePrompt({
      cwd: wsDir,
      prompt: 'Read the shoe photo',
      codexCliPath: mockCodexPath,
      sideTask: true,
      imagePaths: [imgA, imgB],
    });
    const args = JSON.parse(fs.readFileSync(capturedArgsPath, 'utf8')) as string[];
    const firstImgIdx = args.indexOf('--image');
    const stdinIdx = args.lastIndexOf('-');
    assert.ok(firstImgIdx > 0 && firstImgIdx < stdinIdx);
    assert.equal(args[firstImgIdx + 1], imgA);
    assert.equal(args[firstImgIdx + 2], '--image');
    assert.equal(args[firstImgIdx + 3], imgB);
    assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
  });

  it('surfaces turn.failed errors from Codex CLI', async () => {
    setMockMode({ loggedIn: true, failTurn: true });
    const wsDir = fs.mkdtempSync(path.join(tmpDir, 'ws-fail-'));
    await assert.rejects(
      () =>
        codexCli.runCodexWorkspacePrompt({
          cwd: wsDir,
          prompt: 'Trigger error',
          codexCliPath: mockCodexPath,
        }),
      /Quota exceeded/
    );
  });

  it('powers Coach Chat turns and persists settings when aiProvider is codex_cli', async () => {
    setMockMode({
      loggedIn: true,
      replyText: 'Got it — noted your trail preference!',
      editNoteContent: 'Prefers soft trail loops for easy recovery runs',
    });

    // Prime model display cache
    await codexCli.listCodexModels(mockCodexPath);

    db.saveAiProvider('codex_cli');
    db.saveCodexCliPath(mockCodexPath);
    db.saveCodexModel('gpt-6.2-sol');
    db.saveCodexChatModel('gpt-6.1-terra');
    db.saveCodexReasoningEffort('high');
    db.saveCodexChatReasoningEffort('medium');

    const settings = db.getAppSettings();
    assert.equal(settings.aiProvider, 'codex_cli');
    assert.equal(settings.codexCliAvailable, true);
    assert.equal(settings.codexModel, 'gpt-6.2-sol');
    assert.equal(settings.codexChatModel, 'gpt-6.1-terra');
    assert.equal(settings.codexReasoningEffort, 'high');
    assert.equal(settings.codexChatReasoningEffort, 'medium');

    const avail = aiProvider.checkWorkspaceCoachAvailability('coach_chat');
    assert.equal(avail.available, true);
    assert.equal(avail.generatorMode, 'codex_cli');
    assert.equal(avail.modelUsed, 'GPT-6.1 Terra (Medium)');

    const result = await coachChat.runCoachChatTurn({
      message: 'Remember I prefer soft trail loops for easy runs.',
      allowDemoFallback: false,
    });

    assert.equal(result.assistantMessage.generatorMode, 'codex_cli');
    assert.equal(result.assistantMessage.modelUsed, 'GPT-6.1 Terra (Medium)');
    assert.equal(result.assistantMessage.content, 'Got it — noted your trail preference!');
    assert.ok(
      result.memories.some((m) =>
        m.content.includes('Prefers soft trail loops for easy recovery runs')
      )
    );
  });
});
