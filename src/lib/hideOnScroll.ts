import { useEffect, useRef, useState } from 'react';

/** Scroll distance in one direction before the header toggles, so small jitters don't flicker it. */
const DIRECTION_THRESHOLD_PX = 10;

export interface HideOnScrollState {
  hidden: boolean;
  /** Scroll position where the current run in one direction started. */
  anchorY: number;
  lastY: number;
}

/**
 * Decides whether a top bar should be hidden after the page scrolls to `y`.
 * Always shows near the top, ignores iOS rubber-band overscroll past either end,
 * and only flips after the user has moved `DIRECTION_THRESHOLD_PX` in one direction.
 */
export function nextHideOnScrollState(
  state: HideOnScrollState,
  y: number,
  maxY: number,
  revealZone: number,
): HideOnScrollState {
  if (y <= revealZone) {
    return { hidden: false, anchorY: Math.max(y, 0), lastY: Math.max(y, 0) };
  }
  // Overscroll bounce at the bottom reverses direction without user intent.
  if (y > maxY) return state;

  const goingDown = y > state.lastY;
  const wasGoingDown = state.lastY > state.anchorY;
  const anchorY = y === state.lastY || goingDown === wasGoingDown ? state.anchorY : state.lastY;
  const travelled = y - anchorY;

  let hidden = state.hidden;
  if (travelled >= DIRECTION_THRESHOLD_PX) hidden = true;
  else if (travelled <= -DIRECTION_THRESHOLD_PX) hidden = false;
  return { hidden, anchorY, lastY: y };
}

/**
 * Returns true while the window is being scrolled down (past `revealZone` px),
 * false once the user scrolls back up. Pass `enabled: false` to pin it visible.
 */
export function useHideOnScroll({ enabled, revealZone }: { enabled: boolean; revealZone: number }): boolean {
  const [hidden, setHidden] = useState(false);
  const stateRef = useRef<HideOnScrollState>({ hidden: false, anchorY: 0, lastY: 0 });

  useEffect(() => {
    if (!enabled) {
      stateRef.current = { hidden: false, anchorY: 0, lastY: 0 };
      setHidden(false);
      return;
    }

    let frame = 0;
    const update = () => {
      frame = 0;
      const root = document.documentElement;
      const maxY = Math.max(root.scrollHeight - window.innerHeight, 0);
      const next = nextHideOnScrollState(stateRef.current, window.scrollY, maxY, revealZone);
      stateRef.current = next;
      setHidden(next.hidden);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    stateRef.current = { hidden: false, anchorY: window.scrollY, lastY: window.scrollY };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [enabled, revealZone]);

  return hidden;
}
