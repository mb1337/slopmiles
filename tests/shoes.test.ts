import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { SyncedRun } from '../shared/types.js';
import { applyRunShoes, computeShoesWithStats, shoeDisplayName, sortShoesForDisplay } from '../shared/runShoes.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-shoes-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');
const shoeImages = await import('../server/services/shoeImages.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// Minimal valid 1x1 transparent PNG
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const SAMPLE_PNG_BUFFER = Buffer.from(SAMPLE_PNG_BASE64, 'base64');
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;

// Minimal valid WebP RIFF header
const SAMPLE_WEBP_BUFFER = Buffer.from([
  0x52, 0x49, 0x46, 0x46, // RIFF
  0x1a, 0x00, 0x00, 0x00, // size
  0x57, 0x45, 0x42, 0x50, // WEBP
  0x56, 0x50, 0x38, 0x4c, // VP8L
]);

function makeRun(overrides: Partial<SyncedRun> = {}): SyncedRun {
  return {
    id: overrides.id ?? 'run-shoe-1',
    name: overrides.name ?? 'Morning Easy Run',
    sportType: overrides.sportType ?? 'Run',
    startDate: overrides.startDate ?? '2026-12-10T13:00:00Z',
    startDateLocal: overrides.startDateLocal ?? '2026-12-10T07:00:00Z',
    distanceMeters: overrides.distanceMeters ?? 8046.72, // 5 mi
    movingTimeSeconds: overrides.movingTimeSeconds ?? 2400,
    elapsedTimeSeconds: overrides.elapsedTimeSeconds ?? 2450,
    totalElevationGainMeters: overrides.totalElevationGainMeters ?? 42,
    averageSpeedMps: overrides.averageSpeedMps ?? 8046.72 / 2400,
    source: overrides.source ?? 'apple_health',
    ...overrides,
  };
}

describe('shoe mileage tracking persistence & calculations', () => {
  it('creates, updates, retires, computes mileage with corrections, and survives run re-sync', () => {
    db.saveDataSource('apple_health');

    const run1 = makeRun({
      id: 'shoe-run-1',
      name: 'Easy 5',
      distanceMeters: 8000,
      startDate: '2026-12-08T13:00:00Z',
      startDateLocal: '2026-12-08T07:00:00Z',
    });
    const run2 = makeRun({
      id: 'shoe-run-2',
      name: 'Tempo 10K',
      distanceMeters: 10000,
      startDate: '2026-12-10T13:00:00Z',
      startDateLocal: '2026-12-10T07:00:00Z',
    });
    db.upsertSyncedRuns([run1, run2], { timezone: 'America/Chicago', sourceOverride: 'apple_health' });

    const peg = db.saveShoe({
      name: 'Pegasus 41',
      brand: 'Nike',
      initialDistanceMeters: 100_000,
      maxDistanceMeters: 650_000,
      notes: 'Daily trainer',
    });
    const speed = db.saveShoe({
      name: 'Endorphin Speed 4',
      brand: 'Saucony',
      initialDistanceMeters: 0,
      maxDistanceMeters: 500_000,
    });

    // "Primary" shoes are gone: the flag is always false.
    assert.equal(peg.isDefault, false);
    assert.equal(speed.isDefault, false);

    // Assign runs to shoes
    db.setRunShoe(run1.id, peg.id);
    db.setRunShoe(run2.id, speed.id);

    // Overlaid onto synced runs
    const fetchedRun1 = db.getSyncedRunById(run1.id, 'apple_health');
    assert.equal(fetchedRun1?.shoeId, peg.id);

    // Re-syncing run without shoeId preserves shoe assignment
    db.upsertSyncedRuns([{ ...run1, name: 'Easy 5 (Renamed)' }], {
      timezone: 'America/Chicago',
      sourceOverride: 'apple_health',
    });
    const afterResync = db.getSyncedRunById(run1.id, 'apple_health');
    assert.equal(afterResync?.name, 'Easy 5 (Renamed)');
    assert.equal(afterResync?.shoeId, peg.id);

    // Apply a run correction to run1 distance and ensure shoe stats reflect corrected distance
    db.saveRunCorrection({
      runId: run1.id,
      reason: 'GPS cut short',
      overrides: { distanceMeters: 8500 },
      source: 'manual',
      createdAt: '2026-12-08T15:00:00Z',
      updatedAt: '2026-12-08T15:00:00Z',
    });

    const stats = db.listShoesWithStats({ source: 'apple_health' });
    assert.equal(stats.length, 2);
    // Newest shoe first in the rotation
    assert.equal(stats[0].id, speed.id);
    assert.equal(stats[0].loggedDistanceMeters, 10_000);
    assert.equal(stats[0].totalDistanceMeters, 10_000);
    assert.equal(stats[0].runsCount, 1);
    assert.equal(stats[0].lastUsedDate, '2026-12-10');

    assert.equal(stats[1].id, peg.id);
    assert.equal(stats[1].loggedDistanceMeters, 8500);
    assert.equal(stats[1].totalDistanceMeters, 108_500);
    assert.equal(stats[1].runsCount, 1);
    assert.equal(stats[1].lastUsedDate, '2026-12-08');

    // Retiring a shoe keeps mileage history and moves it after active shoes
    db.saveShoe({ id: speed.id, name: speed.name, retired: true });
    const afterRetire = db.listShoesWithStats({ source: 'apple_health' });
    assert.equal(afterRetire[0].id, peg.id);
    assert.equal(afterRetire[1].id, speed.id);
    assert.equal(afterRetire[1].retired, true);
    assert.equal(afterRetire[1].totalDistanceMeters, 10_000);

    // Clearing a run's shoe drops its mileage from the shoe
    db.setRunShoe(run1.id, null);
    assert.equal(db.getSyncedRunById(run1.id, 'apple_health')?.shoeId, undefined);
    const pegAfterClear = db.listShoesWithStats({ source: 'apple_health' }).find((s) => s.id === peg.id);
    assert.equal(pegAfterClear?.loggedDistanceMeters, 0);
    assert.equal(pegAfterClear?.totalDistanceMeters, 100_000);
    assert.equal(pegAfterClear?.runsCount, 0);

    // Deleting a shoe cleans up run_shoes assignments
    assert.equal(db.deleteShoe(speed.id), true);
    assert.equal(db.getSyncedRunById(run2.id, 'apple_health')?.shoeId, undefined);
    assert.equal(db.getShoeById(speed.id), null);

    // Assigning a nonexistent shoe throws
    assert.throws(() => db.setRunShoe(run2.id, 'nonexistent-shoe-id'), /Shoe not found/);
  });

  it('saves a shoe without a name and labels it by brand', () => {
    const branded = db.saveShoe({ brand: 'Hoka' });
    assert.equal(branded.name, '');
    assert.equal(shoeDisplayName(branded), 'Hoka');

    const blank = db.saveShoe({ name: '   ' });
    assert.equal(blank.name, '');
    assert.equal(shoeDisplayName(blank), 'Shoe');

    const renamed = db.saveShoe({ id: branded.id, name: 'Clifton 9' });
    assert.equal(renamed.name, 'Clifton 9');
    assert.equal(shoeDisplayName(renamed), 'Clifton 9');
  });

  it('keeps shoes in the rotation order the athlete sets', () => {
    for (const shoe of db.listShoes()) db.deleteShoe(shoe.id);

    const first = db.saveShoe({ name: 'Pegasus' });
    const second = db.saveShoe({ name: 'Clifton' });
    const third = db.saveShoe({ name: 'Vaporfly' });
    const ids = () => db.listShoesWithStats().map((s) => s.id);

    // New shoes go to the front; editing a shoe leaves it where it is.
    assert.deepEqual(ids(), [third.id, second.id, first.id]);
    db.saveShoe({ id: first.id, notes: 'Daily' });
    assert.deepEqual(ids(), [third.id, second.id, first.id]);

    db.reorderShoes([first.id, second.id, third.id]);
    assert.deepEqual(ids(), [first.id, second.id, third.id]);

    // Shoes left out keep their place after the listed ones; unknown and repeated IDs are ignored.
    db.reorderShoes([third.id, 'missing', third.id]);
    assert.deepEqual(ids(), [third.id, first.id, second.id]);

    // A shoe put back into the rotation goes to the front.
    db.saveShoe({ id: second.id, retired: true });
    assert.deepEqual(ids(), [third.id, first.id, second.id]);
    db.saveShoe({ id: second.id, retired: false });
    assert.deepEqual(ids(), [second.id, third.id, first.id]);

    const fourth = db.saveShoe({ name: 'Novablast' });
    assert.deepEqual(ids(), [fourth.id, second.id, third.id, first.id]);
    assert.deepEqual(
      sortShoesForDisplay(db.listShoes()).map((s) => s.id),
      [fourth.id, second.id, third.id, first.id]
    );
  });

  it('lists retired shoes after the rotation, most recently retired first', async () => {
    for (const shoe of db.listShoes()) db.deleteShoe(shoe.id);

    const active = db.saveShoe({ name: 'Active' });
    const retiredFirst = db.saveShoe({ name: 'Retired first' });
    const retiredSecond = db.saveShoe({ name: 'Retired second' });
    db.saveShoe({ id: retiredFirst.id, retired: true });
    await new Promise((resolve) => setTimeout(resolve, 5));
    db.saveShoe({ id: retiredSecond.id, retired: true });
    // Editing a retired shoe doesn't change when it was retired.
    await new Promise((resolve) => setTimeout(resolve, 5));
    db.saveShoe({ id: retiredFirst.id, notes: 'Worn out' });

    const listed = db.listShoesWithStats();
    assert.deepEqual(
      listed.map((s) => s.id),
      [active.id, retiredSecond.id, retiredFirst.id]
    );
    assert.deepEqual(
      sortShoesForDisplay([...listed].reverse()).map((s) => s.id),
      listed.map((s) => s.id)
    );
  });

  it('validates, stores, replaces, and deletes shoe images safely on disk', () => {
    const shoe = db.saveShoe({ name: 'Vaporfly 3', brand: 'Nike' });

    // Reject SVG and invalid payloads
    assert.equal(shoeImages.detectImageType(Buffer.from('<svg></svg>', 'utf8')), null);
    assert.throws(
      () => shoeImages.parseShoeImageDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='),
      /Unsupported image format/
    );
    assert.throws(
      () => shoeImages.saveShoeImageBuffer(shoe.id, Buffer.from('not an image', 'utf8')),
      /Unsupported image format/
    );

    // Save PNG via data URL
    const pngBuf = shoeImages.parseShoeImageDataUrl(SAMPLE_PNG_DATA_URL);
    const savedPng = shoeImages.saveShoeImageBuffer(shoe.id, pngBuf);
    assert.equal(savedPng.mime, 'image/png');
    assert.equal(savedPng.filename, `${shoe.id}.png`);
    db.setShoeImageMeta(shoe.id, savedPng);

    const withPng = db.getShoeById(shoe.id);
    assert.equal(withPng?.hasImage, true);
    assert.ok(withPng?.imageUpdatedAt);
    const pngPath = shoeImages.resolveShoeImagePath(savedPng.filename);
    assert.ok(pngPath && fs.existsSync(pngPath));
    assert.deepEqual(fs.readFileSync(pngPath), SAMPLE_PNG_BUFFER);

    // Replace with WebP: old PNG is removed
    const savedWebp = shoeImages.saveShoeImageBuffer(shoe.id, SAMPLE_WEBP_BUFFER, savedPng.filename);
    assert.equal(savedWebp.mime, 'image/webp');
    assert.equal(savedWebp.filename, `${shoe.id}.webp`);
    db.setShoeImageMeta(shoe.id, savedWebp);
    assert.equal(fs.existsSync(pngPath), false);
    const webpPath = shoeImages.resolveShoeImagePath(savedWebp.filename);
    assert.ok(webpPath && fs.existsSync(webpPath));

    // Path traversal is rejected
    assert.equal(shoeImages.resolveShoeImagePath('../slopmiles.db'), null);

    // Deleting shoe also deletes image from disk
    db.deleteShoe(shoe.id);
    assert.equal(fs.existsSync(webpPath), false);
  });

  it('computes shared helper stats and sorting deterministically', () => {
    const shoes = sortShoesForDisplay([
      {
        id: 'b',
        name: 'Retired Shoe',
        initialDistanceMeters: 0,
        isDefault: false,
        retired: true,
        hasImage: false,
        sortOrder: 0,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'a',
        name: 'Daily Trainer',
        initialDistanceMeters: 16093.44,
        isDefault: true,
        retired: false,
        hasImage: false,
        sortOrder: 1,
        createdAt: '2026-02-01T00:00:00Z',
        updatedAt: '2026-02-01T00:00:00Z',
      },
    ]);

    assert.equal(shoes[0].id, 'a');
    assert.equal(shoes[1].id, 'b');

    const runs = applyRunShoes([makeRun({ id: 'r1', distanceMeters: 5000 })], [
      { runId: 'r1', shoeId: 'a' },
    ]);
    const stats = computeShoesWithStats(shoes, runs, 'America/Chicago');
    assert.equal(stats[0].loggedDistanceMeters, 5000);
    assert.equal(stats[0].totalDistanceMeters, 21093.44);
    assert.equal(stats[0].runsCount, 1);
    assert.equal(stats[1].runsCount, 0);
  });
});
