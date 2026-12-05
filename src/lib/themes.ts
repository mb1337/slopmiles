import type { ThemeColorId } from '../../shared/types';

export interface ThemePalette {
  id: ThemeColorId;
  name: string;
  mascotSrc: string;
  accent: string;
  accentHover: string;
  accentSoft: string;
  softTint: string;
  highlight: string;
  highlightSoft: string;
  canvas: string;
  canvasDot: string;
  kpi1: string;
  kpi2: string;
  kpi3: string;
  kpi4: string;
}

export const THEME_PALETTES: Record<ThemeColorId, ThemePalette> = {
  tangerine: {
    id: 'tangerine',
    name: 'Tangerine',
    mascotSrc: '/mascot-tangerine.png',
    accent: '#FF5D1F',
    accentHover: '#E84D12',
    accentSoft: '#FFE8DC',
    softTint: '#FFF1E8',
    highlight: '#FFE082',
    highlightSoft: '#FFF6D6',
    canvas: '#F5F2EB',
    canvasDot: '#E2DBD0',
    kpi1: '#FFF6D6',
    kpi2: '#E4F4FF',
    kpi3: '#E7FBEF',
    kpi4: '#FFE8F3',
  },
  cobalt: {
    id: 'cobalt',
    name: 'Track Blue',
    mascotSrc: '/mascot-cobalt.png',
    accent: '#2563EB',
    accentHover: '#1D4ED8',
    accentSoft: '#DBEAFE',
    softTint: '#EBF2FF',
    highlight: '#BFDBFE',
    highlightSoft: '#EFF6FF',
    canvas: '#F1F5FA',
    canvasDot: '#D2DFF2',
    kpi1: '#DBEAFE',
    kpi2: '#E0E7FF',
    kpi3: '#CCFBF1',
    kpi4: '#FEF3C7',
  },
  matcha: {
    id: 'matcha',
    name: 'Trail Mint',
    mascotSrc: '/mascot-matcha.png',
    accent: '#059669',
    accentHover: '#047857',
    accentSoft: '#D1FAE5',
    softTint: '#E7F9F0',
    highlight: '#A7F3D0',
    highlightSoft: '#ECFDF5',
    canvas: '#F1F7F3',
    canvasDot: '#CFE5D8',
    kpi1: '#D1FAE5',
    kpi2: '#ECFCCB',
    kpi3: '#E0F2FE',
    kpi4: '#FEF3C7',
  },
  berry: {
    id: 'berry',
    name: 'Berry Pop',
    mascotSrc: '/mascot-berry.png',
    accent: '#E11D48',
    accentHover: '#BE123C',
    accentSoft: '#FCE7F3',
    softTint: '#FFF0F5',
    highlight: '#FBCFE8',
    highlightSoft: '#FDF2F8',
    canvas: '#F9F2F5',
    canvasDot: '#ECD3DF',
    kpi1: '#FCE7F3',
    kpi2: '#FFE4E6',
    kpi3: '#FEF3C7',
    kpi4: '#E0E7FF',
  },
  grape: {
    id: 'grape',
    name: 'Ultraviolet',
    mascotSrc: '/mascot-grape.png',
    accent: '#7C3AED',
    accentHover: '#6D28D9',
    accentSoft: '#EDE9FE',
    softTint: '#F2EEFF',
    highlight: '#DDD6FE',
    highlightSoft: '#F5F3FF',
    canvas: '#F5F3FA',
    canvasDot: '#DDD6F0',
    kpi1: '#EDE9FE',
    kpi2: '#FCE7F3',
    kpi3: '#CCFBF1',
    kpi4: '#FEF3C7',
  },
  slate: {
    id: 'slate',
    name: 'Carbon',
    mascotSrc: '/mascot-slate.png',
    accent: '#1E293B',
    accentHover: '#0F172A',
    accentSoft: '#E2E8F0',
    softTint: '#E8EDF3',
    highlight: '#CBD5E1',
    highlightSoft: '#F1F5F9',
    canvas: '#F2F4F7',
    canvasDot: '#D2DBE5',
    kpi1: '#F1F5F9',
    kpi2: '#E2E8F0',
    kpi3: '#ECFDF5',
    kpi4: '#FEF3C7',
  },
};

export const THEME_LIST: ThemePalette[] = Object.values(THEME_PALETTES);

const STORAGE_KEY = 'slopmiles_theme_color';

export function getThemePalette(id?: string | null): ThemePalette {
  if (id && id in THEME_PALETTES) {
    return THEME_PALETTES[id as ThemeColorId];
  }
  return THEME_PALETTES.tangerine;
}

export function applyThemeColor(id: ThemeColorId): ThemePalette {
  const palette = getThemePalette(id);
  const root = document.documentElement;
  root.style.setProperty('--slop-accent', palette.accent);
  root.style.setProperty('--slop-accent-hover', palette.accentHover);
  root.style.setProperty('--slop-accent-soft', palette.accentSoft);
  root.style.setProperty('--slop-soft-tint', palette.softTint);
  root.style.setProperty('--slop-highlight', palette.highlight);
  root.style.setProperty('--slop-highlight-soft', palette.highlightSoft);
  root.style.setProperty('--slop-canvas', palette.canvas);
  root.style.setProperty('--slop-canvas-dot', palette.canvasDot);
  root.style.setProperty('--slop-kpi-1', palette.kpi1);
  root.style.setProperty('--slop-kpi-2', palette.kpi2);
  root.style.setProperty('--slop-kpi-3', palette.kpi3);
  root.style.setProperty('--slop-kpi-4', palette.kpi4);

  const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (favicon) {
    favicon.href = palette.mascotSrc;
  }

  try {
    localStorage.setItem(STORAGE_KEY, palette.id);
  } catch {
    // ignore storage quota/privacy errors
  }
  return palette;
}

export function applyInitialStoredTheme(): void {
  try {
    const saved = localStorage.getItem(STORAGE_KEY) as ThemeColorId | null;
    if (saved && saved in THEME_PALETTES) {
      applyThemeColor(saved);
      return;
    }
  } catch {
    // ignore
  }
  applyThemeColor('tangerine');
}
