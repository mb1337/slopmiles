/** What the iPhone app gives the engine (`TrainingEngine.swift`). JavaScriptCore has nothing of its own. */
export type SqlValue = string | number | null;

export interface Native {
  log(message: string): void;
  uuid(): string;
  /** These throw SQLite's message. */
  exec(sql: string): void;
  prepare(sql: string): number;
  columns(statement: number): string[];
  /** The rows of a statement, at most `limit` unless it's negative. 0 only runs it. */
  step(statement: number, values: readonly SqlValue[], limit: number): SqlValue[][];
  changes(): number;
  /** Keeps a photo from a data URL, and throws when it isn't one. Gives its file name and type. */
  saveShoePhoto(shoeId: string, dataUrl: string): [filename: string, mime: string];
  /** `*` removes all of them. */
  removeShoePhoto(filename: string): void;
}

declare global {
  // eslint-disable-next-line no-var
  var slopmilesNative: Native;
}
