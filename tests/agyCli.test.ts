import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-agy-test-'));
const mockModePath = path.join(tmpDir, 'mock-mode.json');
const mockAgyPath = path.join(tmpDir, 'mock-agy.mjs');

fs.writeFileSync(
  mockAgyPath,
  `#!${process.execPath}
import fs from 'node:fs';
const mode = JSON.parse(fs.readFileSync(${JSON.stringify(mockModePath)}, 'utf8'));
if (mode.stderr) process.stderr.write(mode.stderr);
process.stdout.write(JSON.stringify(mode.envelope) + '\\n');
`,
  { mode: 0o755 }
);

function setMockMode(mode: { stderr?: string; envelope: Record<string, unknown> }): void {
  fs.writeFileSync(mockModePath, JSON.stringify(mode), 'utf8');
}

const agyCli = await import('../server/services/agyCli.js');

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('runAgyWorkspacePrompt', () => {
  it('returns the response of a successful turn', async () => {
    setMockMode({
      envelope: { conversation_id: 'c1', status: 'SUCCESS', response: ' Done. ', duration_seconds: 1.5 },
    });
    const out = await agyCli.runAgyWorkspacePrompt({
      cwd: tmpDir,
      prompt: 'Write the plan',
      model: 'gemini-4-neon-medium',
      agyCliPath: mockAgyPath,
    });
    assert.equal(out.response, 'Done.');
    assert.equal(out.conversationId, 'c1');
  });

  it('fails with the denied tool and sandbox warning when headless mode denies an action', async () => {
    setMockMode({
      stderr:
        "warning: --mode auto is not available: mount / private: permission denied; continuing in the default mode.\n",
      envelope: {
        conversation_id: 'c2',
        status: 'SUCCESS',
        response: '',
        duration_seconds: 2.7,
        denied_actions: [{ action: 'command', display_name: 'Bash' }],
      },
    });
    await assert.rejects(
      agyCli.runAgyWorkspacePrompt({
        cwd: tmpDir,
        prompt: 'Write the plan',
        model: 'gemini-4-neon-medium',
        agyCliPath: mockAgyPath,
      }),
      (err: Error) => {
        assert.match(err.message, /denied Bash/);
        assert.match(err.message, /--mode auto is not available: mount \/ private/);
        assert.match(err.message, /AGY_SANDBOX=false and AGY_DANGEROUSLY_SKIP_PERMISSIONS=true/);
        return true;
      }
    );
  });
});
