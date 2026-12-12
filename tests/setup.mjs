import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-test-'));
process.env.DATA_DIR = testDataDir;
process.env.NODE_ENV = 'test';

process.on('exit', () => fs.rmSync(testDataDir, { recursive: true, force: true }));
