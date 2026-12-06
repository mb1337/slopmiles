import { useSyncExternalStore } from 'react';
import type { ThemeColorId, ThemeMode } from '../../shared/types';

export type ResolvedThemeMode = 'light' | 'dark';

export interface ThemeTokens {
  accent: string;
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
}

interface ThemeDefinition {
  id: ThemeColorId;
  name: string;
  mascotSrc: string;
  light: ThemeTokens;
  dark: ThemeTokens;
}

const THEME_DEFINITIONS: Record<ThemeColorId, ThemeDefinition> = {
  tangerine: {
    id: 'tangerine',
    name: 'Tangerine',
    mascotSrc: '/mascot-tangerine.png',
    light: {
      accent: '#FF5D1F',
      accentHover: '#E84D12',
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
      accent: '#F4652A',
      accentHover: '#E0541B',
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
    light: {
      accent: '#2563EB',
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
      accent: '#3B82F6',
      accentHover: '#2563EB',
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
    light: {
      accent: '#059669',
      accentHover: '#047857',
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
      accent: '#10A373',
      accentHover: '#0B8A60',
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
    light: {
      accent: '#E11D48',
      accentHover: '#BE123C',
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
      accent: '#F43F5E',
      accentHover: '#E11D48',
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
    light: {
      accent: '#7C3AED',
      accentHover: '#6D28D9',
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
      accent: '#8B5CF6',
      accentHover: '#7C3AED',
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
    light: {
      accent: '#1E293B',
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
      accent: '#7E93AD',
      accentHover: '#6D829C',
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
    return [id, { id: def.id, name: def.name, mascotSrc: def.mascotSrc, ...def.light }];
  })
) as Record<ThemeColorId, ThemePalette>;

export const THEME_LIST: ThemePalette[] = Object.values(THEME_PALETTES);

const COLOR_STORAGE_KEY = 'slopmiles_theme_color';
const MODE_STORAGE_KEY = 'slopmiles_theme_mode';

let currentThemeColor: ThemeColorId = 'tangerine';
let currentThemeMode: ThemeMode = 'system';
let currentResolvedMode: ResolvedThemeMode = 'light';
let mediaListenerAttached = false;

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
    if (saved === 'light' || saved === 'dark' || saved === 'system') {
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
    ...tokens,
  };
}

function writeThemeToDom(colorId: ThemeColorId, mode: ThemeMode): {
  palette: ThemePalette;
  resolvedMode: ResolvedThemeMode;
} {
  const resolvedMode = resolveThemeMode(mode);
  const palette = getThemePalette(colorId, resolvedMode);

  currentThemeColor = palette.id;
  currentThemeMode = mode;
  currentResolvedMode = resolvedMode;

  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.classList.toggle('dark', resolvedMode === 'dark');
    root.style.colorScheme = resolvedMode;

    root.style.setProperty('--slop-accent', palette.accent);
    root.style.setProperty('--slop-accent-hover', palette.accentHover);
    root.style.setProperty('--slop-accent-soft', palette.accentSoft);
    root.style.setProperty('--slop-soft-tint', palette.softTint);
    root.style.setProperty('--slop-highlight', palette.highlight);
    root.style.setProperty('--slop-highlight-soft', palette.highlightSoft);
    root.style.setProperty('--slop-canvas', palette.canvas);
    root.style.setProperty('--slop-canvas-dot', palette.canvasDot);
    root.style.setProperty('--slop-surface', palette.surface);
    root.style.setProperty('--slop-surface-subtle', palette.surfaceSubtle);
    root.style.setProperty('--slop-kpi-1', palette.kpi1);
    root.style.setProperty('--slop-kpi-2', palette.kpi2);
    root.style.setProperty('--slop-kpi-3', palette.kpi3);
    root.style.setProperty('--slop-kpi-4', palette.kpi4);

    const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (favicon) {
      favicon.href = palette.mascotSrc;
    }

    const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.content = palette.canvas;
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
    localStorage.setItem(MODE_STORAGE_KEY, mode);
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

  if (
    !mediaListenerAttached &&
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
  ) {
    mediaListenerAttached = true;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = () => {
      if (currentThemeMode === 'system') {
        writeThemeToDom(currentThemeColor, 'system');
      }
    };
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handleChange);
    } else if (typeof mq.addListener === 'function') {
      mq.addListener(handleChange);
    }
  }
}
