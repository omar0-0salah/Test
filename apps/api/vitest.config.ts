import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['dotenv/config'],
    // Integration tests share one SQLite file, so run them serially.
    fileParallelism: false,
  },
});
