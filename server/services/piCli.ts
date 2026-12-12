import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiModelInfo } from '../../shared/types.js';

/** Thinking levels accepted by `pi --thinking`. pi clamps them to what each model supports. */
export const PI_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

/**
 * Built-in tools the coach needs: it reads and edits workspace files and runs `node tools/*.mjs`.
 * An explicit allowlist also keeps extension-registered tools (e.g. interactive prompts) out of
 * headless coaching turns.
 */
const PI_COACH_TOOLS = ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'] as const;

function isExistingFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolvePiCliPath(configuredPath?: string | null): string | null {
  const candidates: string[] = [];
  const pushCandidate = (candidate?: string | null) => {
    const trimmed = candidate?.trim();
    if (trimmed && !candidates.includes(trimmed)) {
      candidates.push(trimmed);
    }
  };

  pushCandidate(process.env.PI_CLI_PATH);
  pushCandidate(configuredPath);

  // Respect PATH order first so we pick the exact same `pi` binary the user runs in their shell
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmedDir = dir.trim();
    if (!trimmedDir) continue;
    pushCandidate(path.join(trimmedDir, 'pi'));
  }

  // Fallback well-known locations for environments with minimal PATH (e.g. systemd, launchd, Docker)
  pushCandidate(path.join(os.homedir(), '.local', 'bin', 'pi'));
  pushCandidate('/opt/homebrew/bin/pi');
  pushCandidate('/usr/local/bin/pi');
  pushCandidate(path.join(os.homedir(), '.npm-global', 'bin', 'pi'));
  pushCandidate('/root/.local/bin/pi');
  pushCandidate('/usr/bin/pi');

  for (const candidate of candidates) {
    if (isExistingFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function isPiCliInstalled(configuredPath?: string | null): boolean {
  return resolvePiCliPath(configuredPath) !== null;
}

const SAFE_PI_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TZ',
  'TMPDIR',
  'TERM',
  'PI_CODING_AGENT_DIR',
  'PI_PACKAGE_DIR',
  'PI_OFFLINE',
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
  // Provider credentials pi reads from the environment beyond the *_API_KEY pattern below
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_OAUTH_TOKEN',
  'OPENAI_BASE_URL',
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_GATEWAY_ID',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
] as const;

// pi supports dozens of providers, each keyed by its own *_API_KEY variable (OPENROUTER_API_KEY,
// ANTHROPIC_API_KEY, ...), plus Azure OpenAI and Amazon Bedrock settings.
const PI_PROVIDER_ENV_PATTERN = /^(?:[A-Z0-9_]+_API_KEY|AZURE_OPENAI_[A-Z_]+|AWS_[A-Z_]+)$/;

export function buildSafePiEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NO_COLOR: '1' };
  for (const key of SAFE_PI_ENV_KEYS) {
    const val = source[key];
    if (val !== undefined) {
      env[key] = val;
    }
  }
  for (const [key, val] of Object.entries(source)) {
    if (val !== undefined && PI_PROVIDER_ENV_PATTERN.test(key)) {
      env[key] = val;
    }
  }
  return env;
}

function getPiAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR?.trim() || path.join(os.homedir(), '.pi', 'agent');
}

/** pi's own default model (`provider/model`) from its settings.json, if one is configured. */
export function readPiDefaultModel(): string | null {
  try {
    const settingsPath = path.join(getPiAgentDir(), 'settings.json');
    if (!fs.existsSync(settingsPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
    const model = typeof parsed.defaultModel === 'string' ? parsed.defaultModel.trim() : '';
    const provider = typeof parsed.defaultProvider === 'string' ? parsed.defaultProvider.trim() : '';
    if (!model) return null;
    return provider ? `${provider}/${model}` : model;
  } catch {
    return null;
  }
}

function runCommand(
  bin: string,
  args: string[],
  timeoutMs: number,
  options?: { cwd?: string; stdinText?: string }
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const hasStdin = options?.stdinText !== undefined;
    const child = spawn(bin, args, {
      cwd: options?.cwd,
      stdio: [hasStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      env: buildSafePiEnv(),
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
      reject(new Error(`pi timed out after ${Math.round(timeoutMs / 1000)}s`));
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
      child.stdin.end(options.stdinText, 'utf8');
    }
  });
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

/**
 * Parses the table printed by `pi --list-models`:
 *
 *   provider    model                    context  max-out  thinking  images
 *   openrouter  anthropic/claude-opus-5  1M       128K     yes       yes
 *
 * pi only lists models for providers it has credentials for, so an empty result means "not signed in".
 */
export function parsePiModelList(stdout: string, defaultModel: string | null = null): AiModelInfo[] {
  const rows: Array<{ provider: string; model: string; thinking: boolean }> = [];
  for (const rawLine of stripAnsi(stdout).split(/\r?\n/)) {
    const cols = rawLine.trim().split(/\s+/);
    if (cols.length < 2) continue;
    const [provider, model] = cols;
    if (provider === 'provider' && model === 'model') continue;
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(provider)) continue;
    // Data rows carry token sizes in the context and max-out columns ("1M", "131.1K"); requiring
    // them skips warnings and prose such as "No models available. Use /login ...".
    const isTokenSize = (value?: string) => /^\d+(?:\.\d+)?[KMB]?$/i.test(value ?? '');
    if (!isTokenSize(cols[2]) || !isTokenSize(cols[3])) continue;
    rows.push({ provider, model, thinking: cols[4]?.toLowerCase() !== 'no' });
  }

  const multipleProviders = new Set(rows.map((r) => r.provider)).size > 1;
  const models: AiModelInfo[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = `${row.provider}/${row.model}`;
    if (seen.has(id)) continue;
    seen.add(id);
    models.push({
      id,
      label: multipleProviders ? id : row.model,
      reasoningEfforts: row.thinking ? [...PI_THINKING_LEVELS] : ['off'],
      ...(defaultModel === id ? { isDefault: true } : {}),
    });
  }
  return models;
}

export async function listPiModels(configuredPath?: string | null): Promise<{
  models: AiModelInfo[];
  live: boolean;
  error?: string;
}> {
  const piBin = resolvePiCliPath(configuredPath);
  if (!piBin) {
    return { models: [], live: false, error: 'pi binary not found' };
  }

  try {
    const { stdout, stderr, code } = await runCommand(
      piBin,
      ['--list-models', '--offline'],
      20_000
    );
    const models = parsePiModelList(stdout, readPiDefaultModel());
    if (models.length > 0) {
      return { models, live: true };
    }
    const detail = stripAnsi(`${stdout}\n${stderr}`)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)[0];
    return {
      models: [],
      live: false,
      error:
        code === 0
          ? 'No pi models available. Sign in with "pi auth login <provider>" or set a provider API key.'
          : detail || `pi --list-models exited (${code})`,
    };
  } catch (err) {
    return {
      models: [],
      live: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function formatThinkingLabel(level?: string | null): string {
  const trimmed = (level ?? '').trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed === 'xhigh') return 'XHigh';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function getPiModelDisplayLabel(modelId: string, thinkingLevel?: string): string {
  const baseLabel = modelId.trim() || readPiDefaultModel() || 'pi (default model)';
  const thinkingLabel = formatThinkingLabel(thinkingLevel);
  return thinkingLabel ? `${baseLabel} (${thinkingLabel})` : baseLabel;
}

interface PiAssistantSummary {
  text: string;
  stopReason?: string;
  errorMessage?: string;
  provider?: string;
  model?: string;
  thinkingLevel?: string;
}

function summarizeAssistantMessage(message: Record<string, unknown>): PiAssistantSummary {
  const parts: string[] = [];
  if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (part && typeof part === 'object') {
        const obj = part as Record<string, unknown>;
        if (obj.type === 'text' && typeof obj.text === 'string') {
          parts.push(obj.text);
        }
      }
    }
  } else if (typeof message.content === 'string') {
    parts.push(message.content);
  }
  const str = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  return {
    text: parts.join('\n').trim(),
    stopReason: str(message.stopReason),
    errorMessage: str(message.errorMessage),
    provider: str(message.provider),
    model: str(message.model),
    thinkingLevel: str(message.thinkingLevel),
  };
}

/**
 * Parses `pi -p --mode json` output: one JSON event per line. The coach's answer is the text of the
 * last assistant message. pi exits 0 even when the model call fails, so the caller must check
 * `finalStopReason` for "error" / "aborted".
 */
export function parsePiJsonOutput(stdout: string): {
  sessionId?: string;
  lastAssistantText: string;
  finalStopReason?: string;
  finalErrorMessage?: string;
  provider?: string;
  model?: string;
  thinkingLevel?: string;
  parsedEventCount: number;
} {
  let sessionId: string | undefined;
  let lastAssistantText = '';
  let final: PiAssistantSummary | undefined;
  let parsedEventCount = 0;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('{')) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    parsedEventCount++;

    if (event.type === 'session' && typeof event.id === 'string') {
      sessionId = event.id;
      continue;
    }

    if (event.type !== 'message_end' || !event.message || typeof event.message !== 'object') {
      continue;
    }
    const message = event.message as Record<string, unknown>;
    if (message.role !== 'assistant') continue;

    final = summarizeAssistantMessage(message);
    if (final.text) {
      lastAssistantText = final.text;
    }
  }

  return {
    sessionId,
    lastAssistantText,
    finalStopReason: final?.stopReason,
    finalErrorMessage: final?.errorMessage,
    provider: final?.provider,
    model: final?.model,
    thinkingLevel: final?.thinkingLevel,
    parsedEventCount,
  };
}

export function buildPiWorkspaceArgs(options: { model?: string; thinkingLevel?: string }): string[] {
  const args = [
    '--print',
    '--mode',
    'json',
    '--no-session',
    // Coaching turns are driven by the workspace's INSTRUCTIONS.md and the prompt. Keep the user's
    // personal coding setup (AGENTS.md/CLAUDE.md, skills, prompt templates, MCP servers) out of them.
    '--no-context-files',
    '--no-skills',
    '--no-prompt-templates',
    '--no-mcp',
    '--no-approve',
    '--tools',
    PI_COACH_TOOLS.join(','),
  ];

  const trimmedModel = options.model?.trim();
  if (trimmedModel) {
    args.push('--model', trimmedModel);
  }

  const trimmedThinking = options.thinkingLevel?.trim().toLowerCase();
  if (trimmedThinking) {
    args.push('--thinking', trimmedThinking);
  }

  return args;
}

export async function runPiWorkspacePrompt(options: {
  cwd: string;
  prompt: string;
  model?: string;
  thinkingLevel?: string;
  piCliPath?: string | null;
  timeoutMs?: number;
  logLabel?: string;
}): Promise<{ response: string; modelUsed?: string; sessionId?: string; durationSeconds: number }> {
  const piBin = resolvePiCliPath(options.piCliPath) ?? 'pi';
  const args = buildPiWorkspaceArgs(options);

  const label = options.logLabel || 'coach workspace turn';
  const modelTag = options.model?.trim() || 'default';
  const thinkingTag = options.thinkingLevel?.trim() ? ` thinking=${options.thinkingLevel.trim()}` : '';
  console.log(
    `[pi] Running ${label} with model=${modelTag}${thinkingTag} in ${path.basename(options.cwd)}...`
  );

  const startedAt = Date.now();
  // The prompt goes over stdin to avoid OS argv length limits and prompts that start with "-".
  const { stdout, stderr, code } = await runCommand(piBin, args, options.timeoutMs ?? 330_000, {
    cwd: options.cwd,
    stdinText: options.prompt,
  });
  const durationSeconds = (Date.now() - startedAt) / 1000;
  const parsed = parsePiJsonOutput(stdout);

  if (parsed.finalStopReason === 'error' || parsed.finalStopReason === 'aborted') {
    throw new Error(
      `pi turn failed (${parsed.finalStopReason}): ${parsed.finalErrorMessage || 'Unknown error'}`
    );
  }

  if (code !== 0) {
    const detail =
      stripAnsi(stderr).trim().split(/\r?\n/).filter(Boolean).join(' ') ||
      stdout.trim().slice(0, 300) ||
      'Unknown error';
    throw new Error(`pi exited (${code}): ${detail}`);
  }

  const response =
    parsed.lastAssistantText || (parsed.parsedEventCount === 0 ? stdout.trim() : '');

  console.log(
    `[pi] ${label} completed in ${durationSeconds.toFixed(1)}s (model=${parsed.provider ?? '?'}/${parsed.model ?? '?'})`
  );

  // Report the model pi actually ran: with no model configured it falls back to its own default.
  const modelUsed =
    parsed.provider && parsed.model
      ? getPiModelDisplayLabel(`${parsed.provider}/${parsed.model}`, parsed.thinkingLevel)
      : undefined;

  return {
    response,
    modelUsed,
    sessionId: parsed.sessionId,
    durationSeconds,
  };
}
