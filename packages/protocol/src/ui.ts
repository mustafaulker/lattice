/** Appearance preferences shared by both tool windows. */
export type UiDensity = 'compact' | 'comfortable' | 'roomy';

export interface UiConfig {
  density: UiDensity;
  /** Multiplies every derived type size; 1 keeps the theme's base size. */
  typeScale: number;
  /** Corner radius in pixels for inputs, menus and cards. */
  radius: number;
  motion: boolean;
  /** Striped rows in result and table grids. */
  zebra: boolean;
  /** Render table values in the editor's mono font instead of the UI font. */
  monoValues: boolean;
  /** Relative dates ("2h ago") or absolute timestamps in commit views. */
  relativeDates: boolean;
  /** Empty inherits the editor's UI font from the theme. */
  fontFamily: string;
  /** Custom accent colour (#rgb or #rrggbb); empty keeps the theme's. */
  accent: string;
}

export const DEFAULT_UI_CONFIG: UiConfig = {
  density: 'comfortable',
  typeScale: 1,
  radius: 6,
  motion: true,
  zebra: false,
  monoValues: true,
  relativeDates: true,
  fontFamily: '',
  accent: '',
};

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Clamps untrusted settings (including NaN from a malformed settings.json). */
export function normalizeUiConfig(input?: Partial<UiConfig> | null): UiConfig {
  const base = { ...DEFAULT_UI_CONFIG, ...input };
  const density =
    base.density === 'compact' || base.density === 'roomy' ? base.density : DEFAULT_UI_CONFIG.density;
  return {
    density,
    typeScale: Number.isFinite(base.typeScale)
      ? Math.min(1.4, Math.max(0.85, base.typeScale))
      : DEFAULT_UI_CONFIG.typeScale,
    radius: Number.isFinite(base.radius) ? Math.min(12, Math.max(0, base.radius)) : DEFAULT_UI_CONFIG.radius,
    motion: base.motion !== false,
    zebra: base.zebra === true,
    monoValues: base.monoValues !== false,
    relativeDates: base.relativeDates !== false,
    fontFamily: typeof base.fontFamily === 'string' ? base.fontFamily.trim() : '',
    accent: typeof base.accent === 'string' && HEX.test(base.accent.trim()) ? base.accent.trim() : '',
  };
}
