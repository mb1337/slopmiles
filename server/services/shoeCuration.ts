import path from 'node:path';
import { normalizeAccentColor, shoeDisplayName } from '../../shared/runShoes.js';
import {
  applyShoeCuration,
  getShoeById,
  getShoeImageMeta,
  listAthleteNamedShoes,
  listShoeIdsToCurate,
  markShoeCurationPending,
  type CuratedShoeDetails,
} from '../db.js';
import { checkWorkspaceCoachAvailability } from './aiProvider.js';
import { isProviderRefusal, parseJsonObject, runSmallPrompt } from './chatSummaries.js';
import { resolveShoeImagePath } from './shoeImages.js';

/** Photos the coach CLIs can all send; AVIF uploads keep the details the athlete typed. */
const CURATABLE_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

/** Shoes that failed or arrived while the coach was unavailable are tried again this often. */
const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

const MAX_NOTES_CHARS = 120;

/** Named shoes sent along to compare a photo with; more would only slow the model down. */
const MAX_REFERENCES = 3;

export const SHOE_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    brand: { type: 'string' },
    name: { type: 'string' },
    notes: { type: 'string' },
    accentColor: { type: 'string' },
  },
  required: ['brand', 'name', 'notes', 'accentColor'],
  additionalProperties: false,
} as const;

interface ShoePhoto {
  /** File name the prompt and the CLI know it by. */
  name: string;
  source: string;
}

/** Photos of other shoes, each a different model the athlete named, the same brand first. */
function findReferences(shoe: { id: string; name: string; brand?: string }): Array<ShoePhoto & { label: string }> {
  const references = new Map<string, ShoePhoto & { label: string }>();
  const sameBrand = (brand?: string) => (brand && shoe.brand && brand === shoe.brand ? 0 : 1);
  const others = listAthleteNamedShoes()
    .filter((other) => other.id !== shoe.id)
    .sort((a, b) => sameBrand(a.brand) - sameBrand(b.brand));
  for (const other of others) {
    const meta = getShoeImageMeta(other.id);
    const source = resolveShoeImagePath(meta?.filename);
    const label = [other.brand, shoeDisplayName(other)].filter(Boolean).join(' ');
    const key = label.toLowerCase();
    if (!meta || !source || !CURATABLE_MIMES.has(meta.mime) || references.has(key)) continue;
    references.set(key, { name: `other-${references.size + 1}${path.extname(source)}`, source, label });
    if (references.size === MAX_REFERENCES) break;
  }
  return [...references.values()];
}

export function buildShoePrompt(
  known: { name?: string; brand?: string },
  photoName = 'photo.jpg',
  references: Array<{ name: string; label: string }> = []
): string {
  const hints = Object.fromEntries(
    Object.entries({ brand: known.brand?.trim(), name: known.name?.trim() }).filter(([, v]) => v)
  );
  return [
    `The ${references.length > 0 ? `first photo (${photoName})` : 'photo'} shows a pair of running shoes from an athlete's shoe list. Fill in that shoe's details.`,
    ...(references.length > 0
      ? [
          'The other photos show shoes the athlete already named, only to compare the first one with:',
          ...references.map(({ name, label }) => `- ${name}: ${JSON.stringify(label)}`),
          'If the first shoe has the same midsole shape, outsole, heel and logo placement as one of these, it is the same model in another color: use that name. Otherwise ignore them; athletes own many models, often from one brand.',
        ]
      : []),
    ...(Object.keys(hints).length > 0
      ? [`The athlete entered ${JSON.stringify(hints)}. Trust it over your own guess.`]
      : []),
    '- brand: the maker, like "Saucony". Empty if you cannot tell.',
    '- name: the model without the brand, like "Endorphin Speed 4". Leave out a version number you cannot tell. Empty if you are not reasonably sure of the model; do not guess.',
    `- notes: one short phrase, under ${MAX_NOTES_CHARS - 20} characters, with the colors and what the shoe is for if you know it, like "White and orange, plated racer". Describe the shoe, not the photo or its background.`,
    '- accentColor: the shoe\'s most distinctive color as "#rrggbb", as it looks in even light. Prefer a vivid color over white, gray or black unless the shoe has no other.',
    'If the photo does not show a shoe, leave every field empty.',
    'Reply with only a JSON object: {"brand": "...", "name": "...", "notes": "...", "accentColor": "#rrggbb"}. Do not change anything.',
  ].join('\n');
}

function cleanText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text;
}

/** The details in a model's reply, with blanks for what it left out; null when it isn't JSON. */
export function parseShoeDetails(response: string): CuratedShoeDetails | null {
  const json = parseJsonObject(response);
  if (!json) return null;
  return {
    brand: cleanText(json.brand, 60),
    name: cleanText(json.name, 80),
    notes: cleanText(json.notes, MAX_NOTES_CHARS),
    accentColor: normalizeAccentColor(json.accentColor) ?? '',
  };
}

type ReadShoePhoto = (prompt: string, photos: ShoePhoto[]) => Promise<string | null>;

const readShoePhoto: ReadShoePhoto = async (prompt, photos) => {
  const availability = checkWorkspaceCoachAvailability('shoe_photo');
  if (!availability.available) return null;
  return runSmallPrompt(availability, prompt, 'shoe details', SHOE_OUTPUT_SCHEMA, {
    task: 'shoe_photo',
    photos,
  });
};

/**
 * Has a small model read a shoe's photo and fills in what the athlete left blank. Throws when the
 * run fails, so the photo is tried again later.
 */
export async function curateShoe(
  shoeId: string,
  read: ReadShoePhoto = readShoePhoto
): Promise<void> {
  const shoe = getShoeById(shoeId);
  const meta = getShoeImageMeta(shoeId);
  const filePath = resolveShoeImagePath(meta?.filename);
  if (!shoe || !meta?.updatedAt || !filePath) return;
  if (!CURATABLE_MIMES.has(meta.mime)) {
    applyShoeCuration(shoeId, meta.updatedAt, null);
    return;
  }
  const photo: ShoePhoto = { name: `photo${path.extname(filePath)}`, source: filePath };
  // A shoe the athlete named needs no help with its model.
  const references = shoe.name.trim() ? [] : findReferences(shoe);
  const response = await read(buildShoePrompt(shoe, photo.name, references), [photo, ...references]);
  // No coach CLI is set up yet: the daily sweep comes back to it.
  if (response === null) return;
  applyShoeCuration(shoeId, meta.updatedAt, parseShoeDetails(response));
}

const queue: string[] = [];
let draining = false;

async function drain(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    for (let id = queue[0]; id !== undefined; id = queue[0]) {
      let refused = false;
      try {
        await curateShoe(id);
      } catch (err) {
        console.warn(
          `[shoes] Couldn't read a shoe photo: ${err instanceof Error ? err.message : String(err)}`
        );
        refused = isProviderRefusal(err);
      }
      // Every other photo would be refused too (sign-in, quota), so leave them for the next sweep.
      const finished = refused ? queue.splice(0) : queue.splice(0, 1);
      for (const doneId of finished) {
        // A photo replaced while the old one was read is queued a second time.
        if (!queue.includes(doneId)) markShoeCurationPending(doneId, false);
      }
    }
  } finally {
    draining = false;
  }
}

/** Reads a shoe's photo in the background, one shoe at a time. */
export function queueShoeCuration(shoeId: string): void {
  // The first entry may already be running with the photo this one replaces.
  if (!queue.includes(shoeId, draining ? 1 : 0)) queue.push(shoeId);
  markShoeCurationPending(shoeId, true);
  void drain();
}

let sweepTimer: ReturnType<typeof setInterval> | null = null;

/** Catches up on photos no model has read, now and once a day. */
export function startShoeCuration(): void {
  const sweep = () => listShoeIdsToCurate().forEach(queueShoeCuration);
  sweep();
  sweepTimer ??= setInterval(sweep, SWEEP_INTERVAL_MS);
  sweepTimer.unref();
}

export function stopShoeCuration(): void {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
  queue.length = 0;
}
