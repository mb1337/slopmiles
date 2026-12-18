import path from 'node:path';
import type { AiModelInfo } from '../../shared/types.js';
import {
  buildSafeChildEnv,
  type CliRunDetails,
  type CliRunStats,
  formatCliRunStats,
  readTokenCount,
  resolveCliBinaryPath,
  runCliCommand,
  stripAnsi,
} from './cliRuntime.js';

const FALLBACK_MODELS: AiModelInfo[] = [
  { id: 'gemini-helium-high', label: 'Gemini Helium (High)' },
  { id: 'gemini-helium-xhigh', label: 'Gemini Helium (XHigh)' },
  { id: 'gemini-helium-medium', label: 'Gemini Helium (Medium)' },
  { id: 'gemini-helium-low', label: 'Gemini Helium (Low)' },
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
  { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
  { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
];

export function resolveAgyCliPath(configuredPath?: string | null): string | null {
  return resolveCliBinaryPath({
    binaryName: 'agy',
    envVarName: 'AGY_CLI_PATH',
    configuredPath,
  });
}

export function isAgyCliInstalled(configuredPath?: string | null): boolean {
  return resolveAgyCliPath(configuredPath) !== null;
}

export async function listAgyModels(configuredPath?: string | null): Promise<{
  models: AiModelInfo[];
  live: boolean;
  error?: string;
}> {
  const agyBin = resolveAgyCliPath(configuredPath) ?? 'agy';
  try {
    const { stdout } = await runCliCommand({
      bin: agyBin,
      args: ['models'],
      timeoutMs: 20_000,
      env: buildSafeChildEnv(),
      label: 'Antigravity CLI',
    });

    const cleaned = stripAnsi(stdout)
      .split(/\r?\n/)
      .map((line) => line.replace(/^.*\r/, '').trim())
      .filter(Boolean);

    const parsed: AiModelInfo[] = [];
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
  /** Tools headless mode refused because it cannot prompt; agy cancels the turn when this happens. */
  denied_actions?: Array<{ action?: string; display_name?: string }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    thinking_tokens?: number;
    cache_read_tokens?: number;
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
  details?: CliRunDetails;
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
  const timeoutMs = options.timeoutMs ?? 330_000;
  // Ends a little before our own limit, so agy can stop cleanly and report why.
  const printTimeoutSeconds = Math.max(30, Math.round(timeoutMs / 1000) - 30);
  args.push('--print-timeout', `${printTimeoutSeconds}s`, '--model', options.model, '-p', options.prompt);

  const label = options.logLabel || 'coach workspace turn';
  console.log(`[agy] Running ${label} with model=${options.model} in ${path.basename(options.cwd)}...`);
  const { stdout, stderr, code } = await runCliCommand({
    bin: agyBin,
    args,
    timeoutMs,
    env: buildSafeChildEnv(),
    cwd: options.cwd,
    label: 'Antigravity CLI',
  });

  const trimmed = stdout.trim();
  const jsonStart = trimmed.indexOf('{');
  const jsonEnd = trimmed.lastIndexOf('}');
  if (jsonStart === -1 || jsonEnd === -1) {
    throw new Error(
      `Antigravity CLI exited (${code}) without JSON. stderr: ${stderr.trim() || '(empty)'} stdout: ${trimmed.slice(0, 300)}`
    );
  }

  const envelope = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as AgyPrintJsonEnvelope;
  if (options.details) options.details.externalId = envelope.conversation_id;

  if (envelope.status && envelope.status !== 'SUCCESS') {
    throw new Error(
      `Antigravity CLI returned status ${envelope.status}: ${envelope.error || envelope.response || 'Unknown error'}`
    );
  }

  // A denied tool ends the turn early but agy still reports SUCCESS, so the coach's
  // output files are missing. Usually auto mode fell back to default because its
  // sandbox could not start (Docker blocks user namespaces), which agy warns about on stderr.
  const denied = (envelope.denied_actions ?? [])
    .map((d) => d.display_name || d.action)
    .filter((name): name is string => Boolean(name));
  if (denied.length > 0) {
    const sandboxWarning = stripAnsi(stderr)
      .split(/\r?\n/)
      .find((line) => line.includes('--mode auto is not available'))
      ?.trim();
    throw new Error(
      `Antigravity CLI stopped because it denied ${denied.join(', ')}: a background run cannot ask for approval.` +
        (sandboxWarning ? ` ${sandboxWarning}` : '') +
        ` If its sandbox cannot start (as in Docker), set AGY_SANDBOX=false and AGY_DANGEROUSLY_SKIP_PERMISSIONS=true.`
    );
  }

  // agy doesn't report tool calls, and its input_tokens leaves out the ones read from cache.
  const uncachedInputTokens = readTokenCount(envelope.usage?.input_tokens);
  const cachedInputTokens = readTokenCount(envelope.usage?.cache_read_tokens);
  const stats: CliRunStats = {
    durationSeconds: envelope.duration_seconds,
    inputTokens:
      uncachedInputTokens === undefined ? undefined : uncachedInputTokens + (cachedInputTokens ?? 0),
    cachedInputTokens,
    outputTokens: readTokenCount(envelope.usage?.output_tokens),
  };
  if (options.details) options.details.stats = stats;
  console.log(
    `[agy] ${label} completed in ${formatCliRunStats(stats)} (conv=${envelope.conversation_id ?? 'n/a'})`
  );

  return {
    response: (envelope.response ?? '').trim(),
    conversationId: envelope.conversation_id,
    durationSeconds: envelope.duration_seconds,
  };
}
