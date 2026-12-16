import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['api/__tests__/polyfill.ts', 'api/__tests__/setup.ts'],
    include: ['api/__tests__/**/*.test.ts'],
    isolate: false,
  },
});