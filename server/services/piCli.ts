import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EFFORT_LEVELS } from '../../shared/aiModels.js';
import type { AiModelInfo } from '../../shared/types.js';
import {
  addRunStep,
  buildSafeChildEnv,
  type CliRunDetails,
  type CliRunStats,
  type CliRunStep,
  formatCliRunStats,
  formatLevelLabel,
  readTokenCount,
  redactSecrets,
  resolveCliBinaryPath,
  runCliCommand,
  stripAnsi,
  toRunStep,
} from './cliRuntime.js';

/** Levels offered for `pi --thinking`. pi clamps them to what each model supports. */
export const PI_THINKING_LEVELS = EFFORT_LEVELS.pi_cli;

/**
 * Built-in tools the coach needs: it reads and edits workspace files and runs `node tools/*.mjs`.
 * An explicit allowlist also keeps extension-registered tools (e.g. interactive prompts) out of
 * headless coaching turns.
 */
const PI_COACH_TOOLS = ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'] as const;

export function resolvePiCliPath(configuredPath?: string | null): string | null {
  return resolveCliBinaryPath({
    binaryName: 'pi',
    envVarName: 'PI_CLI_PATH',
    configuredPath,
  });
}

export function isPiCliInstalled(configuredPath?: string | null): boolean {
  return resolvePiCliPath(configuredPath) !== null;
}

const PI_EXTRA_ENV_KEYS = [
  'PI_CODING_AGENT_DIR',
  'PI_PACKAGE_DIR',
  'PI_OFFLINE',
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
// The Decisions API key is SlopMiles' own, not a pi provider.
const PI_PROVIDER_ENV_PATTERN = /^(?!GEMINI_DECISIONS_)(?:[A-Z0-9_]+_API_KEY|AZURE_OPENAI_[A-Z_]+|AWS_[A-Z_]+)$/;

export function buildSafePiEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return buildSafeChildEnv({
    extraKeys: PI_EXTRA_ENV_KEYS,
    extraPattern: PI_PROVIDER_ENV_PATTERN,
    source,
  });
}

function getPiAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR?.trim() || path.join(os.homedir(), '.pi', 'agent');
}

function readPiSetting(key: string): string {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(getPiAgentDir(), 'settings.json'), 'utf8')
    ) as Record<string, unknown>;
    const value = parsed[key];
    return typeof value === 'string' ? value.trim() : '';
  } catch {
    return '';
  }
}

/** pi's own default model (`provider/model`) from its settings.json, if one is configured. */
export function readPiDefaultModel(): string | null {
  const model = readPiSetting('defaultModel');
  const provider = readPiSetting('defaultProvider');
  if (!model) return null;
  return provider ? `${provider}/${model}` : model;
}

function runCommand(
  bin: string,
  args: string[],
  timeoutMs: number,
  options?: {
    cwd?: string;
    stdinText?: string;
    onOutput?: (stdout: string) => void;
    signal?: AbortSignal;
  }
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return runCliCommand({
    bin,
    args,
    timeoutMs,
    env: buildSafePiEnv(),
    label: 'pi',
    cwd: options?.cwd,
    stdinText: options?.stdinText,
    onOutput: options?.onOutput,
    signal: options?.signal,
  });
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

let cachedPiModels: AiModelInfo[] = [];

/** Models pi last listed (only those it has credentials for), without spawning it. */
export function getKnownPiModels(): AiModelInfo[] {
  return cachedPiModels;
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
    const defaultReasoningEffort = readPiSetting('defaultThinkingLevel');
    const models = parsePiModelList(stdout, readPiDefaultModel()).map((model) =>
      defaultReasoningEffort ? { ...model, defaultReasoningEffort } : model
    );
    if (models.length > 0) {
      cachedPiModels = models;
      return { models, live: true };
    }
    const detail = stripAnsi(`${stdout}\n${stderr}`)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)[0];
    // A clean exit with no models means no provider is signed in; anything else is a failed lookup.
    if (code === 0) cachedPiModels = [];
    return {
      models: cachedPiModels,
      live: false,
      error:
        code === 0
          ? 'No pi models available. Sign in with "pi auth login <provider>" or set a provider API key.'
          : (detail && redactSecrets(detail)) || `pi --list-models exited (${code})`,
    };
  } catch (err) {
    return {
      models: cachedPiModels,
      live: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function getPiModelDisplayLabel(modelId: string, thinkingLevel?: string): string {
  const baseLabel = modelId.trim() || readPiDefaultModel() || 'pi (default model)';
  const thinkingLabel = formatLevelLabel(thinkingLevel);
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

/** Adds one assistant message to the run's totals. pi reports cached input apart from `input`. */
function addPiMessageStats(stats: CliRunStats, message: Record<string, unknown>): void {
  if (Array.isArray(message.content)) {
    const toolCalls = message.content.filter(
      (part) => part && typeof part === 'object' && (part as { type?: unknown }).type === 'toolCall'
    ).length;
    stats.toolCalls = (stats.toolCalls ?? 0) + toolCalls;
  }
  if (!message.usage || typeof message.usage !== 'object') return;
  const usage = message.usage as Record<string, unknown>;
  const cacheRead = readTokenCount(usage.cacheRead) ?? 0;
  const input = (readTokenCount(usage.input) ?? 0) + cacheRead + (readTokenCount(usage.cacheWrite) ?? 0);
  stats.inputTokens = (stats.inputTokens ?? 0) + input;
  stats.cachedInputTokens = (stats.cachedInputTokens ?? 0) + cacheRead;
  stats.outputTokens = (stats.outputTokens ?? 0) + (readTokenCount(usage.output) ?? 0);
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
  stats: CliRunStats;
  steps: CliRunStep[];
} {
  let sessionId: string | undefined;
  let lastAssistantText = '';
  let final: PiAssistantSummary | undefined;
  let parsedEventCount = 0;
  const stats: CliRunStats = { toolCalls: 0 };
  const steps: CliRunStep[] = [];
  const stepsByCallId = new Map<string, CliRunStep>();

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
    if (message.role === 'toolResult' && message.isError === true) {
      const step = stepsByCallId.get(String(message.toolCallId));
      if (step) step.error = toRunStep('', '', summarizeAssistantMessage(message).text || 'failed').error;
      continue;
    }
    if (message.role !== 'assistant') continue;

    final = summarizeAssistantMessage(message);
    addPiMessageStats(stats, message);
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (part?.type !== 'toolCall') continue;
      const step = toRunStep(String(part.name ?? 'tool'), part.arguments?.command ?? part.arguments?.path);
      addRunStep(steps, step);
      if (part.id) stepsByCallId.set(String(part.id), step);
    }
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
    stats,
    steps,
  };
}

export function buildPiWorkspaceArgs(options: {
  model?: string;
  thinkingLevel?: string;
  imagePaths?: string[];
}): string[] {
  const args = [
    '--print',
    '--mode',
    'json',
    '--no-session',
    // Coaching turns are driven by SlopMiles' own instructions and prompt. Keep the user's
    // personal coding setup (AGENTS.md/CLAUDE.md, skills, prompt templates, MCP servers) out of them.
    '--no-context-files',
    '--no-skills',
    '--no-prompt-templates',
    '--no-mcp',
    '--no-approve',
    // Photos are attached to the message, so a prompt about them needs no tools.
    ...(options.imagePaths?.length ? ['--no-tools'] : ['--tools', PI_COACH_TOOLS.join(',')]),
  ];

  const trimmedModel = options.model?.trim();
  if (trimmedModel) {
    args.push('--model', trimmedModel);
  }

  const trimmedThinking = options.thinkingLevel?.trim().toLowerCase();
  if (trimmedThinking) {
    args.push('--thinking', trimmedThinking);
  }

  for (const imagePath of options.imagePaths ?? []) args.push(`@${imagePath}`);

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
  details?: CliRunDetails;
  signal?: AbortSignal;
  /** Photos to attach to the prompt. */
  imagePaths?: string[];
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
    signal: options.signal,
    onOutput: (stdout) => {
      if (!options.details) return;
      const { stats, steps, sessionId } = parsePiJsonOutput(stdout);
      Object.assign(options.details, { stats, steps, externalId: sessionId });
    },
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
    `[pi] ${label} completed in ${formatCliRunStats({ ...parsed.stats, durationSeconds })} (model=${parsed.provider ?? '?'}/${parsed.model ?? '?'})`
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
