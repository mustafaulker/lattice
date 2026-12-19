import { normalizeUiConfig, type UiConfig } from '@lattice/protocol';

interface UiMetrics {
  row: number;
  rowTall: number;
  toolbar: number;
  header: number;
  tabstrip: number;
  status: number;
}

const DENSITY: Record<UiConfig['density'], UiMetrics> = {
  compact: { row: 23, rowTall: 27, toolbar: 34, header: 42, tabstrip: 33, status: 22 },
  comfortable: { row: 26, rowTall: 30, toolbar: 38, header: 46, tabstrip: 36, status: 24 },
  roomy: { row: 30, rowTall: 34, toolbar: 42, header: 50, tabstrip: 40, status: 26 },
};

let active: UiConfig = normalizeUiConfig();
let metrics: UiMetrics = DENSITY.comfortable;

const UI_FALLBACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const MONO_FALLBACK =
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

/**
 * The theme may define these variables as empty strings; var() then skips the
 * declared fallback and the browser drops to its default serif. Resolve them
 * here and always append a generic family.
 */
function resolveFont(value: string, fallback: string, generic: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === '""' || trimmed === "''") return fallback;
  return trimmed.toLowerCase().includes(generic) ? trimmed : `${trimmed}, ${fallback}`;
}

function themeVar(name: string): string {
  return getComputedStyle(document.body).getPropertyValue(name);
}

let themeObserver: MutationObserver | undefined;

/** Writes appearance settings onto the document as CSS variables. */
export function applyUiConfig(input?: Partial<UiConfig> | null): UiConfig {
  if (!themeObserver) {
    // The editor changes the body together with the colours of a new theme.
    themeObserver = new MutationObserver(() => applyUiConfig(active));
    themeObserver.observe(document.body, { attributeFilter: ['class', 'data-vscode-theme-id'] });
  }
  active = normalizeUiConfig(input);
  metrics = DENSITY[active.density];

  const style = document.documentElement.style;
  style.setProperty(
    '--lat-mono',
    resolveFont(themeVar('--vscode-editor-font-family'), MONO_FALLBACK, 'monospace'),
  );
  const fontFamily = resolveFont(
    active.fontFamily || themeVar('--vscode-font-family'),
    UI_FALLBACK,
    'sans-serif',
  );
  style.setProperty('--lat-font', fontFamily);
  style.setProperty('--lat-row', `${metrics.row}px`);
  style.setProperty('--lat-row-tall', `${metrics.rowTall}px`);
  style.setProperty('--lat-toolbar', `${metrics.toolbar}px`);
  style.setProperty('--lat-header', `${metrics.header}px`);
  style.setProperty('--lat-tabstrip', `${metrics.tabstrip}px`);
  style.setProperty('--lat-status', `${metrics.status}px`);
  style.setProperty('--lat-type-scale', String(active.typeScale));
  style.setProperty('--lat-radius', `${active.radius}px`);
  applyAccent(style, active.accent);
  applyTextColors(style);
  const animate =
    active.motion &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
    !document.body.classList.contains('vscode-reduce-motion');
  style.setProperty('--lat-fast', animate ? '120ms' : '0ms');
  style.setProperty('--lat-med', animate ? '180ms' : '0ms');
  style.setProperty(
    '--lat-zebra-bg',
    active.zebra ? 'color-mix(in srgb, var(--lat-fg) 3%, transparent)' : 'transparent',
  );
  style.setProperty('--lat-value-font', active.monoValues ? 'var(--lat-mono)' : 'var(--lat-font)');
  return active;
}

/** Red, green, blue and opacity of a colour as the editor writes it. */
export function parseColor(value: string): [number, number, number, number] | undefined {
  const hex = /^#([\da-f]{3,8})$/i.exec(value.trim())?.[1];
  if (hex) {
    const full = hex.length < 6 ? hex.replace(/./g, '$&$&') : hex;
    const [r = 0, g = 0, b = 0, a = 255] = full.match(/../g)!.map((part) => parseInt(part, 16));
    return [r, g, b, a / 255];
  }
  const parts = /^rgba?\(([^)]+)\)$/.exec(value.trim())?.[1]?.split(/[\s,/]+/);
  if (!parts || parts.length < 3) return undefined;
  const [r = 0, g = 0, b = 0, a = 1] = parts.map(Number);
  return [r, g, b, a];
}

/** WCAG relative luminance. */
function luminance(color: number[]): number {
  const [r = 0, g = 0, b = 0] = color.map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(one: number[], other: number[]): number {
  const [dark = 0, light = 0] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

const ACCENTS = ['focusBorder', 'button-background', 'textLink-foreground', 'progressBar-background'];

/**
 * The first accent colour of the theme that can be seen. Many themes, all of Cursor's among them,
 * make the focus border transparent, and selections and badges would vanish with it.
 */
export function pickAccent(colors: (string | undefined)[], background: string): string | undefined {
  const base = parseColor(background) ?? [0, 0, 0];
  return colors.find((color) => {
    const parsed = parseColor(color ?? '');
    return parsed && parsed[3] >= 0.8 && contrast(parsed.slice(0, 3), base.slice(0, 3)) >= 2;
  });
}

/** Keeps secondary text readable in themes whose main text is faint already. */
function applyTextColors(style: CSSStyleDeclaration): void {
  const text = parseColor(themeVar('--vscode-foreground'))?.slice(0, 3);
  const base = parseColor(themeVar('--vscode-editor-background'))?.slice(0, 3);
  if (!text || !base) return;
  const mix = (share: number) => text.map((channel, at) => channel * share + base[at]! * (1 - share));
  const apply = (name: string, share: number, least: number): void => {
    let needed = share;
    while (needed < 1 && contrast(mix(needed), base) < least) needed += 0.02;
    if (needed === share) style.removeProperty(name);
    else
      style.setProperty(
        name,
        `color-mix(in srgb, var(--lat-fg) ${Math.round(needed * 100)}%, var(--lat-bg))`,
      );
  };
  const dim = parseColor(themeVar('--vscode-descriptionForeground'));
  const isFaint =
    dim &&
    contrast(
      dim.slice(0, 3).map((c, at) => c * dim[3] + base[at]! * (1 - dim[3])),
      base,
    ) < 3.8;
  if (isFaint) apply('--lat-fg-dim', 0.5, 3.8);
  else style.removeProperty('--lat-fg-dim');
  apply('--lat-fg-faint', document.body.classList.contains('vscode-light') ? 0.74 : 0.62, 3.2);
}

/** A custom accent also replaces the button colours of the theme. */
function applyAccent(style: CSSStyleDeclaration, custom: string): void {
  const accent =
    custom ||
    pickAccent(
      ACCENTS.map((name) => themeVar(`--vscode-${name}`)),
      themeVar('--vscode-editor-background'),
    );
  if (accent) style.setProperty('--lat-accent', accent.trim());
  else style.removeProperty('--lat-accent');
  if (!custom) {
    for (const key of ['bg', 'bg-hover', 'fg']) style.removeProperty(`--lat-accent-${key}`);
    return;
  }
  style.setProperty('--lat-accent-bg', custom);
  style.setProperty('--lat-accent-bg-hover', `color-mix(in srgb, ${custom} 86%, #000000)`);
  const isBright = luminance((parseColor(custom) ?? [0, 0, 0]).slice(0, 3)) > 0.55;
  style.setProperty('--lat-accent-fg', isBright ? '#111111' : '#ffffff');
}

export function uiMetrics(): UiMetrics {
  return metrics;
}
