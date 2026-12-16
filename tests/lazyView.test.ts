import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadOrReload } from '../src/lib/lazyView.js';

function fakeBrowser() {
  const items = new Map<string, string>();
  const browser = {
    reloads: 0,
    time: 1_000_000,
    deps: () => ({
      storage: {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => void items.set(key, value),
      },
      reload: () => void (browser.reloads += 1),
      now: () => browser.time,
    }),
  };
  return browser;
}

const missingScript = () => Promise.reject(new Error('Importing a module script failed.'));
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('loading a view', () => {
  it('returns the view without reloading', async () => {
    const browser = fakeBrowser();
    assert.equal(await loadOrReload(async () => 'view', browser.deps), 'view');
    assert.equal(browser.reloads, 0);
  });

  it('reloads once when the script is gone, then shows the error', async () => {
    const browser = fakeBrowser();
    let settled = false;
    void loadOrReload(missingScript, browser.deps).finally(() => (settled = true));
    await settle();
    assert.equal(browser.reloads, 1);
    assert.equal(settled, false);

    browser.time += 5_000;
    await assert.rejects(loadOrReload(missingScript, browser.deps), /Importing a module script/);
    assert.equal(browser.reloads, 1);

    // A later update can reload again.
    browser.time += 60_000;
    void loadOrReload(missingScript, browser.deps);
    await settle();
    assert.equal(browser.reloads, 2);
  });

  it('shows the error when storage is blocked', async () => {
    const blocked = () => {
      throw new Error('SecurityError');
    };
    await assert.rejects(loadOrReload(missingScript, blocked), /Importing a module script/);
  });
});
