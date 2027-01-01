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
      // Invented values for the tests' fake WhatsApp provider. Nothing here is a real key and nothing reaches the network.
      WHATSAPP_API_TOKEN: 'test-whatsapp-token-not-real',
      WHATSAPP_PHONE_NUMBER_ID: '1234567890',
      WHATSAPP_APP_SECRET: 'test-whatsapp-app-secret-1234',
      WHATSAPP_VERIFY_TOKEN: 'test-whatsapp-verify-token-1234',
      // Invented values for the tests' fake email provider. Nothing here is a real key and nothing reaches the network.
      EMAIL_API_KEY: 're_test_not_a_real_key',
      EMAIL_FROM: 'Test Sender <sender@example.test>',
      EMAIL_REPLY_TO: 'replies@example.test',
      EMAIL_WEBHOOK_SECRET: 'whsec_' + Buffer.from('test-email-webhook-secret-1234').toString('base64'),
      EMAIL_FOOTER_TEXT: 'Example Classes, 1 Sample Street, Sample City 000000',
      ENGINE_MODE: 'mock',
      WORKER_INTERVAL_MS: '0',
    },
  },
});
