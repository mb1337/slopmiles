/**
 * What the shared code asks of modules that only a server has: the coach's CLIs, Garmin, and photo
 * files. The build puts this file in the place of each of them.
 */
import type { AiModelInfo } from '../../shared/types.js';

const notInstalled = () => false;
const noPath = () => '';
const noModels = (): AiModelInfo[] => [];

export {
  notInstalled as isAgyCliInstalled,
  notInstalled as isCodexCliInstalled,
  notInstalled as isPiCliInstalled,
  notInstalled as isClaudeCliInstalled,
  noPath as resolveAgyCliPath,
  noPath as resolveCodexCliPath,
  noPath as resolvePiCliPath,
  noPath as resolveClaudeCliPath,
  noModels as getKnownAgyModels,
  noModels as getKnownCodexModels,
  noModels as getKnownPiModels,
  noModels as getKnownClaudeModels,
};

export const splitLegacyAgyModelId = (model: string) => ({ model, effort: '' });
export const readPiDefaultModel = () => null;

export const syncGarminInbound = async (): Promise<never> => {
  throw new Error('Garmin needs a SlopMiles server.');
};

/** The app reads and writes the photos itself, and only knows them by the names the database has. */
export const resolveShoeImagePath = (filename: string | null | undefined) => filename || null;
export const deleteShoeImageFile = (filename: string | null | undefined) => {
  if (filename) slopmilesNative.removeShoePhoto(filename);
};
/** Its database rows are gone already, so the app removes every photo. */
export const deleteAllShoeImageFiles = () => slopmilesNative.removeShoePhoto('*');
