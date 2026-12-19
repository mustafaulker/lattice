import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const [entry, outfile] = process.argv.slice(2);
if (!entry || !outfile) {
  console.error('usage: node tools/build-host.mjs <entry.ts> <outfile.js>');
  process.exit(1);
}

const absoluteOut = resolve(process.cwd(), outfile);
const outDir = dirname(absoluteOut);
mkdirSync(outDir, { recursive: true });

/** Modules behind a relative `import()` or `require.resolve()`; each becomes its own file, read only when it is needed. */
const lazyModules = new Set();
const lazyImports = {
  name: 'lazy-imports',
  setup(context) {
    context.onResolve({ filter: /^\.\.?\// }, ({ kind, path, resolveDir }) => {
      if (kind !== 'dynamic-import' && kind !== 'require-resolve') return undefined;
      lazyModules.add(resolve(resolveDir, `${path}.ts`));
      return { path: `./${basename(path)}.js`, external: true };
    });
  },
};

function bundle(source, target) {
  return build({
    entryPoints: [source],
    outfile: target,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: ['node20'],
    external: ['vscode', 'pg-native', '@node-rs/xxhash'],
    // Load the split files with require, like every other module of the extension.
    supported: { 'dynamic-import': false },
    plugins: [lazyImports],
    sourcemap: false,
    minify: process.env.LATTICE_MINIFY === '1',
    logLevel: 'info',
    banner: {
      js: '/* Lattice extension — bundled with esbuild. */',
    },
  });
}

await bundle(resolve(process.cwd(), entry), absoluteOut);
for (const source of lazyModules) await bundle(source, join(outDir, `${basename(source, '.ts')}.js`));
