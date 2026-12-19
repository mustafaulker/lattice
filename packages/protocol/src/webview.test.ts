import { describe, expect, it } from 'vitest';
import { collectStyleFiles, type ManifestChunk } from './webview';

const manifest: Record<string, ManifestChunk> = {
  'index.html': {
    file: 'assets/index.js',
    css: ['assets/view.css'],
    imports: ['_vendor.js', '_store.js'],
    isEntry: true,
  },
  '_store.js': { file: 'assets/store.js', css: ['assets/base.css'], imports: ['_vendor.js'] },
  '_vendor.js': { file: 'assets/vendor.js' },
  'ConsoleView.tsx': { file: 'assets/console.js', css: ['assets/console.css'] },
};

describe('collectStyleFiles', () => {
  it('includes the stylesheet of every chunk the entry imports', () => {
    // The base rules can live on a shared chunk; linking only the entry's CSS
    // renders the whole webview unstyled.
    expect(collectStyleFiles(manifest, 'index.html')).toEqual(['assets/base.css', 'assets/view.css']);
  });

  it('leaves out chunks the entry does not load', () => {
    expect(collectStyleFiles(manifest, 'index.html')).not.toContain('assets/console.css');
  });

  it('visits a shared chunk once', () => {
    const files = collectStyleFiles(manifest, 'index.html');
    expect(files.filter((file) => file === 'assets/base.css')).toHaveLength(1);
  });

  it('returns nothing for a manifest without styles', () => {
    expect(
      collectStyleFiles({ 'index.html': { file: 'assets/index.js', isEntry: true } }, 'index.html'),
    ).toEqual([]);
  });
});
