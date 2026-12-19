import type { EditorTheme } from '@lattice/protocol';
import { GIT_METHODS } from '@lattice/protocol';
import { applyEditorTheme, bridge } from '@lattice/ui/core';

/** The background the workbench paints, as this webview sees it. */
function editorBackground(): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--vscode-editor-background');
  return value.trim().toLowerCase();
}

/**
 * Paint the theme's token colours, and re-resolve once when its background does
 * not match the editor's: Cursor keeps `workbench.colorTheme` unset and paints
 * its own default theme, so the reported id can point at the wrong theme.
 */
export async function syncEditorTheme(theme: EditorTheme | undefined): Promise<void> {
  applyEditorTheme(theme);
  const background = editorBackground();
  if (!background || !theme?.background || theme.background.toLowerCase() === background) return;
  // The colours already painted stay when the lookup fails.
  const resolved = await bridge
    .request<EditorTheme | undefined>(GIT_METHODS.resolveTheme, { background })
    .catch(() => undefined);
  if (resolved && Array.isArray(resolved.tokenColors)) applyEditorTheme(resolved);
}
