import path from 'node:path';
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
  resolveCliBinaryPath,
  runCliCommand,
  stripAnsi,
  toRunStep,
} from './cliRuntime.js';

/** Effort levels `claude --effort` accepts. Claude Code clamps them to what each model supports. */
export const CLAUDE_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/**
 * Claude Code has no command that lists models, so the picker offers the current ones. Which a
 * sign-in can use depends on its plan; a model it can't use fails the run with Claude Code's own
 * message. Blank uses Claude Code's default.
 */
export const CLAUDE_MODELS: AiModelInfo[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', reasoningEfforts: [...CLAUDE_EFFORT_LEVELS] },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', reasoningEfforts: [...CLAUDE_EFFORT_LEVELS] },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', reasoningEfforts: [...CLAUDE_EFFORT_LEVELS] },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', reasoningEfforts: [...CLAUDE_EFFORT_LEVELS] },
];

/** Models offered for Claude Code, without spawning it. */
export function getKnownClaudeModels(): AiModelInfo[] {
  return CLAUDE_MODELS;
}

/**
 * Tools the coach needs: it reads and edits workspace files and runs `node tools/*.mjs`. Bash is
 * allowed only for those tools; any other command is refused rather than asked about.
 */
const CLAUDE_COACH_TOOLS = ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash'] as const;
const CLAUDE_COACH_ALLOWED = ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash(node tools/*)'] as const;

export function resolveClaudeCliPath(configuredPath?: string | null): string | null {
  return resolveCliBinaryPath({
    binaryName: 'claude',
    envVarName: 'CLAUDE_CLI_PATH',
    configuredPath,
  });
}

export function isClaudeCliInstalled(configuredPath?: string | null): boolean {
  return resolveClaudeCliPath(configuredPath) !== null;
}

/**
 * Claude Code finds its sign-in in its config folder, from `claude auth login` run by the server
 * owner, or in a `claude setup-token` token. SlopMiles never signs in to Claude itself.
 * ANTHROPIC_API_KEY is left out on purpose: pi reads it too, and Claude Code would bill a key in
 * the environment ahead of the plan it is signed in to. `claude auth login --console` signs in
 * for API billing instead.
 */
const CLAUDE_EXTRA_ENV_KEYS = ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN'] as const;

export function buildSafeClaudeEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...buildSafeChildEnv({ extraKeys: CLAUDE_EXTRA_ENV_KEYS, source }),
    // SlopMiles installs and updates its own copy; a run shouldn't replace the binary under it.
    DISABLE_AUTOUPDATER: '1',
  };
}

function runCommand(
  bin: string,
  args: string[],
  timeoutMs: number,
  options?: { cwd?: string; stdinText?: string; onOutput?: (stdout: string) => void }
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return runCliCommand({
    bin,
    args,
    timeoutMs,
    env: buildSafeClaudeEnv(),
    label: 'Claude Code',
    cwd: options?.cwd,
    stdinText: options?.stdinText,
    onOutput: options?.onOutput,
  });
}

const PLAN_LABELS: Record<string, string> = {
  pro: 'Claude Pro',
  max: 'Claude Max',
  ultra: 'Claude Ultra',
  team: 'Claude Team',
  enterprise: 'Claude Enterprise',
};

/** Reads `claude auth status --json`. Leaves out the account's email and organization. */
export function parseClaudeAuthStatus(stdout: string): { signedIn: boolean; summary: string } | null {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (parsed.loggedIn !== true) {
    return { signedIn: false, summary: 'Not signed in (run "claude auth login")' };
  }
  const plan = typeof parsed.subscriptionType === 'string' ? parsed.subscriptionType : '';
  const method = typeof parsed.authMethod === 'string' ? parsed.authMethod : '';
  const summary =
    method === 'claude.ai'
      ? `Signed in with ${PLAN_LABELS[plan] ?? 'a Claude plan'}`
      : method
        ? `Signed in (${method})`
        : 'Signed in';
  return { signedIn: true, summary };
}

export async function getClaudeLoginStatus(
  configuredPath?: string | null
): Promise<{ signedIn: boolean; summary?: string }> {
  const claudeBin = resolveClaudeCliPath(configuredPath);
  if (!claudeBin) return { signedIn: false, summary: 'Claude Code binary not found' };
  try {
    const { stdout, stderr } = await runCommand(claudeBin, ['auth', 'status', '--json'], 10_000);
    return (
      parseClaudeAuthStatus(stdout) ?? {
        signedIn: false,
        summary: stripAnsi(stderr).trim().split(/\r?\n/)[0] || 'Could not read Claude Code sign-in',
      }
    );
  } catch (err) {
    return { signedIn: false, summary: err instanceof Error ? err.message : String(err) };
  }
}

export async function listClaudeModels(configuredPath?: string | null): Promise<{
  models: AiModelInfo[];
  live: boolean;
  error?: string;
}> {
  const status = await getClaudeLoginStatus(configuredPath);
  return status.signedIn
    ? { models: CLAUDE_MODELS, live: true }
    : { models: CLAUDE_MODELS, live: false, error: status.summary };
}

export function getClaudeModelDisplayLabel(modelId: string, effort?: string): string {
  const trimmed = modelId.trim();
  const baseLabel = trimmed
    ? (CLAUDE_MODELS.find((m) => m.id === trimmed)?.label ?? trimmed)
    : 'Claude Code (default model)';
  const effortLabel = formatLevelLabel(effort);
  return effortLabel ? `${baseLabel} (${effortLabel})` : baseLabel;
}

export function buildClaudeWorkspaceArgs(options: {
  model?: string;
  effort?: string;
  sideTask?: boolean;
  outputSchema?: object;
}): string[] {
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--no-session-persistence',
    // Keep the user's own Claude Code setup (settings, hooks, MCP servers, plugins' commands and
    // skills) out of coaching runs. The coach's skills are listed by path in its instructions.
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    // Anything not allowed below is refused instead of waiting for an answer no one will give.
    '--permission-mode',
    'dontAsk',
  ];
  if (options.sideTask) {
    args.push('--tools', '');
  } else {
    args.push('--tools', CLAUDE_COACH_TOOLS.join(','));
    args.push('--allowed-tools', ...CLAUDE_COACH_ALLOWED);
  }
  if (options.outputSchema) {
    args.push('--json-schema', JSON.stringify(options.outputSchema));
  }
  const model = options.model?.trim();
  if (model) args.push('--model', model);
  const effort = options.effort?.trim().toLowerCase();
  if (effort) args.push('--effort', effort);
  return args;
}

/** Adds one assistant message's usage to the run's totals. */
function addUsage(stats: CliRunStats, usage: Record<string, unknown>): void {
  const cacheRead = readTokenCount(usage.cache_read_input_tokens) ?? 0;
  const input =
    (readTokenCount(usage.input_tokens) ?? 0) +
    cacheRead +
    (readTokenCount(usage.cache_creation_input_tokens) ?? 0);
  stats.inputTokens = input;
  stats.cachedInputTokens = cacheRead;
  stats.outputTokens = readTokenCount(usage.output_tokens) ?? 0;
}

function toolDetail(input: unknown): unknown {
  if (!input || typeof input !== 'object') return undefined;
  const obj = input as Record<string, unknown>;
  const raw = obj.command ?? obj.file_path ?? obj.pattern ?? obj.path;
  return typeof raw === 'string' && path.isAbsolute(raw) ? path.basename(raw) : raw;
}

function resultContentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && typeof part === 'object' && typeof part.text === 'string' ? part.text : ''))
    .join('\n');
}

/**
 * Parses `claude -p --output-format stream-json --verbose`: one JSON event per line, ending with a
 * `result` event that carries the final answer (or `structured_output` with `--json-schema`).
 */
export function parseClaudeStreamJson(stdout: string): {
  sessionId?: string;
  model?: string;
  result?: string;
  structuredOutput?: unknown;
  isError: boolean;
  errorSubtype?: string;
  lastAssistantText: string;
  parsedEventCount: number;
  stats: CliRunStats;
  steps: CliRunStep[];
} {
  let sessionId: string | undefined;
  let model: string | undefined;
  let result: string | undefined;
  let structuredOutput: unknown;
  let isError = false;
  let errorSubtype: string | undefined;
  let lastAssistantText = '';
  let parsedEventCount = 0;
  const stats: CliRunStats = { toolCalls: 0 };
  const steps: CliRunStep[] = [];
  const stepsById = new Map<string, CliRunStep>();

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    parsedEventCount++;
    if (typeof event.session_id === 'string') sessionId ??= event.session_id;

    if (event.type === 'system' && event.subtype === 'init') {
      if (typeof event.model === 'string') model = event.model;
      continue;
    }

    const message =
      event.message && typeof event.message === 'object'
        ? (event.message as Record<string, unknown>)
        : null;
    const content = Array.isArray(message?.content) ? (message.content as unknown[]) : [];

    if (event.type === 'assistant' && message) {
      if (typeof message.model === 'string') model = message.model;
      const texts: string[] = [];
      for (const part of content) {
        if (!part || typeof part !== 'object') continue;
        const block = part as Record<string, unknown>;
        if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
        if (block.type === 'tool_use') {
          stats.toolCalls = (stats.toolCalls ?? 0) + 1;
          const step = toRunStep(String(block.name ?? 'tool'), toolDetail(block.input));
          addRunStep(steps, step);
          if (typeof block.id === 'string') stepsById.set(block.id, step);
        }
      }
      if (texts.join('').trim()) lastAssistantText = texts.join('\n').trim();
      continue;
    }

    if (event.type === 'user') {
      for (const part of content) {
        if (!part || typeof part !== 'object') continue;
        const block = part as Record<string, unknown>;
        if (block.type !== 'tool_result' || block.is_error !== true) continue;
        const step = stepsById.get(String(block.tool_use_id));
        if (step) step.error = toRunStep('', '', resultContentText(block.content) || 'failed').error;
      }
      continue;
    }

    if (event.type === 'result') {
      if (typeof event.result === 'string') result = event.result;
      structuredOutput = event.structured_output;
      isError = event.is_error === true;
      if (typeof event.subtype === 'string' && event.subtype !== 'success') {
        errorSubtype = event.subtype;
      }
      if (event.usage && typeof event.usage === 'object') {
        addUsage(stats, event.usage as Record<string, unknown>);
      }
    }
  }

  return {
    sessionId,
    model,
    result,
    structuredOutput,
    isError,
    errorSubtype,
    lastAssistantText,
    parsedEventCount,
    stats,
    steps,
  };
}

export async function runClaudeWorkspacePrompt(options: {
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  claudeCliPath?: string | null;
  timeoutMs?: number;
  logLabel?: string;
  details?: CliRunDetails;
  /** A small side task such as a chat title: no tools at all. */
  sideTask?: boolean;
  /** JSON Schema the answer must match; Claude Code validates it. */
  outputSchema?: object;
}): Promise<{ response: string; modelUsed?: string; sessionId?: string; durationSeconds: number }> {
  const claudeBin = resolveClaudeCliPath(options.claudeCliPath) ?? 'claude';
  const args = buildClaudeWorkspaceArgs(options);

  const label = options.logLabel || 'coach workspace turn';
  const modelTag = options.model?.trim() || 'default';
  const effortTag = options.effort?.trim() ? ` effort=${options.effort.trim()}` : '';
  console.log(
    `[claude] Running ${label} with model=${modelTag}${effortTag} in ${path.basename(options.cwd)}...`
  );

  const startedAt = Date.now();
  // The prompt goes over stdin to avoid OS argv length limits and prompts that start with "-".
  const { stdout, stderr, code } = await runCommand(claudeBin, args, options.timeoutMs ?? 330_000, {
    cwd: options.cwd,
    stdinText: options.prompt,
    onOutput: (stdout) => {
      if (!options.details) return;
      const { stats, steps, sessionId } = parseClaudeStreamJson(stdout);
      Object.assign(options.details, { stats, steps, externalId: sessionId });
    },
  });
  const durationSeconds = (Date.now() - startedAt) / 1000;
  const parsed = parseClaudeStreamJson(stdout);

  if (parsed.isError || parsed.errorSubtype) {
    const detail = parsed.result?.trim() || parsed.errorSubtype || 'Unknown error';
    throw new Error(`Claude Code turn failed: ${detail}`);
  }
  if (code !== 0) {
    const detail =
      stripAnsi(stderr).trim().split(/\r?\n/).filter(Boolean).join(' ') ||
      stdout.trim().slice(0, 300) ||
      'Unknown error';
    throw new Error(`Claude Code exited (${code}): ${detail}`);
  }

  const response =
    parsed.structuredOutput !== undefined && parsed.structuredOutput !== null
      ? JSON.stringify(parsed.structuredOutput)
      : (parsed.result ?? parsed.lastAssistantText ?? '').trim() ||
        (parsed.parsedEventCount === 0 ? stdout.trim() : '');

  console.log(
    `[claude] ${label} completed in ${formatCliRunStats({ ...parsed.stats, durationSeconds })} (model=${parsed.model ?? '?'})`
  );

  return {
    response,
    // Report the model Claude Code actually ran: with none chosen it uses its own default.
    modelUsed: parsed.model ? getClaudeModelDisplayLabel(parsed.model, options.effort) : undefined,
    sessionId: parsed.sessionId,
    durationSeconds,
  };
}
