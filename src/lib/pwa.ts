const UPDATE_CHECK_MIN_INTERVAL_MS = 30 * 60_000;

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    Boolean(nav.standalone) ||
    Boolean(window.matchMedia?.('(display-mode: standalone)').matches)
  );
}

export function registerPwaServiceWorker(): void {
  if (typeof window === 'undefined' || !import.meta.env.PROD) return;
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;

  const register = () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((registration) => {
        let lastCheckedAt = Date.now();
        const checkForUpdates = () => {
          if (document.visibilityState !== 'visible' || !navigator.onLine) return;
          const now = Date.now();
          if (now - lastCheckedAt < UPDATE_CHECK_MIN_INTERVAL_MS) return;
          lastCheckedAt = now;
          void registration.update().catch(() => undefined);
        };
        document.addEventListener('visibilitychange', checkForUpdates);
        window.addEventListener('online', checkForUpdates);

        if (navigator.storage?.persist) {
          void navigator.storage.persist().catch(() => undefined);
        }
      })
      .catch(() => {
        // Ignore registration errors (e.g., private browsing or untrusted certs)
      });
  };

  if (document.readyState === 'complete') {
    register();
  } else {
    window.addEventListener('load', register, { once: true });
  }
}

export function clearPwaCaches(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    navigator.serviceWorker.controller?.postMessage({ type: 'CLEAR_CACHES' });
  } catch {
    // ignore messaging errors
  }
}
