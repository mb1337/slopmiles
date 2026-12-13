/**
 * Shared mobile pairing URI helpers (`slopmiles://pair?server=<url>&code=<code>`).
 * Used by the server, CLI, and web UI; mirrored by `PairingPayload` in the iOS app.
 */

export const PAIRING_URI_SCHEME = 'slopmiles';
export const PAIRING_URI_HOST = 'pair';

export interface MobilePairingPayload {
  serverUrl: string;
  code: string | null;
}

/**
 * Normalizes a server base URL to `http(s)://host[:port]` (plus optional subpath if present),
 * stripping trailing slashes and a stray `/api` suffix.
 */
export function normalizeServerBaseUrl(raw: string): string | null {
  let text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  if (!text.includes('://')) text = `http://${text}`;
  text = text.replace(/\/+$/, '');
  if (text.toLowerCase().endsWith('/api')) {
    text = text.slice(0, -4).replace(/\/+$/, '');
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  // Reconstruct without trailing slash on bare root path
  const pathname = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${pathname}`;
}

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.localhost')
  );
}

export function isLoopbackServerUrl(rawUrl: string): boolean {
  const normalized = normalizeServerBaseUrl(rawUrl);
  if (!normalized) return false;
  try {
    return isLoopbackHostname(new URL(normalized).hostname);
  } catch {
    return false;
  }
}

/** Builds a `slopmiles://pair?server=...&code=...` pairing URI for QR codes and deep links. */
export function buildMobilePairingUri(params: {
  serverUrl: string;
  code?: string | null;
}): string {
  const normalized = normalizeServerBaseUrl(params.serverUrl);
  if (!normalized) {
    throw new Error('Invalid server URL for mobile pairing URI.');
  }
  const query = new URLSearchParams();
  query.set('server', normalized);
  const trimmedCode = params.code?.trim();
  if (trimmedCode) {
    query.set('code', trimmedCode);
  }
  return `${PAIRING_URI_SCHEME}://${PAIRING_URI_HOST}?${query.toString()}`;
}

/**
 * Parses either:
 *  - `slopmiles://pair?server=<url>&code=<code>` (code optional when auth is disabled), or
 *  - a web magic login URL `http(s)://<host>/auth/login?code=<code>` (or `/?code=<code>`).
 */
export function parseMobilePairingUri(raw: string): MobilePairingPayload | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  const scheme = url.protocol.replace(/:$/, '').toLowerCase();
  if (scheme === PAIRING_URI_SCHEME) {
    const target = (url.hostname || url.pathname.replace(/^\/+/, '')).toLowerCase();
    if (target !== PAIRING_URI_HOST) return null;
    const rawServer = url.searchParams.get('server') ?? '';
    const serverUrl = normalizeServerBaseUrl(rawServer);
    if (!serverUrl) return null;
    const rawCode = url.searchParams.get('code')?.trim() ?? '';
    return { serverUrl, code: rawCode || null };
  }

  if (scheme === 'http' || scheme === 'https') {
    const rawCode = url.searchParams.get('code')?.trim() ?? '';
    if (!rawCode) return null;
    const serverUrl = normalizeServerBaseUrl(url.origin);
    if (!serverUrl) return null;
    return { serverUrl, code: rawCode };
  }

  return null;
}
