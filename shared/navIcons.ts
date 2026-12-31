/**
 * Primary-navigation icon geometry, shared by the web nav (`src/components/NavIcons.tsx`)
 * and the native iOS tab bar (`scripts/generate-ios-nav-icons.ts` writes these as
 * template SVGs into the asset catalog). Edit shapes here, then rerun the generator.
 *
 * Every icon sits on a 24×24 grid and is drawn in one color (`currentColor` on web,
 * the tab tint on iOS) using three layer kinds:
 * - `tint`: a translucent wash behind the outline (`NAV_ICON_TINT_OPACITY`)
 * - `stroke`: the outline, `NAV_ICON_STROKE_WIDTH` wide with round caps and joins
 * - `solid`: small filled details (dots, the medal star)
 */

/** `workouts` is only in the iPhone app, when it has no server. */
export type NavIconId = 'workouts' | 'training' | 'roadmap' | 'chat' | 'races' | 'settings';

export type NavIconLayer =
  | { kind: 'tint' | 'stroke' | 'solid'; d: string }
  | { kind: 'tint' | 'stroke' | 'solid'; circle: [cx: number, cy: number, r: number] };

export const NAV_ICON_STROKE_WIDTH = 1.75;
export const NAV_ICON_TINT_OPACITY = 0.2;

export const NAV_ICON_IDS: readonly NavIconId[] = ['workouts', 'training', 'roadmap', 'chat', 'races', 'settings'];

export const NAV_ICONS: Record<NavIconId, readonly NavIconLayer[]> = {
  // A stopwatch, ready to start.
  workouts: [
    { kind: 'tint', circle: [12, 13.75, 6.75] },
    { kind: 'stroke', circle: [12, 13.75, 6.75] },
    { kind: 'stroke', d: 'M9.75 2.75h4.5M12 2.75V7M17.25 7.25l1.4-1.4M12 13.75l2.75-2.75' },
    { kind: 'solid', circle: [12, 13.75, 1.2] },
  ],
  // A week on the calendar with a completed workout.
  training: [
    { kind: 'tint', d: 'M3.75 10V7.5A2.5 2.5 0 0 1 6.25 5h11.5a2.5 2.5 0 0 1 2.5 2.5V10Z' },
    {
      kind: 'stroke',
      d: 'M6.25 5h11.5a2.5 2.5 0 0 1 2.5 2.5v10.25a2.5 2.5 0 0 1-2.5 2.5H6.25a2.5 2.5 0 0 1-2.5-2.5V7.5A2.5 2.5 0 0 1 6.25 5ZM3.75 10h16.5M8.25 3v3.5M15.75 3v3.5',
    },
    { kind: 'stroke', d: 'M9 15.25l2 2 4-4' },
  ],
  // A winding route from where you are to the goal pin.
  roadmap: [
    { kind: 'tint', circle: [5.5, 18.5, 2.25] },
    { kind: 'stroke', circle: [5.5, 18.5, 2.25] },
    { kind: 'stroke', d: 'M7.75 18.5h4.75a2.75 2.75 0 0 0 0-5.5h-3a2.75 2.75 0 0 1 0-5.5h1.25' },
    { kind: 'tint', d: 'M17.5 13.25s-3.5-3.2-3.5-5.9a3.5 3.5 0 0 1 7 0c0 2.7-3.5 5.9-3.5 5.9Z' },
    { kind: 'stroke', d: 'M17.5 13.25s-3.5-3.2-3.5-5.9a3.5 3.5 0 0 1 7 0c0 2.7-3.5 5.9-3.5 5.9Z' },
    { kind: 'solid', circle: [17.5, 7.35, 1.3] },
  ],
  // A speech bubble with the coach typing.
  chat: [
    {
      kind: 'tint',
      d: 'M6.25 4.5h11.5a2.5 2.5 0 0 1 2.5 2.5v7.75a2.5 2.5 0 0 1-2.5 2.5h-6.5L7 20.25v-3H6.25a2.5 2.5 0 0 1-2.5-2.5V7a2.5 2.5 0 0 1 2.5-2.5Z',
    },
    {
      kind: 'stroke',
      d: 'M6.25 4.5h11.5a2.5 2.5 0 0 1 2.5 2.5v7.75a2.5 2.5 0 0 1-2.5 2.5h-6.5L7 20.25v-3H6.25a2.5 2.5 0 0 1-2.5-2.5V7a2.5 2.5 0 0 1 2.5-2.5Z',
    },
    { kind: 'solid', circle: [8.5, 10.9, 1.2] },
    { kind: 'solid', circle: [12, 10.9, 1.2] },
    { kind: 'solid', circle: [15.5, 10.9, 1.2] },
  ],
  // A finisher's medal on its ribbon.
  races: [
    { kind: 'stroke', d: 'M7.75 2.75l2.6 6.1M16.25 2.75l-2.6 6.1' },
    { kind: 'tint', circle: [12, 14.75, 6] },
    { kind: 'stroke', circle: [12, 14.75, 6] },
    {
      kind: 'solid',
      d: 'M12 11.9L12.73 13.84L14.81 13.94L13.19 15.24L13.73 17.24L12 16.1L10.27 17.24L10.81 15.24L9.19 13.94L11.27 13.84Z',
    },
  ],
  // Plan sliders.
  settings: [
    { kind: 'stroke', d: 'M4 6.5h3.25M11.75 6.5H20M4 12h8.75M17.25 12H20M4 17.5h1.75M10.25 17.5H20' },
    { kind: 'tint', circle: [9.5, 6.5, 2.25] },
    { kind: 'stroke', circle: [9.5, 6.5, 2.25] },
    { kind: 'tint', circle: [15, 12, 2.25] },
    { kind: 'stroke', circle: [15, 12, 2.25] },
    { kind: 'tint', circle: [8, 17.5, 2.25] },
    { kind: 'stroke', circle: [8, 17.5, 2.25] },
  ],
};

/** Standalone SVG markup for one icon, drawn in `color` (used for the iOS asset catalog). */
export function navIconSvg(id: NavIconId, color = '#000000'): string {
  const body = NAV_ICONS[id]
    .map((layer) => {
      const paint =
        layer.kind === 'stroke'
          ? `fill="none" stroke="${color}" stroke-width="${NAV_ICON_STROKE_WIDTH}" stroke-linecap="round" stroke-linejoin="round"`
          : layer.kind === 'tint'
            ? `fill="${color}" fill-opacity="${NAV_ICON_TINT_OPACITY}"`
            : `fill="${color}"`;
      if ('circle' in layer) {
        const [cx, cy, r] = layer.circle;
        return `  <circle cx="${cx}" cy="${cy}" r="${r}" ${paint}/>`;
      }
      return `  <path d="${layer.d}" ${paint}/>`;
    })
    .join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">\n${body}\n</svg>\n`;
}
