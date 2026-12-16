import { spawn } from 'node:child_process';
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

export function runCliCommand(options: {
  bin: string;
  args: string[];
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
  label?: string;
  cwd?: string;
  stdinText?: string;
}): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const { bin, args, timeoutMs, env, cwd, stdinText } = options;
  const timeoutLabel = options.label || 'Command';
  return new Promise((resolve, reject) => {
    const hasStdin = stdinText !== undefined;
    const child = spawn(bin, args, {
      cwd,
      stdio: [hasStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      env,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let killEscalationTimer: ReturnType<typeof setTimeout> | null = null;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      killEscalationTimer = setTimeout(() => {
        child.kill('SIGKILL');
      }, 3_000);
      killEscalationTimer.unref?.();
      reject(new Error(`${timeoutLabel} timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      if (killEscalationTimer) clearTimeout(killEscalationTimer);
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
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

export function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

export function formatLevelLabel(level?: string | null): string {
  const trimmed = (level ?? '').trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed === 'xhigh') return 'XHigh';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}
