import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiProviderMode,
  HarnessInfo,
  HarnessInstallSource,
  HarnessJobAction,
  HarnessJobState,
  HarnessesStatusResponse,
} from '../../shared/types.js';
import {
  getStoredCliPath,
  saveAiProvider,
  saveCliPathForProvider,
  SUPPORTED_AI_PROVIDERS,
} from '../db.js';
import { resolveAgyCliPath } from './agyCli.js';
import { resolveClaudeCliPath } from './claudeCli.js';
import {
  buildSafeChildEnv,
  getManagedHarnessesBinDir,
  getManagedHarnessesDir,
  isExistingFile,
  isPathInsideDir,
  isRunningInDocker,
  killCliProcess,
  redactSecrets,
  runCliCommand,
  spawnCliProcess,
  stripAnsi,
} from './cliRuntime.js';
import { resolveCodexCliPath } from './codexCli.js';
import { resolvePiCliPath } from './piCli.js';

interface HarnessSpec {
  provider: AiProviderMode;
  cliName: 'agy' | 'codex' | 'pi' | 'claude';
  displayName: string;
  envVarName: 'AGY_CLI_PATH' | 'CODEX_CLI_PATH' | 'PI_CLI_PATH' | 'CLAUDE_CLI_PATH';
  kind: 'agy_script' | 'codex_script' | 'claude_script' | 'npm';
  npmPackage?: string;
  npmIgnoreScripts?: boolean;
}

const HARNESS_SPECS: Record<AiProviderMode, HarnessSpec> = {
  antigravity_cli: {
    provider: 'antigravity_cli',
    cliName: 'agy',
    displayName: 'Antigravity CLI',
    envVarName: 'AGY_CLI_PATH',
    kind: 'agy_script',
  },
  codex_cli: {
    provider: 'codex_cli',
    cliName: 'codex',
    displayName: 'Codex CLI',
    envVarName: 'CODEX_CLI_PATH',
    kind: 'codex_script',
  },
  pi_cli: {
    provider: 'pi_cli',
    cliName: 'pi',
    displayName: 'Pi Agent',
    envVarName: 'PI_CLI_PATH',
    kind: 'npm',
    npmPackage: '@earendil-works/pi-coding-agent',
    npmIgnoreScripts: true,
  },
  claude_cli: {
    provider: 'claude_cli',
    cliName: 'claude',
    displayName: 'Claude Code',
    envVarName: 'CLAUDE_CLI_PATH',
    kind: 'claude_script',
  },
};

const AGY_INSTALL_SCRIPT_URL = 'https://antigravity.google/cli/install.sh';
const CODEX_INSTALL_SCRIPT_URL = 'https://chatgpt.com/codex/install.sh';
const CODEX_LATEST_RELEASE_URL = 'https://releases.openai.com/codex/channels/latest';
const CLAUDE_INSTALL_SCRIPT_URL = 'https://claude.ai/install.sh';
/** Plain text: the version the installer fetches. */
const CLAUDE_LATEST_RELEASE_URL = 'https://downloads.claude.ai/claude-code-releases/latest';
const CODEX_GITHUB_LATEST_RELEASE_URL =
  'https://api.github.com/repos/openai/codex/releases/latest';
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;
const VERSION_TIMEOUT_MS = 5_000;
const LATEST_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_OUTPUT_TAIL_CHARS = 4_000;

export interface StreamingCommandRequest {
  bin: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
  timeoutMs: number;
  label: string;
  onOutput?: (chunk: string) => void;
}

export interface StreamingCommandResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

export type HarnessCommandRunner = (
  request: StreamingCommandRequest
) => Promise<StreamingCommandResult>;

const jobs = new Map<AiProviderMode, HarnessJobState>();
const versionCache = new Map<string, { mtimeMs: number; version: string | null }>();
const latestVersionCache = new Map<
  AiProviderMode,
  { fetchedAt: number; version: string | null }
>();

let customCommandRunner: HarnessCommandRunner | null = null;
let customLatestVersionFetcher:
  | ((providerOrPkg: string) => Promise<string | null>)
  | null = null;

export function setHarnessManagerTestHooks(hooks: {
  commandRunner?: HarnessCommandRunner | null;
  latestVersionFetcher?: ((providerOrPkg: string) => Promise<string | null>) | null;
}): void {
  if ('commandRunner' in hooks) {
    customCommandRunner = hooks.commandRunner ?? null;
  }
  if ('latestVersionFetcher' in hooks) {
    customLatestVersionFetcher = hooks.latestVersionFetcher ?? null;
  }
}

export function resetHarnessManagerStateForTests(): void {
  jobs.clear();
  versionCache.clear();
  latestVersionCache.clear();
  customCommandRunner = null;
  customLatestVersionFetcher = null;
}

export function isSupportedHarnessProvider(value: string): value is AiProviderMode {
  return (SUPPORTED_AI_PROVIDERS as readonly string[]).includes(value);
}

export function parseCliVersion(raw: string): string | null {
  const cleaned = stripAnsi(raw);
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    const semverMatch = line.match(/\bv?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/);
    if (semverMatch?.[1]) {
      return semverMatch[1];
    }
  }
  const first = lines[0];
  if (!first || first.length > 48) return null;
  if (/^(error|usage|warning|sh:|bash:|zsh:)/i.test(first)) return null;
  return first;
}

function parseSemverParts(
  version: string
): { core: [number, number, number]; prerelease: string[] } | null {
  const match = version
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/** Returns true when `latest` is strictly newer than `current` (semver comparison). */
export function isNewerVersion(latest: string | null, current: string | null): boolean {
  if (!latest || !current) return false;
  const a = parseSemverParts(latest);
  const b = parseSemverParts(current);
  if (!a || !b) return false;

  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) {
      return a.core[i] > b.core[i];
    }
  }

  // Same major.minor.patch: stable release > prerelease
  if (a.prerelease.length === 0 && b.prerelease.length > 0) return true;
  if (a.prerelease.length > 0 && b.prerelease.length === 0) return false;

  const maxLen = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < maxLen; i++) {
    const partA = a.prerelease[i];
    const partB = b.prerelease[i];
    if (partA === undefined) return false;
    if (partB === undefined) return true;
    if (partA === partB) continue;
    const numA = /^\d+$/.test(partA) ? Number(partA) : null;
    const numB = /^\d+$/.test(partB) ? Number(partB) : null;
    if (numA !== null && numB !== null) return numA > numB;
    if (numA !== null) return false;
    if (numB !== null) return true;
    return partA > partB;
  }

  return false;
}

function resolveProviderBinaryPath(provider: AiProviderMode): string | null {
  const stored = getStoredCliPath(provider);
  switch (provider) {
    case 'codex_cli':
      return resolveCodexCliPath(stored);
    case 'pi_cli':
      return resolvePiCliPath(stored);
    case 'antigravity_cli':
      return resolveAgyCliPath(stored);
    case 'claude_cli':
      return resolveClaudeCliPath(stored);
  }
}

function isManagedPath(resolvedPath: string): boolean {
  const harnessesDir = getManagedHarnessesDir();
  if (isPathInsideDir(resolvedPath, harnessesDir)) return true;
  try {
    const real = fs.realpathSync(resolvedPath);
    if (isPathInsideDir(real, harnessesDir)) return true;
  } catch {
    // ignore broken symlink or permission error
  }
  return false;
}

/**
 * Package managers and version managers that own an installation. A CLI's own updater would fight
 * them (Homebrew, mise), or cannot write (Nix), so SlopMiles leaves those updates to the athlete.
 */
const EXTERNAL_INSTALL_MANAGERS: ReadonlyArray<{ pattern: RegExp; hint: string }> = [
  { pattern: /\/nix\/store\//, hint: 'Installed with Nix: update it through your Nix configuration.' },
  {
    pattern: /\/(?:Cellar|Caskroom)\/|\/homebrew\/|\/linuxbrew\//i,
    hint: 'Installed with Homebrew: update it with `brew upgrade`.',
  },
  { pattern: /\/\.local\/share\/mise\/|\/mise\/installs\//, hint: 'Installed with mise: update it with `mise upgrade`.' },
  { pattern: /\/\.asdf\/installs\//, hint: 'Installed with asdf: update it with asdf.' },
  { pattern: /\/\.volta\//, hint: 'Installed with Volta: update it with `volta install`.' },
  { pattern: /\/\.proto\/tools\//, hint: 'Installed with proto: update it with `proto install`.' },
];

/** Why SlopMiles won't update an installation it doesn't own, judged from its real path. */
export function describeExternalInstallManager(resolvedPath: string): string | null {
  let real = resolvedPath;
  try {
    real = fs.realpathSync(resolvedPath);
  } catch {
    // judge the path as given
  }
  // The real path, not the link: a native install linked into /opt/homebrew/bin is still its own.
  return EXTERNAL_INSTALL_MANAGERS.find(({ pattern }) => pattern.test(real))?.hint ?? null;
}

function isWritableFile(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function readManagedNpmVersion(spec: HarnessSpec): string | null {
  if (spec.kind !== 'npm' || !spec.npmPackage) return null;
  try {
    const pkgJsonPath = path.join(
      getManagedHarnessesDir(),
      spec.cliName,
      'node_modules',
      ...spec.npmPackage.split('/'),
      'package.json'
    );
    if (!fs.existsSync(pkgJsonPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version.trim()
      ? parsed.version.trim()
      : null;
  } catch {
    return null;
  }
}

function readManagedCodexVersion(): string | null {
  try {
    const pkgJsonPath = path.join(
      getManagedHarnessesDir(),
      'codex',
      'packages',
      'standalone',
      'current',
      'codex-package.json'
    );
    if (!fs.existsSync(pkgJsonPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version.trim()
      ? parsed.version.trim()
      : null;
  } catch {
    return null;
  }
}

async function detectInstalledVersion(
  spec: HarnessSpec,
  resolvedPath: string,
  source: HarnessInstallSource
): Promise<string | null> {
  if (source === 'managed' && spec.kind === 'npm') {
    const pkgVersion = readManagedNpmVersion(spec);
    if (pkgVersion) return pkgVersion;
  }
  if (source === 'managed' && spec.kind === 'codex_script') {
    const codexPkgVersion = readManagedCodexVersion();
    if (codexPkgVersion) return codexPkgVersion;
  }

  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(resolvedPath).mtimeMs;
  } catch {
    return null;
  }

  const cached = versionCache.get(resolvedPath);
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.version;
  }

  try {
    const result = customCommandRunner
      ? await customCommandRunner({
          bin: resolvedPath,
          args: ['--version'],
          env: buildSafeChildEnv(),
          timeoutMs: VERSION_TIMEOUT_MS,
          label: `${spec.displayName} --version`,
        })
      : await runCliCommand({
          bin: resolvedPath,
          args: ['--version'],
          timeoutMs: VERSION_TIMEOUT_MS,
          env: buildSafeChildEnv(),
          label: `${spec.displayName} --version`,
        });

    const parsed = parseCliVersion(`${result.stdout}\n${result.stderr}`);
    versionCache.set(resolvedPath, { mtimeMs, version: parsed });
    return parsed;
  } catch {
    versionCache.set(resolvedPath, { mtimeMs, version: null });
    return null;
  }
}

async function fetchNpmLatestVersion(npmPackage: string): Promise<string | null> {
  if (customLatestVersionFetcher) {
    return customLatestVersionFetcher(npmPackage);
  }
  try {
    const url = `https://registry.npmjs.org/${encodeURIComponent(npmPackage)}/latest`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: unknown };
    return typeof data.version === 'string' && data.version.trim() ? data.version.trim() : null;
  } catch {
    return null;
  }
}

async function fetchCodexLatestVersion(): Promise<string | null> {
  if (customLatestVersionFetcher) {
    return customLatestVersionFetcher('codex_cli');
  }
  for (const url of [CODEX_LATEST_RELEASE_URL, CODEX_GITHUB_LATEST_RELEASE_URL]) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(6_000),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { tag_name?: unknown; version?: unknown };
      if (typeof data.version === 'string' && data.version.trim()) {
        return data.version.trim().replace(/^v/, '');
      }
      if (typeof data.tag_name === 'string' && data.tag_name.trim()) {
        const normalized = data.tag_name.trim().replace(/^rust-v/, '').replace(/^v/, '');
        if (normalized) return normalized;
      }
    } catch {
      // try fallback
    }
  }
  return null;
}

async function fetchClaudeLatestVersion(): Promise<string | null> {
  if (customLatestVersionFetcher) {
    return customLatestVersionFetcher('claude_cli');
  }
  try {
    const res = await fetch(CLAUDE_LATEST_RELEASE_URL, { signal: AbortSignal.timeout(6_000) });
    if (!res.ok) return null;
    const version = (await res.text()).trim();
    return /^\d+\.\d+\.\d+/.test(version) ? version : null;
  } catch {
    return null;
  }
}

async function getLatestVersion(
  spec: HarnessSpec,
  forceRefresh: boolean
): Promise<string | null> {
  const supportsRemoteCheck =
    spec.kind === 'codex_script' ||
    spec.kind === 'claude_script' ||
    (spec.kind === 'npm' && Boolean(spec.npmPackage));
  if (!supportsRemoteCheck) {
    return null;
  }
  const cached = latestVersionCache.get(spec.provider);
  if (!forceRefresh) {
    if (cached && Date.now() - cached.fetchedAt < LATEST_CACHE_TTL_MS) {
      return cached.version;
    }
    return null;
  }
  const latest =
    spec.kind === 'codex_script'
      ? await fetchCodexLatestVersion()
      : spec.kind === 'claude_script'
        ? await fetchClaudeLatestVersion()
        : await fetchNpmLatestVersion(spec.npmPackage!);
  latestVersionCache.set(spec.provider, {
    fetchedAt: Date.now(),
    version: latest,
  });
  return latest;
}

function appendOutputTail(existing: string | undefined, chunk: string): string {
  const cleaned = stripAnsi(chunk);
  // The tail is shown in Settings; redact the whole of it so a secret split across chunks is caught.
  const combined = redactSecrets((existing ?? '') + cleaned);
  if (combined.length <= MAX_OUTPUT_TAIL_CHARS) return combined;
  return combined.slice(combined.length - MAX_OUTPUT_TAIL_CHARS);
}

function runStreamingCommand(
  request: StreamingCommandRequest
): Promise<StreamingCommandResult> {
  if (customCommandRunner) {
    return customCommandRunner(request);
  }

  const { bin, args, env, cwd, timeoutMs, label, onOutput } = request;
  return new Promise((resolve, reject) => {
    const child = spawnCliProcess(bin, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killCliProcess(child, 'SIGTERM');
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    const cleanup = () => clearTimeout(timer);

    child.stdout?.on('data', (buf: Buffer) => {
      const text = buf.toString('utf8');
      stdout += text;
      onOutput?.(text);
    });

    child.stderr?.on('data', (buf: Buffer) => {
      const text = buf.toString('utf8');
      stderr += text;
      onOutput?.(text);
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
  });
}

function atomicReplaceSymlink(linkPath: string, targetPath: string): void {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  const tmpLink = `${linkPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.symlinkSync(targetPath, tmpLink);
    fs.renameSync(tmpLink, linkPath);
  } catch (err) {
    try {
      fs.rmSync(tmpLink, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

function atomicInstallBinary(sourcePath: string, destPath: string): void {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.copyFileSync(sourcePath, tmpPath);
    fs.chmodSync(tmpPath, 0o755);
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

function summarizeCommandFailure(label: string, result: StreamingCommandResult): string {
  const combined = stripAnsi(`${result.stderr}\n${result.stdout}`)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const lastLine = combined[combined.length - 1];
  return lastLine
    ? `${label} failed (exit ${result.code ?? '?'}): ${lastLine}`
    : `${label} failed (exit ${result.code ?? '?'})`;
}

async function installNpmHarness(
  spec: HarnessSpec,
  onOutput: (chunk: string) => void
): Promise<string> {
  if (!spec.npmPackage) {
    throw new Error(`No npm package configured for ${spec.displayName}`);
  }
  const harnessesDir = getManagedHarnessesDir();
  const binDir = getManagedHarnessesBinDir();
  const prefixDir = path.join(harnessesDir, spec.cliName);
  const npmCacheDir = path.join(harnessesDir, '.npm-cache');

  fs.mkdirSync(prefixDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(npmCacheDir, { recursive: true });

  const pkgJsonPath = path.join(prefixDir, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) {
    fs.writeFileSync(pkgJsonPath, JSON.stringify({ private: true }, null, 2) + '\n', 'utf8');
  }

  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const args = ['install', '--prefix', prefixDir, '--no-audit', '--no-fund'];
  if (spec.npmIgnoreScripts) {
    args.push('--ignore-scripts');
  }
  args.push(`${spec.npmPackage}@latest`);

  const env: NodeJS.ProcessEnv = {
    ...buildSafeChildEnv(),
    npm_config_cache: npmCacheDir,
    npm_config_update_notifier: 'false',
  };

  onOutput(`$ ${npmBin} ${args.join(' ')}\n`);
  const result = await runStreamingCommand({
    bin: npmBin,
    args,
    env,
    cwd: prefixDir,
    timeoutMs: INSTALL_TIMEOUT_MS,
    label: `Install ${spec.displayName}`,
    onOutput,
  });

  if (result.code !== 0) {
    throw new Error(summarizeCommandFailure(`Installing ${spec.displayName}`, result));
  }

  const installedBin = path.join(prefixDir, 'node_modules', '.bin', spec.cliName);
  if (!isExistingFile(installedBin)) {
    throw new Error(
      `Installed ${spec.npmPackage}, but binary was not found at ${installedBin}`
    );
  }

  const managedBinLink = path.join(binDir, spec.cliName);
  const relativeTarget = path.relative(binDir, installedBin);
  atomicReplaceSymlink(managedBinLink, relativeTarget);
  return managedBinLink;
}

async function installCodexHarness(onOutput: (chunk: string) => void): Promise<string> {
  const harnessesDir = getManagedHarnessesDir();
  const binDir = getManagedHarnessesBinDir();
  const codexRootDir = path.join(harnessesDir, 'codex');
  const stagingRoot = path.join(harnessesDir, '.staging');
  const stagingHome = path.join(
    stagingRoot,
    `codex-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  );

  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(codexRootDir, { recursive: true });
  fs.mkdirSync(stagingHome, { recursive: true });

  const baseEnv = buildSafeChildEnv();
  const pathWithManagedBin = baseEnv.PATH ? `${binDir}${path.delimiter}${baseEnv.PATH}` : binDir;
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    HOME: stagingHome,
    PATH: pathWithManagedBin,
    CODEX_INSTALL_DIR: binDir,
    CODEX_HOME: codexRootDir,
    CODEX_NON_INTERACTIVE: '1',
  };

  try {
    onOutput(`$ curl -fsSL ${CODEX_INSTALL_SCRIPT_URL} | sh\n`);
    const result = await runStreamingCommand({
      bin: 'sh',
      args: ['-c', `curl -fsSL ${CODEX_INSTALL_SCRIPT_URL} | sh`],
      env,
      cwd: stagingHome,
      timeoutMs: INSTALL_TIMEOUT_MS,
      label: 'Install Codex CLI',
      onOutput,
    });

    if (result.code !== 0) {
      throw new Error(summarizeCommandFailure('Installing Codex CLI', result));
    }

    const managedBin = path.join(binDir, 'codex');
    if (!isExistingFile(managedBin)) {
      throw new Error(
        `Codex installer finished, but codex binary was not found at ${managedBin}`
      );
    }

    return managedBin;
  } finally {
    try {
      fs.rmSync(stagingHome, { recursive: true, force: true });
    } catch {
      // ignore staging cleanup errors
    }
  }
}

function findAgyBinaryInStaging(stagingHome: string): string | null {
  const candidates = [
    path.join(stagingHome, '.local', 'bin', 'agy'),
    path.join(stagingHome, 'bin', 'agy'),
  ];
  for (const candidate of candidates) {
    if (isExistingFile(candidate)) return candidate;
  }
  return null;
}

async function installAgyHarness(onOutput: (chunk: string) => void): Promise<string> {
  const harnessesDir = getManagedHarnessesDir();
  const binDir = getManagedHarnessesBinDir();
  const stagingRoot = path.join(harnessesDir, '.staging');
  const stagingHome = path.join(
    stagingRoot,
    `agy-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  );
  fs.mkdirSync(stagingHome, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  const env: NodeJS.ProcessEnv = {
    ...buildSafeChildEnv(),
    HOME: stagingHome,
    XDG_CONFIG_HOME: path.join(stagingHome, '.config'),
    XDG_CACHE_HOME: path.join(stagingHome, '.cache'),
    XDG_DATA_HOME: path.join(stagingHome, '.local', 'share'),
  };

  try {
    onOutput(`$ curl -fsSL ${AGY_INSTALL_SCRIPT_URL} | bash\n`);
    const result = await runStreamingCommand({
      bin: 'bash',
      args: ['-c', `curl -fsSL ${AGY_INSTALL_SCRIPT_URL} | bash`],
      env,
      cwd: stagingHome,
      timeoutMs: INSTALL_TIMEOUT_MS,
      label: 'Install Antigravity CLI',
      onOutput,
    });

    if (result.code !== 0) {
      throw new Error(summarizeCommandFailure('Installing Antigravity CLI', result));
    }

    const stagedBinary = findAgyBinaryInStaging(stagingHome);
    if (!stagedBinary) {
      throw new Error(
        `Antigravity installer finished, but agy binary was not found under ${stagingHome}/.local/bin/agy`
      );
    }

    const managedBin = path.join(binDir, 'agy');
    atomicInstallBinary(stagedBinary, managedBin);
    return managedBin;
  } finally {
    try {
      fs.rmSync(stagingHome, { recursive: true, force: true });
    } catch {
      // ignore staging cleanup errors
    }
  }
}

/**
 * Runs Anthropic's installer with a staging home, then copies the binary it installed into the
 * managed bin folder. The binary is copied as published, unmodified.
 */
async function installClaudeHarness(onOutput: (chunk: string) => void): Promise<string> {
  const harnessesDir = getManagedHarnessesDir();
  const binDir = getManagedHarnessesBinDir();
  const stagingHome = path.join(
    harnessesDir,
    '.staging',
    `claude-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  );
  fs.mkdirSync(stagingHome, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  const env: NodeJS.ProcessEnv = {
    ...buildSafeChildEnv(),
    HOME: stagingHome,
    XDG_CONFIG_HOME: path.join(stagingHome, '.config'),
    XDG_CACHE_HOME: path.join(stagingHome, '.cache'),
    XDG_DATA_HOME: path.join(stagingHome, '.local', 'share'),
  };

  try {
    onOutput(`$ curl -fsSL ${CLAUDE_INSTALL_SCRIPT_URL} | bash\n`);
    const result = await runStreamingCommand({
      bin: 'bash',
      args: ['-c', `curl -fsSL ${CLAUDE_INSTALL_SCRIPT_URL} | bash`],
      env,
      cwd: stagingHome,
      timeoutMs: INSTALL_TIMEOUT_MS,
      label: 'Install Claude Code',
      onOutput,
    });

    if (result.code !== 0) {
      throw new Error(summarizeCommandFailure('Installing Claude Code', result));
    }

    // The installer links ~/.local/bin/claude to the versioned binary it downloaded.
    const launcher = path.join(stagingHome, '.local', 'bin', 'claude');
    let stagedBinary: string | null = null;
    try {
      stagedBinary = fs.realpathSync(launcher);
    } catch {
      stagedBinary = null;
    }
    if (!stagedBinary || !isExistingFile(stagedBinary)) {
      throw new Error(
        `Claude Code installer finished, but the claude binary was not found at ${launcher}`
      );
    }

    const managedBin = path.join(binDir, 'claude');
    atomicInstallBinary(stagedBinary, managedBin);
    return managedBin;
  } finally {
    try {
      fs.rmSync(stagingHome, { recursive: true, force: true });
    } catch {
      // ignore staging cleanup errors
    }
  }
}

/** A copy SlopMiles installed is reinstalled; one installed outside it updates itself. */
async function updateClaudeHarness(
  resolvedPath: string,
  source: HarnessInstallSource,
  onOutput: (chunk: string) => void
): Promise<string> {
  if (source === 'managed') return installClaudeHarness(onOutput);
  onOutput(`$ ${resolvedPath} update\n`);
  const result = await runStreamingCommand({
    bin: resolvedPath,
    args: ['update'],
    env: buildSafeChildEnv(),
    timeoutMs: INSTALL_TIMEOUT_MS,
    label: 'Update Claude Code',
    onOutput,
  });
  if (result.code !== 0) {
    throw new Error(summarizeCommandFailure('Updating Claude Code', result));
  }
  return resolvedPath;
}

async function updateAgyHarness(
  resolvedPath: string,
  source: HarnessInstallSource,
  onOutput: (chunk: string) => void
): Promise<string> {
  onOutput(`$ ${resolvedPath} update\n`);
  const updateResult = await runStreamingCommand({
    bin: resolvedPath,
    args: ['update'],
    env: buildSafeChildEnv(),
    timeoutMs: INSTALL_TIMEOUT_MS,
    label: 'Update Antigravity CLI',
    onOutput,
  });

  if (updateResult.code === 0) {
    return resolvedPath;
  }

  if (source === 'managed') {
    onOutput('\nDirect update did not succeed; reinstalling latest Antigravity CLI...\n');
    return installAgyHarness(onOutput);
  }

  throw new Error(summarizeCommandFailure('Updating Antigravity CLI', updateResult));
}

function clearConflictingStoredPath(provider: AiProviderMode, managedPath: string): void {
  const stored = getStoredCliPath(provider);
  if (stored && path.resolve(stored) !== path.resolve(managedPath)) {
    saveCliPathForProvider(provider, '');
  }
}

export async function getHarnessInfo(
  provider: AiProviderMode,
  options?: { checkUpdates?: boolean }
): Promise<HarnessInfo> {
  const spec = HARNESS_SPECS[provider];
  const resolvedPath = resolveProviderBinaryPath(provider);
  const installed = resolvedPath !== null;
  const source: HarnessInstallSource = !resolvedPath
    ? 'none'
    : isManagedPath(resolvedPath)
      ? 'managed'
      : 'system';

  const [version, latestVersion] = await Promise.all([
    resolvedPath ? detectInstalledVersion(spec, resolvedPath, source) : Promise.resolve(null),
    getLatestVersion(spec, Boolean(options?.checkUpdates)),
  ]);

  const updateAvailable =
    installed && latestVersion !== null && isNewerVersion(latestVersion, version);

  // A system copy updates in place only through the CLI's own updater, and only when no package
  // manager owns it and the file is writable (a read-only install can't be one SlopMiles may change).
  const externalManagerHint =
    source === 'system' && resolvedPath ? describeExternalInstallManager(resolvedPath) : null;
  const canUpdate =
    installed &&
    (source === 'managed' ||
      ((spec.kind === 'agy_script' || spec.kind === 'claude_script') &&
        resolvedPath !== null &&
        externalManagerHint === null &&
        isWritableFile(resolvedPath)));
  const manualUpdateHint = installed && !canUpdate ? externalManagerHint : null;

  const canInstallManaged = !installed || source !== 'managed';
  const canUninstall = installed && source === 'managed';
  const job = jobs.get(provider) ?? null;

  return {
    provider,
    cliName: spec.cliName,
    displayName: spec.displayName,
    installed,
    source,
    path: resolvedPath,
    version,
    latestVersion,
    updateAvailable,
    canUpdate,
    canInstallManaged,
    canUninstall,
    ...(manualUpdateHint ? { manualUpdateHint } : {}),
    job: job ? { ...job } : null,
  };
}

export async function getHarnessesStatus(options?: {
  checkUpdates?: boolean;
}): Promise<HarnessesStatusResponse> {
  const harnesses = await Promise.all(
    SUPPORTED_AI_PROVIDERS.map((provider) => getHarnessInfo(provider, options))
  );
  return {
    harnesses,
    harnessesDir: getManagedHarnessesDir(),
    inDocker: isRunningInDocker(),
    checkedAt: new Date().toISOString(),
  };
}

export async function startHarnessJob(
  provider: AiProviderMode,
  action: HarnessJobAction,
  options?: { selectAfterInstall?: boolean }
): Promise<{ started: boolean; harness: HarnessInfo }> {
  const spec = HARNESS_SPECS[provider];
  const existing = jobs.get(provider);
  if (existing && existing.status === 'running') {
    const harness = await getHarnessInfo(provider);
    return { started: false, harness };
  }

  const currentInfo = await getHarnessInfo(provider);
  if (action === 'update' && !currentInfo.canUpdate) {
    throw new Error(
      currentInfo.installed
        ? `${spec.displayName} is installed on the system at ${currentInfo.path} and cannot be updated in place. ${currentInfo.manualUpdateHint ?? 'Install a SlopMiles-managed copy instead.'}`
        : `${spec.displayName} is not installed yet.`
    );
  }

  const job: HarnessJobState = {
    action,
    status: 'running',
    startedAt: new Date().toISOString(),
    message:
      action === 'install'
        ? `Installing ${spec.displayName}...`
        : `Updating ${spec.displayName}...`,
    outputTail: '',
  };
  jobs.set(provider, job);

  const onOutput = (chunk: string) => {
    job.outputTail = appendOutputTail(job.outputTail, chunk);
  };

  void (async () => {
    try {
      let targetPath: string;
      if (spec.kind === 'npm') {
        targetPath = await installNpmHarness(spec, onOutput);
        clearConflictingStoredPath(provider, targetPath);
      } else if (spec.kind === 'codex_script') {
        targetPath = await installCodexHarness(onOutput);
        clearConflictingStoredPath(provider, targetPath);
      } else if (spec.kind === 'claude_script') {
        targetPath =
          action === 'update' && currentInfo.path
            ? await updateClaudeHarness(currentInfo.path, currentInfo.source, onOutput)
            : await installClaudeHarness(onOutput);
        if (action === 'install' || currentInfo.source === 'managed') {
          clearConflictingStoredPath(provider, targetPath);
        }
      } else if (action === 'update' && currentInfo.path) {
        targetPath = await updateAgyHarness(currentInfo.path, currentInfo.source, onOutput);
        if (currentInfo.source === 'managed') {
          clearConflictingStoredPath(provider, targetPath);
        }
      } else {
        targetPath = await installAgyHarness(onOutput);
        clearConflictingStoredPath(provider, targetPath);
      }

      versionCache.delete(targetPath);
      if (currentInfo.path) versionCache.delete(currentInfo.path);

      if (action === 'install' && options?.selectAfterInstall) {
        saveAiProvider(provider);
      }

      const updated = await getHarnessInfo(provider, {
        checkUpdates: spec.kind !== 'agy_script',
      });
      const versionTag = updated.version ? ` (v${updated.version})` : '';

      job.status = 'success';
      job.finishedAt = new Date().toISOString();
      job.message =
        action === 'install'
          ? `Installed ${spec.displayName}${versionTag}.`
          : `Updated ${spec.displayName}${versionTag}.`;
      console.log(`[harnesses] ${job.message}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      job.status = 'error';
      job.finishedAt = new Date().toISOString();
      job.error = message;
      job.message = message;
      console.error(`[harnesses] ${spec.displayName} ${action} failed:`, message);
    }
  })();

  const harness = await getHarnessInfo(provider);
  return { started: true, harness };
}

export async function uninstallManagedHarness(provider: AiProviderMode): Promise<HarnessInfo> {
  const spec = HARNESS_SPECS[provider];
  const existing = jobs.get(provider);
  if (existing && existing.status === 'running') {
    throw new Error(`Wait for the active ${spec.displayName} operation to finish first.`);
  }

  const info = await getHarnessInfo(provider);
  if (!info.canUninstall) {
    throw new Error(
      info.installed
        ? `${spec.displayName} is managed outside SlopMiles and cannot be removed from here.`
        : `${spec.displayName} is not installed.`
    );
  }

  const harnessesDir = getManagedHarnessesDir();
  const binDir = getManagedHarnessesBinDir();
  const managedBin = path.join(binDir, spec.cliName);
  fs.rmSync(managedBin, { force: true });
  if (spec.kind === 'codex_script') {
    fs.rmSync(path.join(binDir, 'codex-code-mode-host'), { force: true });
  }
  if (spec.kind === 'npm' || spec.kind === 'codex_script') {
    const managedSubdir = path.join(harnessesDir, spec.cliName);
    if (isPathInsideDir(managedSubdir, harnessesDir)) {
      fs.rmSync(managedSubdir, { recursive: true, force: true });
    }
  }

  if (info.path) versionCache.delete(info.path);
  versionCache.delete(managedBin);
  jobs.delete(provider);
  return getHarnessInfo(provider);
}

/** Exposes a helper for tests to wait until a running harness job finishes. */
export async function waitForHarnessJobForTests(
  provider: AiProviderMode,
  timeoutMs = 5_000
): Promise<HarnessJobState | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = jobs.get(provider) ?? null;
    if (!job || job.status !== 'running') return job;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return jobs.get(provider) ?? null;
}
