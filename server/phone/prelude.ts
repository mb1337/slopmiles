/** Loaded before everything else: the globals that the shared code expects from Node. */
import './native.js';

const log =
  (level: string) =>
  (...parts: unknown[]) =>
    slopmilesNative.log(
      `${level}${parts.map((part) => (part instanceof Error ? (part.stack ?? part.message) : String(part))).join(' ')}`
    );

Object.assign(globalThis, {
  console: { log: log(''), info: log(''), warn: log('Warning: '), error: log('Error: ') },
  // Production, so there is no demo data.
  process: { env: { NODE_ENV: 'production', DATA_DIR: '/', SEPARATE_HEALTH_DB: 'true' }, cwd: () => '/' },
});
