import { lazy, type ComponentType } from 'react';

const RELOADED_AT_KEY = 'slopmiles-view-reloaded-at';
/** A load that fails again this soon after a reload won't be fixed by another one. */
const RELOAD_COOLDOWN_MS = 30_000;

interface ReloadDeps {
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  reload: () => void;
  now: () => number;
}

function browserDeps(): ReloadDeps {
  return {
    storage: window.sessionStorage,
    reload: () => window.location.reload(),
    now: () => Date.now(),
  };
}

function shouldReload({ storage, now }: ReloadDeps): boolean {
  const last = Number(storage.getItem(RELOADED_AT_KEY)) || 0;
  if (now() - last < RELOAD_COOLDOWN_MS) return false;
  storage.setItem(RELOADED_AT_KEY, String(now()));
  return true;
}

/**
 * Loads a view's script. A tab left open across a server update asks for scripts that no longer
 * exist, so the first failure reloads the page to pick up the new version.
 */
export async function loadOrReload<T>(
  load: () => Promise<T>,
  getDeps: () => ReloadDeps = browserDeps
): Promise<T> {
  try {
    return await load();
  } catch (err) {
    try {
      const deps = getDeps();
      if (!shouldReload(deps)) throw err;
      deps.reload();
    } catch {
      // Without storage to stop a reload loop, show the error screen instead.
      throw err;
    }
    // Keep the loading state up until the page goes away.
    return new Promise<T>(() => {});
  }
}

// Same constraint as React.lazy, which needs `any` to accept components with required props.
export function lazyView<T extends ComponentType<any>>(load: () => Promise<T>) {
  return lazy(() => loadOrReload(async () => ({ default: await load() })));
}
