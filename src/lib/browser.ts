import type React from 'react';

export function getScrollBehavior(): ScrollBehavior {
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return 'auto';
  }
  return 'smooth';
}

export function isImeComposingKeyEvent(event: React.KeyboardEvent): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

function legacyCopyText(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

/**
 * Copies text via Async Clipboard API with a fallback for plain-HTTP LAN origins
 * where navigator.clipboard is unavailable.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy copy for non-HTTPS LAN origins
  }
  return legacyCopyText(text);
}

export function supportsAnchorPositionArea(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
    ? CSS.supports('position-area: block-end')
    : false;
}

export interface AccordionRevealScrollResult {
  /** Synchronous scroll target to cancel layout shift from collapsing an earlier item. */
  anchorScrollTop: number | null;
  /** Follow-up scroll target so the opened item sits cleanly within [safeTop, safeBottom]. */
  revealScrollTop: number | null;
}

export function computeAccordionRevealScroll(params: {
  scrollY: number;
  prevTop: number;
  nextTop: number;
  nextBottom: number;
  safeTop: number;
  safeBottom: number;
  driftThreshold?: number;
}): AccordionRevealScrollResult {
  const {
    scrollY,
    prevTop,
    nextTop,
    nextBottom,
    safeTop,
    safeBottom,
    driftThreshold = 1,
  } = params;

  const drift = nextTop - prevTop;
  let effectiveScrollY = scrollY;
  let anchorScrollTop: number | null = null;

  if (Math.abs(drift) > driftThreshold) {
    const candidate = Math.max(0, scrollY + drift);
    if (Math.abs(candidate - scrollY) > driftThreshold) {
      effectiveScrollY = candidate;
      anchorScrollTop = candidate;
    }
  }

  const appliedShift = effectiveScrollY - scrollY;
  const anchoredTop = nextTop - appliedShift;
  const anchoredBottom = nextBottom - appliedShift;

  let revealDelta = 0;
  if (anchoredTop < safeTop) {
    revealDelta = anchoredTop - safeTop;
  } else if (anchoredBottom > safeBottom) {
    revealDelta = Math.max(0, Math.min(anchoredTop - safeTop, anchoredBottom - safeBottom));
  }

  let revealScrollTop: number | null = null;
  if (Math.abs(revealDelta) > driftThreshold) {
    const candidate = Math.max(0, effectiveScrollY + revealDelta);
    if (Math.abs(candidate - effectiveScrollY) > driftThreshold) {
      revealScrollTop = candidate;
    }
  }

  return { anchorScrollTop, revealScrollTop };
}
