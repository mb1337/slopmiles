import { useEffect, useState } from 'react';
import { DESKTOP_MEDIA_QUERY } from './useMediaQuery';

const NON_KEYBOARD_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'date',
  'datetime-local',
  'file',
  'hidden',
  'image',
  'month',
  'radio',
  'range',
  'reset',
  'submit',
  'time',
  'week',
]);

const TOUCH_PRIMARY_MEDIA_QUERY = '(pointer: coarse) and (hover: none)';

const FOCUS_BLUR_GRACE_MS = 140;
const EAGER_FOCUS_VERIFY_MS = 750;
const BLUR_SETTLE_CHECK_MS = 350;

export interface TextEntryLike {
  tagName?: string;
  isContentEditable?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  getAttribute?: (name: string) => string | null;
  hasAttribute?: (name: string) => boolean;
}

/**
 * Returns true when an element is an editable text/numeric control that opens
 * a software keyboard on touch devices (excluding native pickers like date/select
 * and non-text inputs like checkboxes, buttons, or ranges).
 */
export function isTextEntryElement(el: unknown): boolean {
  if (!el || typeof el !== 'object') return false;
  const node = el as TextEntryLike;

  const inputMode = node.getAttribute?.('inputmode')?.toLowerCase();
  if (inputMode === 'none') return false;

  if (node.isContentEditable) return true;

  const tag = node.tagName?.toUpperCase();
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false;

  if (node.disabled || node.hasAttribute?.('disabled')) return false;
  if (node.readOnly || node.hasAttribute?.('readonly')) return false;

  if (tag === 'TEXTAREA') return true;

  const type = (node.getAttribute?.('type') || 'text').toLowerCase();
  return !NON_KEYBOARD_INPUT_TYPES.has(type);
}

export interface KeyboardViewportSnapshot {
  layoutWidth: number;
  layoutHeight: number;
  visualHeight: number;
  visualOffsetTop: number;
  visualScale: number;
  baselineWidth: number;
  baselineHeight: number;
  isTextEntryFocused: boolean;
  wasViewportKeyboardOpen: boolean;
}

export interface KeyboardViewportEvaluation {
  viewportKeyboardOpen: boolean;
  nextBaselineWidth: number;
  nextBaselineHeight: number;
  /** Unscaled visual viewport top offset in layout pixels (0 when pinch-zoomed). */
  visualTop: number;
  /** Unscaled distance from bottom of visual viewport to bottom of layout viewport. */
  visualBottomInset: number;
}

/**
 * Pure evaluator for virtual keyboard visibility from layout + visualViewport
 * geometry. Handles:
 * - iOS Safari & Chrome Android (`resizes-visual`), where visualViewport shrinks
 *   while window.innerHeight stays fixed
 * - Firefox Android (`resizes-content`), where both shrink together relative to
 *   the resting orientation baseline
 * - Pinch-to-zoom (`visualScale > 1`), which shrinks visualHeight without a keyboard
 * - Safari address bar show/hide while scrolling (~50-110px), which must not false-trigger
 */
export function evaluateMobileKeyboardViewport(
  snapshot: KeyboardViewportSnapshot
): KeyboardViewportEvaluation {
  const {
    layoutWidth,
    layoutHeight,
    visualHeight,
    visualOffsetTop,
    visualScale,
    baselineWidth,
    baselineHeight,
    isTextEntryFocused,
    wasViewportKeyboardOpen,
  } = snapshot;

  const scale = visualScale > 0 ? visualScale : 1;
  const effectiveVisualHeight = visualHeight * scale;
  const currentMaxHeight = Math.max(layoutHeight, effectiveVisualHeight);

  const orientationChanged = Math.abs(layoutWidth - baselineWidth) > 40;
  let nextBaselineWidth = orientationChanged ? layoutWidth : baselineWidth;
  let nextBaselineHeight = orientationChanged
    ? currentMaxHeight
    : Math.max(baselineHeight, currentMaxHeight);

  const visualInset = Math.max(0, layoutHeight - effectiveVisualHeight);
  const baselineInset = Math.max(0, nextBaselineHeight - effectiveVisualHeight);

  const openThreshold = Math.max(120, Math.min(180, Math.round(nextBaselineHeight * 0.2)));
  const closeThreshold = Math.round(openThreshold * 0.6);

  const visualOpenThreshold = isTextEntryFocused ? 110 : openThreshold;
  const visualCloseThreshold = 60;

  const shrunkViaVisualViewport =
    visualInset >= (wasViewportKeyboardOpen ? visualCloseThreshold : visualOpenThreshold);
  const shrunkViaBaseline =
    (isTextEntryFocused || wasViewportKeyboardOpen) &&
    baselineInset >= (wasViewportKeyboardOpen ? closeThreshold : openThreshold);

  const viewportKeyboardOpen = shrunkViaVisualViewport || shrunkViaBaseline;

  if (!viewportKeyboardOpen && !isTextEntryFocused && visualInset < 60) {
    nextBaselineWidth = layoutWidth;
    nextBaselineHeight = currentMaxHeight;
  }

  const isPinchZoomed = scale > 1.02;
  const visualTop = isPinchZoomed ? 0 : Math.max(0, Math.round(visualOffsetTop));
  const visualBottomInset = isPinchZoomed
    ? 0
    : Math.max(0, Math.round(layoutHeight - (visualOffsetTop + visualHeight)));

  return {
    viewportKeyboardOpen,
    nextBaselineWidth,
    nextBaselineHeight,
    visualTop,
    visualBottomInset,
  };
}

export interface MobileKeyboardState {
  isKeyboardOpen: boolean;
  isViewportShrunk: boolean;
  visualTop: number;
  visualBottomInset: number;
}

const INITIAL_STATE: MobileKeyboardState = {
  isKeyboardOpen: false,
  isViewportShrunk: false,
  visualTop: 0,
  visualBottomInset: 0,
};

function isTouchPrimaryDevice(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(TOUCH_PRIMARY_MEDIA_QUERY).matches;
}

/**
 * Tracks whether an on-screen mobile virtual keyboard is open below the `lg`
 * desktop breakpoint, and optionally reports visualViewport insets for
 * full-screen layouts (like Coach Chat) when the keyboard is active.
 */
export function useMobileKeyboard(options?: {
  trackViewportGeometry?: boolean;
}): MobileKeyboardState {
  const trackGeometry = Boolean(options?.trackViewportGeometry);
  const [state, setState] = useState<MobileKeyboardState>(INITIAL_STATE);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const desktopMq =
      typeof window.matchMedia === 'function' ? window.matchMedia(DESKTOP_MEDIA_QUERY) : null;

    let baselineWidth = window.innerWidth;
    let baselineHeight = Math.max(
      window.innerHeight,
      window.visualViewport ? window.visualViewport.height * window.visualViewport.scale : 0
    );
    let viewportKeyboardOpen = false;
    let focusPendingOpen = false;

    let blurGraceTimer: number | null = null;
    let verifyTimer: number | null = null;
    let settleTimer: number | null = null;

    const clearTimer = (id: number | null): null => {
      if (id !== null) window.clearTimeout(id);
      return null;
    };

    const publish = (next: MobileKeyboardState) => {
      setState((prev) =>
        prev.isKeyboardOpen === next.isKeyboardOpen &&
        prev.isViewportShrunk === next.isViewportShrunk &&
        prev.visualTop === next.visualTop &&
        prev.visualBottomInset === next.visualBottomInset
          ? prev
          : next
      );
    };

    const sync = () => {
      if (desktopMq?.matches) {
        viewportKeyboardOpen = false;
        focusPendingOpen = false;
        blurGraceTimer = clearTimer(blurGraceTimer);
        verifyTimer = clearTimer(verifyTimer);
        settleTimer = clearTimer(settleTimer);
        publish(INITIAL_STATE);
        return;
      }

      const vv = window.visualViewport;
      const focused = isTextEntryElement(document.activeElement);
      const evalResult = evaluateMobileKeyboardViewport({
        layoutWidth: window.innerWidth,
        layoutHeight: window.innerHeight,
        visualHeight: vv ? vv.height : window.innerHeight,
        visualOffsetTop: vv ? vv.offsetTop : 0,
        visualScale: vv ? vv.scale : 1,
        baselineWidth,
        baselineHeight,
        isTextEntryFocused: focused,
        wasViewportKeyboardOpen: viewportKeyboardOpen,
      });

      const wasOpen = viewportKeyboardOpen;
      baselineWidth = evalResult.nextBaselineWidth;
      baselineHeight = evalResult.nextBaselineHeight;
      viewportKeyboardOpen = evalResult.viewportKeyboardOpen;

      if (viewportKeyboardOpen) {
        // Real viewport shrink confirmed the software keyboard opened.
        verifyTimer = clearTimer(verifyTimer);
      } else if (wasOpen) {
        // Software keyboard visibly dismissed (e.g. Android Back button while input stays focused).
        focusPendingOpen = false;
        blurGraceTimer = clearTimer(blurGraceTimer);
        verifyTimer = clearTimer(verifyTimer);
      }

      const isKeyboardOpen = viewportKeyboardOpen || focusPendingOpen;
      publish({
        isKeyboardOpen,
        isViewportShrunk: viewportKeyboardOpen,
        visualTop: trackGeometry && viewportKeyboardOpen ? evalResult.visualTop : 0,
        visualBottomInset:
          trackGeometry && viewportKeyboardOpen ? evalResult.visualBottomInset : 0,
      });
    };

    const handleFocusIn = (event: FocusEvent) => {
      if (desktopMq?.matches) return;
      if (!isTextEntryElement(event.target)) return;

      blurGraceTimer = clearTimer(blurGraceTimer);
      settleTimer = clearTimer(settleTimer);

      if (isTouchPrimaryDevice()) {
        focusPendingOpen = true;
        verifyTimer = clearTimer(verifyTimer);
        if (window.visualViewport) {
          // If a touch device has a hardware keyboard attached (e.g. iPad + Magic Keyboard),
          // release the eager focus hold once it is clear no software keyboard opened.
          verifyTimer = window.setTimeout(() => {
            verifyTimer = null;
            if (!viewportKeyboardOpen) {
              focusPendingOpen = false;
              sync();
            }
          }, EAGER_FOCUS_VERIFY_MS);
        }
      }

      sync();
    };

    const handleFocusOut = (event: FocusEvent) => {
      if (isTextEntryElement(event.relatedTarget)) return;

      blurGraceTimer = clearTimer(blurGraceTimer);
      blurGraceTimer = window.setTimeout(() => {
        blurGraceTimer = null;
        if (!isTextEntryElement(document.activeElement)) {
          focusPendingOpen = false;
          verifyTimer = clearTimer(verifyTimer);
          sync();
        }
      }, FOCUS_BLUR_GRACE_MS);

      settleTimer = clearTimer(settleTimer);
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        sync();
      }, BLUR_SETTLE_CHECK_MS);
    };

    const handleOrientationChange = () => {
      baselineWidth = window.innerWidth;
      baselineHeight = window.innerHeight;
      sync();
    };

    sync();

    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', handleOrientationChange);
    desktopMq?.addEventListener('change', sync);

    const vv = window.visualViewport;
    vv?.addEventListener('resize', sync);
    vv?.addEventListener('scroll', sync);

    return () => {
      clearTimer(blurGraceTimer);
      clearTimer(verifyTimer);
      clearTimer(settleTimer);
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', handleOrientationChange);
      desktopMq?.removeEventListener('change', sync);
      vv?.removeEventListener('resize', sync);
      vv?.removeEventListener('scroll', sync);
    };
  }, [trackGeometry]);

  return state;
}
