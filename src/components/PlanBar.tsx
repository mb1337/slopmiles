/** Pale for what was planned, solid for what was done. Bars in one list share `scale`. */
export function PlanBar({
  planned,
  done,
  scale,
  color,
}: {
  planned: number;
  done: number;
  /** The amount a full-width bar stands for. */
  scale: number;
  color: string;
}) {
  if (planned <= 0 && done <= 0) return null;
  const width = (amount: number) => `${Math.min(100, (amount / scale) * 100)}%`;
  return (
    <span aria-hidden="true" className="relative mt-1.5 block h-1.5">
      <span
        className="absolute inset-y-0 left-0 rounded-full"
        style={{ width: width(planned), backgroundColor: color, opacity: 0.35 }}
      />
      <span
        className="absolute inset-y-0 left-0 rounded-full"
        style={{ width: width(done), backgroundColor: color }}
      />
    </span>
  );
}
