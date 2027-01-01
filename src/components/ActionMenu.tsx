import { useEffect, useId, useRef, useState, type ComponentType, type KeyboardEvent, type SVGProps } from 'react';
import { Ellipsis } from 'lucide-react';
import { supportsAnchorPositionArea } from '../lib/browser';
import { UnreadDot } from './UnreadDot';

export interface Action {
  /** For a label that changes. */
  id?: string;
  label: string;
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
  run?: () => void;
  /** Makes it a link. */
  href?: string;
  unreadLabel?: string;
  isDestructive?: boolean;
  /** For an action whose label says how it went. */
  keepsMenuOpen?: boolean;
}

const ITEM_CLASS =
  'flex min-h-10 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-semibold transition-colors hover:bg-slop-panel focus-visible:bg-slop-panel pointer-coarse:min-h-11';

/** A three-dot button with the actions that don't need one of their own. */
export function ActionMenu({
  actions,
  label,
  className,
  unreadLabel,
}: {
  actions: Action[];
  label: string;
  className: string;
  /** Names something unread behind the menu, and shows a dot for it. */
  unreadLabel?: string;
}) {
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const handleToggle = (e: Event) => {
      const isOpen = (e as ToggleEvent).newState === 'open';
      setOpen(isOpen);
      if (!isOpen) return;
      const trigger = triggerRef.current;
      if (trigger && !supportsAnchorPositionArea()) {
        const rect = trigger.getBoundingClientRect();
        const fitsBelow = window.innerHeight - rect.bottom >= menu.offsetHeight + 14;
        menu.style.inset = 'auto';
        menu.style.top = `${fitsBelow ? rect.bottom + 6 : Math.max(8, rect.top - menu.offsetHeight - 6)}px`;
        menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8))}px`;
      }
      menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    };
    menu.addEventListener('toggle', handleToggle);
    return () => menu.removeEventListener('toggle', handleToggle);
  }, []);

  // Without anchor positioning the menu can't follow its button, so it closes instead.
  useEffect(() => {
    if (!open || supportsAnchorPositionArea()) return;
    const close = () => menuRef.current?.hidePopover();
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') {
      menuRef.current?.hidePopover();
      return;
    }
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: (index + 1) % items.length,
      ArrowUp: (index - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    items[next].focus();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        popoverTarget={menuId}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={unreadLabel ? `${label}, ${unreadLabel}` : label}
        title={label}
        className={`slop-btn relative inline-flex shrink-0 items-center justify-center ${className}`}
      >
        <Ellipsis aria-hidden="true" className="h-5 w-5 stroke-[2.5]" />
        {unreadLabel && <UnreadDot label={unreadLabel} className="absolute right-2 top-2" />}
      </button>
      <div
        ref={menuRef}
        id={menuId}
        popover="auto"
        role="menu"
        aria-label={label}
        onKeyDown={handleKeyDown}
        className="slop-popover min-w-52 rounded-2xl border border-black/[0.1] bg-slop-surface p-1.5 shadow-xl dark:border-white/[0.12]"
      >
        {actions.map(({ id, label: actionLabel, Icon, run, href, unreadLabel: itemUnread, isDestructive, keepsMenuOpen }) => {
          const content = (
            <>
              <Icon
                aria-hidden="true"
                className={`h-4 w-4 shrink-0 ${isDestructive ? '' : 'text-stone-500 dark:text-stone-400'}`}
              />
              {actionLabel}
              {itemUnread && <UnreadDot label={itemUnread} />}
            </>
          );
          const className = `${ITEM_CLASS} ${isDestructive ? 'text-rose-700 dark:text-rose-400' : 'text-slop-ink'}`;
          const handleClick = () => {
            if (!keepsMenuOpen) menuRef.current?.hidePopover();
            run?.();
          };
          return href ? (
            <a key={id ?? actionLabel} href={href} role="menuitem" tabIndex={-1} onClick={handleClick} className={className}>
              {content}
            </a>
          ) : (
            <button
              key={id ?? actionLabel}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={handleClick}
              className={className}
            >
              {content}
            </button>
          );
        })}
      </div>
    </>
  );
}
