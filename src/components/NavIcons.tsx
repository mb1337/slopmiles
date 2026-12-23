import {
  NAV_ICON_STROKE_WIDTH,
  NAV_ICON_TINT_OPACITY,
  NAV_ICONS,
  type NavIconId,
} from '../../shared/navIcons';

/**
 * Primary-nav icon, drawn in `currentColor` so it follows the nav link's text color
 * (accent when active). The geometry is shared with the iOS tab bar.
 */
export function NavIcon({ id, className = 'h-5 w-5 shrink-0' }: { id: NavIconId; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      {NAV_ICONS[id].map((layer, i) => {
        const paint =
          layer.kind === 'stroke'
            ? {
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: NAV_ICON_STROKE_WIDTH,
                strokeLinecap: 'round' as const,
                strokeLinejoin: 'round' as const,
              }
            : layer.kind === 'tint'
              ? { fill: 'currentColor', fillOpacity: NAV_ICON_TINT_OPACITY }
              : { fill: 'currentColor' };
        if ('circle' in layer) {
          const [cx, cy, r] = layer.circle;
          return <circle key={i} cx={cx} cy={cy} r={r} {...paint} />;
        }
        return <path key={i} d={layer.d} {...paint} />;
      })}
    </svg>
  );
}
