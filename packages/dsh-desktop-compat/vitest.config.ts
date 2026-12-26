import { defineConfig } from 'vitest/config'

// Keep Windows file-lock, journal and atomic-write suites from saturating
// the same volume. Keep the normal test and teardown deadlines.
export default defineConfig({
  test: process.platform === 'win32' ? { minWorkers: 1, maxWorkers: 2 } : {},
})
