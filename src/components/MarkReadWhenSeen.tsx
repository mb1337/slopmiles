import { useEffect, useRef, useState, type ReactNode } from 'react';
import { usePageVisible } from '../lib/usePageVisible';

/**
 * A section that counts as read once its start, or any later part, is properly on screen. Give it a
 * `key` for what it shows, so having seen one review doesn't carry over to the next.
 */
export function MarkReadWhenSeen({
  isUnread,
  onRead,
  className,
  children,
}: {
  isUnread: boolean;
  onRead: () => void;
  className?: string;
  children: ReactNode;
}) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const [onScreen, setOnScreen] = useState(false);
  const pageVisible = usePageVisible();

  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const observer = new IntersectionObserver(
      (entries) => setOnScreen(entries.at(-1)?.isIntersecting ?? false),
      // More than a sliver above the bottom edge, which phones cover with the tab bar.
      { rootMargin: '0px 0px -160px 0px' }
    );
    observer.observe(section);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (isUnread && onScreen && pageVisible) onRead();
  }, [isUnread, onScreen, pageVisible, onRead]);

  return (
    <section ref={sectionRef} className={className}>
      {children}
    </section>
  );
}
