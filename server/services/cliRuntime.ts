import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE_SAFE_CHILD_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TZ',
  'TMPDIR',
  'TERM',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'XDG_RUNTIME_DIR',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
] as const;

export function getManagedHarnessesDir(): string {
  const configured = process.env.HARNESS_DIR?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
  return path.join(dataDir, 'harnesses');
}

export function getManagedHarnessesBinDir(): string {
  return path.join(getManagedHarnessesDir(), 'bin');
}

export function isPathInsideDir(targetPath: string, parentDir: string): boolean {
  const resolvedParent = path.resolve(parentDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedParent, resolvedTarget);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function isRunningInDocker(): boolean {
  try {
    return fs.existsSync('/.dockerenv');
  } catch {
    return false;
  }
}

export function isExistingFile(filePath: string): boolean {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveCliBinaryPath(options: {
  binaryName: string;
  envVarName: string;
  configuredPath?: string | null;
}): string | null {
  const { binaryName, envVarName, configuredPath } = options;
  const candidates: string[] = [];
  const pushCandidate = (candidate?: string | null) => {
    const trimmed = candidate?.trim();
    if (trimmed && !candidates.includes(trimmed)) {
      candidates.push(trimmed);
    }
  };

  pushCandidate(process.env[envVarName]);
  pushCandidate(configuredPath);
  pushCandidate(path.join(getManagedHarnessesBinDir(), binaryName));

  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmedDir = dir.trim();
    if (trimmedDir) {
      pushCandidate(path.join(trimmedDir, binaryName));
    }
  }

  pushCandidate(path.join(os.homedir(), '.local', 'bin', binaryName));
  pushCandidate(`/opt/homebrew/bin/${binaryName}`);
  pushCandidate(`/usr/local/bin/${binaryName}`);
  pushCandidate(path.join(os.homedir(), '.npm-global', 'bin', binaryName));
  pushCandidate(`/root/.local/bin/${binaryName}`);
  pushCandidate(`/usr/bin/${binaryName}`);

  for (const candidate of candidates) {
    if (isExistingFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function buildSafeChildEnv(options?: {
  extraKeys?: readonly string[];
  extraPattern?: RegExp;
  source?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const source = options?.source ?? process.env;
  const env: NodeJS.ProcessEnv = { NO_COLOR: '1' };
  for (const key of BASE_SAFE_CHILD_ENV_KEYS) {
    const val = source[key];
    if (val !== undefined) env[key] = val;
  }
  // The coach's lookup tools run with `node`, which a server started by launchd or cron may not have
  // on its PATH. Last, so it never replaces a version the CLI would otherwise find.
  const nodeDir = path.dirname(process.execPath);
  const pathDirs = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  if (!pathDirs.includes(nodeDir)) env.PATH = [...pathDirs, nodeDir].join(path.delimiter);
  if (options?.extraKeys) {
    for (const key of options.extraKeys) {
      const val = source[key];
      if (val !== undefined) env[key] = val;
    }
  }
  if (options?.extraPattern) {
    for (const [key, val] of Object.entries(source)) {
      if (val !== undefined && options.extraPattern.test(key)) {
        env[key] = val;
      }
    }
  }
  return env;
}

/**
 * Coach CLIs start their own children: shell tool calls, `node tools/*.mjs`, MCP servers. On POSIX
 * each CLI gets a process group of its own, so a timeout or shutdown can stop all of it, and
 * anything still running when the CLI exits is stopped too: left alone it would outlive the run and
 * hold the output pipes open, so the run would not end until its timeout.
 */
const USES_PROCESS_GROUPS = process.platform !== 'win32';
const GROUP_KILL_GRACE_MS = 3_000;
const liveProcessGroups = new Set<number>();
const pendingKillTimers = new Map<number, ReturnType<typeof setTimeout>>();
let exitHookInstalled = false;

/** Returns false when the process group is already gone (ESRCH). */
function signalProcessGroup(pgid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    // ESRCH: the group is already gone (or cannot be signaled).
    return false;
  }
}

function clearPendingKillTimer(pgid: number): void {
  const timer = pendingKillTimers.get(pgid);
  if (timer) {
    clearTimeout(timer);
    pendingKillTimers.delete(pgid);
  }
}

/** Stops a CLI and everything it started, then makes sure with SIGKILL after a grace period. */
function stopProcessGroup(pgid: number, signal: NodeJS.Signals): void {
  const signaled = signalProcessGroup(pgid, signal);
  if (signal === 'SIGKILL' || !signaled) {
    clearPendingKillTimer(pgid);
    liveProcessGroups.delete(pgid);
    return;
  }
  if (pendingKillTimers.has(pgid)) return;
  // Linux and macOS never reuse a pid while a group still has it as its id, so this cannot reach
  // an unrelated process while the group is alive.
  const timer = setTimeout(() => {
    pendingKillTimers.delete(pgid);
    stopProcessGroup(pgid, 'SIGKILL');
  }, GROUP_KILL_GRACE_MS);
  timer.unref();
  pendingKillTimers.set(pgid, timer);
}

/** Spawns a CLI in its own process group (POSIX) so it can be stopped with everything it started. */
export function spawnCliProcess(
  bin: string,
  args: readonly string[],
  options: Omit<SpawnOptions, 'detached'>
): ChildProcess {
  const child = spawn(bin, args, { ...options, detached: USES_PROCESS_GROUPS });
  const pgid = USES_PROCESS_GROUPS ? child.pid : undefined;
  if (pgid) {
    liveProcessGroups.add(pgid);
    if (!exitHookInstalled) {
      exitHookInstalled = true;
      // A detached group no longer gets the terminal's Ctrl-C, so it goes when the server does.
      process.once('exit', killAllCliProcesses);
    }
    child.once('exit', () => stopProcessGroup(pgid, 'SIGTERM'));
  }
  return child;
}

/** Signals a CLI started by `spawnCliProcess` and, on POSIX, everything it started. */
export function killCliProcess(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (USES_PROCESS_GROUPS && child.pid && liveProcessGroups.has(child.pid)) {
    stopProcessGroup(child.pid, signal);
    return;
  }
  try {
    child.kill(signal);
  } catch {
    // already gone
  }
}

/** Stops every CLI still running. Called on shutdown; safe to call from a process 'exit' handler. */
export function killAllCliProcesses(): void {
  for (const pgid of [...liveProcessGroups]) stopProcessGroup(pgid, 'SIGKILL');
}

/** The run was stopped by the user, not by a failure. */
export class CoachRunStoppedError extends Error {
  constructor() {
    super('Stopped before the coach finished.');
    this.name = 'CoachRunStoppedError';
  }
}

/** Something a CLI reported while it was still working. */
export type CliProgressEvent =
  | { type: 'step'; tool: string; detail?: string }
  /** `start` begins a new message; otherwise the text continues the last one. */
  | { type: 'text'; text: string; start?: boolean };

/** How a caller follows a run and stops it. */
export interface CliRunControls {
  signal?: AbortSignal;
  onProgress?: (event: CliProgressEvent) => void;
}

/** Turns each JSON line a CLI prints into progress events. Lines it can't read are skipped. */
export function progressLineReader(
  read: (event: Record<string, unknown>) => CliProgressEvent[],
  onProgress: CliRunControls['onProgress']
): ((line: string) => void) | undefined {
  if (!onProgress) return undefined;
  return (line) => {
    if (!line.startsWith('{')) return;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    read(event).forEach(onProgress);
  };
}

export function runCliCommand(options: {
  bin: string;
  args: string[];
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
  label?: string;
  cwd?: string;
  stdinText?: string;
  /** Receives everything printed when the command ends, or so far when it times out. */
  onOutput?: (stdout: string) => void;
  /** Receives each line of stdout as it is printed. */
  onLine?: (line: string) => void;
  /** Stops the command and everything it started; the promise rejects with `CoachRunStoppedError`. */
  signal?: AbortSignal;
}): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const { bin, args, timeoutMs, env, cwd, stdinText, onOutput, onLine, signal } = options;
  const timeoutLabel = options.label || 'Command';
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CoachRunStoppedError());
      return;
    }
    const hasStdin = stdinText !== undefined;
    const child = spawnCliProcess(bin, args, {
      cwd,
      stdio: [hasStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      env,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const stopWith = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      killCliProcess(child, 'SIGTERM');
      onOutput?.(stdout);
      reject(err);
    };
    const timer = setTimeout(
      () => stopWith(new Error(`${timeoutLabel} timed out after ${Math.round(timeoutMs / 1000)}s`)),
      timeoutMs
    );
    const onAbort = () => stopWith(new CoachRunStoppedError());
    signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    // Decodes across chunks, so a character split between two of them stays whole.
    child.stdout?.setEncoding('utf8');
    let partialLine = '';
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
      if (!onLine || settled) return;
      const lines = (partialLine + chunk).split('\n');
      partialLine = lines.pop() ?? '';
      for (const line of lines) onLine(line.trim());
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      onOutput?.(stdout);
      resolve({ stdout, stderr, code });
    });

    if (hasStdin && child.stdin) {
      child.stdin.on('error', () => {
        // Ignore EPIPE if child exits before consuming stdin
      });
      child.stdin.end(stdinText, 'utf8');
    }
  });
}

export interface CliRunStats {
  durationSeconds?: number;
  toolCalls?: number;
  /** All input tokens, including the ones read from the provider's cache. */
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
}

/** One tool call made by the coach. */
export interface CliRunStep {
  tool: string;
  /** The start of the command, or the file or search it was about. */
  detail?: string;
  /** Set when the call failed. */
  error?: string;
}

/** What a CLI reported about a run, filled in even when the run fails. */
export interface CliRunDetails {
  stats?: CliRunStats;
  steps?: CliRunStep[];
  /** The CLI's own id for the run, for finding its transcript. */
  externalId?: string;
}

const MAX_RUN_STEPS = 100;

/** Shortens a tool call for the run record: first line only, so file contents stay out of it. */
export function toRunStep(tool: string, detail?: unknown, error?: unknown): CliRunStep {
  const shorten = (value: unknown, max: number) =>
    typeof value === 'string' ? value.trim().slice(0, max) : '';
  const firstLine = shorten(typeof detail === 'string' ? detail.trim().split('\n')[0] : '', 200);
  const errorText = shorten(error, 300);
  return {
    tool,
    ...(firstLine ? { detail: firstLine } : {}),
    ...(errorText ? { error: errorText } : {}),
  };
}

export function addRunStep(steps: CliRunStep[], step: CliRunStep): void {
  if (steps.length < MAX_RUN_STEPS) steps.push(step);
}

/** Returns the value if it is a usable token count. */
export function readTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Summarizes a coach run for the server log, leaving out whatever the CLI didn't report. */
export function formatCliRunStats(stats: CliRunStats): string {
  const parts = [`${stats.durationSeconds?.toFixed(1) ?? '?'}s`];
  if (stats.toolCalls !== undefined) {
    parts.push(`${stats.toolCalls} tool ${stats.toolCalls === 1 ? 'call' : 'calls'}`);
  }
  if (stats.inputTokens !== undefined) {
    const cached =
      stats.cachedInputTokens !== undefined && stats.inputTokens > 0
        ? ` (${Math.round((stats.cachedInputTokens / stats.inputTokens) * 100)}% cached)`
        : '';
    parts.push(`${stats.inputTokens} tokens in${cached}`);
  }
  if (stats.outputTokens !== undefined) parts.push(`${stats.outputTokens} tokens out`);
  return parts.join(', ');
}

/**
 * Secret shapes a CLI might echo into its errors or status text: API keys (OpenAI and Anthropic
 * `sk-…`, Google `AIza…`, GitHub, Slack), bearer tokens, JWTs and `key=value` credentials.
 * CLI output reaches coach run records, the server log and the client, so it passes through this.
 */
const SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [redacted]'],
  [/\bsk-[A-Za-z0-9_-]{12,}/g, 'sk-[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[redacted Google key]'],
  [/\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}/g, '[redacted GitHub token]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[redacted Slack token]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted token]'],
  [
    /\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|secret)["']?\s*[:=]\s*["']?)[^\s"',}]{6,}/gi,
    '$1[redacted]',
  ],
];

export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

export function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

export function formatLevelLabel(level?: string | null): string {
  const trimmed = (level ?? '').trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed === 'xhigh') return 'XHigh';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}
