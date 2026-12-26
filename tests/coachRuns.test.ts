import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import type { AthleteProfile, SyncedRun, WeeklyReportRecord } from '../shared/types.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-coach-runs-test-'));
const db = await import('../server/db.js');
const { runWorkspaceCoachPrompt } = await import('../server/services/aiProvider.js');
const { buildSafeChildEnv } = await import('../server/services/cliRuntime.js');
const { parsePiJsonOutput } = await import('../server/services/piCli.js');
const { CoachUsageLimitError, getActiveUsageLimit, resetUsageLimitsForTests } = await import(
  '../server/services/usageLimits.js'
);
const { readCoachWorkspaceResult } = await import('../server/services/weeklyCoach.js');
const { amendWeeklyReviewReport } = await import('../server/services/reviewEngine.js');
const { createChatWorkspace, createWeeklyReviewWorkspace } = await import(
  '../server/services/coachWorkspace.js'
);

after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const ATHLETE: AthleteProfile = { ...db.getAthleteProfile(), units: 'mi' };

function mockCli(name: string, body: string): string {
  const file = path.join(tmpDir, name);
  fs.writeFileSync(file, `#!${process.execPath}\nimport fs from 'node:fs';\n${body}`, { mode: 0o755 });
  return file;
}

const codexEvents = [
  { type: 'thread.started', thread_id: 'thread-1' },
  {
    type: 'item.completed',
    item: {
      type: 'command_execution',
      command: "/bin/zsh -lc 'cat notes.json'",
      exit_code: 127,
      aggregated_output: 'not found',
    },
  },
  { type: 'item.completed', item: { type: 'file_change', changes: [{ path: '/tmp/ws/output/review.md' }] } },
  { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 50, output_tokens: 5 } },
]
  .map((event) => JSON.stringify(event))
  .join('\n');

describe('coach run records', () => {
  beforeEach(() => db.deleteAllUserData());

  const run = (timeoutMs?: number) =>
    runWorkspaceCoachPrompt({ task: 'weekly_review', cwd: tmpDir, prompt: 'hi', logLabel: 'test run', timeoutMs });

  it('saves the steps, usage and outcome of a run', async () => {
    db.saveAiProvider('codex_cli');
    db.saveCodexCliPath(mockCli('codex-ok.mjs', `process.stdout.write(${JSON.stringify(codexEvents)});`));
    const outcome = await run();
    assert.ok(outcome.available);
    const [record] = db.listCoachRuns();
    assert.equal(record.id, outcome.runId);
    assert.equal(record.status, 'success');
    assert.equal(record.externalId, 'thread-1');
    assert.equal(record.stats?.inputTokens, 100);
    assert.deepEqual(record.steps, [
      { tool: 'command_execution', detail: 'cat notes.json', error: 'exit 127: not found' },
      { tool: 'file_change', detail: 'review.md' },
    ]);

    assert.throws(() =>
      readCoachWorkspaceResult(
        () => {
          throw new Error('review.md is empty');
        },
        '',
        outcome.runId
      )
    );
    assert.equal(db.listCoachRuns()[0].status, 'error');
    assert.match(db.listCoachRuns()[0].error ?? '', /review\.md is empty/);
  });

  /** A CLI that starts a long-running tool process, as a coach's shell command would. */
  const spawnToolProcess = (pidPath: string, stdio: 'ignore' | 'inherit') =>
    `const { spawn } = await import('node:child_process');
const tool = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: ${JSON.stringify(stdio)} });
fs.writeFileSync(${JSON.stringify(pidPath)}, String(tool.pid));`;

  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  /** Group kills are signals, so the process can take a moment to go. */
  async function assertStopped(pid: number): Promise<void> {
    for (let i = 0; i < 50 && isAlive(pid); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(isAlive(pid), false, `tool process ${pid} outlived its coach run`);
  }

  it('keeps the steps of a run that timed out, and stops what it started', async () => {
    const pidPath = path.join(tmpDir, 'slow-tool.pid');
    db.saveAiProvider('codex_cli');
    db.saveCodexCliPath(
      mockCli(
        'codex-slow.mjs',
        `${spawnToolProcess(pidPath, 'ignore')}
process.stdout.write(${JSON.stringify(codexEvents)}); setTimeout(() => {}, 20000);`
      )
    );
    await assert.rejects(run(1500), /timed out/);
    const [record] = db.listCoachRuns();
    assert.equal(record.status, 'error');
    assert.match(record.error ?? '', /timed out/);
    assert.equal(record.steps?.length, 2);
    await assertStopped(Number(fs.readFileSync(pidPath, 'utf8')));
  });

  it('ends a run when the CLI exits, even if a tool it started still holds its output', async (t) => {
    if (process.platform === 'win32') return t.skip('process groups are POSIX only');
    const pidPath = path.join(tmpDir, 'leftover-tool.pid');
    db.saveAiProvider('codex_cli');
    db.saveCodexCliPath(
      mockCli(
        'codex-leftover.mjs',
        `${spawnToolProcess(pidPath, 'inherit')}
process.stdout.write(${JSON.stringify(codexEvents)});
process.exit(0);`
      )
    );
    const outcome = await run(15_000);
    assert.ok(outcome.available);
    await assertStopped(Number(fs.readFileSync(pidPath, 'utf8')));
  });

  it('gives reviews ten minutes', async () => {
    const argsPath = path.join(tmpDir, 'agy-args.json');
    db.saveAiProvider('antigravity_cli');
    db.saveAgyCliPath(
      mockCli(
        'agy.mjs',
        `fs.writeFileSync(${JSON.stringify(argsPath)}, JSON.stringify(process.argv));
process.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'ok', conversation_id: 'conv-1' } }));`
      )
    );
    await run();
    const args = JSON.parse(fs.readFileSync(argsPath, 'utf8')) as string[];
    assert.equal(args[args.indexOf('--print-timeout') + 1], '600s');
    assert.equal(db.listCoachRuns()[0].externalId, 'conv-1');
  });

  it('marks runs the server never finished', () => {
    db.startCoachRun({ id: 'lost', label: 'weekly coaching review', provider: 'codex_cli', model: 'm' });
    assert.deepEqual(db.markInterruptedCoachRuns().map((r) => r.id), ['lost']);
    assert.equal(db.listCoachRuns()[0].status, 'interrupted');
    assert.deepEqual(db.markInterruptedCoachRuns(), []);
  });

  it('reports a spent allowance as a usage limit, with the reset time', async () => {
    db.saveScheduleConfig({ timezone: 'America/Chicago' });
    db.saveAiProvider('codex_cli');
    const failure = [
      { type: 'thread.started', thread_id: 'thread-limit' },
      { type: 'error', message: "You've hit your usage limit. Upgrade to Pro or try again at Dec 30th, 2099 3:04 PM." },
      { type: 'turn.failed', error: { message: "You've hit your usage limit. Upgrade to Pro or try again at Dec 30th, 2099 3:04 PM." } },
    ]
      .map((event) => JSON.stringify(event))
      .join('\n');
    db.saveCodexCliPath(mockCli('codex-limit.mjs', `process.stdout.write(${JSON.stringify(failure)}); process.exit(1);`));
    await assert.rejects(run(), (err: unknown) => {
      assert.ok(err instanceof CoachUsageLimitError);
      assert.equal(err.provider, 'codex_cli');
      assert.match(err.message, /^Codex hit its usage limit until .*Dec 30 at \d/);
      return true;
    });
    assert.match(db.listCoachRuns()[0].error ?? '', /^Codex hit its usage limit/);
    assert.ok(getActiveUsageLimit('codex_cli'));
    resetUsageLimitsForTests();
  });

  it('keeps secrets a CLI echoes out of the run record and the error', async () => {
    db.saveAiProvider('pi_cli');
    const key = 'sk-or-v1-0123456789abcdef0123456789abcdef';
    db.savePiCliPath(
      mockCli('pi-leaky.mjs', `process.stderr.write('401 Unauthorized: invalid api key ${key} (Authorization: Bearer ${key})\\n'); process.exit(1);`)
    );
    await assert.rejects(run(), (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.doesNotMatch(err.message, /0123456789abcdef/);
      assert.match(err.message, /sk-\[redacted\]/);
      return true;
    });
    assert.doesNotMatch(db.listCoachRuns()[0].error ?? '', /0123456789abcdef/);
  });

  it("takes Claude Code's reset time from its rate-limit event", async () => {
    db.saveAiProvider('claude_cli');
    const events = [
      { type: 'system', subtype: 'init', model: 'claude-test', session_id: 's-1' },
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 4102444800, rateLimitType: 'five_hour' } },
      { type: 'result', subtype: 'success', is_error: true, result: "You've hit your limit" },
    ]
      .map((event) => JSON.stringify(event))
      .join('\n');
    db.saveClaudeCliPath(mockCli('claude-limit.mjs', `process.stdout.write(${JSON.stringify(events)}); process.exit(1);`));
    await assert.rejects(run(), (err: unknown) => {
      assert.ok(err instanceof CoachUsageLimitError);
      assert.equal(err.resetAt, new Date(4102444800 * 1000).toISOString());
      return true;
    });
    resetUsageLimitsForTests();
  });

  it('reads failed tool calls from Pi', () => {
    const end = (message: unknown) => JSON.stringify({ type: 'message_end', message });
    const { steps } = parsePiJsonOutput(
      [
        end({
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'a', name: 'bash', arguments: { command: 'node x.mjs' } }],
        }),
        end({ role: 'toolResult', toolCallId: 'a', isError: true, content: [{ type: 'text', text: 'boom' }] }),
      ].join('\n')
    );
    assert.deepEqual(steps, [{ tool: 'bash', detail: 'node x.mjs', error: 'boom' }]);
  });
});

describe('coach child environment', () => {
  it('always has node on the PATH, after the existing entries', () => {
    const nodeDir = path.dirname(process.execPath);
    assert.equal(buildSafeChildEnv({ source: { PATH: '/only/this' } }).PATH, `/only/this:${nodeDir}`);
    assert.equal(buildSafeChildEnv({ source: {} }).PATH, nodeDir);
    assert.equal(buildSafeChildEnv({ source: { PATH: `${nodeDir}:/b` } }).PATH, `${nodeDir}:/b`);
  });
});

const WEEK = Array.from({ length: 7 }, (_, i) => `2026-12-${14 + i}`);
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function makeReport(id: string, weekStart: string, weekEnd: string, dates: string[], title: string) {
  return {
    id,
    createdAt: `${weekEnd}T20:00:00.000Z`,
    weekStartDate: weekStart,
    weekEndDate: weekEnd,
    planStartDate: dates[0],
    planEndDate: dates[6],
    dataSource: 'demo',
    generatorMode: 'codex_cli',
    modelUsed: 'm',
    triggerType: 'manual',
    runsCount: 0,
    totalDistanceKm: 0,
    totalMovingSeconds: 0,
    totalElevationMeters: 0,
    avgHeartrate: null,
    runsSnapshot: [],
    analysis: {
      reviewMarkdown: '# Review',
      nextWeekTargetMinutes: 30,
      nextWeekTargetDistanceKm: 5,
      plan: dates.map((date, i) => ({
        date,
        dayOfWeek: DAYS[i],
        title: `${title} ${i + 1}`,
        workoutType: 'easy',
        targetDurationMinutes: 30,
        targetDistanceKm: 5,
        targetPaceDescription: '',
        targetHrZone: '',
        details: '',
        rationale: '',
      })),
    },
  } as unknown as WeeklyReportRecord;
}

describe('coach skills', () => {
  it('keeps occasional guidance in skill files that the chat instructions point to', () => {
    const ws = createChatWorkspace({
      todayIso: '2026-12-14',
      athlete: ATHLETE,
      activeReport: makeReport('r', '2026-12-07', '2026-12-13', WEEK, 'Run'),
      allReports: [],
      liveRuns: [],
      races: [],
      memories: [],
    });
    try {
      const skillsDir = path.join(ws.dir, '.agents', 'skills');
      const names = fs.readdirSync(skillsDir).sort();
      assert.deepEqual(names, ['plan-changes', 'roadmap-changes', 'run-corrections', 'vdot']);
      for (const name of names) {
        const text = fs.readFileSync(path.join(skillsDir, name, 'SKILL.md'), 'utf8');
        assert.match(text, new RegExp(`^---\\nname: ${name}\\ndescription: ".+"\\n---\\n`));
        assert.ok(ws.instructions.includes(`.agents/skills/${name}/SKILL.md`));
      }
      assert.doesNotMatch(ws.instructions, /totalElevationGainMeters|targetWeeklyMinutesMin/);
    } finally {
      ws.cleanup();
    }
  });
});

describe('validate.mjs totals', () => {
  it('adds up the plan and points out a wrong weekday', () => {
    const ws = createWeeklyReviewWorkspace({
      todayIso: '2026-12-13',
      lookbackDays: 7,
      isInitialReview: false,
      athlete: ATHLETE,
      runs: [],
      previousReports: [],
      races: [],
      memories: [],
      planDates: WEEK.map((date, i) => ({ date, dayOfWeek: DAYS[i] })),
      hasPlannedPreviousWeek: true,
      activeRoadmap: {
        id: 'rm',
        title: 'Base',
        startDate: '2026-12-14',
        endDate: '2026-12-27',
        phases: [
          {
            id: 'p',
            name: 'Ease in',
            phaseType: 'base',
            startDate: '2026-12-14',
            endDate: '2026-12-27',
            targetWeeklyMinutesMin: 100,
            targetWeeklyMinutesMax: 120,
          },
        ],
      } as never,
    });
    try {
      fs.writeFileSync(path.join(ws.dir, 'output', 'review.md'), '# Good week\n\nKeep going.');
      const file = path.join(ws.dir, 'output', 'schedule.json');
      const schedule = JSON.parse(fs.readFileSync(file, 'utf8')) as Array<Record<string, unknown>>;
      const types = ['strength', 'easy', 'rest', 'tempo', 'rest', 'rest', 'long'];
      const minutes = [15, 30, 0, 40, 0, 0, 60];
      schedule.forEach((w, i) =>
        Object.assign(w, { title: 'Day', workoutType: types[i], targetDurationMinutes: minutes[i] })
      );
      schedule[1].dayOfWeek = 'Friday';
      fs.writeFileSync(file, JSON.stringify(schedule));
      const out = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], {
        encoding: 'utf8',
      });
      assert.match(out, /^VALIDATION OK/);
      assert.match(out, /review\.md: 5 words/);
      assert.match(out, /3 runs, 130 min, .* Strength: 1 days, 15 min/);
      assert.match(out, /40 of 130 min \(31%\)/);
      assert.match(out, /"Ease in": 100-120 min\/wk, so this plan is above target/);
      assert.match(out, /CHECK: 2026-12-15 is a Tuesday, not Friday/);
    } finally {
      ws.cleanup();
    }
  });
});

describe('review amendments', () => {
  it('give the coach the plan for the reviewed week', async () => {
    db.deleteAllUserData();
    const reviewed = Array.from({ length: 7 }, (_, i) => `2026-12-${String(7 + i).padStart(2, '0')}`);
    db.saveDataSource('demo');
    db.saveWeeklyReport(makeReport('older', '2026-11-30', '2026-12-06', reviewed, 'Planned'));
    db.saveWeeklyReport(makeReport('latest', '2026-12-07', '2026-12-13', WEEK, 'Upcoming'));
    const seenPath = path.join(tmpDir, 'amendment.json');
    db.saveAiProvider('antigravity_cli');
    db.saveAgyCliPath(
      mockCli(
        'agy-amend.mjs',
        `const prompt = process.argv[process.argv.indexOf('-p') + 1];
const plan = fs.existsSync('previous_plan.json') ? JSON.parse(fs.readFileSync('previous_plan.json', 'utf8')) : null;
fs.writeFileSync(${JSON.stringify(seenPath)}, JSON.stringify({ prompt, plan, instructions: fs.readFileSync('INSTRUCTIONS.md', 'utf8') }));
process.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'ok' } }));`
      )
    );
    await amendWeeklyReviewReport({
      reportId: 'latest',
      triggerType: 'webhook',
      autoTriggered: true,
      force: true,
      reason: 'new runs arrived',
      now: new Date('2026-12-14T18:00:00Z'),
      fetchRunsOverride: async () => [] as SyncedRun[],
    });
    const seen = JSON.parse(fs.readFileSync(seenPath, 'utf8')) as {
      prompt: string;
      instructions: string;
      plan: Array<{ date: string; title: string }>;
    };
    assert.deepEqual(seen.plan.map((w) => w.date), reviewed);
    assert.equal(seen.plan[0].title, 'Planned 1');
    assert.match(seen.prompt, /`previous_plan\.json`/);
    assert.match(seen.instructions, /`previous_plan\.json`/);
    assert.match(seen.prompt, /Trigger: new runs arrived/);
    assert.doesNotMatch(seen.prompt, /Athlete request: /);
  });
});
