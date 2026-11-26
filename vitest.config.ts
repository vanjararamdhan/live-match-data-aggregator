import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // All test files share one test database, so run them one after another.
    fileParallelism: false,
    testTimeout: 20000,
    // Hide the app's console logs unless a test fails.
    silent: 'passed-only',
    env: {
      DB_NAME: process.env.TEST_DB_NAME || 'aggregator_test',
      PRIMARY_PROVIDER: 'provider-a',
    },
  },
});
