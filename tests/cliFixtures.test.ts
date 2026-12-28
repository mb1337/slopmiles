import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { CliProgressEvent, CliRunDetails } from '../server/services/cliRuntime.js';

/**
 * Replays output recorded from the real CLIs (`npm run fixtures:record`) through the real wrappers,
 * so a CLI that changes what it prints fails here. Hand-written events only guess at the format;
 * failure paths a CLI won't produce on demand stay in the per-CLI tests.
 */
const { runAgyWorkspacePrompt } = await import('../server/services/agyCli.js');
const { parseClaudeModelList, runClaudeWorkspacePrompt } = await import('../server/services/claudeCli.js');
const { runCodexWorkspacePrompt } = await import('../server/services/codexCli.js');

const fixturesDir = path.join(import.meta.dirname, 'fixtures', 'cli');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-cli-fixtures-test-'));
after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

/** A CLI that prints a recorded turn, and an empty list for Codex's `mcp list`. */
function replayCli(fixture: string): string {
  const file = path.join(tmpDir, `replay-${fixture}.mjs`);
  fs.writeFileSync(
    file,
    `#!${process.execPath}
import fs from 'node:fs';
process.stdin.resume();
process.stdin.on('end', () => {});
if (process.argv.includes('mcp')) { process.stdout.write('[]'); process.exit(0); }
process.stdout.write(fs.readFileSync(${JSON.stringify(path.join(fixturesDir, fixture))}, 'utf8'));
`,
    { mode: 0o755 }
  );
  return file;
}

/** Live progress as `tool: detail` and `"text"`, with text that continues a message joined to it. */
function recordProgress(): { seen: string[]; onProgress: (event: CliProgressEvent) => void } {
  const seen: string[] = [];
  const onProgress = (event: CliProgressEvent) => {
    if (event.type === 'step') seen.push(`${event.tool}: ${event.detail}`);
    else if (event.start) seen.push(event.text);
    else seen.push((seen.pop() ?? '') + event.text);
  };
  return { seen, onProgress };
}

const workspace = () => fs.mkdtempSync(path.join(tmpDir, 'ws-'));

describe('recorded CLI turns', () => {
  it('Codex: final answer, both shell commands, and token usage', async () => {
    const details: CliRunDetails = {};
    const { seen, onProgress } = recordProgress();
    const { response } = await runCodexWorkspacePrompt({
      onProgress,
      cwd: workspace(),
      prompt: 'replay',
      codexCliPath: replayCli('codex-workspace-turn.jsonl'),
      details,
    });
    assert.equal(response, 'DONE');
    assert.equal(details.stats?.toolCalls, 2);
    assert.equal(details.stats?.inputTokens, 33508);
    assert.equal(details.stats?.cachedInputTokens, 31697);
    assert.equal(details.stats?.outputTokens, 92);
    assert.equal(details.steps?.[0]?.detail, 'cat notes.json');
    assert.match(details.steps?.[1]?.detail ?? '', /output\/result\.md/);
    assert.ok(details.externalId);
    // Codex says when a command starts and again when it ends.
    assert.equal(seen[1], 'command_execution: cat notes.json');
    assert.equal(seen.at(-1), 'DONE');
  });

  it('Claude Code: final answer, tool calls, model, and token usage', async () => {
    const details: CliRunDetails = {};
    const { seen, onProgress } = recordProgress();
    const { response, modelUsed } = await runClaudeWorkspacePrompt({
      cwd: workspace(),
      prompt: 'replay',
      claudeCliPath: replayCli('claude-workspace-turn.jsonl'),
      details,
      onProgress,
    });
    assert.equal(seen[0], 'Bash: cat notes.json');
    assert.deepEqual([seen.length, seen.at(-1)], [3, 'DONE']);
    assert.equal(response, 'DONE');
    assert.match(modelUsed ?? '', /Haiku/);
    assert.deepEqual(
      details.steps?.map((step) => step.tool),
      ['Bash', 'Bash']
    );
    assert.equal(details.steps?.[0]?.detail, 'cat notes.json');
    assert.equal(details.steps?.[0]?.error, undefined, 'the sandboxed cat ran');
    assert.equal(details.stats?.outputTokens, 280);
    assert.ok((details.stats?.inputTokens ?? 0) > 0);
  });

  it('Claude Code: model list, with aliases as the models they stand for', () => {
    const models = parseClaudeModelList(
      fs.readFileSync(path.join(fixturesDir, 'claude-models.jsonl'), 'utf8')
    );
    const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
    assert.deepEqual(models.slice(0, 2), [
      { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', reasoningEfforts: efforts, isDefault: true },
      { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', reasoningEfforts: efforts },
    ]);
    assert.ok(models.every((m) => m.id.startsWith('claude-') && m.label.startsWith('Claude ')));
    assert.equal(new Set(models.map((m) => m.id)).size, models.length);
  });

  it('Antigravity: final answer, tool calls, and token usage, cache included', async () => {
    const details: CliRunDetails = {};
    const { seen, onProgress } = recordProgress();
    const { response } = await runAgyWorkspacePrompt({
      cwd: workspace(),
      prompt: 'replay',
      agyCliPath: replayCli('agy-workspace-turn.jsonl'),
      details,
      onProgress,
    });
    assert.equal(response.trim(), 'DONE');
    assert.equal(details.stats?.inputTokens, 17876 + 21833);
    assert.equal(details.stats?.outputTokens, 645);
    assert.equal(details.stats?.toolCalls, 2);
    assert.deepEqual(seen, ['read_file: notes.json', 'write_file: result.md', 'DONE\n']);
    assert.ok(details.externalId);
  });
});
