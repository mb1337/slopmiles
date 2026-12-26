import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiModelInfo } from '../../shared/types.js';
import {
  addRunStep,
  buildSafeChildEnv,
  type CliProgressEvent,
  type CliRunControls,
  type CliRunDetails,
  type CliRunStats,
  type CliRunStep,
  CoachRunStoppedError,
  formatCliRunStats,
  formatLevelLabel,
  killCliProcess,
  progressLineReader,
  readTokenCount,
  redactSecrets,
  resolveCliBinaryPath,
  runCliCommand,
  spawnCliProcess,
  stripAnsi,
  toRunStep,
} from './cliRuntime.js';

export const FALLBACK_CODEX_MODELS: AiModelInfo[] = [
  {
    id: 'gpt-5.4',
    label: 'GPT-5.4',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'gpt-5.3-codex',
    label: 'GPT-5.3-Codex',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'gpt-5.2-codex',
    label: 'GPT-5.2-Codex',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'gpt-5.1-codex-mini',
    label: 'GPT-5.1-Codex-Mini',
    reasoningEfforts: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
  },
];

let cachedCodexModels: AiModelInfo[] | null = null;

/** Models codex was last seen to offer, without spawning it: the live list, its cache file, or the fallback. */
export function getKnownCodexModels(): AiModelInfo[] {
  if (cachedCodexModels?.length) return cachedCodexModels;
  const fromFile = readCodexModelsCacheFile();
  return fromFile.length > 0 ? fromFile : FALLBACK_CODEX_MODELS;
}

export function resolveCodexCliPath(configuredPath?: string | null): string | null {
  return resolveCliBinaryPath({
    binaryName: 'codex',
    envVarName: 'CODEX_CLI_PATH',
    configuredPath,
  });
}

export function isCodexCliInstalled(configuredPath?: string | null): boolean {
  return resolveCodexCliPath(configuredPath) !== null;
}

const CODEX_EXTRA_ENV_KEYS = [
  'CODEX_HOME',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_ORG_ID',
  'OPENAI_PROJECT_ID',
] as const;

function buildSafeCodexEnv(): NodeJS.ProcessEnv {
  return buildSafeChildEnv({ extraKeys: CODEX_EXTRA_ENV_KEYS });
}

function getCodexHomeDir(): string {
  return process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex');
}

function runCommandWithStdin(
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
    env: buildSafeCodexEnv(),
    label: 'Codex CLI',
  });
}

function normalizeEffortList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const efforts: string[] = [];
  for (const item of raw) {
    let effort = '';
    if (typeof item === 'string') {
      effort = item.trim();
    } else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const candidate = obj.reasoningEffort ?? obj.effort;
      if (typeof candidate === 'string') {
        effort = candidate.trim();
      }
    }
    if (effort && !efforts.includes(effort)) {
      efforts.push(effort);
    }
  }
  return efforts.length > 0 ? efforts : undefined;
}

function readCodexModelsCacheFile(): AiModelInfo[] {
  try {
    const cachePath = path.join(getCodexHomeDir(), 'models_cache.json');
    if (!fs.existsSync(cachePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as {
      models?: Array<Record<string, unknown>>;
    };
    if (!Array.isArray(parsed.models)) return [];

    const visible = parsed.models
      .filter((m) => m && typeof m === 'object' && m.visibility !== 'hide')
      .sort((a, b) => {
        const pa = typeof a.priority === 'number' ? a.priority : Number.MAX_SAFE_INTEGER;
        const pb = typeof b.priority === 'number' ? b.priority : Number.MAX_SAFE_INTEGER;
        return pa - pb;
      });

    const models: AiModelInfo[] = [];
    for (const item of visible) {
      const id =
        typeof item.slug === 'string' && item.slug.trim()
          ? item.slug.trim()
          : typeof item.id === 'string' && item.id.trim()
            ? item.id.trim()
            : '';
      if (!id) continue;
      const label =
        typeof item.display_name === 'string' && item.display_name.trim()
          ? item.display_name.trim()
          : typeof item.displayName === 'string' && item.displayName.trim()
            ? item.displayName.trim()
            : id;
      const reasoningEfforts = normalizeEffortList(
        item.supported_reasoning_levels ?? item.supportedReasoningEfforts
      );
      const defaultReasoningEffort =
        typeof item.default_reasoning_level === 'string' && item.default_reasoning_level.trim()
          ? item.default_reasoning_level.trim()
          : typeof item.defaultReasoningEffort === 'string' && item.defaultReasoningEffort.trim()
            ? item.defaultReasoningEffort.trim()
            : undefined;
      models.push({
        id,
        label,
        ...(reasoningEfforts ? { reasoningEfforts } : {}),
        ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
      });
    }
    return models;
  } catch {
    return [];
  }
}

function queryCodexAppServerModels(codexBin: string, timeoutMs = 10_000): Promise<AiModelInfo[]> {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = '';
    // A status probe: plugins, apps and hooks stay off so listing models never runs anything of theirs.
    const child = spawnCliProcess(codexBin, [...CODEX_NO_PLUGIN_ARGS, 'app-server', '--listen', 'stdio://'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: buildSafeCodexEnv(),
    }) as ChildProcessWithoutNullStreams;

    const finish = (models: AiModelInfo[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killCliProcess(child, 'SIGTERM');
      resolve(models);
    };

    const timer = setTimeout(() => {
      finish([]);
    }, timeoutMs);

    child.on('error', () => finish([]));
    child.on('close', () => finish([]));

    child.stdin.on('error', () => {
      // ignore EPIPE
    });

    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) {
            finish([]);
            return;
          }
          child.stdin.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'model/list', params: {} })}\n`,
            'utf8'
          );
        } else if (msg.id === 2) {
          const result = (msg.result ?? {}) as Record<string, unknown>;
          const rawList = Array.isArray(result.data)
            ? result.data
            : Array.isArray(result.models)
              ? result.models
              : [];
          const parsed: AiModelInfo[] = [];
          for (const entry of rawList) {
            if (!entry || typeof entry !== 'object') continue;
            const m = entry as Record<string, unknown>;
            if (m.hidden === true) continue;
            const id =
              typeof m.model === 'string' && m.model.trim()
                ? m.model.trim()
                : typeof m.id === 'string' && m.id.trim()
                  ? m.id.trim()
                  : '';
            if (!id) continue;
            const label =
              typeof m.displayName === 'string' && m.displayName.trim()
                ? m.displayName.trim()
                : typeof m.display_name === 'string' && m.display_name.trim()
                  ? m.display_name.trim()
                  : id;
            const reasoningEfforts = normalizeEffortList(
              m.supportedReasoningEfforts ?? m.supported_reasoning_levels
            );
            const defaultReasoningEffort =
              typeof m.defaultReasoningEffort === 'string' && m.defaultReasoningEffort.trim()
                ? m.defaultReasoningEffort.trim()
                : undefined;
            parsed.push({
              id,
              label,
              ...(reasoningEfforts ? { reasoningEfforts } : {}),
              ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
              ...(m.isDefault === true ? { isDefault: true } : {}),
            });
          }
          finish(parsed);
          return;
        }
      }
    });

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { clientInfo: { name: 'slopmiles', version: '1.0.0' } },
      })}\n`,
      'utf8'
    );
  });
}

export async function getCodexLoginStatus(
  configuredPath?: string | null
): Promise<{ signedIn: boolean; summary?: string }> {
  const codexBin = resolveCodexCliPath(configuredPath);
  if (!codexBin) {
    return { signedIn: false, summary: 'Codex CLI binary not found' };
  }
  try {
    const { stdout, stderr, code } = await runCommandWithStdin(codexBin, ['login', 'status'], 8_000);
    const combined = redactSecrets(
      stripAnsi(`${stdout}\n${stderr}`)
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('WARNING:'))
        .join(' ')
    );
    if (code === 0) {
      return { signedIn: true, summary: combined || 'Signed in' };
    }
    if (process.env.OPENAI_API_KEY?.trim()) {
      return { signedIn: true, summary: 'Using OPENAI_API_KEY' };
    }
    return {
      signedIn: false,
      summary: combined || 'Not signed in (run "codex login")',
    };
  } catch (err) {
    if (process.env.OPENAI_API_KEY?.trim()) {
      return { signedIn: true, summary: 'Using OPENAI_API_KEY' };
    }
    return {
      signedIn: false,
      summary: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function listCodexModels(configuredPath?: string | null): Promise<{
  models: AiModelInfo[];
  live: boolean;
  error?: string;
}> {
  const codexBin = resolveCodexCliPath(configuredPath);
  if (!codexBin) {
    return {
      models: FALLBACK_CODEX_MODELS,
      live: false,
      error: 'Codex CLI binary not found',
    };
  }

  try {
    const [loginStatus, appServerModels] = await Promise.all([
      getCodexLoginStatus(codexBin),
      queryCodexAppServerModels(codexBin, 10_000),
    ]);

    const discovered = appServerModels.length > 0 ? appServerModels : readCodexModelsCacheFile();
    if (discovered.length > 0) {
      cachedCodexModels = discovered;
    }

    if (loginStatus.signedIn && discovered.length > 0) {
      return { models: discovered, live: true };
    }
    if (loginStatus.signedIn) {
      return { models: FALLBACK_CODEX_MODELS, live: true };
    }
    return {
      models: discovered.length > 0 ? discovered : FALLBACK_CODEX_MODELS,
      live: false,
      error: loginStatus.summary || 'Not signed in to Codex CLI. Run "codex login" to authenticate.',
    };
  } catch (err) {
    const cached = readCodexModelsCacheFile();
    if (cached.length > 0) {
      cachedCodexModels = cached;
    }
    return {
      models: cached.length > 0 ? cached : FALLBACK_CODEX_MODELS,
      live: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function formatCodexReasoningEffortLabel(effort?: string | null): string {
  return formatLevelLabel(effort);
}

export function getCodexModelDisplayLabel(modelId: string, reasoningEffort?: string): string {
  const trimmedModel = modelId.trim();
  const effortLabel = formatCodexReasoningEffortLabel(reasoningEffort);

  const lookupPool = cachedCodexModels ?? readCodexModelsCacheFile();
  let baseLabel: string;

  if (!trimmedModel) {
    const defaultModel = lookupPool.find((m) => m.isDefault);
    baseLabel = defaultModel ? defaultModel.label : 'Codex CLI';
  } else {
    const matched =
      lookupPool.find((m) => m.id === trimmedModel) ??
      FALLBACK_CODEX_MODELS.find((m) => m.id === trimmedModel);
    baseLabel = matched ? matched.label : trimmedModel;
  }

  return effortLabel ? `${baseLabel} (${effortLabel})` : baseLabel;
}

const CODEX_TOOL_ITEM_TYPES = new Set([
  'command_execution',
  'file_change',
  'mcp_tool_call',
  'web_search',
]);

function toCodexRunStep(type: string, item: Record<string, unknown>): CliRunStep {
  if (type === 'command_execution') {
    const failed = typeof item.exit_code === 'number' && item.exit_code !== 0;
    const command =
      typeof item.command === 'string' ? item.command.replace(/^\S*sh -lc (['"]?)([\s\S]*)\1$/, '$2') : '';
    return toRunStep(
      type,
      command,
      failed ? `exit ${item.exit_code}: ${item.aggregated_output ?? ''}` : undefined
    );
  }
  if (type === 'file_change') {
    const changes = Array.isArray(item.changes) ? (item.changes as Array<{ path?: unknown }>) : [];
    const files = changes.flatMap((c) => (typeof c?.path === 'string' ? [path.basename(c.path)] : []));
    return toRunStep(type, files.join(', '), item.status === 'failed' ? 'failed' : undefined);
  }
  return toRunStep(type, item.query ?? item.tool);
}

function extractAgentMessageText(item: Record<string, unknown>): string {
  if (typeof item.text === 'string' && item.text.trim()) {
    return item.text.trim();
  }
  if (Array.isArray(item.content)) {
    const parts: string[] = [];
    for (const part of item.content) {
      if (typeof part === 'string') {
        parts.push(part);
      } else if (part && typeof part === 'object') {
        const obj = part as Record<string, unknown>;
        if (typeof obj.text === 'string') {
          parts.push(obj.text);
        }
      }
    }
    return parts.join('\n').trim();
  }
  return '';
}

/** Reads live progress. `codex exec` prints each message whole, so text arrives a message at a time. */
export function readCodexProgress(event: Record<string, unknown>): CliProgressEvent[] {
  if (event.type !== 'item.started' && event.type !== 'item.completed') return [];
  if (!event.item || typeof event.item !== 'object') return [];
  const item = event.item as Record<string, unknown>;
  const itemType = typeof item.type === 'string' ? item.type : '';
  if (itemType === 'agent_message' || itemType === 'assistant_message') {
    const text = extractAgentMessageText(item);
    return text ? [{ type: 'text', text, start: true }] : [];
  }
  if (!CODEX_TOOL_ITEM_TYPES.has(itemType)) return [];
  const step = toCodexRunStep(itemType, item);
  return [{ type: 'step', tool: step.tool, detail: step.detail }];
}

export function parseCodexJsonlOutput(stdout: string): {
  threadId?: string;
  lastAgentMessage: string;
  turnError?: string;
  topError?: string;
  parsedEventCount: number;
  stats: CliRunStats;
  steps: CliRunStep[];
} {
  let threadId: string | undefined;
  let lastAgentMessage = '';
  let turnError: string | undefined;
  let topError: string | undefined;
  let parsedEventCount = 0;
  const stats: CliRunStats = { toolCalls: 0 };
  const steps: CliRunStep[] = [];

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
    const type = typeof event.type === 'string' ? event.type : '';

    if (type === 'thread.started' && typeof event.thread_id === 'string') {
      threadId = event.thread_id;
    } else if (
      (type === 'item.completed' || type === 'item.updated') &&
      event.item &&
      typeof event.item === 'object'
    ) {
      const item = event.item as Record<string, unknown>;
      const itemType = typeof item.type === 'string' ? item.type : '';
      if (itemType === 'agent_message' || itemType === 'assistant_message') {
        const text = extractAgentMessageText(item);
        if (text) {
          lastAgentMessage = text;
        }
      } else if (type === 'item.completed' && CODEX_TOOL_ITEM_TYPES.has(itemType)) {
        stats.toolCalls = (stats.toolCalls ?? 0) + 1;
        addRunStep(steps, toCodexRunStep(itemType, item));
      }
    } else if (type === 'turn.completed' && event.usage && typeof event.usage === 'object') {
      const usage = event.usage as Record<string, unknown>;
      stats.inputTokens = readTokenCount(usage.input_tokens);
      stats.cachedInputTokens = readTokenCount(usage.cached_input_tokens);
      stats.outputTokens = readTokenCount(usage.output_tokens);
    } else if (type === 'turn.failed') {
      const errObj =
        event.error && typeof event.error === 'object'
          ? (event.error as Record<string, unknown>)
          : null;
      const msg =
        (typeof errObj?.message === 'string' && errObj.message) ||
        (typeof event.message === 'string' && event.message) ||
        (typeof event.error === 'string' && event.error) ||
        'Unknown Codex turn failure';
      turnError = msg;
    } else if (type === 'error') {
      const msg =
        (typeof event.message === 'string' && event.message) ||
        (typeof event.error === 'string' && event.error);
      if (msg) {
        topError = msg;
      }
    }
  }

  return {
    threadId,
    lastAgentMessage,
    turnError,
    topError,
    parsedEventCount,
    stats,
    steps,
  };
}

/**
 * Turns off what the user's own Codex setup adds to every run: plugins, apps and connectors bring
 * MCP servers, and hooks run commands. The coach needs none of them; only its workspace and shell.
 */
const CODEX_NO_PLUGIN_ARGS = [
  '-c',
  'features.plugins=false',
  '-c',
  'features.apps=false',
  '-c',
  'features.connectors=false',
  '-c',
  'features.hooks=false',
  '-c',
  'features.codex_hooks=false',
] as const;

const CODEX_MCP_LIST_TIMEOUT_MS = 10_000;

/**
 * The MCP servers the user's Codex config turns on, with plugins off. `mcp_servers={}` merges
 * rather than replaces, so each one has to be turned off by name.
 */
export async function listEnabledCodexMcpServers(
  codexBin: string,
  signal?: AbortSignal
): Promise<string[]> {
  const { stdout, code } = await runCommandWithStdin(
    codexBin,
    [...CODEX_NO_PLUGIN_ARGS, 'mcp', 'list', '--json'],
    CODEX_MCP_LIST_TIMEOUT_MS,
    { signal }
  );
  if (code !== 0) throw new Error(`codex mcp list exited (${code})`);
  const parsed = JSON.parse(stdout) as unknown;
  if (!Array.isArray(parsed)) throw new Error('codex mcp list returned no list');
  return parsed.flatMap((server) =>
    server && typeof server === 'object' && (server as { enabled?: unknown }).enabled === true &&
    typeof (server as { name?: unknown }).name === 'string'
      ? [(server as { name: string }).name]
      : []
  );
}

/** Config flags that turn each named MCP server off. */
export function codexMcpServersOffArgs(names: string[]): string[] {
  if (names.length === 0) return [];
  // Codex splits -c keys on every dot, so a quoted table covers names that contain one.
  const table = names.map((name) => `${JSON.stringify(name)}={enabled=false}`).join(',');
  return ['-c', `mcp_servers={${table}}`];
}

export async function runCodexWorkspacePrompt(options: {
  cwd: string;
  prompt: string;
  model?: string;
  reasoningEffort?: string;
  codexCliPath?: string | null;
  timeoutMs?: number;
  logLabel?: string;
  details?: CliRunDetails;
  /**
   * A small side task such as a chat title: read-only sandbox, and the run fails rather than
   * start while the user's MCP servers can't be listed and turned off.
   */
  sideTask?: boolean;
  /** JSON Schema the final message must match; Codex enforces it. */
  outputSchema?: object;
  /** Photos to attach to the prompt. */
  imagePaths?: string[];
} & CliRunControls): Promise<{ response: string; threadId?: string; durationSeconds?: number }> {
  const codexBin = resolveCodexCliPath(options.codexCliPath) ?? 'codex';
  const sandboxEnv = (process.env.CODEX_SANDBOX || '').trim().toLowerCase();
  const bypassEnv = ['true', '1'].includes(
    (process.env.CODEX_DANGEROUSLY_BYPASS_SANDBOX || '').trim().toLowerCase()
  );
  const bypassSandbox = !options.sideTask && (bypassEnv || sandboxEnv === 'false' || sandboxEnv === '0');

  let mcpOffArgs: string[];
  try {
    mcpOffArgs = codexMcpServersOffArgs(await listEnabledCodexMcpServers(codexBin, options.signal));
  } catch (err) {
    if (err instanceof CoachRunStoppedError) throw err;
    const reason = err instanceof Error ? err.message : String(err);
    if (options.sideTask) {
      throw new Error(`Codex could not list its MCP servers to turn them off: ${reason}`);
    }
    console.warn(`[codex] Couldn't list MCP servers to turn them off (${reason}); running anyway.`);
    mcpOffArgs = [];
  }

  const outTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-codex-out-'));
  const lastMessagePath = path.join(outTempDir, 'last-message.txt');
  const schemaPath = path.join(outTempDir, 'output-schema.json');
  if (options.outputSchema) {
    fs.writeFileSync(schemaPath, JSON.stringify(options.outputSchema), 'utf8');
  }

  const args: string[] = [
    'exec',
    ...mcpOffArgs,
    ...CODEX_NO_PLUGIN_ARGS,
    // `--image` takes every value up to the next flag, so it can't come last, before the "-".
    ...(options.imagePaths ?? []).flatMap((imagePath) => ['--image', imagePath]),
    ...(options.outputSchema ? ['--output-schema', schemaPath] : []),
    '--json',
    '--skip-git-repo-check',
    '--ephemeral',
    '--color',
    'never',
    '--cd',
    options.cwd,
    '--output-last-message',
    lastMessagePath,
  ];

  if (bypassSandbox) {
    args.push('--dangerously-bypass-approvals-and-sandbox');
  } else {
    const sandboxMode = options.sideTask
      ? 'read-only'
      : sandboxEnv === 'danger-full-access' || sandboxEnv === 'read-only'
        ? sandboxEnv
        : 'workspace-write';
    args.push('--sandbox', sandboxMode, '-c', 'approval_policy="never"');
  }

  const trimmedModel = options.model?.trim();
  if (trimmedModel) {
    args.push('--model', trimmedModel);
  }

  const trimmedEffort = options.reasoningEffort?.trim();
  if (trimmedEffort) {
    args.push('-c', `model_reasoning_effort="${trimmedEffort}"`);
  }

  // Pass prompt via stdin ('-') to avoid OS argv length limits and flag ambiguity.
  args.push('-');

  const label = options.logLabel || 'coach workspace turn';
  const modelTag = trimmedModel || 'default';
  const effortTag = trimmedEffort ? ` effort=${trimmedEffort}` : '';
  console.log(
    `[codex] Running ${label} with model=${modelTag}${effortTag} in ${path.basename(options.cwd)}...`
  );

  const startedAt = Date.now();
  try {
    const { stdout, stderr, code } = await runCommandWithStdin(
      codexBin,
      args,
      options.timeoutMs ?? 330_000,
      {
        cwd: options.cwd,
        stdinText: options.prompt,
        signal: options.signal,
        onLine: progressLineReader(readCodexProgress, options.onProgress),
        onOutput: (stdout) => {
          if (!options.details) return;
          const { stats, steps, threadId } = parseCodexJsonlOutput(stdout);
          Object.assign(options.details, { stats, steps, externalId: threadId });
        },
      }
    );

    const durationSeconds = (Date.now() - startedAt) / 1000;
    const parsed = parseCodexJsonlOutput(stdout);

    let fileMessage = '';
    if (fs.existsSync(lastMessagePath)) {
      try {
        fileMessage = fs.readFileSync(lastMessagePath, 'utf8').trim();
      } catch {
        fileMessage = '';
      }
    }

    if (parsed.turnError) {
      throw new Error(`Codex CLI turn failed: ${parsed.turnError}`);
    }

    if (code !== 0) {
      const cleanedStderr = stderr
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('WARNING: failed to clean up stale arg0 temp dirs'))
        .join(' ');
      const detail =
        parsed.topError || cleanedStderr || stdout.trim().slice(0, 300) || 'Unknown error';
      throw new Error(`Codex CLI exited (${code}): ${detail}`);
    }

    const fallbackPlainStdout = parsed.parsedEventCount === 0 ? stdout.trim() : '';
    const response = (fileMessage || parsed.lastAgentMessage || fallbackPlainStdout).trim();

    console.log(
      `[codex] ${label} completed in ${formatCliRunStats({ ...parsed.stats, durationSeconds })} (thread=${parsed.threadId ?? 'n/a'})`
    );

    return {
      response,
      threadId: parsed.threadId,
      durationSeconds,
    };
  } finally {
    try {
      fs.rmSync(outTempDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
}
