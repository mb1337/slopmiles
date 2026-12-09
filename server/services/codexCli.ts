import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiModelInfo } from '../../shared/types.js';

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

function isExistingFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveCodexCliPath(configuredPath?: string | null): string | null {
  const candidates: string[] = [];
  const pushCandidate = (candidate?: string | null) => {
    const trimmed = candidate?.trim();
    if (trimmed && !candidates.includes(trimmed)) {
      candidates.push(trimmed);
    }
  };

  pushCandidate(process.env.CODEX_CLI_PATH);
  pushCandidate(configuredPath);

  // Respect PATH order first so we pick the exact same `codex` binary the user runs in their shell
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmedDir = dir.trim();
    if (!trimmedDir) continue;
    pushCandidate(path.join(trimmedDir, 'codex'));
  }

  // Fallback well-known locations for environments with minimal PATH (e.g. systemd, launchd, Docker)
  pushCandidate(path.join(os.homedir(), '.local', 'bin', 'codex'));
  pushCandidate('/opt/homebrew/bin/codex');
  pushCandidate('/usr/local/bin/codex');
  pushCandidate(path.join(os.homedir(), '.npm-global', 'bin', 'codex'));
  pushCandidate('/root/.local/bin/codex');
  pushCandidate('/usr/bin/codex');

  for (const candidate of candidates) {
    if (isExistingFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function isCodexCliInstalled(configuredPath?: string | null): boolean {
  return resolveCodexCliPath(configuredPath) !== null;
}

const SAFE_CODEX_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TZ',
  'TMPDIR',
  'TERM',
  'CODEX_HOME',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_ORG_ID',
  'OPENAI_PROJECT_ID',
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

function buildSafeCodexEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NO_COLOR: '1' };
  for (const key of SAFE_CODEX_ENV_KEYS) {
    const val = process.env[key];
    if (val !== undefined) {
      env[key] = val;
    }
  }
  return env;
}

function getCodexHomeDir(): string {
  return process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex');
}

function runCommandWithStdin(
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
      env: buildSafeCodexEnv(),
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
      reject(new Error(`Codex CLI timed out after ${Math.round(timeoutMs / 1000)}s`));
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
    const child = spawn(codexBin, ['app-server', '--listen', 'stdio://'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: buildSafeCodexEnv(),
    });

    const finish = (models: AiModelInfo[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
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
    const combined = `${stdout}\n${stderr}`
      .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('WARNING:'))
      .join(' ');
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
  const trimmed = (effort ?? '').trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed === 'xhigh') return 'XHigh';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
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

export function parseCodexJsonlOutput(stdout: string): {
  threadId?: string;
  lastAgentMessage: string;
  turnError?: string;
  topError?: string;
  parsedEventCount: number;
} {
  let threadId: string | undefined;
  let lastAgentMessage = '';
  let turnError: string | undefined;
  let topError: string | undefined;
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
      }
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
  };
}

export async function runCodexWorkspacePrompt(options: {
  cwd: string;
  prompt: string;
  model?: string;
  reasoningEffort?: string;
  codexCliPath?: string | null;
  timeoutMs?: number;
  logLabel?: string;
}): Promise<{ response: string; threadId?: string; durationSeconds?: number }> {
  const codexBin = resolveCodexCliPath(options.codexCliPath) ?? 'codex';
  const sandboxEnv = (process.env.CODEX_SANDBOX || '').trim().toLowerCase();
  const bypassEnv = ['true', '1'].includes(
    (process.env.CODEX_DANGEROUSLY_BYPASS_SANDBOX || '').trim().toLowerCase()
  );
  const bypassSandbox = bypassEnv || sandboxEnv === 'false' || sandboxEnv === '0';

  const outTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-codex-out-'));
  const lastMessagePath = path.join(outTempDir, 'last-message.txt');

  const args: string[] = [
    'exec',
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
    const sandboxMode =
      sandboxEnv === 'danger-full-access' || sandboxEnv === 'read-only'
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
      `[codex] ${label} completed in ${durationSeconds.toFixed(1)}s (thread=${parsed.threadId ?? 'n/a'})`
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
