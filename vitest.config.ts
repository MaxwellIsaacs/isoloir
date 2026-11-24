// AGGREGATOR: written once by task 1.a. Only task 7.a may edit this file.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts', 'apps/**/*.test.tsx', 'scripts/**/*.test.mjs'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    // Real proofs are slow and memory hungry. One fork at a time keeps the box alive.
    // (Vitest 5 dropped poolOptions.forks.singleFork; maxWorkers 1 and no file parallelism is the same thing.)
    pool: 'forks',
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 120000,
  },
});
