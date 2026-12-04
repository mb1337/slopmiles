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

function runCommandNoStdin(
  bin: string,
  args: string[],
  timeoutMs: number
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NO_COLOR: '1' },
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

export async function runAgyStructuredPrompt<T>(options: {
  prompt: string;
  jsonSchema: Record<string, unknown>;
  model: string;
  agyCliPath?: string | null;
  timeoutMs?: number;
  schemaFilename?: string;
  logLabel?: string;
}): Promise<{ data: T; conversationId?: string; durationSeconds?: number }> {
  const agyBin = resolveAgyCliPath(options.agyCliPath) ?? 'agy';
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  const schemaPath = path.join(dataDir, options.schemaFilename || 'weekly-review.schema.json');
  fs.writeFileSync(schemaPath, JSON.stringify(options.jsonSchema, null, 2), 'utf8');

  const args = [
    '--output-format',
    'json',
    '--disable-slash-commands',
    '--print-timeout',
    '240s',
    '--model',
    options.model,
    '--json-schema',
    schemaPath,
    '-p',
    options.prompt,
  ];

  const label = options.logLabel || 'weekly coaching review';
  console.log(`[agy] Running ${label} with model=${options.model}...`);
  const { stdout, stderr, code } = await runCommandNoStdin(
    agyBin,
    args,
    options.timeoutMs ?? 270_000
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

  let data: unknown = envelope.structured_output;
  if (!data && envelope.response) {
    const respTrim = envelope.response.trim();
    const s = respTrim.indexOf('{');
    const e = respTrim.lastIndexOf('}');
    if (s !== -1 && e !== -1) {
      data = JSON.parse(respTrim.slice(s, e + 1));
    }
  }

  if (!data || typeof data !== 'object') {
    throw new Error('Antigravity CLI returned no structured output matching the coaching schema.');
  }

  console.log(
    `[agy] ${label} completed in ${envelope.duration_seconds?.toFixed(1) ?? '?'}s (conv=${envelope.conversation_id ?? 'n/a'})`
  );

  return {
    data: data as T,
    conversationId: envelope.conversation_id,
    durationSeconds: envelope.duration_seconds,
  };
}
