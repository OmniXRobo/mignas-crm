import { defineConfig } from 'vitest/config';

// Unit tests only; integration tests (Testcontainers) run with vitest.integration.config.ts.
export default defineConfig({ test: { include: ['src/**/*.test.ts'], environment: 'node' } });
