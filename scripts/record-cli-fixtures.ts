/**
 * Records what each coach CLI really prints for a small workspace turn, run exactly as SlopMiles
 * runs it (same wrapper, same arguments), into tests/fixtures/cli/. The parser tests replay these
 * files, so a CLI that changes its output format fails a test instead of a Sunday-night review.
 *
 *   npm run fixtures:record -- codex claude claude-models agy pi
 *
 * Each run is a real turn on your signed-in account (a few cents at most), except `claude-models`,
 * which only asks for the model list. Paths, your home folder
 * and emails are scrubbed, but read every fixture before you commit it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runAgyWorkspacePrompt, resolveAgyCliPath } from '../server/services/agyCli.js';
import { listClaudeModels, runClaudeWorkspacePrompt, resolveClaudeCliPath } from '../server/services/claudeCli.js';
import { runCodexWorkspacePrompt, resolveCodexCliPath } from '../server/services/codexCli.js';
import { runPiWorkspacePrompt, resolvePiCliPath } from '../server/services/piCli.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixturesDir = path.join(repoRoot, 'tests', 'fixtures', 'cli');

const TASK =
  'Read notes.json, then create output/result.md containing only its easyPace value, ' +
  'then reply with the single word DONE.';

interface Recorder {
  name: string;
  /** Which invocation is the turn (the wrappers also run status commands first). */
  isTurn: (args: string[]) => boolean;
  file: string;
  resolve: () => string | null;
  run: (shim: string, cwd: string) => Promise<unknown>;
  /** Drops what the parser doesn't read, such as account details. */
  trim?: (raw: string) => string;
}

const RECORDERS: Record<string, Recorder> = {
  codex: {
    name: 'Codex',
    isTurn: (args) => args.includes('exec'),
    file: 'codex-workspace-turn.jsonl',
    resolve: () => resolveCodexCliPath(),
    run: (shim, cwd) =>
      runCodexWorkspacePrompt({
        cwd,
        codexCliPath: shim,
        reasoningEffort: 'low',
        prompt: `Use the shell: run \`cat notes.json\`. ${TASK}`,
        logLabel: 'fixture recording',
      }),
  },
  claude: {
    name: 'Claude Code',
    isTurn: (args) => args.includes('-p'),
    file: 'claude-workspace-turn.jsonl',
    resolve: () => resolveClaudeCliPath(),
    run: (shim, cwd) =>
      runClaudeWorkspacePrompt({
        cwd,
        claudeCliPath: shim,
        model: 'claude-haiku-5-5',
        effort: 'low',
        // Runs in Claude Code's command sandbox where this machine has one, as coaching turns do.
        prompt: `Use Bash: run \`cat notes.json\`. ${TASK}`,
        logLabel: 'fixture recording',
        // Chat turns follow the reply as it is written, which adds events to the output.
        onProgress: () => {},
      }),
  },
  'claude-models': {
    name: 'Claude Code model list',
    isTurn: (args) => args.includes('-p'),
    file: 'claude-models.jsonl',
    resolve: () => resolveClaudeCliPath(),
    run: (shim) => listClaudeModels(shim),
    trim: (raw) => {
      const event = JSON.parse(raw);
      event.response.response = { models: event.response.response.models };
      return JSON.stringify(event);
    },
  },
  agy: {
    name: 'Antigravity',
    isTurn: (args) => args.includes('--output-format'),
    file: 'agy-workspace-turn.jsonl',
    resolve: () => resolveAgyCliPath(),
    run: (shim, cwd) =>
      runAgyWorkspacePrompt({ cwd, agyCliPath: shim, prompt: TASK, logLabel: 'fixture recording' }),
  },
  pi: {
    name: 'Pi',
    isTurn: (args) => args.includes('--mode'),
    file: 'pi-workspace-turn.jsonl',
    resolve: () => resolvePiCliPath(),
    run: (shim, cwd) =>
      runPiWorkspacePrompt({ cwd, piCliPath: shim, prompt: TASK, logLabel: 'fixture recording' }),
  },
};

/** A stand-in for the CLI that runs the real one and keeps a copy of the turn's stdout. */
function writeTeeShim(dir: string, realBin: string, rawPath: string, recorder: Recorder): string {
  const shim = path.join(dir, 'cli-shim.mjs');
  fs.writeFileSync(
    shim,
    `#!${process.execPath}
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const args = process.argv.slice(2);
const record = (${recorder.isTurn.toString()})(args);
const child = spawn(${JSON.stringify(realBin)}, args, { stdio: ['pipe', 'pipe', 'inherit'] });
process.stdin.pipe(child.stdin);
const out = record ? fs.createWriteStream(${JSON.stringify(rawPath)}) : null;
child.stdout.on('data', (chunk) => { process.stdout.write(chunk); out?.write(chunk); });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
child.on('close', (code) => { out?.end(); process.exitCode = code ?? 1; });
`,
    { mode: 0o755 }
  );
  return shim;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Fields that describe this machine or account rather than the CLI's output format. */
const FIELD_OVERRIDES: Record<string, unknown> = {
  credential_expires_at: '2099-01-01T00:00:00.000Z',
  messaging_socket_path: '/tmp/cli.sock',
  memory_paths: { auto: '/home/user/.claude/projects/-workspace/memory/' },
  utilization: 0.5,
};

function overrideFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(overrideFields);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key,
      key in FIELD_OVERRIDES ? FIELD_OVERRIDES[key] : overrideFields(field),
    ])
  );
}

/** Takes the machine and the person out of a transcript. */
export function scrubTranscript(raw: string, workspaceDirs: string[]): string {
  return scrubText(
    raw
      .split('\n')
      .map((line) => {
        if (!line.trim().startsWith('{')) return line;
        try {
          return JSON.stringify(overrideFields(JSON.parse(line)));
        } catch {
          return line;
        }
      })
      .join('\n'),
    workspaceDirs
  );
}

function scrubText(raw: string, workspaceDirs: string[]): string {
  let text = raw;
  for (const dir of [...new Set(workspaceDirs)].sort((a, b) => b.length - a.length)) {
    text = text.replace(new RegExp(escapeRegExp(dir), 'g'), '/workspace');
  }
  const home = os.homedir();
  text = text.replace(new RegExp(escapeRegExp(home), 'g'), '/home/user');
  const user = os.userInfo().username;
  if (user.length > 2) text = text.replace(new RegExp(`\\b${escapeRegExp(user)}\\b`, 'g'), 'user');
  return text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'user@example.com');
}

async function record(key: string): Promise<void> {
  const recorder = RECORDERS[key];
  if (!recorder) throw new Error(`Unknown CLI "${key}". Pick from: ${Object.keys(RECORDERS).join(', ')}`);
  const realBin = recorder.resolve();
  if (!realBin) {
    console.log(`[fixtures] ${recorder.name} is not installed; skipped.`);
    return;
  }
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `slopmiles-fixture-${key}-`));
  const workspace = path.join(scratch, 'workspace');
  fs.mkdirSync(path.join(workspace, 'output'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'notes.json'), JSON.stringify({ easyPace: '9:30/mi' }, null, 2));
  const rawPath = path.join(scratch, 'turn.out');
  const shim = writeTeeShim(scratch, realBin, rawPath, recorder);
  try {
    console.log(`[fixtures] Recording ${recorder.name} with ${realBin}...`);
    await recorder.run(shim, workspace).catch((err) => {
      // A failed turn is still worth looking at, but say so.
      console.warn(`[fixtures] ${recorder.name} turn failed: ${err instanceof Error ? err.message : err}`);
    });
    if (!fs.existsSync(rawPath)) throw new Error(`${recorder.name} printed nothing to record.`);
    const raw = fs.readFileSync(rawPath, 'utf8');
    const scrubbed = scrubTranscript(recorder.trim?.(raw) ?? raw, [workspace, fs.realpathSync(workspace), scratch]);
    fs.mkdirSync(fixturesDir, { recursive: true });
    const target = path.join(fixturesDir, recorder.file);
    fs.writeFileSync(target, scrubbed.endsWith('\n') ? scrubbed : `${scrubbed}\n`);
    console.log(`[fixtures] Wrote ${path.relative(repoRoot, target)}. Read it before committing.`);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const requested = process.argv.slice(2);
  for (const key of requested.length > 0 ? requested : Object.keys(RECORDERS)) {
    await record(key);
  }
}
