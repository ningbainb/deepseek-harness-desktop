import { defineConfig } from 'vitest/config'
import { sdkClientAliases, suppressMissingPublishedSdkSourceMapWarnings } from '../../shared/vitest-sdk.ts'

export default defineConfig({
  resolve: { alias: sdkClientAliases },
  plugins: [suppressMissingPublishedSdkSourceMapWarnings()],
  test: {
    include: [
      'tests/**/*.spec.ts', 'tests/**/*.spec.tsx',
      'src/**/*.spec.ts', 'src/**/*.spec.tsx',
      'src/**/*.test.ts', 'src/**/*.test.tsx',
    ],
    pool: 'forks',
    // Windows runs this suite alongside native codec and SQLite workers.
    // Bound the browser SDK instances without changing any test deadline.
    ...(process.platform === 'win32' ? { maxWorkers: 2 } : {}),
    setupFiles: ['./vitest.setup.ts'],
    // @deepseek-ai SDK packages ship browser bundles (CSS imports included);
    // keep them vite-transformed instead of node-externalized.
    server: {
      deps: {
        inline: [/@deepseek-ai\//],
      },
    },
  },
})
