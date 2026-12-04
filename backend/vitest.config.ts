import { defineConfig } from 'vitest/config';
import {
  testSupabaseEnvironment,
  testSessionEnvironment,
} from './tests/fixtures/env.js';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    include: ['tests/**/*.test.ts'],
    clearMocks: true,
    restoreMocks: true,
    env: {
      NODE_ENV: 'test',
      ...testSupabaseEnvironment,
      ...testSessionEnvironment,
    },
  },
});
