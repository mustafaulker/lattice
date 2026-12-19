import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const resolve = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@lattice/protocol': resolve('./packages/protocol/src'),
      '@lattice/ui': resolve('./packages/ui/src'),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/**/*.test.ts', 'extensions/**/*.test.ts', 'tools/**/*.test.mjs'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
