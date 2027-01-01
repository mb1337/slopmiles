import type { ThemeColorId, ThemeMode } from './types.js';

export const THEME_COLOR_IDS = [
  'matcha',
  'tangerine',
  'cobalt',
  'berry',
  'grape',
  'slate',
] as const satisfies readonly ThemeColorId[];

/** The theme until the user picks one. `index.html`, `src/index.css` and `public/` hold static copies of it. */
export const DEFAULT_THEME_COLOR: ThemeColorId = 'matcha';

export const THEME_DARK_CANVAS_COLORS: Record<ThemeColorId, string> = {
  tangerine: '#141210',
  cobalt: '#10141B',
  matcha: '#101613',
  berry: '#171114',
  grape: '#13111A',
  slate: '#111317',
};

export type PwaIconVariant = 'apple-touch-icon' | '192' | '512' | 'maskable-512';

export interface PwaIconPaths {
  appleTouchIcon: string;
  icon192: string;
  icon512: string;
  maskable512: string;
  favicon: string;
}

export interface WebAppManifestIcon {
  src: string;
  sizes: string;
  type: 'image/png';
  purpose: 'any' | 'maskable';
}

export interface WebAppManifest {
  id: string;
  name: string;
  short_name: string;
  description: string;
  start_url: string;
  scope: string;
  display: 'standalone';
  background_color: string;
  theme_color: string;
  icons: WebAppManifestIcon[];
}

export function isThemeColorId(value: unknown): value is ThemeColorId {
  return (
    typeof value === 'string' &&
    (THEME_COLOR_IDS as readonly string[]).includes(value)
  );
}

export function normalizeThemeColorId(value: unknown): ThemeColorId {
  return isThemeColorId(value) ? value : DEFAULT_THEME_COLOR;
}

export function getPwaIconFileName(
  themeColor: unknown,
  variant: PwaIconVariant
): string {
  const theme = normalizeThemeColorId(themeColor);
  return `${theme}-${variant}.png`;
}

export function getPwaIconPaths(themeColor?: unknown): PwaIconPaths {
  const theme = normalizeThemeColorId(themeColor);
  return {
    appleTouchIcon: `/pwa-icons/${theme}-apple-touch-icon.png`,
    icon192: `/pwa-icons/${theme}-192.png`,
    icon512: `/pwa-icons/${theme}-512.png`,
    maskable512: `/pwa-icons/${theme}-maskable-512.png`,
    favicon: `/mascot-${theme}.png`,
  };
}

export function getPwaManifestHref(themeColor?: unknown): string {
  const theme = normalizeThemeColorId(themeColor);
  return `/manifest.webmanifest?theme=${theme}`;
}

export function buildWebAppManifest(
  themeColor?: unknown,
  themeMode: ThemeMode = 'system'
): WebAppManifest {
  const theme = normalizeThemeColorId(themeColor);
  const icons = getPwaIconPaths(theme);
  const surfaceColor =
    themeMode === 'dark' ? THEME_DARK_CANVAS_COLORS[theme] : '#FFFFFF';

  return {
    id: '/',
    name: 'SlopMiles',
    short_name: 'SlopMiles',
    description: 'Personal weekly running review and AI training plan coach',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: surfaceColor,
    theme_color: surfaceColor,
    icons: [
      {
        src: icons.icon192,
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: icons.icon512,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: icons.maskable512,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };
}
