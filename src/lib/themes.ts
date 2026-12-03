import type { ThemeColorId } from '../../shared/types';

export interface ThemePalette {
  id: ThemeColorId;
  name: string;
  mascotSrc: string;
  accent: string;
  accentHover: string;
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
    highlight: '#FFD84D',
    highlightSoft: '#FFF6C2',
    canvas: '#FFFDF4',
    canvasDot: '#E8DEC8',
    kpi1: '#FFF6C2',
    kpi2: '#DDF4FF',
    kpi3: '#D5FCE6',
    kpi4: '#FFE0F0',
  },
  cobalt: {
    id: 'cobalt',
    name: 'Track Blue',
    mascotSrc: '/mascot-cobalt.png',
    accent: '#2563EB',
    accentHover: '#1D4ED8',
    highlight: '#93C5FD',
    highlightSoft: '#DBEAFE',
    canvas: '#F5F9FF',
    canvasDot: '#CFDDF5',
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
    highlight: '#A7F3D0',
    highlightSoft: '#D1FAE5',
    canvas: '#F6FCF8',
    canvasDot: '#CBE8D6',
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
    highlight: '#FBCFE8',
    highlightSoft: '#FCE7F3',
    canvas: '#FFF7FA',
    canvasDot: '#F0D0DD',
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
    highlight: '#DDD6FE',
    highlightSoft: '#EDE9FE',
    canvas: '#FAF8FF',
    canvasDot: '#DDD5F3',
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
    highlight: '#E2E8F0',
    highlightSoft: '#F1F5F9',
    canvas: '#F8FAFC',
    canvasDot: '#CBD5E1',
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
