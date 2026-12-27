/** Marks something new that hasn't been seen, such as a coach reply. */
export function UnreadDot({ label, className = '' }: { label: string; className?: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      className={`h-2 w-2 shrink-0 rounded-full bg-slop-accent ${className}`}
    />
  );
}
