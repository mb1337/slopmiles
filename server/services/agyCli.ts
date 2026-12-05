import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgyModelInfo } from '../../shared/types.js';

const FALLBACK_MODELS: AgyModelInfo[] = [
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
  { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
  { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
];

export function resolveAgyCliPath(configuredPath?: string | null): string | null {
  const candidates = [
    process.env.AGY_CLI_PATH?.trim(),
    configuredPath?.trim(),
    '/usr/local/bin/agy',
    path.join(os.homedir(), '.local', 'bin', 'agy'),
    '/root/.local/bin/agy',
    '/opt/homebrew/bin/agy',
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function isAgyCliInstalled(configuredPath?: string | null): boolean {
  return resolveAgyCliPath(configuredPath) !== null;
}

const SAFE_CHILD_ENV_KEYS = [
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

function buildSafeChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NO_COLOR: '1' };
  for (const key of SAFE_CHILD_ENV_KEYS) {
    const val = process.env[key];
    if (val !== undefined) {
      env[key] = val;
    }
  }
  return env;
}

function runCommandNoStdin(
  bin: string,
  args: string[],
  timeoutMs: number,
  cwd?: string
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildSafeChildEnv(),
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      reject(new Error(`Command timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });
  });
}

export async function listAgyModels(configuredPath?: string | null): Promise<{
  models: AgyModelInfo[];
  live: boolean;
  error?: string;
}> {
  const agyBin = resolveAgyCliPath(configuredPath) ?? 'agy';
  try {
    const { stdout } = await runCommandNoStdin(agyBin, ['models'], 20_000);

    const cleaned = stdout
      .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
      .split(/\r?\n/)
      .map((line) => line.replace(/^.*\r/, '').trim())
      .filter(Boolean);

    const parsed: AgyModelInfo[] = [];
    for (const line of cleaned) {
      if (line.startsWith('Error:') || line.includes('Fetching available models')) continue;
      // agy models outputs tab-separated when piped, or 2+ spaces in a TTY
      const match = line.match(/^([a-z0-9._-]+)(?:\t+|\s{2,})(.+)$/i);
      if (match) {
        parsed.push({ id: match[1].trim(), label: match[2].trim() });
      }
    }

    if (parsed.length > 0) {
      return { models: parsed, live: true };
    }
    return {
      models: FALLBACK_MODELS,
      live: false,
      error: cleaned.join(' ') || 'No models returned by agy',
    };
  } catch (err) {
    return {
      models: FALLBACK_MODELS,
      live: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function getModelDisplayLabel(modelId: string): string {
  const found = FALLBACK_MODELS.find((m) => m.id === modelId);
  if (found) return found.label;
  return modelId;
}

interface AgyPrintJsonEnvelope {
  conversation_id?: string;
  status?: string;
  response?: string;
  structured_output?: unknown;
  duration_seconds?: number;
  error?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    thinking_tokens?: number;
    total_tokens?: number;
  };
}

export async function runAgyWorkspacePrompt(options: {
  cwd: string;
  prompt: string;
  model: string;
  agyCliPath?: string | null;
  timeoutMs?: number;
  logLabel?: string;
}): Promise<{ response: string; conversationId?: string; durationSeconds?: number }> {
  const agyBin = resolveAgyCliPath(options.agyCliPath) ?? 'agy';
  const useSandbox = !['false', '0'].includes((process.env.AGY_SANDBOX || '').trim().toLowerCase());
  const skipPermissions = ['true', '1'].includes(
    (process.env.AGY_DANGEROUSLY_SKIP_PERMISSIONS || '').trim().toLowerCase()
  );

  const args = ['--output-format', 'json', '--disable-slash-commands'];
  if (useSandbox) {
    args.push('--sandbox');
  }
  if (skipPermissions) {
    args.push('--dangerously-skip-permissions');
  } else {
    args.push('--mode', 'auto');
  }
  args.push('--print-timeout', '300s', '--model', options.model, '-p', options.prompt);

  const label = options.logLabel || 'coach workspace turn';
  console.log(`[agy] Running ${label} with model=${options.model} in ${path.basename(options.cwd)}...`);
  const { stdout, stderr, code } = await runCommandNoStdin(
    agyBin,
    args,
    options.timeoutMs ?? 330_000,
    options.cwd
  );

  const trimmed = stdout.trim();
  const jsonStart = trimmed.indexOf('{');
  const jsonEnd = trimmed.lastIndexOf('}');
  if (jsonStart === -1 || jsonEnd === -1) {
    throw new Error(
      `Antigravity CLI exited (${code}) without JSON. stderr: ${stderr.trim() || '(empty)'} stdout: ${trimmed.slice(0, 300)}`
    );
  }

  const envelope = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as AgyPrintJsonEnvelope;

  if (envelope.status && envelope.status !== 'SUCCESS') {
    throw new Error(
      `Antigravity CLI returned status ${envelope.status}: ${envelope.error || envelope.response || 'Unknown error'}`
    );
  }

  console.log(
    `[agy] ${label} completed in ${envelope.duration_seconds?.toFixed(1) ?? '?'}s (conv=${envelope.conversation_id ?? 'n/a'})`
  );

  return {
    response: (envelope.response ?? '').trim(),
    conversationId: envelope.conversation_id,
    durationSeconds: envelope.duration_seconds,
  };
}
