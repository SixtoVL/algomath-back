import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    exclude: ['node_modules', 'dist', '.git'],
    setupFiles: ['./tests/env.ts'],
    globalSetup: ['./tests/setup.ts'],
    testTimeout: 30000,
  },
})
