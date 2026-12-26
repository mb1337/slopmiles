import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

const db = await import('../server/db.js');
const { saveShoeImageBuffer } = await import('../server/services/shoeImages.js');
const { curateShoe, parseShoeDetails } = await import('../server/services/shoeCuration.js');

after(() => db.closeDb());

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

function setPhoto(shoeId: string, updatedAt: string): void {
  db.setShoeImageMeta(shoeId, { ...saveShoeImageBuffer(shoeId, PNG), updatedAt });
}

const reply = (details: Record<string, string>) => async () => JSON.stringify(details);
const PEGASUS = { brand: 'Nike', name: 'Pegasus 41', notes: 'Blue daily trainer', accentColor: '#1F6FD6' };

describe('shoe curation', () => {
  it('fills blanks, never replaces what the athlete entered, and updates only its own words', async () => {
    const shoe = db.saveShoe({ name: '', notes: 'My rainy day pair' });
    setPhoto(shoe.id, '2026-12-01T00:00:00.000Z');
    assert.deepEqual(db.listShoeIdsToCurate(), [shoe.id]);

    await curateShoe(shoe.id, reply(PEGASUS));
    let saved = db.getShoeById(shoe.id)!;
    assert.deepEqual(
      [saved.brand, saved.name, saved.notes, saved.accentColor],
      ['Nike', 'Pegasus 41', 'My rainy day pair', '#1f6fd6']
    );
    assert.deepEqual(db.listShoeIdsToCurate(), []);

    // The athlete picks another color, then uploads a new photo.
    db.saveShoe({ id: shoe.id, name: saved.name, accentColor: '#00ff00' });
    setPhoto(shoe.id, '2026-12-02T00:00:00.000Z');
    await curateShoe(shoe.id, reply({ ...PEGASUS, name: 'Pegasus 42', accentColor: '#ff0000' }));
    saved = db.getShoeById(shoe.id)!;
    assert.deepEqual([saved.name, saved.accentColor], ['Pegasus 42', '#00ff00']);
  });

  it('keeps a typed name the model agreed with, and compares other photos only with typed names', async () => {
    const typed = db.saveShoe({ name: 'Pegasus 41', brand: 'Nike' });
    setPhoto(typed.id, '2026-12-01T00:00:00.000Z');
    await curateShoe(typed.id, reply(PEGASUS));
    setPhoto(typed.id, '2026-12-02T00:00:00.000Z');
    await curateShoe(typed.id, reply({ ...PEGASUS, name: 'Pegasus 42' }));
    assert.equal(db.getShoeById(typed.id)!.name, 'Pegasus 41');

    const unnamed = db.saveShoe({ name: '' });
    setPhoto(unnamed.id, '2026-12-01T00:00:00.000Z');
    const seen: string[] = [];
    await curateShoe(unnamed.id, async (prompt, photos) => {
      seen.push(...photos.map((p) => p.name), prompt);
      return JSON.stringify({ ...PEGASUS, name: 'Guessed 9' });
    });
    assert.deepEqual(seen.slice(0, -1), ['photo.png', 'other-1.png']);
    assert.match(seen.at(-1)!, /other-1\.png: "Nike Pegasus 41"/);
    assert.deepEqual(db.listAthleteNamedShoes().map((s) => s.name), ['Pegasus 41']);
  });

  it('drops the answer when the photo was replaced while the model read it', async () => {
    const shoe = db.saveShoe({ name: '' });
    setPhoto(shoe.id, '2026-12-01T00:00:00.000Z');
    await curateShoe(shoe.id, async () => {
      setPhoto(shoe.id, '2026-12-03T00:00:00.000Z');
      return JSON.stringify(PEGASUS);
    });
    assert.equal(db.getShoeById(shoe.id)!.name, '');
    assert.deepEqual(db.listShoeIdsToCurate(), [shoe.id]);
  });

  it('leaves the photo for later when the run fails, but not when the reply is unusable', async () => {
    const shoe = db.saveShoe({ name: '' });
    setPhoto(shoe.id, '2026-12-01T00:00:00.000Z');
    await assert.rejects(curateShoe(shoe.id, async () => Promise.reject(new Error('timed out'))));
    assert.ok(db.listShoeIdsToCurate().includes(shoe.id));
    await curateShoe(shoe.id, async () => 'I cannot see a photo.');
    assert.equal(db.listShoeIdsToCurate().includes(shoe.id), false);
    assert.equal(parseShoeDetails('{"accentColor":"red","name":7}')?.accentColor, '');
  });
});
