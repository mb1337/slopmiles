#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compiledCli = path.join(root, 'dist', 'server', 'authCli.js');
const sourceCli = path.join(root, 'server', 'authCli.ts');
const tsxBin = path.join(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'tsx.cmd' : 'tsx'
);

const passArgs = process.argv.slice(2);
const useCompiled =
  fs.existsSync(compiledCli) &&
  (process.env.NODE_ENV === 'production' || !fs.existsSync(tsxBin) || !fs.existsSync(sourceCli));

const res = useCompiled
  ? spawnSync(process.execPath, [compiledCli, ...passArgs], { stdio: 'inherit', cwd: root })
  : spawnSync(tsxBin, [sourceCli, ...passArgs], { stdio: 'inherit', cwd: root });

process.exit(res.status ?? 1);
