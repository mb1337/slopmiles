import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FALLBACK_CLAUDE_MODELS, withoutHiddenEfforts } from '../../shared/aiModels.js';
import type { AiModelInfo } from '../../shared/types.js';
import {
  addRunStep,
  buildSafeChildEnv,
  type CliProgressEvent,
  type CliRunControls,
  type CliRunDetails,
  type CliRunStats,
  type CliRunStep,
  formatCliRunStats,
  formatLevelLabel,
  isExistingFile,
  progressLineReader,
  readTokenCount,
  redactSecrets,
  resolveCliBinaryPath,
  runCliCommand,
  stripAnsi,
  toRunStep,
} from './cliRuntime.js';
import { detectImageType } from './shoeImages.js';
import { CoachUsageLimitError, parseUsageLimitResetAt } from './usageLimits.js';

let cachedClaudeModels: AiModelInfo[] | null = null;

/** Models Claude Code was last seen to offer, without spawning it, or the fallback list. */
export function getKnownClaudeModels(): AiModelInfo[] {
  return cachedClaudeModels ?? FALLBACK_CLAUDE_MODELS;
}

/**
 * Tools the coach needs: it reads and edits workspace files and runs commands, mostly
 * `node tools/*.mjs`. Workspace edits and `node tools` run without review; Read, Grep and Glob work
 * in the workspace without a rule. Auto mode's classifier judges anything else, and the protected
 * paths below are refused outright.
 */
const CLAUDE_COACH_TOOLS = ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash'] as const;
const CLAUDE_COACH_ALLOWED = ['Read(./**)', 'Edit(./**)', 'Write(./**)', 'Bash(node tools/*)'] as const;

function isOnPath(binary: string): boolean {
  return (process.env.PATH ?? '')
    .split(path.delimiter)
    .some((dir) => dir.trim() && isExistingFile(path.join(dir, binary)));
}

/**
 * Whether coaching runs put Bash in Claude Code's OS sandbox, a hard limit under auto mode: commands
 * run without review but write only in the workspace (and temp folders) and can't read the protected
 * paths. The network is closed unless a command asks for a domain and auto mode approves it, which
 * no sandbox setting prevents. macOS always has the sandbox; Linux needs bubblewrap, socat and nested
 * user namespaces, which a container gets only with SlopMiles' compose security options and, on
 * Ubuntu, its AppArmor profile (DEPLOY.md, "Agent sandbox in Docker"). CLAUDE_SANDBOX=false turns it
 * off; CLAUDE_SANDBOX=true asks for it even when the tools aren't found. Without it, auto mode's
 * classifier judges each command.
 */
export function isClaudeSandboxEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const setting = (env.CLAUDE_SANDBOX ?? '').trim().toLowerCase();
  if (['false', '0', 'off', 'no'].includes(setting)) return false;
  if (['true', '1', 'on', 'yes'].includes(setting)) return true;
  if (process.platform === 'darwin') return true;
  return process.platform === 'linux' && canRunLinuxSandbox();
}

let linuxSandboxProbe: boolean | undefined;

/**
 * Whether Claude Code's Linux sandbox can start here. Having bubblewrap is not enough: in a
 * container, or under Ubuntu's AppArmor limit on user namespaces, it fails at the start of every
 * command, and the run would refuse all of them. Its sandbox nests a second user namespace inside
 * bubblewrap's, so the probe does the same, once per server process.
 */
function canRunLinuxSandbox(): boolean {
  if (linuxSandboxProbe !== undefined) return linuxSandboxProbe;
  if (!isOnPath('bwrap') || !isOnPath('socat')) return (linuxSandboxProbe = false);
  const probe = spawnSync(
    'bwrap',
    ['--unshare-user', '--unshare-net', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--', 'unshare', '-Ur', 'true'],
    { stdio: 'ignore', timeout: 5_000 }
  );
  linuxSandboxProbe = probe.status === 0;
  if (!linuxSandboxProbe) {
    console.log('[claude] Command sandbox unavailable here; auto mode judges coaching commands on its own.');
  }
  return linuxSandboxProbe;
}

/** What the coach may never read: CLI sign-ins, keys, and SlopMiles' own database and secrets. */
function protectedPaths(): string[] {
  const home = os.homedir();
  const candidates = [
    path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data')),
    path.join(process.cwd(), '.env'),
    process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, '.claude'),
    process.env.CODEX_HOME?.trim() || path.join(home, '.codex'),
    process.env.PI_CODING_AGENT_DIR?.trim(),
    path.join(home, '.claude.json'),
    path.join(home, '.gemini'),
    path.join(home, '.pi'),
    path.join(home, '.config'),
    path.join(home, '.ssh'),
    path.join(home, '.aws'),
    path.join(home, '.gnupg'),
  ].filter((p): p is string => Boolean(p));
  return [...new Set(candidates.map((p) => path.resolve(p)))].filter((p) => fs.existsSync(p));
}

/**
 * Deny rules that keep the file tools (Read, Grep, Glob, Edit, Write) away from the protected
 * paths whatever auto mode would allow. `//` starts an absolute path in a rule.
 */
export function buildClaudeProtectedPathRules(): string[] {
  return protectedPaths().flatMap((p) => {
    try {
      const target = fs.statSync(p).isDirectory() ? `/${p}/**` : `/${p}`;
      return [`Read(${target})`, `Edit(${target})`];
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
      // If stat is denied (e.g. EPERM/EACCES), deny both file and directory forms rather than failing the turn.
      return [`Read(/${p})`, `Edit(/${p})`, `Read(/${p}/**)`, `Edit(/${p}/**)`];
    }
  });
}

/** Settings for a sandboxed coaching run. It fails rather than run commands outside the sandbox. */
export function buildClaudeSandboxSettings(): object {
  return {
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      failIfUnavailable: true,
      filesystem: { denyRead: protectedPaths() },
    },
  };
}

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
  options?: Pick<
    Parameters<typeof runCliCommand>[0],
    'cwd' | 'stdinText' | 'onOutput' | 'onLine' | 'signal'
  >
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return runCliCommand({
    ...options,
    bin,
    args,
    timeoutMs,
    env: buildSafeClaudeEnv(),
    label: 'Claude Code',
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
        summary:
          redactSecrets(stripAnsi(stderr).trim().split(/\r?\n/)[0] ?? '') || 'Could not read Claude Code sign-in',
      }
    );
  } catch (err) {
    return { signedIn: false, summary: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Reads the models from Claude Code's answer to an `initialize` request. Aliases such as `opus`
 * become the model they stand for, so a saved choice doesn't change when the alias moves on.
 */
export function parseClaudeModelList(stdout: string): AiModelInfo[] {
  const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  let entries: Array<Record<string, unknown>> = [];
  for (const line of stdout.split('\n')) {
    try {
      const models = JSON.parse(line)?.response?.response?.models;
      if (Array.isArray(models)) entries = models.filter((m) => m && typeof m === 'object');
    } catch {
      // not a JSON line
    }
  }

  // Once any model reports effort support, one that doesn't takes no effort at all.
  const reportsEffort = entries.some((m) => m.supportsEffort === true);
  const defaultId = str(entries.find((m) => m.value === 'default')?.resolvedModel);
  const models = new Map<string, AiModelInfo>();
  for (const entry of entries) {
    const value = str(entry.value);
    if (!value || value === 'default') continue;
    const id = value.startsWith('claude-') ? value : str(entry.resolvedModel) || value;
    if (models.has(id)) continue;
    const name = str(entry.displayName) || id;
    const levels = Array.isArray(entry.supportedEffortLevels)
      ? entry.supportedEffortLevels.map(str).filter(Boolean)
      : [];
    models.set(id, {
      id,
      label: id.startsWith('claude-') && !/claude/i.test(name) ? `Claude ${name}` : name,
      ...(reportsEffort ? { reasoningEfforts: levels } : {}),
      ...(id === defaultId ? { isDefault: true } : {}),
    });
  }
  return [...models.values()];
}

/**
 * Asks Claude Code for its models the way its Agent SDK does. A status probe: input ends after the
 * `initialize` request, so no prompt is sent and no turn runs, and the user's settings, hooks and MCP
 * servers stay out of it. Empty when Claude Code can't say, such as a version without the request.
 */
async function queryClaudeModels(configuredPath?: string | null): Promise<AiModelInfo[]> {
  const claudeBin = resolveClaudeCliPath(configuredPath);
  if (!claudeBin) return [];
  try {
    const { stdout } = await runCommand(
      claudeBin,
      [
        '-p',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        '--no-session-persistence',
        '--setting-sources',
        '',
        '--settings',
        '{"disableAllHooks":true}',
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--tools',
        '',
      ],
      15_000,
      {
        cwd: os.tmpdir(),
        stdinText: `${JSON.stringify({
          type: 'control_request',
          request_id: 'models',
          request: { subtype: 'initialize' },
        })}\n`,
      }
    );
    return parseClaudeModelList(stdout);
  } catch {
    return [];
  }
}

export async function listClaudeModels(configuredPath?: string | null): Promise<{
  models: AiModelInfo[];
  live: boolean;
  error?: string;
}> {
  const [status, listed] = await Promise.all([
    getClaudeLoginStatus(configuredPath),
    queryClaudeModels(configuredPath),
  ]);
  if (listed.length > 0) cachedClaudeModels = withoutHiddenEfforts(listed);
  const models = getKnownClaudeModels();
  return status.signedIn ? { models, live: true } : { models, live: false, error: status.summary };
}

export function getClaudeModelDisplayLabel(modelId: string, effort?: string): string {
  const trimmed = modelId.trim();
  const baseLabel = trimmed
    ? ([...getKnownClaudeModels(), ...FALLBACK_CLAUDE_MODELS].find((m) => m.id === trimmed)?.label ??
      trimmed)
    : 'Claude Code (default model)';
  const effortLabel = formatLevelLabel(effort);
  return effortLabel ? `${baseLabel} (${effortLabel})` : baseLabel;
}

export function buildClaudeWorkspaceArgs(options: {
  /** Put Bash in the OS sandbox; defaults to whether this machine can. */
  sandbox?: boolean;
  model?: string;
  effort?: string;
  sideTask?: boolean;
  outputSchema?: object;
  /** Print the reply as it is written, not only when each message is done. */
  partialMessages?: boolean;
  /** The prompt goes in as a JSON message, which can carry photos. */
  imagePaths?: string[];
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
  ];
  if (options.partialMessages) args.push('--include-partial-messages');
  if (options.imagePaths?.length) args.push('--input-format', 'stream-json');
  if (options.sideTask) {
    args.push('--permission-mode', 'dontAsk', '--tools', '');
  } else {
    // Auto mode's classifier judges whatever the allow and deny rules don't settle, to catch the
    // coach's own mistakes; with no one to answer, what it won't clear is refused, not asked about.
    args.push('--permission-mode', 'auto', '--permission-prompts', 'none');
    args.push('--tools', CLAUDE_COACH_TOOLS.join(','));
    args.push('--allowed-tools', ...CLAUDE_COACH_ALLOWED);
    args.push('--disallowed-tools', ...buildClaudeProtectedPathRules());
    if (options.sandbox ?? isClaudeSandboxEnabled()) {
      args.push('--settings', JSON.stringify(buildClaudeSandboxSettings()));
    }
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

/** The user message for `--input-format stream-json`, with the photos in it, so no tool has to read them. */
function buildClaudeImageMessage(prompt: string, imagePaths: string[]): string {
  const images = imagePaths.map((imagePath) => {
    const data = fs.readFileSync(imagePath);
    const mime = detectImageType(data)?.mime;
    if (!mime) throw new Error('Unsupported image format.');
    return {
      type: 'image',
      source: { type: 'base64', media_type: mime, data: data.toString('base64') },
    };
  });
  return `${JSON.stringify({
    type: 'user',
    message: {
      role: 'user',
      content: [...images, { type: 'text', text: prompt }],
    },
  })}\n`;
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

/** Reads live progress: tool calls once complete, and reply text as `--include-partial-messages` sends it. */
export function readClaudeProgress(event: Record<string, unknown>): CliProgressEvent[] {
  if (event.type === 'stream_event') {
    const part = event.event as
      | { type?: string; content_block?: { type?: string }; delta?: { type?: string; text?: unknown } }
      | undefined;
    if (part?.type === 'content_block_start' && part.content_block?.type === 'text') {
      return [{ type: 'text', text: '', start: true }];
    }
    if (part?.delta?.type === 'text_delta' && typeof part.delta.text === 'string') {
      return [{ type: 'text', text: part.delta.text }];
    }
    return [];
  }
  if (event.type !== 'assistant') return [];
  const content = (event.message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block): CliProgressEvent[] => {
    if (block?.type !== 'tool_use') return [];
    const step = toRunStep(String(block.name ?? 'tool'), toolDetail(block.input));
    return [{ type: 'step', tool: step.tool, detail: step.detail }];
  });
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
  /** Set when Claude Code reported its usage limit as reached: when it resets, in epoch seconds. */
  rateLimitRejectedResetsAt?: number | null;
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
  let rateLimitRejectedResetsAt: number | null | undefined;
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

    if (event.type === 'rate_limit_event') {
      const info =
        event.rate_limit_info && typeof event.rate_limit_info === 'object'
          ? (event.rate_limit_info as Record<string, unknown>)
          : null;
      if (info?.status === 'rejected') {
        rateLimitRejectedResetsAt =
          typeof info.resetsAt === 'number' && Number.isFinite(info.resetsAt) ? info.resetsAt : null;
      }
      continue;
    }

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
    rateLimitRejectedResetsAt,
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
  /** Photos to send with the prompt. */
  imagePaths?: string[];
} & CliRunControls): Promise<{ response: string; modelUsed?: string; sessionId?: string; durationSeconds: number }> {
  const claudeBin = resolveClaudeCliPath(options.claudeCliPath) ?? 'claude';
  const args = buildClaudeWorkspaceArgs({ ...options, partialMessages: Boolean(options.onProgress) });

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
    stdinText: options.imagePaths?.length
      ? buildClaudeImageMessage(options.prompt, options.imagePaths)
      : options.prompt,
    signal: options.signal,
    onLine: progressLineReader(readClaudeProgress, options.onProgress),
    onOutput: (stdout) => {
      if (!options.details) return;
      const { stats, steps, sessionId } = parseClaudeStreamJson(stdout);
      Object.assign(options.details, { stats, steps, externalId: sessionId });
    },
  });
  const durationSeconds = (Date.now() - startedAt) / 1000;
  const parsed = parseClaudeStreamJson(stdout);

  if (parsed.isError || parsed.errorSubtype || (code !== 0 && parsed.rateLimitRejectedResetsAt !== undefined)) {
    const detail = parsed.result?.trim() || parsed.errorSubtype || 'Unknown error';
    if (parsed.rateLimitRejectedResetsAt !== undefined) {
      // The stream's rate-limit event has the exact reset, which the result text may not.
      const resetsAt = parsed.rateLimitRejectedResetsAt;
      throw new CoachUsageLimitError({
        provider: 'claude_cli',
        resetAt: resetsAt ? new Date(resetsAt * 1000) : parseUsageLimitResetAt(detail),
        detail: `Claude Code turn failed: ${detail}`,
      });
    }
    throw new Error(`Claude Code turn failed: ${detail}`);
  }
  if (code !== 0) {
    const detail =
      stripAnsi(stderr).trim().split(/\r?\n/).filter(Boolean).join(' ') ||
      stdout.trim().slice(0, 300) ||
      'Unknown error';
    const sandboxHint = /sandbox/i.test(detail)
      ? ' If the command sandbox cannot run here (as in Docker), set CLAUDE_SANDBOX=false: auto mode then judges each command.'
      : '';
    throw new Error(`Claude Code exited (${code}): ${detail}${sandboxHint}`);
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
