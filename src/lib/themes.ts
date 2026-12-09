import { useSyncExternalStore } from 'react';
import { getPwaIconPaths, getPwaManifestHref } from '../../shared/pwaIcons';
import type { ThemeColorId, ThemeMode } from '../../shared/types';

export type ResolvedThemeMode = 'light' | 'dark';

export interface ThemeTokens {
  accent: string;
  accentSolid: string;
  accentHover: string;
  accentSoft: string;
  softTint: string;
  highlight: string;
  highlightSoft: string;
  canvas: string;
  canvasDot: string;
  surface: string;
  surfaceSubtle: string;
  kpi1: string;
  kpi2: string;
  kpi3: string;
  kpi4: string;
}

export interface ThemePalette extends ThemeTokens {
  id: ThemeColorId;
  name: string;
  mascotSrc: string;
  mascotAvifSrc: string;
}

interface ThemeDefinition {
  id: ThemeColorId;
  name: string;
  mascotSrc: string;
  mascotAvifSrc: string;
  light: ThemeTokens;
  dark: ThemeTokens;
}

const THEME_DEFINITIONS: Record<ThemeColorId, ThemeDefinition> = {
  tangerine: {
    id: 'tangerine',
    name: 'Tangerine',
    mascotSrc: '/mascot-tangerine.png',
    mascotAvifSrc: '/mascot-tangerine.avif',
    light: {
      accent: '#C93B04',
      accentSolid: '#C93B04',
      accentHover: '#A83002',
      accentSoft: '#FFE8DC',
      softTint: '#FFF1E8',
      highlight: '#FFE082',
      highlightSoft: '#FFF6D6',
      canvas: '#F5F2EB',
      canvasDot: '#E2DBD0',
      surface: '#FFFFFF',
      surfaceSubtle: '#FAF7F0',
      kpi1: '#FFF6D6',
      kpi2: '#E4F4FF',
      kpi3: '#E7FBEF',
      kpi4: '#FFE8F3',
    },
    dark: {
      accent: '#FF7842',
      accentSolid: '#C93B04',
      accentHover: '#B03202',
      accentSoft: '#3B2117',
      softTint: '#2B1B14',
      highlight: '#4A3A16',
      highlightSoft: '#2B2313',
      canvas: '#141210',
      canvasDot: '#2A2622',
      surface: '#1D1B18',
      surfaceSubtle: '#26231F',
      kpi1: '#302916',
      kpi2: '#172736',
      kpi3: '#152B22',
      kpi4: '#301A26',
    },
  },
  cobalt: {
    id: 'cobalt',
    name: 'Track Blue',
    mascotSrc: '/mascot-cobalt.png',
    mascotAvifSrc: '/mascot-cobalt.avif',
    light: {
      accent: '#2563EB',
      accentSolid: '#2563EB',
      accentHover: '#1D4ED8',
      accentSoft: '#DBEAFE',
      softTint: '#EBF2FF',
      highlight: '#BFDBFE',
      highlightSoft: '#EFF6FF',
      canvas: '#F1F5FA',
      canvasDot: '#D2DFF2',
      surface: '#FFFFFF',
      surfaceSubtle: '#F6F9FD',
      kpi1: '#DBEAFE',
      kpi2: '#E0E7FF',
      kpi3: '#CCFBF1',
      kpi4: '#FEF3C7',
    },
    dark: {
      accent: '#60A5FA',
      accentSolid: '#2563EB',
      accentHover: '#1D4ED8',
      accentSoft: '#1B2D4D',
      softTint: '#17243D',
      highlight: '#1E3A5F',
      highlightSoft: '#15243A',
      canvas: '#10141B',
      canvasDot: '#232B38',
      surface: '#171D27',
      surfaceSubtle: '#1F2735',
      kpi1: '#17263D',
      kpi2: '#1E233F',
      kpi3: '#132C2B',
      kpi4: '#2E2614',
    },
  },
  matcha: {
    id: 'matcha',
    name: 'Trail Mint',
    mascotSrc: '/mascot-matcha.png',
    mascotAvifSrc: '/mascot-matcha.avif',
    light: {
      accent: '#047857',
      accentSolid: '#047857',
      accentHover: '#065F46',
      accentSoft: '#D1FAE5',
      softTint: '#E7F9F0',
      highlight: '#A7F3D0',
      highlightSoft: '#ECFDF5',
      canvas: '#F1F7F3',
      canvasDot: '#CFE5D8',
      surface: '#FFFFFF',
      surfaceSubtle: '#F5FAF7',
      kpi1: '#D1FAE5',
      kpi2: '#ECFCCB',
      kpi3: '#E0F2FE',
      kpi4: '#FEF3C7',
    },
    dark: {
      accent: '#34D399',
      accentSolid: '#047857',
      accentHover: '#065F46',
      accentSoft: '#14362A',
      softTint: '#132B22',
      highlight: '#194434',
      highlightSoft: '#132E24',
      canvas: '#101613',
      canvasDot: '#22302A',
      surface: '#171F1B',
      surfaceSubtle: '#1F2A25',
      kpi1: '#142F25',
      kpi2: '#222E17',
      kpi3: '#152735',
      kpi4: '#2E2614',
    },
  },
  berry: {
    id: 'berry',
    name: 'Berry Pop',
    mascotSrc: '/mascot-berry.png',
    mascotAvifSrc: '/mascot-berry.avif',
    light: {
      accent: '#BE123C',
      accentSolid: '#BE123C',
      accentHover: '#9F1239',
      accentSoft: '#FCE7F3',
      softTint: '#FFF0F5',
      highlight: '#FBCFE8',
      highlightSoft: '#FDF2F8',
      canvas: '#F9F2F5',
      canvasDot: '#ECD3DF',
      surface: '#FFFFFF',
      surfaceSubtle: '#FCF6F8',
      kpi1: '#FCE7F3',
      kpi2: '#FFE4E6',
      kpi3: '#FEF3C7',
      kpi4: '#E0E7FF',
    },
    dark: {
      accent: '#FB7185',
      accentSolid: '#BE123C',
      accentHover: '#9F1239',
      accentSoft: '#421925',
      softTint: '#321720',
      highlight: '#4F1F30',
      highlightSoft: '#311621',
      canvas: '#171114',
      canvasDot: '#302229',
      surface: '#21191D',
      surfaceSubtle: '#2B2026',
      kpi1: '#351825',
      kpi2: '#381920',
      kpi3: '#2E2614',
      kpi4: '#1E233F',
    },
  },
  grape: {
    id: 'grape',
    name: 'Ultraviolet',
    mascotSrc: '/mascot-grape.png',
    mascotAvifSrc: '/mascot-grape.avif',
    light: {
      accent: '#6D28D9',
      accentSolid: '#6D28D9',
      accentHover: '#5B21B6',
      accentSoft: '#EDE9FE',
      softTint: '#F2EEFF',
      highlight: '#DDD6FE',
      highlightSoft: '#F5F3FF',
      canvas: '#F5F3FA',
      canvasDot: '#DDD6F0',
      surface: '#FFFFFF',
      surfaceSubtle: '#F8F6FC',
      kpi1: '#EDE9FE',
      kpi2: '#FCE7F3',
      kpi3: '#CCFBF1',
      kpi4: '#FEF3C7',
    },
    dark: {
      accent: '#A78BFA',
      accentSolid: '#6D28D9',
      accentHover: '#5B21B6',
      accentSoft: '#2E214F',
      softTint: '#241B3D',
      highlight: '#392A61',
      highlightSoft: '#241B3E',
      canvas: '#13111A',
      canvasDot: '#282338',
      surface: '#1B1825',
      surfaceSubtle: '#242032',
      kpi1: '#261D3E',
      kpi2: '#351825',
      kpi3: '#132C2B',
      kpi4: '#2E2614',
    },
  },
  slate: {
    id: 'slate',
    name: 'Carbon',
    mascotSrc: '/mascot-slate.png',
    mascotAvifSrc: '/mascot-slate.avif',
    light: {
      accent: '#1E293B',
      accentSolid: '#1E293B',
      accentHover: '#0F172A',
      accentSoft: '#E2E8F0',
      softTint: '#E8EDF3',
      highlight: '#CBD5E1',
      highlightSoft: '#F1F5F9',
      canvas: '#F2F4F7',
      canvasDot: '#D2DBE5',
      surface: '#FFFFFF',
      surfaceSubtle: '#F7F9FB',
      kpi1: '#F1F5F9',
      kpi2: '#E2E8F0',
      kpi3: '#ECFDF5',
      kpi4: '#FEF3C7',
    },
    dark: {
      accent: '#94A3B8',
      accentSolid: '#334155',
      accentHover: '#475569',
      accentSoft: '#252D38',
      softTint: '#1F2630',
      highlight: '#2D3644',
      highlightSoft: '#1F252F',
      canvas: '#111317',
      canvasDot: '#252A33',
      surface: '#191C22',
      surfaceSubtle: '#22262E',
      kpi1: '#1E232B',
      kpi2: '#242B36',
      kpi3: '#142B22',
      kpi4: '#2E2614',
    },
  },
};

export const THEME_PALETTES: Record<ThemeColorId, ThemePalette> = Object.fromEntries(
  (Object.keys(THEME_DEFINITIONS) as ThemeColorId[]).map((id) => {
    const def = THEME_DEFINITIONS[id];
    return [
      id,
      {
        id: def.id,
        name: def.name,
        mascotSrc: def.mascotSrc,
        mascotAvifSrc: def.mascotAvifSrc,
        ...def.light,
      },
    ];
  })
) as Record<ThemeColorId, ThemePalette>;

export const THEME_LIST: ThemePalette[] = Object.values(THEME_PALETTES);

const COLOR_STORAGE_KEY = 'slopmiles_theme_color';
const MODE_STORAGE_KEY = 'slopmiles_theme_mode';

let currentThemeColor: ThemeColorId = 'tangerine';
let currentThemeMode: ThemeMode = 'system';
let currentResolvedMode: ResolvedThemeMode = 'light';
let systemListenersAttached = false;

const listeners = new Set<() => void>();

function notifyThemeListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeThemeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getResolvedThemeMode(): ResolvedThemeMode {
  return currentResolvedMode;
}

export function getCurrentThemeMode(): ThemeMode {
  return currentThemeMode;
}

export function useResolvedThemeMode(): ResolvedThemeMode {
  return useSyncExternalStore(subscribeThemeChange, getResolvedThemeMode, () => 'light');
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolveThemeMode(mode: ThemeMode): ResolvedThemeMode {
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return getSystemPrefersDark() ? 'dark' : 'light';
}

/**
 * Two-state quick toggle behavior per Modern Web Guidance:
 * toggles to the opposite of what is currently rendered, and returns to 'system'
 * when the target matches the current OS preference so the user isn't invisibly pinned.
 */
export function getNextQuickToggleThemeMode(resolvedMode: ResolvedThemeMode): ThemeMode {
  const target: ResolvedThemeMode = resolvedMode === 'dark' ? 'light' : 'dark';
  const systemMode: ResolvedThemeMode = getSystemPrefersDark() ? 'dark' : 'light';
  return target === systemMode ? 'system' : target;
}

export function getStoredThemeColor(): ThemeColorId {
  try {
    const saved = localStorage.getItem(COLOR_STORAGE_KEY);
    if (saved && saved in THEME_DEFINITIONS) {
      return saved as ThemeColorId;
    }
  } catch {
    // ignore storage errors
  }
  return 'tangerine';
}

export function getStoredThemeMode(): ThemeMode {
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'system';
}

export function getThemePalette(
  id?: string | null,
  mode: ResolvedThemeMode = currentResolvedMode
): ThemePalette {
  const def =
    id && id in THEME_DEFINITIONS
      ? THEME_DEFINITIONS[id as ThemeColorId]
      : THEME_DEFINITIONS.tangerine;
  const tokens = mode === 'dark' ? def.dark : def.light;
  return {
    id: def.id,
    name: def.name,
    mascotSrc: def.mascotSrc,
    mascotAvifSrc: def.mascotAvifSrc,
    ...tokens,
  };
}

function writeThemeToDom(colorId: ThemeColorId, mode: ThemeMode): {
  palette: ThemePalette;
  resolvedMode: ResolvedThemeMode;
} {
  const def =
    colorId in THEME_DEFINITIONS ? THEME_DEFINITIONS[colorId] : THEME_DEFINITIONS.tangerine;
  const resolvedMode = resolveThemeMode(mode);
  const palette = getThemePalette(def.id, resolvedMode);

  currentThemeColor = palette.id;
  currentThemeMode = mode;
  currentResolvedMode = resolvedMode;

  if (typeof document !== 'undefined') {
    const root = document.documentElement;

    const metaScheme = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (metaScheme) {
      metaScheme.content = mode === 'dark' || mode === 'light' ? mode : 'light dark';
    }

    root.classList.toggle('dark', resolvedMode === 'dark');

    // Write light-dark() pairs so CSS color-scheme drives resolution natively
    root.style.setProperty('--slop-accent', `light-dark(${def.light.accent}, ${def.dark.accent})`);
    root.style.setProperty(
      '--slop-accent-solid',
      `light-dark(${def.light.accentSolid}, ${def.dark.accentSolid})`
    );
    root.style.setProperty(
      '--slop-accent-hover',
      `light-dark(${def.light.accentHover}, ${def.dark.accentHover})`
    );
    root.style.setProperty(
      '--slop-accent-soft',
      `light-dark(${def.light.accentSoft}, ${def.dark.accentSoft})`
    );
    root.style.setProperty(
      '--slop-soft-tint',
      `light-dark(${def.light.softTint}, ${def.dark.softTint})`
    );
    root.style.setProperty(
      '--slop-highlight',
      `light-dark(${def.light.highlight}, ${def.dark.highlight})`
    );
    root.style.setProperty(
      '--slop-highlight-soft',
      `light-dark(${def.light.highlightSoft}, ${def.dark.highlightSoft})`
    );
    root.style.setProperty('--slop-canvas', `light-dark(${def.light.canvas}, ${def.dark.canvas})`);
    root.style.setProperty(
      '--slop-canvas-dot',
      `light-dark(${def.light.canvasDot}, ${def.dark.canvasDot})`
    );
    root.style.setProperty(
      '--slop-surface',
      `light-dark(${def.light.surface}, ${def.dark.surface})`
    );
    root.style.setProperty(
      '--slop-surface-subtle',
      `light-dark(${def.light.surfaceSubtle}, ${def.dark.surfaceSubtle})`
    );
    root.style.setProperty(
      '--slop-ground',
      `light-dark(${def.light.surface}, ${def.dark.canvas})`
    );
    root.style.setProperty(
      '--slop-rail',
      `light-dark(${def.light.canvas}, ${def.dark.surface})`
    );
    root.style.setProperty(
      '--slop-panel',
      `light-dark(${def.light.surfaceSubtle}, ${def.dark.surface})`
    );
    root.style.setProperty('--slop-kpi-1', `light-dark(${def.light.kpi1}, ${def.dark.kpi1})`);
    root.style.setProperty('--slop-kpi-2', `light-dark(${def.light.kpi2}, ${def.dark.kpi2})`);
    root.style.setProperty('--slop-kpi-3', `light-dark(${def.light.kpi3}, ${def.dark.kpi3})`);
    root.style.setProperty('--slop-kpi-4', `light-dark(${def.light.kpi4}, ${def.dark.kpi4})`);

    const pwaIcons = getPwaIconPaths(palette.id);

    const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (favicon && favicon.getAttribute('href') !== pwaIcons.favicon) {
      favicon.setAttribute('href', pwaIcons.favicon);
    }

    const touchIcon = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
    if (touchIcon && touchIcon.getAttribute('href') !== pwaIcons.appleTouchIcon) {
      touchIcon.setAttribute('href', pwaIcons.appleTouchIcon);
    }

    const manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    const targetManifestHref = getPwaManifestHref(palette.id);
    if (manifestLink && manifestLink.getAttribute('href') !== targetManifestHref) {
      manifestLink.setAttribute('href', targetManifestHref);
    }

    const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.content = resolvedMode === 'dark' ? palette.canvas : palette.surface;
    }
  }

  notifyThemeListeners();
  return { palette, resolvedMode };
}

export function applyTheme(
  colorId: ThemeColorId,
  mode: ThemeMode
): { palette: ThemePalette; resolvedMode: ResolvedThemeMode } {
  const result = writeThemeToDom(colorId, mode);
  try {
    localStorage.setItem(COLOR_STORAGE_KEY, result.palette.id);
    if (mode === 'system') {
      localStorage.removeItem(MODE_STORAGE_KEY);
    } else {
      localStorage.setItem(MODE_STORAGE_KEY, mode);
    }
  } catch {
    // ignore storage quota/privacy errors
  }
  return result;
}

export function applyThemeColor(id: ThemeColorId): ThemePalette {
  return applyTheme(id, currentThemeMode).palette;
}

export function applyThemeMode(mode: ThemeMode): ResolvedThemeMode {
  return applyTheme(currentThemeColor, mode).resolvedMode;
}

export function applyInitialStoredTheme(): void {
  const color = getStoredThemeColor();
  const mode = getStoredThemeMode();
  writeThemeToDom(color, mode);

  if (!systemListenersAttached && typeof window !== 'undefined') {
    systemListenersAttached = true;

    if (typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const handleChange = () => {
        if (currentThemeMode === 'system') {
          writeThemeToDom(currentThemeColor, 'system');
        }
      };
      mq.addEventListener('change', handleChange);
    }

    // Keep multiple open tabs synchronized when theme settings change
    window.addEventListener('storage', (event) => {
      if (event.key === COLOR_STORAGE_KEY || event.key === MODE_STORAGE_KEY) {
        writeThemeToDom(getStoredThemeColor(), getStoredThemeMode());
      }
    });
  }
}
