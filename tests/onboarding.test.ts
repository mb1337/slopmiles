import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-onboarding-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');

after(() => {
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('onboarding', () => {
  it('starts a fresh server blank and not onboarded', () => {
    const settings = db.getAppSettings();
    assert.equal(settings.onboardingCompleted, false);
    assert.equal(settings.athlete.name, '');
    assert.equal(settings.athlete.coachingPhilosophy, '');
    assert.equal(settings.athlete.strengthDaysPerWeek, 0);
    assert.equal(settings.athlete.strengthEquipment, '');
    assert.equal(settings.athlete.strengthNotes, '');
  });

  it('saving the profile during onboarding does not finish it', () => {
    db.saveAthleteProfile({ name: 'Sam', coachingPhilosophy: 'Keep it simple' });
    assert.equal(db.isOnboardingCompleted(), false);
    assert.equal(db.getAthleteProfile().name, 'Sam');
  });

  it('can be finished and shown again', () => {
    db.saveOnboardingCompleted(true);
    assert.equal(db.getAppSettings().onboardingCompleted, true);
    db.saveOnboardingCompleted(false);
    assert.equal(db.getAppSettings().onboardingCompleted, false);
  });
});
