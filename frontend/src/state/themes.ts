import type { MapSettings, ThemeId } from '../types/mindmap';

export interface ColorTheme {
  id: Exclude<ThemeId, 'custom'>;
  name: string;
  light: string[]; // 8 branch colours (index 0 styles the central root)
  dark: string[];  // Luminous pastel/vivid tones tailored for dark canvases
}

export const COLOR_THEMES: ColorTheme[] = [
  {
    id: 'mint',
    name: 'Mint',
    light: ['#0d8a78', '#2563eb', '#7c3aed', '#db2777', '#ea580c', '#ca8a04', '#16a34a', '#475569'],
    dark: ['#14d4b6', '#60a5fa', '#a78bfa', '#f472b6', '#fb923c', '#facc15', '#4ade80', '#94a3b8'],
  },
  {
    id: 'ocean',
    name: 'Ocean',
    light: ['#0369a1', '#2563eb', '#0891b2', '#4f46e5', '#0d9488', '#0284c7', '#1d4ed8', '#334155'],
    dark: ['#38bdf8', '#60a5fa', '#22d3ee', '#818cf8', '#2dd4bf', '#7dd3fc', '#93c5fd', '#94a3b8'],
  },
  {
    id: 'sunset',
    name: 'Sunset',
    light: ['#d61f47', '#ea580c', '#c27803', '#c026d3', '#e11d48', '#d97706', '#9333ea', '#57534e'],
    dark: ['#fb7185', '#fb923c', '#fbbf24', '#e879f9', '#f43f5e', '#fcd34d', '#c084fc', '#a8a29e'],
  },
  {
    id: 'forest',
    name: 'Forest',
    light: ['#15803d', '#0f766e', '#65a30d', '#a16207', '#047857', '#4d7c0f', '#0e7490', '#44403c'],
    dark: ['#4ade80', '#2dd4bf', '#a3e635', '#facc15', '#34d399', '#bef264', '#22d3ee', '#a8a29e'],
  },
  {
    id: 'grape',
    name: 'Grape',
    light: ['#7e22ce', '#db2777', '#4f46e5', '#a21caf', '#6d28d9', '#e11d48', '#2563eb', '#475569'],
    dark: ['#c084fc', '#f472b6', '#818cf8', '#e879f9', '#a78bfa', '#fb7185', '#60a5fa', '#94a3b8'],
  },
  {
    id: 'mono',
    name: 'Mono',
    light: ['#1f2937', '#374151', '#4b5563', '#334155', '#52525b', '#475569', '#64748b', '#111827'],
    dark: ['#e2e8f0', '#cbd5e1', '#94a3b8', '#d4d4d8', '#a1a1aa', '#e5e7eb', '#cbd5e1', '#f8fafc'],
  },
];

export const DEFAULT_CUSTOM_PALETTE = [...COLOR_THEMES[0].light];

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/**
 * Validates a CSS hex colour strictly (`#RGB` or `#RRGGBB`), trimming
 * surrounding whitespace. Returns `fallback` (defaulting to `''`) when
 * the value is not a valid hex colour string.
 */
export function sanitiseHexColor(hex: unknown, fallback = ''): string {
  if (typeof hex === 'string') {
    const trimmed = hex.trim();
    if (HEX_COLOR_RE.test(trimmed)) {
      return trimmed;
    }
  }
  if (fallback === '') return '';
  const trimmedFallback = fallback.trim();
  return HEX_COLOR_RE.test(trimmedFallback) ? trimmedFallback : '';
}

export function getActivePalette(settings: MapSettings, isDark: boolean): string[] {
  if (
    settings?.theme === 'custom' &&
    Array.isArray(settings.customPalette) &&
    settings.customPalette.length >= 8
  ) {
    return settings.customPalette
      .slice(0, 8)
      .map((hex, idx) => sanitiseHexColor(hex, DEFAULT_CUSTOM_PALETTE[idx]));
  }
  const found = COLOR_THEMES.find((t) => t.id === settings?.theme) ?? COLOR_THEMES[0];
  return isDark ? found.dark : found.light;
}

/**
 * Computes contrasting foreground text colour (dark ink vs crisp white)
 * for any hex fill colour using WCAG relative luminance.
 */
export function getContrastTextColor(hex: string): string {
  const valid = sanitiseHexColor(hex);
  if (!valid) return '#ffffff';
  const clean = valid.slice(1);
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const toLin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const lum = 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
  return lum > 0.34 ? '#0f172a' : '#ffffff';
}

export function getFontCssStack(font: MapSettings['font']): string {
  switch (font) {
    case 'serif':
      return "'Iowan Old Style', 'Georgia', 'Times New Roman', serif";
    case 'mono':
      return "'JetBrains Mono', 'SFMono-Regular', Menlo, Consolas, monospace";
    default:
      return "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  }
}
