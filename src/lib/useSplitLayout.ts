import { useCallback, useState } from 'react';

const SPLIT_MIN_REM = 42;

/**
 * Whether an element is wide enough to show the day beside the week. It follows the element's own
 * width, not the window's, as an iPad app follows its size class in Split View.
 */
export function useSplitLayout(): [ref: (node: HTMLElement | null) => (() => void) | undefined, isSplit: boolean] {
  const [isSplit, setIsSplit] = useState(false);
  const ref = useCallback((node: HTMLElement | null) => {
    if (!node) return undefined;
    const measure = () => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setIsSplit(node.clientWidth >= SPLIT_MIN_REM * rem);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, isSplit];
}
