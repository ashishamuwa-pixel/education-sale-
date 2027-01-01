import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/support/global-setup.ts'],
    // One database shared by every file: run files one after another.
    fileParallelism: false,
    testTimeout: 20_000,
    env: {
      DATABASE_URL: 'postgres://crm_test:crm_test@127.0.0.1:5432/crm_test',
      CAPTURE_SECRET: 'test-capture-secret-test-capture-secret',
      SUPABASE_JWT_SECRET: 'test-jwt-secret-test-jwt-secret-test-jwt',
      ENGINE_WEBHOOK_SECRET: 'test-engine-secret-test-engine-secret',
      UNSUBSCRIBE_SECRET: 'test-unsubscribe-secret-test-unsubscribe',
      ENGINE_MODE: 'mock',
      WORKER_INTERVAL_MS: '0',
    },
  },
});
