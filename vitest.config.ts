import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: 'node',
    globals: true,
    testTimeout: 120000,
    hookTimeout: 120000,
    sequence: {
      concurrent: false,
    },
    fileParallelism: false,
  },
});
