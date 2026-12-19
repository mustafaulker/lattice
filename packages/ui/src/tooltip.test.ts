import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatShortcut, platformShortcut } from './tooltip';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

afterEach(() => vi.unstubAllGlobals());

describe('shortcuts', () => {
  it('uses Command on macOS', () => {
    vi.stubGlobal('navigator', { userAgent: MAC });
    expect(platformShortcut('Mod+W')).toBe('Meta+W');
    expect(formatShortcut('Mod')).toBe('⌘');
    expect(formatShortcut('Mod+Shift+Enter')).toBe('⇧⌘↵');
  });

  it('uses Ctrl on Windows and Linux', () => {
    vi.stubGlobal('navigator', { userAgent: WINDOWS });
    expect(platformShortcut('Mod+W')).toBe('Control+W');
    expect(formatShortcut('Mod')).toBe('Ctrl');
    expect(formatShortcut('Mod+Shift+Enter')).toBe('Ctrl+Shift+↵');
  });
});
