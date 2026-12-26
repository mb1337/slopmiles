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
  formatCliRunStats,
  formatLevelLabel,
  progressLineReader,
  readTokenCount,
  redactSecrets,
  resolveCliBinaryPath,
  runCliCommand,
  stripAnsi,
  toRunStep,
} from './cliRuntime.js';

export const AGY_EFFORT_ORDER = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

const AGY_ID_EFFORT_RE = /^(.+)-(none|low|medium|high|xhigh|max)$/i;
const AGY_LABEL_EFFORT_RE = /^(.+?)\s*\((none|low|medium|high|xhigh|max)\)$/i;

export const FALLBACK_AGY_MODELS: AiModelInfo[] = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini Neon',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini Carbon',
    reasoningEfforts: ['low', 'medium', 'high'],
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini Hydrogen',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    reasoningEfforts: ['low', 'medium', 'high'],
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    reasoningEfforts: ['low', 'medium', 'high'],
  },
];

let cachedAgyModels: AiModelInfo[] | null = null;

/** Models agy was last seen to offer, without spawning it, or the fallback list. */
export function getKnownAgyModels(): AiModelInfo[] {
  return cachedAgyModels?.length ? cachedAgyModels : FALLBACK_AGY_MODELS;
}

/**
 * Splits a legacy effort-suffixed agy model ID (e.g. `gemini-4-neon-high`) into its base model
 * (`gemini-4-neon`) and reasoning effort (`high`). Base IDs pass through with empty effort.
 */
export function splitLegacyAgyModelId(modelId: string): { model: string; effort: string } {
  const trimmed = modelId.trim();
  if (!trimmed) return { model: '', effort: '' };
  const match = AGY_ID_EFFORT_RE.exec(trimmed);
  if (!match) return { model: trimmed, effort: '' };
  return { model: match[1], effort: match[2].toLowerCase() };
}

function sortAgyEfforts(efforts: Iterable<string>): string[] {
  const rank = (level: string): number => {
    const idx = AGY_EFFORT_ORDER.indexOf(level as (typeof AGY_EFFORT_ORDER)[number]);
    return idx === -1 ? AGY_EFFORT_ORDER.length : idx;
  };
  return Array.from(new Set(efforts)).sort((a, b) => rank(a) - rank(b));
}

/**
 * Parses `agy models` output and collapses `<model>-<effort>` variants (e.g. `gemini-4-neon-high`
 * / `Gemini Neon (High)`) into one base model entry with its supported `reasoningEfforts`.
 */
export function parseAgyModelList(stdout: string): AiModelInfo[] {
  const cleaned = stripAnsi(stdout)
    .split(/\r?\n/)
    .map((line) => (line.split('\r').pop() ?? '').trim())
    .filter(Boolean);

  const grouped = new Map<string, { id: string; label: string; efforts: Set<string> | null }>();
  let sawEffortVariant = false;

  for (const line of cleaned) {
    if (line.startsWith('Error:') || line.includes('Fetching available models')) continue;
    // agy models outputs tab-separated when piped, or 2+ spaces in a TTY
    const match = line.match(/^([a-z0-9._-]+)(?:\t+|\s{2,})(.+)$/i);
    if (!match) continue;
    const rawId = match[1].trim();
    const rawLabel = match[2].trim();

    const idMatch = AGY_ID_EFFORT_RE.exec(rawId);
    const labelMatch = AGY_LABEL_EFFORT_RE.exec(rawLabel);
    const hasMatchingEffort =
      idMatch !== null &&
      ((labelMatch !== null && labelMatch[2].toLowerCase() === idMatch[2].toLowerCase()) ||
        rawLabel.toLowerCase() === rawId.toLowerCase());

    if (hasMatchingEffort && idMatch) {
      sawEffortVariant = true;
      const baseId = idMatch[1];
      const effort = idMatch[2].toLowerCase();
      const baseLabel = labelMatch ? labelMatch[1].trim() : baseId;
      const existing = grouped.get(baseId);
      if (existing) {
        if (!existing.efforts) existing.efforts = new Set<string>();
        existing.efforts.add(effort);
      } else {
        grouped.set(baseId, { id: baseId, label: baseLabel, efforts: new Set([effort]) });
      }
      continue;
    }

    if (!grouped.has(rawId)) {
      grouped.set(rawId, { id: rawId, label: rawLabel, efforts: null });
    }
  }

  return Array.from(grouped.values()).map((entry) => {
    if (entry.efforts) {
      return {
        id: entry.id,
        label: entry.label,
        reasoningEfforts: sortAgyEfforts(entry.efforts),
      };
    }
    // When agy expands variants for effort-capable models, any remaining row (such as
    // Orchestrator) rejects `--effort`, so mark it explicitly empty.
    if (sawEffortVariant) {
      return { id: entry.id, label: entry.label, reasoningEfforts: [] };
    }
    return { id: entry.id, label: entry.label };
  });
}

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

    const parsed = parseAgyModelList(stdout);
    if (parsed.length > 0) {
      cachedAgyModels = parsed;
      return { models: parsed, live: true };
    }

    const cleaned = stripAnsi(stdout)
      .split(/\r?\n/)
      .map((line) => (line.split('\r').pop() ?? '').trim())
      .filter(Boolean);
    return {
      models: FALLBACK_AGY_MODELS,
      live: false,
      error: redactSecrets(cleaned.join(' ')) || 'No models returned by agy',
    };
  } catch (err) {
    return {
      models: FALLBACK_AGY_MODELS,
      live: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function getModelDisplayLabel(modelId: string, reasoningEffort?: string): string {
  const split = splitLegacyAgyModelId(modelId);
  const effectiveEffort = (reasoningEffort ?? '').trim().toLowerCase() || split.effort;
  const effortLabel = formatLevelLabel(effectiveEffort);

  const lookupPool = cachedAgyModels ?? FALLBACK_AGY_MODELS;
  let baseLabel: string;
  if (!split.model) {
    baseLabel = 'Antigravity CLI';
  } else {
    const matched =
      lookupPool.find((m) => m.id === split.model) ??
      FALLBACK_AGY_MODELS.find((m) => m.id === split.model);
    baseLabel = matched ? matched.label : split.model;
  }

  return effortLabel ? `${baseLabel} (${effortLabel})` : baseLabel;
}

/** The `result` event that ends `agy -p --output-format stream-json`. */
interface AgyResult {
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

interface AgyStepUpdate {
  step_index?: number;
  state?: string;
  step_type?: string;
  tool_name?: string;
  tool_info?: { parameters?: Record<string, unknown> };
  text_delta?: string;
}

function agyStepUpdate(event: Record<string, unknown>): AgyStepUpdate | null {
  return event.event === 'step_update' && event.step_update && typeof event.step_update === 'object'
    ? (event.step_update as AgyStepUpdate)
    : null;
}

function toAgyRunStep(update: AgyStepUpdate): CliRunStep {
  const params = update.tool_info?.parameters ?? {};
  const raw = params.CommandLine ?? params.Path ?? Object.values(params).find((v) => typeof v === 'string');
  const detail = typeof raw === 'string' && path.isAbsolute(raw) ? path.basename(raw) : raw;
  return toRunStep(update.tool_name ?? 'tool', detail);
}

/** Reads live progress. Each step is announced when it starts; reply text arrives in pieces. */
export function createAgyProgressReader(): (event: Record<string, unknown>) => CliProgressEvent[] {
  let textStep: number | undefined;
  return (event) => {
    const update = agyStepUpdate(event);
    if (update?.step_type === 'tool' && update.state === 'ACTIVE') {
      const step = toAgyRunStep(update);
      return [{ type: 'step', tool: step.tool, detail: step.detail }];
    }
    if (update?.step_type === 'agent_response' && update.text_delta) {
      const start = update.step_index !== textStep;
      textStep = update.step_index;
      return [{ type: 'text', text: update.text_delta, start }];
    }
    return [];
  };
}

/** Parses `agy -p --output-format stream-json`: one event per line, ending with a `result`. */
export function parseAgyStreamJson(stdout: string): {
  conversationId?: string;
  result?: AgyResult;
  toolCalls: number;
  steps: CliRunStep[];
} {
  let conversationId: string | undefined;
  let result: AgyResult | undefined;
  const steps: CliRunStep[] = [];
  const seenTools = new Set<number | undefined>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (typeof event.conversation_id === 'string') conversationId ??= event.conversation_id;
    if (event.event === 'result' && event.result && typeof event.result === 'object') {
      result = event.result as AgyResult;
      conversationId ??= result.conversation_id;
    }
    const update = agyStepUpdate(event);
    if (update?.step_type === 'tool' && !seenTools.has(update.step_index)) {
      seenTools.add(update.step_index);
      addRunStep(steps, toAgyRunStep(update));
    }
  }
  return { conversationId, result, toolCalls: seenTools.size, steps };
}

export async function runAgyWorkspacePrompt(options: {
  cwd: string;
  prompt: string;
  model?: string;
  reasoningEffort?: string;
  agyCliPath?: string | null;
  timeoutMs?: number;
  logLabel?: string;
  details?: CliRunDetails;
  /** Photos in `cwd`. agy has no flag to attach them, so the prompt has it open the files. */
  imagePaths?: string[];
} & CliRunControls): Promise<{ response: string; conversationId?: string; durationSeconds?: number }> {
  const agyBin = resolveAgyCliPath(options.agyCliPath) ?? 'agy';
  const useSandbox = !['false', '0'].includes((process.env.AGY_SANDBOX || '').trim().toLowerCase());
  const skipPermissions = ['true', '1'].includes(
    (process.env.AGY_DANGEROUSLY_SKIP_PERMISSIONS || '').trim().toLowerCase()
  );

  const args = ['--output-format', 'stream-json', '--disable-slash-commands'];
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
  args.push('--print-timeout', `${printTimeoutSeconds}s`);

  const split = splitLegacyAgyModelId(options.model ?? '');
  const trimmedModel = split.model;
  let trimmedEffort = (options.reasoningEffort ?? '').trim().toLowerCase() || split.effort;
  if (trimmedModel && trimmedEffort && cachedAgyModels) {
    const known = cachedAgyModels.find((m) => m.id === trimmedModel);
    if (known?.reasoningEfforts && known.reasoningEfforts.length === 0) {
      trimmedEffort = '';
    }
  }

  if (trimmedModel) {
    args.push('--model', trimmedModel);
  }
  if (trimmedEffort) {
    args.push('--effort', trimmedEffort);
  }
  const prompt = options.imagePaths?.length
    ? `Open each of these image files in the current folder with your file viewing tool, once: ${options.imagePaths.map((p) => path.basename(p)).join(', ')}. Do not run commands or scripts.\n\n${options.prompt}`
    : options.prompt;
  args.push('-p', prompt);

  const label = options.logLabel || 'coach workspace turn';
  const modelTag = trimmedModel || 'default';
  const effortTag = trimmedEffort ? ` effort=${trimmedEffort}` : '';
  console.log(
    `[agy] Running ${label} with model=${modelTag}${effortTag} in ${path.basename(options.cwd)}...`
  );
  const { stdout, stderr, code } = await runCliCommand({
    bin: agyBin,
    args,
    timeoutMs,
    env: buildSafeChildEnv(),
    cwd: options.cwd,
    label: 'Antigravity CLI',
    signal: options.signal,
    onLine: progressLineReader(createAgyProgressReader(), options.onProgress),
    onOutput: (stdout) => {
      if (!options.details) return;
      const { conversationId, toolCalls, steps } = parseAgyStreamJson(stdout);
      Object.assign(options.details, { stats: { toolCalls }, steps, externalId: conversationId });
    },
  });

  const { result: envelope, toolCalls } = parseAgyStreamJson(stdout);
  if (!envelope) {
    throw new Error(
      `Antigravity CLI exited (${code}) without a result. stderr: ${stderr.trim() || '(empty)'} stdout: ${stdout.trim().slice(0, 300)}`
    );
  }

  if (envelope.status && envelope.status !== 'SUCCESS') {
    throw new Error(
      `Antigravity CLI returned status ${envelope.status}: ${envelope.error || envelope.response || 'Unknown error'}`
    );
  }

  // A denied tool ends the turn early but agy still reports SUCCESS, so the coach's
  // output files are missing. Usually auto mode fell back to default because its
  // sandbox could not start (no user namespaces), which agy warns about on stderr.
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
        ` If its sandbox cannot start, load the AppArmor profile in DEPLOY.md ("Agent sandbox in Docker"), or set AGY_SANDBOX=false and AGY_DANGEROUSLY_SKIP_PERMISSIONS=true.`
    );
  }

  // agy's input_tokens leaves out the ones read from cache.
  const uncachedInputTokens = readTokenCount(envelope.usage?.input_tokens);
  const cachedInputTokens = readTokenCount(envelope.usage?.cache_read_tokens);
  const stats: CliRunStats = {
    durationSeconds: envelope.duration_seconds,
    toolCalls,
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
