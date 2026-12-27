const UPDATE_CHECK_MIN_INTERVAL_MS = 30 * 60_000;
const SW_READY_TIMEOUT_MS = 8_000;

export function isIosDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  // iPadOS 13+ reports Macintosh in UA with multi-touch support
  return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1;
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    Boolean(nav.standalone) ||
    Boolean(window.matchMedia?.('(display-mode: standalone)').matches)
  );
}

export type PushEnvironmentReason =
  | 'ready'
  | 'insecure_context'
  | 'ios_install_required'
  | 'unsupported'
  | 'denied';

export interface PushEnvironmentStatus {
  supported: boolean;
  reason: PushEnvironmentReason;
  permission: NotificationPermission | 'unsupported';
  isIos: boolean;
  isStandalone: boolean;
  isSecureContext: boolean;
}

export function getPushEnvironmentStatus(): PushEnvironmentStatus {
  const isIos = isIosDevice();
  const isStandalone = isStandalonePwa();
  const isSecureContext = typeof window !== 'undefined' && Boolean(window.isSecureContext);
  const status = (
    supported: boolean,
    reason: PushEnvironmentReason,
    permission: NotificationPermission | 'unsupported' = 'unsupported'
  ): PushEnvironmentStatus => ({
    supported,
    reason,
    permission,
    isIos,
    isStandalone,
    isSecureContext,
  });

  if (!isSecureContext) return status(false, 'insecure_context');

  // On iOS Safari (16.4+), Web Push and Notification APIs are only exposed
  // after the web app is added to the Home Screen and launched standalone.
  if (isIos && !isStandalone) {
    return status(
      false,
      'ios_install_required',
      typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
    );
  }

  const hasApis =
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window &&
    typeof Notification !== 'undefined';

  if (!hasApis) return status(false, 'unsupported');

  const permission = Notification.permission;
  if (permission === 'denied') return status(false, 'denied', permission);
  return status(true, 'ready', permission);
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function arrayBufferToBase64Url(buffer: ArrayBuffer | null): string | null {
  if (!buffer) return null;
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function arraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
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

export async function getPwaServiceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  if (typeof window === 'undefined' || !window.isSecureContext || !('serviceWorker' in navigator)) {
    throw new Error('Service workers require HTTPS.');
  }

  let existing = await navigator.serviceWorker.getRegistration('/');
  if (!existing) {
    if (!import.meta.env.PROD) {
      throw new Error(
        'Push notifications require the production PWA service worker (run npm run build && npm start, or deploy via Docker).'
      );
    }
    existing = await navigator.serviceWorker.register('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    });
  }

  const readyPromise = navigator.serviceWorker.ready;
  let timerId: number | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timerId = window.setTimeout(() => {
      reject(new Error('Service worker took too long to activate. Try reloading SlopMiles.'));
    }, SW_READY_TIMEOUT_MS);
  });

  try {
    return await Promise.race([readyPromise, timeoutPromise]);
  } finally {
    if (timerId !== null) window.clearTimeout(timerId);
  }
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (typeof window === 'undefined' || !window.isSecureContext || !('serviceWorker' in navigator)) {
    return null;
  }
  if (!('PushManager' in window)) return null;
  try {
    const registration = await navigator.serviceWorker.getRegistration('/');
    if (!registration?.pushManager) return null;
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export interface SerializedPushSubscription {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  isStandalone: boolean;
}

export function serializePushSubscription(
  sub: PushSubscription
): SerializedPushSubscription | null {
  const json = typeof sub.toJSON === 'function' ? sub.toJSON() : null;
  const p256dh = json?.keys?.p256dh || arrayBufferToBase64Url(sub.getKey('p256dh'));
  const auth = json?.keys?.auth || arrayBufferToBase64Url(sub.getKey('auth'));
  if (!sub.endpoint || !p256dh || !auth) return null;
  return {
    endpoint: sub.endpoint,
    keys: { p256dh, auth },
    isStandalone: isStandalonePwa(),
  };
}

/**
 * Requests notification permission directly within the user gesture (required by iOS Safari 16.4+)
 * and creates/reuses a Web Push subscription bound to the server's VAPID public key.
 */
export async function subscribeCurrentDeviceToPush(
  vapidPublicKey: string
): Promise<SerializedPushSubscription> {
  if (typeof Notification === 'undefined' || !('PushManager' in window)) {
    throw new Error('Web Push is not supported in this browser context.');
  }

  // CRITICAL for iOS Safari: call Notification.requestPermission() BEFORE any other await
  // so WebKit preserves the transient user activation gesture.
  let permission: NotificationPermission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }
  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'Notifications were blocked. Re-enable them in your device Settings for SlopMiles.'
        : 'Notification permission was dismissed. Tap Enable again when ready.'
    );
  }

  const registration = await getPwaServiceWorkerRegistration();
  if (!registration.pushManager) {
    throw new Error('PushManager is unavailable for this service worker.');
  }

  const desiredKey = urlBase64ToUint8Array(vapidPublicKey);
  let subscription = await registration.pushManager.getSubscription();

  if (subscription) {
    const existingKey = subscription.options?.applicationServerKey;
    if (existingKey && !arraysEqual(new Uint8Array(existingKey), desiredKey)) {
      await subscription.unsubscribe().catch(() => undefined);
      subscription = null;
    }
  }

  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: desiredKey,
    });
  }

  const serialized = serializePushSubscription(subscription);
  if (!serialized) {
    throw new Error('Browser returned a push subscription without encryption keys.');
  }
  return serialized;
}

export async function unsubscribeCurrentDeviceFromPush(): Promise<string | null> {
  const existing = await getCurrentPushSubscription();
  if (!existing) return null;
  const endpoint = existing.endpoint;
  await existing.unsubscribe().catch(() => undefined);
  return endpoint;
}

export function clearAppBadge(): void {
  if (typeof navigator === 'undefined') return;
  const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
  if (typeof nav.clearAppBadge === 'function') {
    void nav.clearAppBadge().catch(() => undefined);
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

/** Takes down this device's delivered notifications with `tag`, once what they announced was seen. */
export function closeNotifications(tag: string): void {
  // Absent on plain-HTTP LAN addresses, which can't have shown any.
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker
    .getRegistration('/')
    .then((registration) => registration?.getNotifications({ tag }))
    .then((notifications) => notifications?.forEach((notification) => notification.close()))
    .catch(() => undefined);
}
