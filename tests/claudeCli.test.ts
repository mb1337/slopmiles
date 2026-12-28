import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-claude-test-'));
const capturedPath = path.join(tmpDir, 'captured.json');
const mockModePath = path.join(tmpDir, 'mock-mode.json');
const mockClaudePath = path.join(tmpDir, 'mock-claude.mjs');

// Replays the stream-json events Claude Code 2.1 prints, and records its args, env and prompt.
fs.writeFileSync(
  mockClaudePath,
  `#!${process.execPath}
import fs from 'node:fs';
const args = process.argv.slice(2);
const mode = fs.existsSync(${JSON.stringify(mockModePath)})
  ? JSON.parse(fs.readFileSync(${JSON.stringify(mockModePath)}, 'utf8'))
  : {};
if (args[0] === 'auth' && args[1] === 'status') {
  process.stdout.write(JSON.stringify(mode.auth ?? { loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'runner@example.com' }));
  process.exit(0);
}
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  if (Buffer.concat(chunks).includes('"subtype":"initialize"')) {
    if (mode.models) process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'models', response: { models: mode.models } } }) + '\\n');
    process.exit(mode.models ? 0 : 1);
  }
  fs.writeFileSync(${JSON.stringify(capturedPath)}, JSON.stringify({
    args,
    prompt: Buffer.concat(chunks).toString('utf8'),
    env: { DISABLE_AUTOUPDATER: process.env.DISABLE_AUTOUPDATER, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? null },
  }));
  const out = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
  const session_id = 'sess_123';
  out({ type: 'system', subtype: 'init', session_id, model: 'claude-sonnet-5-5', tools: ['Read', 'Bash'] });
  out({ type: 'assistant', session_id, message: { model: 'claude-sonnet-5-5', role: 'assistant', content: [
    { type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'node tools/vdot.mjs\\nsecond line' } },
    { type: 'tool_use', id: 'tu_2', name: 'Read', input: { file_path: '/tmp/ws/plan.json' } },
  ] } });
  out({ type: 'rate_limit_event', session_id, rate_limit_info: { status: 'allowed' } });
  out({ type: 'user', session_id, message: { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'tu_1', content: 'VDOT 48' },
    { type: 'tool_result', tool_use_id: 'tu_2', is_error: true, content: 'File does not exist.' },
  ] } });
  out({ type: 'assistant', session_id, message: { model: 'claude-sonnet-5-5', role: 'assistant', content: [{ type: 'text', text: 'Keep Tuesday easy.' }] } });
  out({
    type: 'result',
    subtype: mode.subtype ?? 'success',
    is_error: Boolean(mode.isError),
    session_id,
    result: mode.result ?? 'Keep Tuesday easy.',
    ...(mode.structured ? { structured_output: mode.structured } : {}),
    usage: { input_tokens: 4, cache_creation_input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 50 },
  });
  process.exit(mode.exitCode ?? 0);
});
`,
  { mode: 0o755 }
);

const setMockMode = (mode: Record<string, unknown>) =>
  fs.writeFileSync(mockModePath, JSON.stringify(mode), 'utf8');
const readCaptured = () =>
  JSON.parse(fs.readFileSync(capturedPath, 'utf8')) as {
    args: string[];
    prompt: string;
    env: Record<string, string | null>;
  };

process.env.ANTHROPIC_API_KEY = 'sk-test-for-pi';
const claudeCli = await import('../server/services/claudeCli.js');

after(() => {
  delete process.env.ANTHROPIC_API_KEY;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Claude Code CLI', () => {
  it('runs a coach turn with only its workspace tools and none of the user’s setup', async () => {
    setMockMode({});
    const details: import('../server/services/cliRuntime.js').CliRunDetails = {};
    const out = await claudeCli.runClaudeWorkspacePrompt({
      cwd: tmpDir,
      prompt: 'Plan Tuesday.',
      model: 'claude-sonnet-5-5',
      effort: 'high',
      claudeCliPath: mockClaudePath,
      details,
    });

    assert.equal(out.response, 'Keep Tuesday easy.');
    assert.equal(out.sessionId, 'sess_123');
    assert.equal(out.modelUsed, 'Claude Sonnet 5.5 (High)');

    const { args, prompt, env } = readCaptured();
    assert.equal(prompt, 'Plan Tuesday.');
    assert.equal(args[0], '-p');
    assert.equal(args[args.indexOf('--output-format') + 1], 'stream-json');
    assert.equal(args[args.indexOf('--setting-sources') + 1], '');
    assert.equal(args[args.indexOf('--permission-mode') + 1], 'auto');
    assert.equal(args[args.indexOf('--permission-prompts') + 1], 'none', 'nothing waits for an answer');
    const dataDir = path.resolve(process.env.DATA_DIR!);
    assert.ok(args.includes(`Read(/${dataDir}/**)`), 'the database is off-limits to the file tools');
    assert.ok(args.includes(`Edit(/${dataDir}/**)`));
    for (const flag of ['--verbose', '--no-session-persistence', '--strict-mcp-config', '--disable-slash-commands']) {
      assert.ok(args.includes(flag), flag);
    }
    assert.equal(args[args.indexOf('--tools') + 1], 'Read,Edit,Write,Grep,Glob,Bash');
    for (const rule of ['Read(./**)', 'Edit(./**)', 'Write(./**)', 'Bash(node tools/*)']) {
      assert.ok(args.includes(rule), rule);
    }
    for (const unscoped of ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash']) {
      assert.equal(args.includes(unscoped), false, `${unscoped} is not allowed outside the workspace`);
    }
    assert.equal(args[args.indexOf('--model') + 1], 'claude-sonnet-5-5');
    assert.equal(args[args.indexOf('--effort') + 1], 'high');
    assert.equal(args.includes('--json-schema'), false);
    assert.equal(env.DISABLE_AUTOUPDATER, '1');
    assert.equal(env.ANTHROPIC_API_KEY, null, 'a key meant for pi never bills Claude runs');

    assert.deepEqual(details.stats, {
      toolCalls: 2,
      inputTokens: 1004,
      cachedInputTokens: 900,
      outputTokens: 50,
    });
    assert.deepEqual(details.steps, [
      { tool: 'Bash', detail: 'node tools/vdot.mjs' },
      { tool: 'Read', detail: 'plan.json', error: 'File does not exist.' },
    ]);
    assert.equal(details.externalId, 'sess_123');
  });

  it('puts Bash in the OS sandbox where it can run, and fails rather than run outside it', () => {
    const sandboxed = claudeCli.buildClaudeWorkspaceArgs({ sandbox: true });
    const settings = JSON.parse(sandboxed[sandboxed.indexOf('--settings') + 1]);
    assert.equal(settings.sandbox.enabled, true);
    assert.equal(settings.sandbox.autoAllowBashIfSandboxed, true);
    assert.equal(settings.sandbox.allowUnsandboxedCommands, false);
    assert.equal(settings.sandbox.failIfUnavailable, true);
    assert.ok(settings.sandbox.filesystem.denyRead.includes(path.resolve(process.env.DATA_DIR!)), 'the database stays hidden');

    assert.equal(claudeCli.buildClaudeWorkspaceArgs({ sandbox: false }).includes('--settings'), false);
    assert.equal(claudeCli.buildClaudeWorkspaceArgs({ sideTask: true }).includes('--settings'), false);
    assert.equal(claudeCli.isClaudeSandboxEnabled({ CLAUDE_SANDBOX: 'false' }), false);
    assert.equal(claudeCli.isClaudeSandboxEnabled({ CLAUDE_SANDBOX: 'true' }), true);
  });

  it('runs side tasks with no tools and returns the structured output', async () => {
    setMockMode({ structured: { title: 'Tempo pacing', needsRefinement: false } });
    const schema = { type: 'object', properties: { title: { type: 'string' } } };
    const out = await claudeCli.runClaudeWorkspacePrompt({
      cwd: tmpDir,
      prompt: 'Title this chat',
      claudeCliPath: mockClaudePath,
      sideTask: true,
      outputSchema: schema,
    });
    assert.equal(out.response, '{"title":"Tempo pacing","needsRefinement":false}');
    const { args } = readCaptured();
    assert.equal(args[args.indexOf('--tools') + 1], '');
    assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
    assert.equal(args.includes('--allowed-tools'), false);
    assert.deepEqual(JSON.parse(args[args.indexOf('--json-schema') + 1]), schema);
    assert.equal(args.includes('--model'), false);
  });

  it('sends photos as base64 stream-json messages when imagePaths are given', async () => {
    const pngPath = path.join(tmpDir, 'shoe.png');
    fs.writeFileSync(
      pngPath,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
        'base64'
      )
    );
    setMockMode({ structured: { brand: 'Nike', name: 'Pegasus 41', notes: '', accentColor: '#1f6fd6' } });
    await claudeCli.runClaudeWorkspacePrompt({
      cwd: tmpDir,
      prompt: 'Describe the shoe',
      claudeCliPath: mockClaudePath,
      sideTask: true,
      imagePaths: [pngPath],
    });
    const { args, prompt } = readCaptured();
    assert.equal(args[args.indexOf('--input-format') + 1], 'stream-json');
    const message = JSON.parse(prompt.trim());
    assert.equal(message.type, 'user');
    assert.equal(message.message.content[0].type, 'image');
    assert.equal(message.message.content[0].source.media_type, 'image/png');
    assert.deepEqual(message.message.content[1], { type: 'text', text: 'Describe the shoe' });
  });

  it('fails with Claude Code’s own message when the turn errors', async () => {
    setMockMode({ isError: true, subtype: 'success', result: 'Not logged in · Please run /login', exitCode: 1 });
    await assert.rejects(
      () => claudeCli.runClaudeWorkspacePrompt({ cwd: tmpDir, prompt: 'x', claudeCliPath: mockClaudePath }),
      /Claude Code turn failed: Not logged in/
    );
    setMockMode({ subtype: 'error_max_turns', result: '' });
    await assert.rejects(
      () => claudeCli.runClaudeWorkspacePrompt({ cwd: tmpDir, prompt: 'x', claudeCliPath: mockClaudePath }),
      /error_max_turns/
    );
  });

  it('reports the sign-in by plan without the account’s email', async () => {
    setMockMode({});
    const signedIn = await claudeCli.listClaudeModels(mockClaudePath);
    assert.equal(signedIn.live, true);
    assert.ok(signedIn.models.some((m) => m.id === 'claude-haiku-5-5'));
    assert.deepEqual(await claudeCli.getClaudeLoginStatus(mockClaudePath), {
      signedIn: true,
      summary: 'Signed in with Claude Max',
    });

    setMockMode({ auth: { loggedIn: false } });
    const signedOut = await claudeCli.listClaudeModels(mockClaudePath);
    assert.equal(signedOut.live, false);
    assert.match(signedOut.error ?? '', /claude auth login/);
    assert.equal(claudeCli.parseClaudeAuthStatus('not json'), null);
  });

  it('keeps the last models Claude Code listed when it stops answering', async () => {
    setMockMode({
      models: [
        { value: 'default', resolvedModel: 'claude-opus-9', displayName: 'Default (recommended)' },
        { value: 'opus', resolvedModel: 'claude-opus-9', displayName: 'Opus 9', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
        { value: 'claude-haiku-4-5', resolvedModel: 'claude-haiku-4-5', displayName: 'Haiku 4.5' },
      ],
    });
    const expected = [
      { id: 'claude-opus-9', label: 'Claude Opus 9', reasoningEfforts: ['low', 'high'], isDefault: true },
      { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', reasoningEfforts: [] },
    ];
    assert.deepEqual((await claudeCli.listClaudeModels(mockClaudePath)).models, expected);
    setMockMode({});
    assert.deepEqual((await claudeCli.listClaudeModels(mockClaudePath)).models, expected);
    assert.equal(claudeCli.getClaudeModelDisplayLabel('claude-opus-9'), 'Claude Opus 9');
  });
});
