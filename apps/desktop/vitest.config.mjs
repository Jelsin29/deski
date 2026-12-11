import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Vite strips types from .ts/.mts only; the sandboxed preload is a .cts file.
  oxc: { include: /\.(m?ts|cts|[jt]sx)$/ },
  test: {
    include: ['test/**/*.test.mjs'],
    environment: 'node',
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      // Listing src/ makes files no test loads count as uncovered instead of
      // silently disappearing from the report.
      include: ['src/**/*.{ts,cts}'],
      exclude: ['src/**/*.d.ts', 'src/**/*.d.cts'],
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
      thresholds: { lines: 100, branches: 100 },
    },
  },
});
