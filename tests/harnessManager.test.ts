import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-harness-test-'));
const harnessDir = path.join(tmpDir, 'harnesses');
process.env.DATA_DIR = path.join(tmpDir, 'data');
process.env.HARNESS_DIR = harnessDir;
delete process.env.AGY_CLI_PATH;
delete process.env.CODEX_CLI_PATH;
delete process.env.PI_CLI_PATH;
delete process.env.CLAUDE_CLI_PATH;
delete process.env.AI_PROVIDER;

const db = await import('../server/db.js');
const harnessManager = await import('../server/services/harnessManager.js');

after(() => {
  harnessManager.resetHarnessManagerStateForTests();
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  harnessManager.resetHarnessManagerStateForTests();
  fs.rmSync(harnessDir, { recursive: true, force: true });
  db.saveAgyCliPath('');
  db.saveCodexCliPath('');
  db.savePiCliPath('');
  db.saveClaudeCliPath('');
});

function writeFakeNpmInstall(
  prefixDir: string,
  pkgName: string,
  binName: string,
  version: string
): void {
  const pkgDir = path.join(prefixDir, 'node_modules', ...pkgName.split('/'));
  const binDir = path.join(prefixDir, 'node_modules', '.bin');
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({ name: pkgName, version }, null, 2),
    'utf8'
  );
  const binPath = path.join(binDir, binName);
  fs.writeFileSync(binPath, `#!/bin/sh\necho "${binName} ${version}"\n`, 'utf8');
  fs.chmodSync(binPath, 0o755);
}

function writeFakeCodexInstall(
  installDir: string,
  codexHome: string,
  version: string
): void {
  const releaseDir = path.join(codexHome, 'packages', 'standalone', 'releases', `${version}-linux-x64`);
  const releaseBinDir = path.join(releaseDir, 'bin');
  const currentLink = path.join(codexHome, 'packages', 'standalone', 'current');
  fs.mkdirSync(releaseBinDir, { recursive: true });
  fs.mkdirSync(installDir, { recursive: true });
  fs.writeFileSync(
    path.join(releaseDir, 'codex-package.json'),
    JSON.stringify({ version, entrypoint: 'bin/codex' }, null, 2),
    'utf8'
  );
  const binPath = path.join(releaseBinDir, 'codex');
  fs.writeFileSync(binPath, `#!/bin/sh\necho "codex-cli ${version}"\n`, 'utf8');
  fs.chmodSync(binPath, 0o755);
  const hostBinPath = path.join(releaseBinDir, 'codex-code-mode-host');
  fs.writeFileSync(hostBinPath, '#!/bin/sh\n', 'utf8');
  fs.chmodSync(hostBinPath, 0o755);

  fs.rmSync(currentLink, { force: true });
  fs.symlinkSync(releaseDir, currentLink);
  fs.rmSync(path.join(installDir, 'codex'), { force: true });
  fs.symlinkSync(path.join(currentLink, 'bin', 'codex'), path.join(installDir, 'codex'));
  fs.rmSync(path.join(installDir, 'codex-code-mode-host'), { force: true });
  fs.symlinkSync(
    path.join(currentLink, 'bin', 'codex-code-mode-host'),
    path.join(installDir, 'codex-code-mode-host')
  );
}

describe('harnessManager version utilities', () => {
  it('parses version strings from CLI output', () => {
    assert.equal(harnessManager.parseCliVersion('1.5.30\n'), '1.5.30');
    assert.equal(harnessManager.parseCliVersion('codex-cli 0.104.0\n'), '0.104.0');
    assert.equal(harnessManager.parseCliVersion('\x1b[32mpi v0.35.2-beta.1\x1b[0m\n'), '0.35.2-beta.1');
    assert.equal(harnessManager.parseCliVersion('Error: command not found\n'), null);
  });

  it('compares semver versions accurately', () => {
    assert.equal(harnessManager.isNewerVersion('0.105.0', '0.104.0'), true);
    assert.equal(harnessManager.isNewerVersion('0.104.0', '0.104.0'), false);
    assert.equal(harnessManager.isNewerVersion('0.103.9', '0.104.0'), false);
    assert.equal(harnessManager.isNewerVersion('1.0.0', '1.0.0-rc.1'), true);
    assert.equal(harnessManager.isNewerVersion('1.0.0-rc.2', '1.0.0-rc.1'), true);
    assert.equal(harnessManager.isNewerVersion('1.0.0-rc.1', '1.0.0'), false);
    assert.equal(harnessManager.isNewerVersion(null, '1.0.0'), false);
  });
});

describe('harnessManager install, update, and uninstall', () => {
  it('installs, checks updates, updates, and uninstalls a managed npm harness (pi)', async () => {
    let installedVersion = '0.40.0';
    let latestVersion = '0.40.0';
    const recordedCalls: Array<{ bin: string; args: string[] }> = [];

    harnessManager.setHarnessManagerTestHooks({
      latestVersionFetcher: async (pkg) =>
        pkg === '@earendil-works/pi-coding-agent' ? latestVersion : null,
      commandRunner: async (req) => {
        recordedCalls.push({ bin: req.bin, args: req.args });
        if (req.args.includes('install')) {
          const prefixIndex = req.args.indexOf('--prefix');
          const prefixDir = req.args[prefixIndex + 1];
          assert.ok(prefixDir, 'npm install should pass --prefix');
          assert.ok(
            req.args.includes('--ignore-scripts'),
            'pi install should pass --ignore-scripts'
          );
          writeFakeNpmInstall(
            prefixDir,
            '@earendil-works/pi-coding-agent',
            'pi',
            installedVersion
          );
          req.onOutput?.(`added 1 package (${installedVersion})\n`);
          return { stdout: `added 1 package\n`, stderr: '', code: 0 };
        }
        return { stdout: `${installedVersion}\n`, stderr: '', code: 0 };
      },
    });

    // Install and auto-select
    const startRes = await harnessManager.startHarnessJob('pi_cli', 'install', {
      selectAfterInstall: true,
    });
    assert.equal(startRes.started, true);
    const job = await harnessManager.waitForHarnessJobForTests('pi_cli');
    assert.equal(job?.status, 'success');
    assert.equal(db.getAiProvider(), 'pi_cli');

    // Verify managed symlink & metadata
    const info1 = await harnessManager.getHarnessInfo('pi_cli', { checkUpdates: true });
    assert.equal(info1.installed, true);
    assert.equal(info1.source, 'managed');
    assert.equal(info1.version, '0.40.0');
    assert.equal(info1.latestVersion, '0.40.0');
    assert.equal(info1.updateAvailable, false);
    assert.equal(info1.canUpdate, true);
    assert.equal(info1.canUninstall, true);
    assert.equal(info1.path, path.join(harnessDir, 'bin', 'pi'));
    assert.ok(fs.existsSync(path.join(harnessDir, 'pi', 'package.json')));

    // Simulate newer version published to npm
    latestVersion = '0.41.2';
    const infoWithUpdate = await harnessManager.getHarnessInfo('pi_cli', { checkUpdates: true });
    assert.equal(infoWithUpdate.updateAvailable, true);
    assert.equal(infoWithUpdate.latestVersion, '0.41.2');

    // Run update
    installedVersion = '0.41.2';
    const updateStart = await harnessManager.startHarnessJob('pi_cli', 'update');
    assert.equal(updateStart.started, true);
    const updateJob = await harnessManager.waitForHarnessJobForTests('pi_cli');
    assert.equal(updateJob?.status, 'success');

    const infoAfterUpdate = await harnessManager.getHarnessInfo('pi_cli');
    assert.equal(infoAfterUpdate.version, '0.41.2');
    assert.equal(infoAfterUpdate.updateAvailable, false);

    // Uninstall managed copy
    const afterUninstall = await harnessManager.uninstallManagedHarness('pi_cli');
    assert.equal(afterUninstall.source === 'managed', false);
    assert.equal(fs.existsSync(path.join(harnessDir, 'bin', 'pi')), false);
    assert.equal(fs.existsSync(path.join(harnessDir, 'pi')), false);
    assert.ok(recordedCalls.length >= 2);
  });

  it('installs and updates managed agy via staged HOME without touching real user HOME', async () => {
    let agyVersion = '1.5.30';
    let updateShouldFail = false;

    harnessManager.setHarnessManagerTestHooks({
      commandRunner: async (req) => {
        if (req.bin === 'bash' && req.args[0] === '-c') {
          const stagedHome = req.env.HOME;
          assert.ok(stagedHome && stagedHome.startsWith(harnessDir), 'agy install uses staging HOME');
          const stagedBin = path.join(stagedHome, '.local', 'bin', 'agy');
          fs.mkdirSync(path.dirname(stagedBin), { recursive: true });
          fs.writeFileSync(stagedBin, `#!/bin/sh\necho "${agyVersion}"\n`, 'utf8');
          fs.chmodSync(stagedBin, 0o755);
          req.onOutput?.(`Installed agy ${agyVersion}\n`);
          return { stdout: `Installed agy ${agyVersion}\n`, stderr: '', code: 0 };
        }
        if (req.args[0] === 'update') {
          if (updateShouldFail) {
            return { stdout: '', stderr: 'self-update unavailable', code: 1 };
          }
          agyVersion = '1.6.0';
          fs.writeFileSync(req.bin, `#!/bin/sh\necho "${agyVersion}"\n`, 'utf8');
          return { stdout: `Updated to ${agyVersion}\n`, stderr: '', code: 0 };
        }
        if (req.args[0] === '--version') {
          return { stdout: `${agyVersion}\n`, stderr: '', code: 0 };
        }
        return { stdout: '', stderr: '', code: 0 };
      },
    });

    await harnessManager.startHarnessJob('antigravity_cli', 'install');
    const installJob = await harnessManager.waitForHarnessJobForTests('antigravity_cli');
    assert.equal(installJob?.status, 'success');

    const installed = await harnessManager.getHarnessInfo('antigravity_cli');
    assert.equal(installed.installed, true);
    assert.equal(installed.source, 'managed');
    assert.equal(installed.path, path.join(harnessDir, 'bin', 'agy'));
    assert.equal(installed.version, '1.5.30');

    // Direct `agy update` path
    await harnessManager.startHarnessJob('antigravity_cli', 'update');
    const updateJob = await harnessManager.waitForHarnessJobForTests('antigravity_cli');
    assert.equal(updateJob?.status, 'success');
    assert.equal((await harnessManager.getHarnessInfo('antigravity_cli')).version, '1.6.0');

    // Fallback reinstall when `agy update` exits non-zero
    updateShouldFail = true;
    agyVersion = '1.7.0';
    await harnessManager.startHarnessJob('antigravity_cli', 'update');
    const fallbackJob = await harnessManager.waitForHarnessJobForTests('antigravity_cli');
    assert.equal(fallbackJob?.status, 'success');
    assert.equal((await harnessManager.getHarnessInfo('antigravity_cli')).version, '1.7.0');
  });

  it('installs Claude Code with its own installer, copies the binary, and reinstalls to update', async () => {
    let claudeVersion = '2.1.350';
    let latestClaudeVersion = '2.1.350';
    const stagedHomes: string[] = [];

    harnessManager.setHarnessManagerTestHooks({
      latestVersionFetcher: async (key) => (key === 'claude_cli' ? latestClaudeVersion : null),
      commandRunner: async (req) => {
        if (req.bin === 'bash' && req.args[0] === '-c') {
          assert.equal(req.args[1], 'curl -fsSL https://claude.ai/install.sh | bash');
          const stagedHome = req.env.HOME!;
          assert.ok(stagedHome.startsWith(harnessDir), 'claude install uses a staging HOME');
          stagedHomes.push(stagedHome);
          // Like the real installer: a versioned binary, and a launcher link to it.
          const versioned = path.join(stagedHome, '.local', 'share', 'claude', 'versions', claudeVersion);
          fs.mkdirSync(path.dirname(versioned), { recursive: true });
          fs.writeFileSync(versioned, `#!/bin/sh\necho "${claudeVersion} (Claude Code)"\n`, 'utf8');
          fs.chmodSync(versioned, 0o755);
          const launcher = path.join(stagedHome, '.local', 'bin', 'claude');
          fs.mkdirSync(path.dirname(launcher), { recursive: true });
          fs.symlinkSync(versioned, launcher);
          return { stdout: `Claude Code ${claudeVersion} installed\n`, stderr: '', code: 0 };
        }
        if (req.args[0] === '--version') {
          const out = fs.readFileSync(req.bin, 'utf8').match(/echo "([^"]+)"/)?.[1] ?? '';
          return { stdout: `${out}\n`, stderr: '', code: 0 };
        }
        return { stdout: '', stderr: '', code: 0 };
      },
    });

    await harnessManager.startHarnessJob('claude_cli', 'install', { selectAfterInstall: true });
    assert.equal((await harnessManager.waitForHarnessJobForTests('claude_cli'))?.status, 'success');
    assert.equal(db.getAiProvider(), 'claude_cli');

    const managedBin = path.join(harnessDir, 'bin', 'claude');
    const installed = await harnessManager.getHarnessInfo('claude_cli', { checkUpdates: true });
    assert.equal(installed.path, managedBin);
    assert.equal(installed.source, 'managed');
    assert.equal(installed.version, '2.1.350');
    assert.equal(installed.updateAvailable, false);
    assert.equal(fs.lstatSync(managedBin).isSymbolicLink(), false, 'the binary is copied, not linked');
    assert.equal(fs.existsSync(stagedHomes[0]), false, 'the staging HOME is removed');

    latestClaudeVersion = '2.1.353';
    assert.equal((await harnessManager.getHarnessInfo('claude_cli', { checkUpdates: true })).updateAvailable, true);

    claudeVersion = '2.1.353';
    await harnessManager.startHarnessJob('claude_cli', 'update');
    assert.equal((await harnessManager.waitForHarnessJobForTests('claude_cli'))?.status, 'success');
    assert.equal(stagedHomes.length, 2, 'a managed copy updates by running the installer again');
    assert.equal((await harnessManager.getHarnessInfo('claude_cli')).version, '2.1.353');

    await harnessManager.uninstallManagedHarness('claude_cli');
    assert.equal(fs.existsSync(managedBin), false);
  });

  it('leaves a system copy a package manager owns to that package manager', async () => {
    // Writable, so only the path shows Homebrew owns it.
    const brewBin = path.join(tmpDir, 'opt', 'homebrew', 'Caskroom', 'claude-code', '2.1.350', 'claude');
    fs.mkdirSync(path.dirname(brewBin), { recursive: true });
    fs.writeFileSync(brewBin, '#!/bin/sh\necho "2.1.350 (Claude Code)"\n', { mode: 0o755 });
    db.saveClaudeCliPath(brewBin);
    const ownLauncher = path.join(tmpDir, 'own', '.local', 'bin', 'claude');
    try {
      harnessManager.setHarnessManagerTestHooks({
        latestVersionFetcher: async () => '2.1.353',
        commandRunner: async () => ({ stdout: '2.1.350 (Claude Code)\n', stderr: '', code: 0 }),
      });
      const info = await harnessManager.getHarnessInfo('claude_cli', { checkUpdates: true });
      assert.equal(info.source, 'system');
      assert.equal(info.updateAvailable, true);
      assert.equal(info.canUpdate, false);
      assert.match(info.manualUpdateHint ?? '', /Homebrew/);
      await assert.rejects(harnessManager.startHarnessJob('claude_cli', 'update'), /brew upgrade/);

      // The same binary under the native installer's own layout updates itself.
      fs.mkdirSync(path.dirname(ownLauncher), { recursive: true });
      fs.copyFileSync(brewBin, ownLauncher);
      db.saveClaudeCliPath(ownLauncher);
      const own = await harnessManager.getHarnessInfo('claude_cli');
      assert.equal(own.canUpdate, true);
      assert.equal(own.manualUpdateHint, undefined);
    } finally {
      db.saveClaudeCliPath('');
    }
  });

  it('installs, checks updates, updates, and uninstalls managed codex via install.sh', async () => {
    let codexVersion = '0.104.0';
    let latestCodexVersion = '0.104.0';

    harnessManager.setHarnessManagerTestHooks({
      latestVersionFetcher: async (key) => (key === 'codex_cli' ? latestCodexVersion : null),
      commandRunner: async (req) => {
        if (req.bin === 'sh' && req.args[0] === '-c') {
          assert.match(req.args[1] ?? '', /https:\/\/chatgpt\.com\/codex\/install\.sh/);
          assert.equal(req.env.CODEX_NON_INTERACTIVE, '1');
          assert.equal(req.env.CODEX_INSTALL_DIR, path.join(harnessDir, 'bin'));
          assert.equal(req.env.CODEX_HOME, path.join(harnessDir, 'codex'));
          assert.ok(
            req.env.HOME && req.env.HOME.startsWith(harnessDir),
            'codex install uses staged HOME so user shell profiles are never modified'
          );
          writeFakeCodexInstall(req.env.CODEX_INSTALL_DIR!, req.env.CODEX_HOME!, codexVersion);
          req.onOutput?.(`Codex CLI ${codexVersion} installed successfully.\n`);
          return { stdout: `Codex CLI ${codexVersion} installed successfully.\n`, stderr: '', code: 0 };
        }
        return { stdout: `codex-cli ${codexVersion}\n`, stderr: '', code: 0 };
      },
    });

    await harnessManager.startHarnessJob('codex_cli', 'install', { selectAfterInstall: true });
    const installJob = await harnessManager.waitForHarnessJobForTests('codex_cli');
    assert.equal(installJob?.status, 'success');
    assert.equal(db.getAiProvider(), 'codex_cli');

    const installed = await harnessManager.getHarnessInfo('codex_cli', { checkUpdates: true });
    assert.equal(installed.installed, true);
    assert.equal(installed.source, 'managed');
    assert.equal(installed.path, path.join(harnessDir, 'bin', 'codex'));
    assert.equal(installed.version, '0.104.0');
    assert.equal(installed.latestVersion, '0.104.0');
    assert.equal(installed.updateAvailable, false);

    // Newer version available
    latestCodexVersion = '0.105.0';
    const withUpdate = await harnessManager.getHarnessInfo('codex_cli', { checkUpdates: true });
    assert.equal(withUpdate.updateAvailable, true);
    assert.equal(withUpdate.latestVersion, '0.105.0');

    // Update via install.sh
    codexVersion = '0.105.0';
    await harnessManager.startHarnessJob('codex_cli', 'update');
    const updateJob = await harnessManager.waitForHarnessJobForTests('codex_cli');
    assert.equal(updateJob?.status, 'success');
    const afterUpdate = await harnessManager.getHarnessInfo('codex_cli');
    assert.equal(afterUpdate.version, '0.105.0');
    assert.equal(afterUpdate.updateAvailable, false);

    // Uninstall removes managed symlinks and standalone package directory
    await harnessManager.uninstallManagedHarness('codex_cli');
    assert.equal(fs.existsSync(path.join(harnessDir, 'bin', 'codex')), false);
    assert.equal(fs.existsSync(path.join(harnessDir, 'bin', 'codex-code-mode-host')), false);
    assert.equal(fs.existsSync(path.join(harnessDir, 'codex')), false);
  });

  it('records error state and output tail when installation fails', async () => {
    harnessManager.setHarnessManagerTestHooks({
      commandRunner: async (req) => {
        req.onOutput?.('curl: (28) network timeout\n');
        return { stdout: '', stderr: 'curl: (28) network timeout\n', code: 28 };
      },
    });

    await harnessManager.startHarnessJob('codex_cli', 'install');
    const job = await harnessManager.waitForHarnessJobForTests('codex_cli');
    assert.equal(job?.status, 'error');
    assert.match(job?.error ?? '', /network timeout/);
    assert.match(job?.outputTail ?? '', /network timeout/);
  });

  it('prevents concurrent duplicate installs for the same provider', async () => {
    let releaseInstall: (() => void) | null = null;
    harnessManager.setHarnessManagerTestHooks({
      commandRunner: async (req) => {
        if (req.bin === 'sh' && req.args[0] === '-c') {
          await new Promise<void>((resolve) => {
            releaseInstall = resolve;
          });
          writeFakeCodexInstall(req.env.CODEX_INSTALL_DIR!, req.env.CODEX_HOME!, '0.104.0');
          return { stdout: 'ok\n', stderr: '', code: 0 };
        }
        return { stdout: 'codex-cli 0.104.0\n', stderr: '', code: 0 };
      },
    });

    const first = await harnessManager.startHarnessJob('codex_cli', 'install');
    assert.equal(first.started, true);
    const second = await harnessManager.startHarnessJob('codex_cli', 'install');
    assert.equal(second.started, false);
    assert.equal(second.harness.job?.status, 'running');

    releaseInstall?.();
    const finished = await harnessManager.waitForHarnessJobForTests('codex_cli');
    assert.equal(finished?.status, 'success');
  });
});
