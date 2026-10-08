import { defineConfig } from 'vitest/config';

// Unit tests only; the Playwright specs in e2e/ run with `pnpm test:e2e`.
export default defineConfig({
  test: { exclude: ['e2e/**', 'node_modules/**', '.next/**'] },
});
