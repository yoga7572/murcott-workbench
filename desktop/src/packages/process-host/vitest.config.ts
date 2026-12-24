import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { conditions: ['murcott-source'] },
  test: {
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    pool: 'forks',
    maxWorkers: 2,
    testTimeout: 30_000
  }
})
