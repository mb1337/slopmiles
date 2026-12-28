import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { formatCliRunStats } from '../server/services/cliRuntime.js';
import { parseCodexJsonlOutput } from '../server/services/codexCli.js';
import { parsePiJsonOutput } from '../server/services/piCli.js';
import { recoverCoachTurn } from '../src/lib/recoverCoachTurn.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-chat-turns-test-'));
const mockAgyPath = path.join(tmpDir, 'mock-agy.mjs');
const turnsPath = path.join(tmpDir, 'turns.jsonl');

// Replies after a short delay, records what it was given, and leaves a stray file in the workspace.
fs.writeFileSync(
  mockAgyPath,
  `#!${process.execPath}
import fs from 'node:fs';
const args = process.argv.slice(2);
const prompt = args[args.indexOf('-p') + 1];
// Chat titles run in their own folder; answer them apart from the coach turns this mock records.
if (process.cwd().includes('slopmiles-summary-')) {
  const message = prompt.split('<message>\\n')[1]?.split('\\n</message>')[0] ?? '';
  const title = prompt.startsWith('Retitle')
    ? 'Tuesday tempo effort'
    : message === 'thoughts?' ? 'Thoughts' : 'Title for ' + message;
  const needsRefinement = !prompt.startsWith('Retitle') && message === 'thoughts?';
  process.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: JSON.stringify({ title, needsRefinement }) } }));
  process.exit(0);
}
const startedAt = Date.now();
const files = fs.readdirSync('.');
fs.writeFileSync('stray.txt', 'left over');
if (prompt.endsWith('HANG')) {
  fs.writeFileSync(${JSON.stringify(path.join(tmpDir, 'hang.pid'))}, String(process.pid));
  const update = { step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command' };
  update.tool_info = { parameters: { CommandLine: 'node tools/runs.mjs --days 14' } };
  process.stdout.write(JSON.stringify({ event: 'step_update', step_update: update }) + '\\n');
  fs.writeFileSync('notes.json', '[{"category":"general","content":"Half-done change"}]');
  setTimeout(() => {}, 20000);
} else setTimeout(() => {
  fs.appendFileSync(${JSON.stringify(turnsPath)}, JSON.stringify({ cwd: process.cwd(), prompt, files, startedAt, endedAt: Date.now() }) + '\\n');
  if (prompt.endsWith('FAIL')) {
    process.stderr.write('mock failure');
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Reply to: ' + prompt.split('\\n').at(-1) } }));
}, 100);
`,
  { mode: 0o755 }
);

interface RecordedTurn {
  cwd: string;
  prompt: string;
  files: string[];
  startedAt: number;
  endedAt: number;
}

const readTurns = (): RecordedTurn[] =>
  fs
    .readFileSync(turnsPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as RecordedTurn);

const db = await import('../server/db.js');
const { runCoachChatTurn } = await import('../server/services/coachChat.js');
const { ChatTurn } = await import('../server/services/chatTurns.js');
const { CoachRunStoppedError } = await import('../server/services/cliRuntime.js');

const send = (message: string, sessionId?: string) =>
  runCoachChatTurn({ message, sessionId, allowDemoFallback: false });

describe('coach chat turns', () => {
  before(() => {
    db.saveAiProvider('antigravity_cli');
    db.saveAgyCliPath(mockAgyPath);
    db.saveLiveRunsCache({
      source: db.getDataSource(),
      lookbackDays: 7,
      fetchedAt: new Date().toISOString(),
      runs: [],
    });
  });
  beforeEach(() => fs.rmSync(turnsPath, { force: true }));
  after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  it('starts with the full instructions and ends with the time and message', async () => {
    const { session } = await send('First question');
    await send('Second question', session.id);
    const [first, second] = readTurns();

    const order = [
      '# Coach Chat Workspace',
      '## Behavior',
      '## Athlete Config',
      '## Current Snapshot',
      '## Recent Session History',
      '## Now',
      '## Athlete Message',
    ].map((heading) => second.prompt.indexOf(`\n${heading}\n`));
    assert.ok(order.every((index) => index >= 0));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    assert.ok(second.prompt.endsWith('\nSecond question'));
    assert.ok(!second.files.includes('INSTRUCTIONS.md'));

    // Nothing before the history differs, so a provider can reuse its cache for all of it.
    const unchanged = second.prompt.slice(0, second.prompt.indexOf('## Recent Session History'));
    assert.ok(first.prompt.startsWith(unchanged));
  });

  it('reuses the folder path between turns but rebuilds its contents', async () => {
    const { session } = await send('One');
    await send('Two', session.id);
    await send('Another chat');
    const [one, two, other] = readTurns();
    assert.equal(two.cwd, one.cwd);
    assert.ok(!two.files.includes('stray.txt'));
    assert.notEqual(other.cwd, one.cwd);
    assert.ok(!fs.existsSync(one.cwd));
  });

  it('moves to a new folder after a failed turn', async () => {
    const { session } = await send('One');
    await assert.rejects(send('FAIL', session.id), /mock failure/);
    await send('Retry', session.id);
    await send('After', session.id);
    const [one, failed, retry, next] = readTurns();
    assert.equal(failed.cwd, one.cwd);
    assert.notEqual(retry.cwd, failed.cwd);
    assert.equal(next.cwd, retry.cwd);
  });

  it('stops a running turn and one waiting behind it, saving nothing from either', async () => {
    const { session } = await send('Start');
    const notesBefore = db.listCoachMemories();
    const sendTurn = (message: string, turn: InstanceType<typeof ChatTurn>) =>
      runCoachChatTurn({ message, sessionId: session.id, allowDemoFallback: false, turn });
    const running = new ChatTurn('running-turn');
    const waiting = new ChatTurn('waiting-turn');
    const results = Promise.allSettled([sendTurn('HANG', running), sendTurn('Queued', waiting)]);

    for (let i = 0; i < 100 && !running.progress.activity; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(running.progress.activity, 'Looking through your runs');
    assert.equal(waiting.stop(), true);
    assert.equal(running.stop(), true);
    for (const result of await results) {
      assert.ok(result.status === 'rejected' && result.reason instanceof CoachRunStoppedError);
    }

    const pid = Number(fs.readFileSync(path.join(tmpDir, 'hang.pid'), 'utf8'));
    const isAlive = () => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 50 && isAlive(); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(isAlive(), false, 'the CLI outlived its stopped turn');
    assert.equal(db.listCoachRuns()[0].status, 'stopped');
    assert.deepEqual(db.listCoachMemories(), notesBefore);

    // The chat takes the next message, and a turn whose reply is saved can no longer be stopped.
    const next = new ChatTurn('next-turn');
    await sendTurn('After', next);
    assert.equal(next.stop(), false);
    assert.deepEqual(
      db.listCoachChatMessages(session.id).map((m) => m.content),
      ['Start', 'Reply to: Start', 'After', 'Reply to: After']
    );
  });

  it('runs overlapping turns in one chat in order, even after a failure', async () => {
    const { session } = await send('Start');
    const results = await Promise.allSettled([
      send('Alpha', session.id),
      send('FAIL', session.id),
      send('Beta', session.id),
    ]);
    assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled']);

    const turns = readTurns();
    assert.deepEqual(
      turns.map((t) => t.prompt.split('\n').at(-1)),
      ['Start', 'Alpha', 'FAIL', 'Beta']
    );
    for (let i = 1; i < turns.length; i++) {
      assert.ok(turns[i].startedAt >= turns[i - 1].endedAt);
    }
    assert.match(turns[3].prompt, /Reply to: Alpha/);
    assert.deepEqual(
      db.listCoachChatMessages(session.id).map((m) => m.content),
      ['Start', 'Reply to: Start', 'Alpha', 'Reply to: Alpha', 'Beta', 'Reply to: Beta']
    );
  });

  it('leaves a reply unread only for clients that mark replies read', async () => {
    const isUnread = (id: string) => db.getCoachChatSessionById(id)?.unread;
    const older = (await send('Older app')).session;
    assert.equal(isUnread(older.id), undefined);

    const { session } = await runCoachChatTurn({
      message: 'Newer app',
      allowDemoFallback: false,
      tracksUnread: true,
    });
    assert.equal(session.unread, true);
    db.setCoachChatSessionUnread(session.id, false);
    assert.equal(isUnread(session.id), undefined);
  });

  it('lets different chats run at the same time', async () => {
    const a = (await send('Chat A')).session;
    const b = (await send('Chat B')).session;
    await Promise.all([send('A2', a.id), send('B2', b.id)]);
    const [, , first, second] = readTurns();
    assert.ok(second.startedAt < first.endedAt);
  });

  it('titles every new chat, and retitles one whose first message was vague', async () => {
    const titleOf = (id: string) => db.getCoachChatSessionById(id)?.title;
    const settled = async (id: string) => {
      for (let i = 0; i < 100 && db.getCoachChatSessionById(id)?.summaryPending; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return titleOf(id);
    };

    const clear = (await send('How was my long run?')).session;
    assert.equal(await settled(clear.id), 'Title for How was my long run');

    const vague = (await send('thoughts?')).session;
    assert.equal(vague.title, 'Thoughts');
    assert.equal(await settled(vague.id), 'Tuesday tempo effort');
  });
});

describe('recovering a reply whose connection dropped', () => {
  const TEXT = 'Can I swap two days?';
  type Client = NonNullable<Parameters<typeof recoverCoachTurn>[3]>;
  type Chat = Awaited<ReturnType<Client['getCoachChat']>>;

  /** Chats by id, each a list of messages that alternate athlete and coach. */
  function fakeClient(chats: Record<string, string[]>, turnChecks: Array<'running' | 'offline'> = []): Client {
    const sessions = Object.keys(chats).map((id) => ({ id })) as Chat['sessions'];
    return {
      getCoachTurn: async (id) => {
        const check = turnChecks.shift();
        if (check === 'offline') throw new Error('offline');
        const turn = { id, startedAt: '', activity: null, text: '' };
        return { turn: check === 'running' ? turn : null };
      },
      getCoachChat: async (id = Object.keys(chats)[0]) => ({
        sessions,
        activeSessionId: id,
        messages: chats[id].map((content, i) => ({
          id: `${id}-${i}`,
          sessionId: id,
          role: i % 2 === 0 ? 'user' : 'assistant',
          content,
          createdAt: '',
        })) as Chat['messages'],
        memories: [],
        races: [],
      }),
    };
  }

  it('waits for the running turn, then returns its reply', async () => {
    const client = fakeClient({ a: [TEXT, 'Old reply', TEXT, 'New reply'] }, ['offline', 'running']);
    const baseline = { sessionId: 'a', messageCount: 2, knownSessionIds: ['a'] };
    const found = await recoverCoachTurn('turn', TEXT, baseline, client, 1);
    assert.equal(found?.reply.assistantMessage.content, 'New reply');
  });

  it('does not take an earlier message with the same text for a lost one', async () => {
    const client = fakeClient({ a: [TEXT, 'Old reply'] });
    const inChat = { sessionId: 'a', messageCount: 2, knownSessionIds: ['a'] };
    assert.equal(await recoverCoachTurn('turn', TEXT, inChat, client, 1), null);
    const newChat = { sessionId: null, messageCount: 0, knownSessionIds: ['a'] };
    assert.equal(await recoverCoachTurn('turn', TEXT, newChat, client, 1), null);
  });

  it('finds the conversation a first message created', async () => {
    const client = fakeClient({ a: [TEXT, 'Old reply'], b: [TEXT, 'New reply'] });
    const baseline = { sessionId: null, messageCount: 0, knownSessionIds: ['a'] };
    const found = await recoverCoachTurn('turn', TEXT, baseline, client, 1);
    assert.equal(found?.reply.session.id, 'b');
  });
});

describe('coach run stats', () => {
  it('reads tool calls and token usage from Codex', () => {
    const { stats } = parseCodexJsonlOutput(
      [
        { type: 'item.started', item: { type: 'command_execution' } },
        { type: 'item.completed', item: { type: 'command_execution' } },
        { type: 'item.completed', item: { type: 'file_change' } },
        { type: 'item.completed', item: { type: 'error', message: 'deprecated' } },
        { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } },
        {
          type: 'turn.completed',
          usage: { input_tokens: 2000, cached_input_tokens: 1500, output_tokens: 50 },
        },
      ]
        .map((event) => JSON.stringify(event))
        .join('\n')
    );
    assert.equal(
      formatCliRunStats({ ...stats, durationSeconds: 12.34 }),
      '12.3s, 2 tool calls, 2000 tokens in (75% cached), 50 tokens out'
    );
  });

  it('adds up usage across the messages of a Pi run', () => {
    const message = (content: unknown[], usage: Record<string, number>) =>
      JSON.stringify({ type: 'message_end', message: { role: 'assistant', content, usage } });
    const { stats } = parsePiJsonOutput(
      [
        message([{ type: 'toolCall', name: 'bash' }], { input: 100, output: 10, cacheRead: 0, cacheWrite: 300 }),
        message([{ type: 'text', text: 'ok' }], { input: 100, output: 20, cacheRead: 500, cacheWrite: 0 }),
      ].join('\n')
    );
    assert.deepEqual(stats, { toolCalls: 1, inputTokens: 1000, cachedInputTokens: 500, outputTokens: 30 });
  });

  it('leaves out what a CLI does not report', () => {
    assert.equal(formatCliRunStats({}), '?s');
    assert.equal(formatCliRunStats({ durationSeconds: 3, toolCalls: 1 }), '3.0s, 1 tool call');
  });
});
