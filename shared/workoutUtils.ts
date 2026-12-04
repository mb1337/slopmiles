const EMPTY_STRENGTH_ADDON_RE =
  /^(none|n\/?a|nil|null|[-–—]+|no\s+strength(\s+(add-?on|routine|training|session|work|today))?|none\s*([—–\-:(,].*|\b(today|scheduled|needed|required|planned)\b.*))\.?$/i;

export function normalizeStrengthAddon(value?: string | null): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (EMPTY_STRENGTH_ADDON_RE.test(trimmed)) return '';
  return trimmed;
}
