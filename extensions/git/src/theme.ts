import { promises as fs } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as vscode from 'vscode';
import type { EditorTheme, ThemeKind, TokenColorRule } from '@lattice/protocol';

interface ThemeContribution {
  label?: string;
  id?: string;
  uiTheme?: string;
  path: string;
}

interface ThemeFile {
  type?: string;
  colors: Record<string, string>;
  tokenColors: TokenColorRule[];
}

let contributions: Promise<ThemeContribution[]> | undefined;
/** Backgrounds already matched to a theme, so a second window skips the scan. */
const byBackground = new Map<string, EditorTheme | undefined>();

/**
 * Reads the active editor theme from its JSON file.
 *
 * The extension API exposes no token colours and the webview cannot read the
 * theme, so the host resolves the rules that colour keywords, strings and
 * comments.
 *
 * `background` is the colour the webview itself observes, used when the
 * workbench reports no theme id — Cursor leaves `workbench.colorTheme` unset
 * while it paints its own default theme.
 */
export async function readEditorTheme(background?: string): Promise<EditorTheme | undefined> {
  const reported = background?.toLowerCase();
  if (reported && byBackground.has(reported)) return byBackground.get(reported);
  const list = await themeContributions();
  const guess = await readContribution(
    findContribution(list, reportedThemeLabel()) ?? defaultContribution(list),
  );
  let chosen = guess;
  if (reported && guess && guess.background?.toLowerCase() !== reported) {
    // The reported id was missing or stale: the theme that paints the editor's
    // background is the one whose rules the diff needs.
    for (const candidate of list) {
      const theme = await readContribution(candidate);
      if (theme?.background?.toLowerCase() === reported) {
        chosen = theme;
        break;
      }
    }
  }
  if (reported) byBackground.set(reported, chosen);
  return chosen;
}

function reportedThemeLabel(): string {
  const config = vscode.workspace.getConfiguration('workbench');
  const label = config.get<string>('colorTheme');
  return label ?? String(config.inspect?.('colorTheme')?.defaultValue ?? '');
}

/** Themes offered by installed extensions, plus the workbench's own defaults. */
async function themeContributions(): Promise<ThemeContribution[]> {
  contributions ??= collectContributions();
  return contributions;
}

async function collectContributions(): Promise<ThemeContribution[]> {
  const found: ThemeContribution[] = [];
  for (const extension of vscode.extensions.all) {
    const themes = (
      extension.packageJSON as { contributes?: { themes?: Partial<ThemeContribution>[] } } | undefined
    )?.contributes?.themes;
    if (!Array.isArray(themes)) continue;
    for (const theme of themes) {
      if (typeof theme?.path !== 'string') continue;
      found.push({
        ...theme,
        label: await resolveLabel(extension.extensionPath, theme.label),
        path: join(extension.extensionPath, theme.path),
      });
    }
  }
  // Built-in themes ship inside the installation; their manifests may not be
  // exposed as extensions, so the directory is read as a second source.
  const root = join(vscode.env.appRoot, 'extensions');
  for (const name of await readDir(root)) {
    const manifestPath = join(root, name, 'package.json');
    const manifest = await readJson<{ contributes?: { themes?: Partial<ThemeContribution>[] } }>(
      manifestPath,
    );
    for (const theme of manifest?.contributes?.themes ?? []) {
      if (typeof theme?.path !== 'string') continue;
      found.push({
        ...theme,
        label: await resolveLabel(join(root, name), theme.label),
        path: join(root, name, theme.path),
      });
    }
  }
  const seen = new Set<string>();
  return found.filter((theme) => {
    if (seen.has(theme.path)) return false;
    seen.add(theme.path);
    return true;
  });
}

/** Theme labels are often `%key%`, translated by the extension's nls bundle. */
async function resolveLabel(extensionPath: string, label?: string): Promise<string | undefined> {
  if (!label) return undefined;
  const match = /^%(.+)%$/.exec(label);
  if (!match) return label;
  const nls = await readJson<Record<string, string>>(join(extensionPath, 'package.nls.json'));
  return nls?.[match[1]!] ?? label;
}

function findContribution(list: ThemeContribution[], label: string): ThemeContribution | undefined {
  const needle = label.trim().toLowerCase();
  if (!needle) return undefined;
  return list.find((theme) => theme.label?.toLowerCase() === needle || theme.id?.toLowerCase() === needle);
}

/** Fallback: the workbench's own default first, then any theme of that kind. */
function defaultContribution(list: ThemeContribution[]): ThemeContribution | undefined {
  const kind = themeKind();
  const uiTheme = { dark: 'vs-dark', light: 'vs', 'high-contrast': 'hc-black' }[kind];
  const preferred =
    kind === 'dark'
      ? ['Default Dark Modern', 'Cursor Dark', 'Default Dark+']
      : kind === 'light'
        ? ['Default Light Modern', 'Cursor Light', 'Default Light+']
        : vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.HighContrastLight
          ? ['Default High Contrast Light']
          : ['Default High Contrast'];
  for (const id of preferred) {
    const match = list.find((theme) => theme.id === id || theme.label === id);
    if (match) return match;
  }
  return list.find((theme) => theme.uiTheme === uiTheme);
}

function themeKind(value?: string): ThemeKind {
  if (value) {
    const text = value.toLowerCase();
    if (text.includes('hc') || text.includes('high-contrast') || text.includes('high contrast')) {
      return 'high-contrast';
    }
    return text === 'vs' || text === 'light' ? 'light' : 'dark';
  }
  const kind = vscode.window.activeColorTheme.kind;
  if (kind === vscode.ColorThemeKind.Light) return 'light';
  if (kind === vscode.ColorThemeKind.HighContrast || kind === vscode.ColorThemeKind.HighContrastLight) {
    return 'high-contrast';
  }
  return 'dark';
}

async function readContribution(
  contribution: ThemeContribution | undefined,
): Promise<EditorTheme | undefined> {
  if (!contribution) return undefined;
  const file = await readThemeFile(contribution.path, 0);
  if (!file) return undefined;
  return {
    name: contribution.label ?? contribution.id,
    kind: themeKind(contribution.uiTheme ?? file.type),
    foreground: file.colors['editor.foreground'],
    background: file.colors['editor.background'],
    tokenColors: file.tokenColors,
  };
}

/** A theme may `include` another; the base rules apply first, its own override. */
async function readThemeFile(path: string, depth: number): Promise<ThemeFile | undefined> {
  const json = await readJson<Record<string, unknown>>(path);
  if (!json) return undefined;
  const empty: ThemeFile = { colors: {}, tokenColors: [] };
  const base =
    typeof json.include === 'string' && depth < 6
      ? ((await readThemeFile(resolve(dirname(path), json.include), depth + 1)) ?? empty)
      : empty;
  const own = await readTokenColors(json.tokenColors, dirname(path));
  return {
    type: typeof json.type === 'string' ? json.type : base.type,
    colors: { ...base.colors, ...(isRecord(json.colors) ? (json.colors as Record<string, string>) : {}) },
    tokenColors: [...base.tokenColors, ...own],
  };
}

/** `tokenColors` is inline, a file path, or a list of file paths. */
async function readTokenColors(value: unknown, dir: string): Promise<TokenColorRule[]> {
  if (Array.isArray(value)) return value.flatMap((entry) => toRuleList(entry));
  if (typeof value !== 'string') return [];
  const file = await readJson<unknown>(resolve(dir, value));
  if (!file) return [];
  const nested = Array.isArray(file) ? file : (file as { tokenColors?: unknown })?.tokenColors;
  return Array.isArray(nested) ? nested.flatMap((entry) => toRuleList(entry)) : [];
}

function toRuleList(entry: unknown): TokenColorRule[] {
  if (!entry || typeof entry !== 'object') return [];
  const item = entry as { scope?: unknown; settings?: Record<string, unknown> };
  const settings = item.settings ?? {};
  const rule: TokenColorRule = {};
  if (typeof item.scope === 'string') rule.scope = item.scope;
  else if (Array.isArray(item.scope)) {
    const scopes = item.scope.filter((scope): scope is string => typeof scope === 'string');
    if (scopes.length > 0) rule.scope = scopes;
  }
  if (typeof settings.foreground === 'string') rule.foreground = settings.foreground;
  if (typeof settings.fontStyle === 'string') rule.fontStyle = settings.fontStyle;
  // A rule with neither scope nor style carries nothing the webview can use.
  return rule.scope && (rule.foreground || rule.fontStyle) ? [rule] : [];
}

async function readDir(path: string): Promise<string[]> {
  try {
    return await fs.readdir(path);
  } catch {
    return [];
  }
}

async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(path, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
