/**
 * Stand-ins for the Node modules that server/db.ts uses. The build (scripts/build-ios-engine.ts)
 * puts them in their place, and fails if the engine starts to need anything that isn't here.
 */
import type { SqlValue } from './native.js';

type Row = Record<string, SqlValue>;

/** `node:sqlite` on the phone's own SQLite. The app has opened the database already. */
export class DatabaseSync {
  exec(sql: string): void {
    slopmilesNative.exec(sql);
  }

  close(): void {}

  prepare(sql: string) {
    const statement = slopmilesNative.prepare(sql);
    let names: string[] | undefined;
    const toRow = (values: SqlValue[]): Row => {
      names ??= slopmilesNative.columns(statement);
      return Object.fromEntries(names.map((name, index) => [name, values[index]]));
    };
    return {
      run: (...values: SqlValue[]) => {
        slopmilesNative.step(statement, values, 0);
        return { changes: slopmilesNative.changes() };
      },
      get: (...values: SqlValue[]): Row | undefined => {
        const [first] = slopmilesNative.step(statement, values, 1);
        return first && toRow(first);
      },
      all: (...values: SqlValue[]): Row[] => slopmilesNative.step(statement, values, -1).map(toRow),
    };
  }
}

const unavailable = (): never => {
  throw new Error('This needs a SlopMiles server.');
};

export const nodeCrypto = {
  randomUUID: () => slopmilesNative.uuid(),
  randomBytes: unavailable,
  createHash: unavailable,
};
/** The data folder always exists. */
export const nodeFs = { existsSync: () => true, mkdirSync: () => undefined };
export const nodePath = {
  resolve: (...parts: string[]) => parts.at(-1) ?? '/',
  join: (...parts: string[]) => parts.join('/'),
};
