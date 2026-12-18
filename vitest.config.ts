import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      // The pure modules. api.ts and appwrite.ts are thin wrappers over the SDK and are
      // exercised end-to-end by `npm run smoke` and `npm run bench` instead.
      include: ['src/lib/feed.ts', 'src/lib/format.ts', 'src/lib/inspector.ts'],
      reporter: ['text', 'text-summary', 'lcov'],
      // CI fails if a change drops below these.
      thresholds: { lines: 100, functions: 100, statements: 98, branches: 95 },
    },
  },
});
