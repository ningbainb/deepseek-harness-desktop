import { defineConfig } from 'vitest/config'
import { sdkClientAliases, suppressMissingPublishedSdkSourceMapWarnings } from '../../shared/vitest-sdk.ts'

export default defineConfig({
  resolve: { alias: sdkClientAliases },
  plugins: [suppressMissingPublishedSdkSourceMapWarnings()],
  test: {
    include: ['tests/**/*.spec.{ts,tsx}'],
    pool: 'forks',
    // Bound simultaneous jsdom and browser SDK instances on shared runners.
    maxWorkers: 2,
    environment: 'jsdom',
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
