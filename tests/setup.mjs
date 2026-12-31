import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-test-'));
process.env.DATA_DIR = testDataDir;
process.env.NODE_ENV = 'test';

// Like a server from before the AI coach could be turned off, so the coach is on. A new one starts
// with it off, which coachSwitch.test.ts covers.
const existing = new DatabaseSync(path.join(testDataDir, 'slopmiles.db'));
existing.exec('CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)');
existing.close();

process.on('exit', () => fs.rmSync(testDataDir, { recursive: true, force: true }));
